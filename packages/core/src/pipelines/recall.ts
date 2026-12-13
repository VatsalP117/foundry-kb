import { z } from 'zod';
import type { DB } from '../db/sqlite.js';
import { extractJson, generateStructured, schemaInstructions } from '../llm/structured.js';
import type { ChatMessage, LlmProvider } from '../llm/types.js';
import {
  dueDrills,
  freshnessPercent,
  getDrill,
  previewIntervals,
  RecallRatingSchema,
  retrievabilityPercent,
  type DrillRow,
  type RecallRating
} from '../retention/scheduler.js';
import type { Vault } from '../vault/vault.js';

/**
 * 04 / Daily Recall: the FSRS due queue plus the in-app Feynman grader, which
 * compares a free-text explanation against the drill rubric and suggests a rating.
 */

export const FeynmanGradeSchema = z.object({
  nailed: z.array(z.string().trim().min(1)).max(8).default([]),
  missed: z.array(z.string().trim().min(1)).max(8).default([]),
  suggestedRating: RecallRatingSchema,
  conciseCorrection: z.string().trim().default('')
});
export type FeynmanGrade = z.infer<typeof FeynmanGradeSchema>;

export interface RecallCard {
  drillId: string;
  conceptId: string;
  conceptTitle: string;
  domain: string;
  prompt: string;
  rubric: string[];
  /** 0–100 recall probability right now. */
  retention: number;
  /** 0–100 share of the current interval remaining (0 = due). */
  freshness: number;
  stabilityDays: number;
  /** Current scheduled interval in days. */
  intervalDays: number;
  due: string;
  reps: number;
  lapses: number;
  isNew: boolean;
  /** Next interval (days) each rating would schedule. */
  preview: Record<RecallRating, { due: string; days: number }>;
}

function toCard(db: DB, d: DrillRow, now: Date): RecallCard {
  const c = db.prepare('SELECT title, domain FROM concepts WHERE id = ?').get(d.concept_id) as { title: string; domain: string } | undefined;
  return {
    drillId: d.id,
    conceptId: d.concept_id,
    conceptTitle: c?.title ?? d.concept_id,
    domain: c?.domain ?? '',
    prompt: d.prompt,
    rubric: d.rubric,
    retention: retrievabilityPercent(d.state, now),
    freshness: freshnessPercent(d.state, now),
    stabilityDays: Math.round(d.state.stability * 10) / 10,
    intervalDays: d.state.scheduled_days,
    due: d.state.due,
    reps: d.state.reps,
    lapses: d.state.lapses,
    isNew: d.state.reps === 0,
    preview: previewIntervals(d.state, now)
  };
}

/** Due drills (most overdue first) shaped for the Daily Recall view. */
export function recallQueue(db: DB, options: { now?: Date; limit?: number } = {}): RecallCard[] {
  const now = options.now ?? new Date();
  return dueDrills(db, { now, limit: options.limit ?? 20 }).map((d) => toCard(db, d, now));
}

/** One drill as a recall card (e.g. "Drill This Concept" from the wiki, even when not due). */
export function recallCard(db: DB, drillId: string, now: Date = new Date()): RecallCard | null {
  const d = getDrill(db, drillId);
  return d ? toCard(db, d, now) : null;
}

export const FEYNMAN_SYSTEM_PROMPT = `You are the Feynman recall grader of Foundry KB.
The learner explained a concept from memory. Grade conceptual understanding, not wording, spelling or length.

Rules:
- nailed: the rubric points (or equally correct insights) the explanation clearly covers, rephrased briefly.
- missed: rubric points that are missing, vague or wrong, plus one sharpening edge case if useful. Be specific and kind.
- suggestedRating: "again" (core idea missing or wrong), "hard" (partial, major gaps), "good" (core idea right, minor gaps), "easy" (complete and precise).
- conciseCorrection: 1-2 sentences stating the most important thing to remember. Empty only when nothing was missed.
- Use the concept's synthesis as ground truth. Never invent facts beyond it.`;

export interface GradeRecallInput {
  drillId: string;
  answer: string;
}

export interface GradeRecallDeps {
  db: DB;
  vault: Vault;
  chat: LlmProvider;
  /** Streamed model tokens (raw JSON) for live UI feedback. */
  onToken?: (text: string) => void;
  signal?: AbortSignal;
}

export function buildFeynmanUserPrompt(input: { conceptTitle: string; synthesis: string[]; delta: string; prompt: string; rubric: string[]; answer: string }): string {
  return [
    `## Concept: ${input.conceptTitle}`,
    '### Synthesis (ground truth)',
    input.synthesis.map((s) => `- ${s}`).join('\n') || '(none)',
    input.delta ? `### Learner's own take\n${input.delta}` : '',
    `## Drill prompt\n${input.prompt}`,
    `## Rubric\n${input.rubric.map((r) => `- ${r}`).join('\n')}`,
    `## Learner's explanation\n\`\`\`text\n${input.answer.trim()}\n\`\`\``
  ]
    .filter(Boolean)
    .join('\n\n');
}

/**
 * Grade a free-text explanation. Streams tokens through `onToken`, validates
 * with Zod, and falls back to a structured repair call when the stream is unusable.
 */
export async function gradeRecall(input: GradeRecallInput, deps: GradeRecallDeps): Promise<FeynmanGrade> {
  const answer = input.answer.trim();
  if (!answer) throw new Error('write an explanation first');
  const drill = getDrill(deps.db, input.drillId);
  if (!drill) throw new Error(`unknown drill "${input.drillId}"`);
  const concept = deps.vault.readConcept(drill.concept_id);
  const user = buildFeynmanUserPrompt({
    conceptTitle: concept.title,
    synthesis: concept.synthesis,
    delta: concept.delta,
    prompt: drill.prompt,
    rubric: drill.rubric,
    answer
  });
  const system = `${FEYNMAN_SYSTEM_PROMPT}\n\n${schemaInstructions(FeynmanGradeSchema, 'FeynmanGrade')}`;
  const messages: ChatMessage[] = [
    { role: 'system', content: system },
    { role: 'user', content: user }
  ];

  let raw = '';
  try {
    for await (const piece of deps.chat.streamChat(messages, { temperature: 0.2, ...(deps.signal ? { signal: deps.signal } : {}) })) {
      raw += piece;
      deps.onToken?.(piece);
    }
    const parsed = FeynmanGradeSchema.safeParse(extractJson(raw));
    if (parsed.success) return parsed.data;
  } catch (err) {
    if (deps.signal?.aborted) throw err;
    // fall through to the structured path (JSON mode + repair retry)
  }
  const res = await generateStructured({
    provider: deps.chat,
    schema: FeynmanGradeSchema,
    name: 'FeynmanGrade',
    system: FEYNMAN_SYSTEM_PROMPT,
    user,
    options: { temperature: 0.2, ...(deps.signal ? { signal: deps.signal } : {}) }
  });
  return res.data;
}
