import { z } from 'zod';
import { ConceptKindSchema, ConceptLayerSchema, DomainSchema, SlugSchema, type Concept, type Question } from '../vault/schema.js';

/**
 * Structured prompts + output schemas for the in-app LLM workflows.
 * (Ingest lives here in Phase 2; Feynman / Questions / Digest / Chat follow.)
 */

// ---------------------------------------------------------------------------
// Ingest plan
// ---------------------------------------------------------------------------

/** Placeholder the model uses to cite the new source; replaced by the real `[S#]`. */
export const NEW_SOURCE_CITATION = '[NEW]';

export const PlannedDrillSchema = z.object({
  prompt: z.string().trim().min(8),
  rubric: z.array(z.string().trim().min(1)).min(1).max(6)
});

export const ConceptPlanSchema = z.object({
  action: z.enum(['create', 'merge']),
  /** Existing concept id for `merge`; proposed kebab-case id for `create`. */
  concept_id: SlugSchema,
  title: z.string().trim().min(3).max(140),
  domain: DomainSchema,
  secondary_domains: z.array(DomainSchema).max(3).default([]),
  kind: ConceptKindSchema,
  layer: ConceptLayerSchema.default('internals'),
  /** New synthesized bullets contributed by this source (cite with [NEW] / existing [S#]). */
  new_synthesis: z.array(z.string().trim().min(1)).max(8).default([]),
  /** Cross-source nuances or contradictions vs. what the concept already says. */
  nuances: z.array(z.string().trim().min(1)).max(4).default([]),
  /** Related existing concept ids. */
  links: z.array(SlugSchema).max(8).default([]),
  /** 0–3 Feynman-style drills; only used for mental-model / architecture concepts. */
  drills: z.array(PlannedDrillSchema).max(3).default([])
});
export type ConceptPlan = z.infer<typeof ConceptPlanSchema>;

export const IngestPlanSchema = z.object({
  source: z.object({
    title: z.string().trim().min(1).max(200),
    /** One-line reason this is worth keeping (used only if the user gave none). */
    why_saved: z.string().trim().default(''),
    /** 1–3 verbatim, high-signal quotes from the text. */
    key_excerpts: z.array(z.string().trim().min(1)).max(3).default([])
  }),
  concepts: z.array(ConceptPlanSchema).min(1).max(3),
  matched_questions: z
    .array(
      z.object({
        question_id: SlugSchema,
        evidence_note: z.string().trim().default('')
      })
    )
    .max(5)
    .default([])
});
export type IngestPlan = z.infer<typeof IngestPlanSchema>;
export type IngestPlanInput = z.input<typeof IngestPlanSchema>;

export const INGEST_SYSTEM_PROMPT = `You are the synthesis engine of Foundry KB, a personal knowledge base built for deep understanding and long-term retention.
A learner just saved a new source. Integrate it into their Living Concept Wiki.

Rules:
- Prefer MERGING into an existing candidate concept when the source deepens the same idea. Only CREATE a new concept for a genuinely distinct idea. Return 1 concept (at most 3).
- For "merge", concept_id MUST be one of the candidate ids. For "create", propose a short kebab-case id.
- new_synthesis: 1-5 crisp, technical bullets with ONLY the new insight this source adds (do not restate existing bullets). End each bullet with ${NEW_SOURCE_CITATION} to cite the new source.
- nuances: record where this source refines, qualifies or contradicts the existing synthesis. Name both sides. Empty if none.
- kind: "mental-model" (a transferable way of thinking), "architecture" (a system design / pattern), or "reference" (facts/config to look up, not worth drilling).
- layer: "foundations" (core primitives), "internals" (how a mechanism works), "applied" (patterns built on top).
- drills: for mental-model/architecture only, write 1-2 conceptual "why/when/how" questions that test understanding (never trivia), each with a 2-4 point grading rubric. Use [] for reference.
- links: ids of related candidate concepts only.
- matched_questions: ids of the learner's open questions this source provides evidence for, with a one-line note.
- Never invent the learner's personal take; it is handled separately.
- Reuse the learner's existing domain labels when they fit.`;

export interface IngestPromptInput {
  sourceTitle: string;
  sourceType: string;
  originUrl?: string | undefined;
  text: string;
  userTake?: string | undefined;
  domains: string[];
  candidates: Concept[];
  questions: Question[];
  maxChars?: number;
}

export function buildIngestUserPrompt(input: IngestPromptInput): string {
  const maxChars = input.maxChars ?? 24_000;
  const text = input.text.length > maxChars ? `${input.text.slice(0, maxChars)}\n\n[…truncated…]` : input.text;
  const candidates = input.candidates.length
    ? input.candidates
        .map((c) =>
          [
            `### ${c.id} — ${c.title}`,
            `domain: ${c.domain}; kind: ${c.kind}; layer: ${c.layer}; sources: ${c.sources.length}`,
            c.delta ? `learner's take: ${c.delta}` : '',
            c.synthesis.length ? `current synthesis:\n${c.synthesis.map((s) => `- ${s}`).join('\n')}` : ''
          ]
            .filter(Boolean)
            .join('\n')
        )
        .join('\n\n')
    : '(no existing concepts are similar)';
  const questions = input.questions.length
    ? input.questions.map((q) => `- ${q.id}: ${q.title}`).join('\n')
    : '(none)';

  return [
    `## New source`,
    `title: ${input.sourceTitle}`,
    `type: ${input.sourceType}${input.originUrl ? `\nurl: ${input.originUrl}` : ''}`,
    input.userTake ? `learner's note on what surprised them: ${input.userTake}` : '',
    '',
    '```text',
    text,
    '```',
    '',
    `## Learner's domains`,
    input.domains.join(', ') || '(none yet)',
    '',
    `## Candidate existing concepts (most similar first)`,
    candidates,
    '',
    `## Learner's active open questions`,
    questions
  ]
    .filter((l) => l !== null)
    .join('\n');
}
