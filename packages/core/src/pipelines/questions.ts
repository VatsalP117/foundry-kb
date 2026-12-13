import { z } from 'zod';
import type { Indexer } from '../db/indexer.js';
import { hybridSearch } from '../db/search.js';
import type { DB } from '../db/sqlite.js';
import { generateStructured } from '../llm/structured.js';
import type { LlmProvider } from '../llm/types.js';
import { DomainSchema, QuestionStatusSchema, slugify, type Question } from '../vault/schema.js';
import type { Vault } from '../vault/vault.js';

/** 05 / Open Questions: create, change status, and LLM re-synthesis of the working answer. */

interface QuestionCtx {
  vault: Vault;
  db: DB;
  indexer: Indexer;
}

export const CreateQuestionRequestSchema = z.object({
  title: z.string().trim().min(5).max(300),
  domain: DomainSchema.optional(),
  evidence: z.array(z.string().min(1)).max(20).default([])
});
export type CreateQuestionRequest = z.input<typeof CreateQuestionRequestSchema>;

export interface QuestionWriteResult {
  question: Question;
  filePath: string;
  commit: string | null;
}

async function commitQuestion(vault: Vault, message: string, filePath: string, commit?: boolean): Promise<string | null> {
  if (commit === false || !vault.config().git.autoCommit) return null;
  return (await vault.git.commit(message, [filePath])).hash;
}

export async function createQuestion(
  ctx: QuestionCtx,
  input: CreateQuestionRequest,
  options: { now?: Date; commit?: boolean } = {}
): Promise<QuestionWriteResult> {
  const req = CreateQuestionRequestSchema.parse(input);
  const now = options.now ?? new Date();
  const full = slugify(req.title, 200);
  // Cut at a word boundary so ids never end mid-word.
  const base = `q-${full.length <= 60 ? full : full.slice(0, full.lastIndexOf('-', 60)) || full.slice(0, 60)}`;
  let id = base;
  for (let n = 2; ctx.vault.exists('question', id); n++) id = `${base}-${n}`;
  const evidence = req.evidence.filter((cid) => ctx.vault.exists('concept', cid));
  const domain =
    req.domain ??
    ((evidence[0] ? (ctx.db.prepare('SELECT domain FROM concepts WHERE id = ?').get(evidence[0]) as { domain: string } | undefined)?.domain : undefined) ??
      'ACTIVE INQUIRY');
  const question: Question = {
    id,
    title: req.title,
    domain,
    status: 'active',
    confidence: 15,
    evidence_concepts: evidence,
    updated_at: now.toISOString(),
    working_answer: '',
    open_gaps: [],
    extra_sections: []
  };
  const filePath = ctx.vault.writeQuestion(question);
  ctx.indexer.indexFile(filePath);
  const commit = await commitQuestion(ctx.vault, `question: ${id} (new)`, filePath, options.commit);
  return { question, filePath, commit };
}

export async function setQuestionStatus(
  ctx: QuestionCtx,
  id: string,
  status: z.input<typeof QuestionStatusSchema>,
  options: { now?: Date; commit?: boolean } = {}
): Promise<QuestionWriteResult> {
  const next = QuestionStatusSchema.parse(status);
  if (!ctx.vault.exists('question', id)) throw new Error(`unknown question "${id}"`);
  const q = ctx.vault.readQuestion(id);
  const filePath = ctx.vault.relativePathFor('question', id);
  if (q.status === next) return { question: q, filePath, commit: null };
  const updated: Question = { ...q, status: next, updated_at: (options.now ?? new Date()).toISOString() };
  ctx.vault.writeQuestion(updated);
  ctx.indexer.indexFile(filePath);
  const commit = await commitQuestion(ctx.vault, `question: ${id} → ${next}`, filePath, options.commit);
  return { question: updated, filePath, commit };
}

export const QuestionSynthesisSchema = z.object({
  working_answer: z.string().trim().min(1),
  confidence: z.number().min(0).max(100).transform((n) => Math.round(n)),
  open_gaps: z.array(z.string().trim().min(1)).max(8).default([]),
  /** Concept ids (from the provided list) that actually bear on the question. */
  evidence_concepts: z.array(z.string()).max(12).default([])
});
export type QuestionSynthesis = z.infer<typeof QuestionSynthesisSchema>;

export const QUESTION_SYSTEM_PROMPT = `You are the Open Question synthesizer of Foundry KB.
The learner keeps an open question and collects evidence from their Living Concept Wiki. Write their current best answer.

Rules:
- working_answer: 2-5 sentences, decisive and practical, grounded ONLY in the provided concepts. Cite concepts inline as [[concept-id]].
- confidence: 0-100, how well the evidence answers the question (thin or indirect evidence → below 50).
- open_gaps: 1-4 concrete things still unknown or worth testing.
- evidence_concepts: ids from the provided list that genuinely bear on the question (keep previously linked ones unless clearly irrelevant).
- Respect the learner's own takes (Δ My Take); flag where evidence disagrees with them.`;

export interface ResynthesizeResult extends QuestionWriteResult {
  changed: boolean;
  previousConfidence: number;
  added: string[];
}

/**
 * Re-synthesize a question's working answer from its linked evidence plus the
 * best hybrid-search matches (so newly ingested concepts get auto-linked).
 */
export async function resynthesizeQuestion(
  ctx: QuestionCtx,
  id: string,
  deps: { chat: LlmProvider; embedder?: LlmProvider | null; signal?: AbortSignal },
  options: { now?: Date; commit?: boolean; candidateLimit?: number } = {}
): Promise<ResynthesizeResult> {
  if (!ctx.vault.exists('question', id)) throw new Error(`unknown question "${id}"`);
  const q = ctx.vault.readQuestion(id);
  const filePath = ctx.vault.relativePathFor('question', id);

  const candidateIds = new Set(q.evidence_concepts.filter((cid) => ctx.vault.exists('concept', cid)));
  const embedder = deps.embedder;
  const hits = await hybridSearch(ctx.db, q.title, {
    limit: options.candidateLimit ?? 5,
    types: ['concept'],
    ...(embedder
      ? {
          embeddingModel: embedder.embeddingModel,
          embed: async (text: string) => {
            const [v] = await embedder.embed([text]);
            if (!v) throw new Error('empty embedding');
            return v;
          }
        }
      : {})
  });
  for (const h of hits.hits) if (ctx.vault.exists('concept', h.entityId)) candidateIds.add(h.entityId);

  const concepts = [...candidateIds].map((cid) => ctx.vault.readConcept(cid));
  const user = [
    `## Question\n${q.title}`,
    `## Current working answer (confidence ${q.confidence}%)\n${q.working_answer || '(none yet)'}`,
    q.open_gaps.length ? `## Current open gaps\n${q.open_gaps.map((g) => `- ${g}`).join('\n')}` : '',
    `## Linked evidence\n${q.evidence_concepts.join(', ') || '(none)'}`,
    '## Concepts',
    concepts.length
      ? concepts
          .map((c) =>
            [
              `### ${c.id} — ${c.title}`,
              `domain: ${c.domain}; kind: ${c.kind}`,
              c.delta ? `Δ My Take: ${c.delta}` : '',
              c.synthesis.map((s) => `- ${s}`).join('\n'),
              c.nuances.length ? `Nuances:\n${c.nuances.map((n) => `- ${n}`).join('\n')}` : ''
            ]
              .filter(Boolean)
              .join('\n')
          )
          .join('\n\n')
      : '(no matching concepts yet)'
  ]
    .filter(Boolean)
    .join('\n\n');

  const res = await generateStructured({
    provider: deps.chat,
    schema: QuestionSynthesisSchema,
    name: 'QuestionSynthesis',
    system: QUESTION_SYSTEM_PROMPT,
    user,
    options: { temperature: 0.3, ...(deps.signal ? { signal: deps.signal } : {}) }
  });
  const s = res.data;
  const evidence = [...new Set(s.evidence_concepts.filter((cid) => candidateIds.has(cid)))];
  // Never drop evidence the learner linked; only add.
  const merged = [...new Set([...q.evidence_concepts, ...evidence])];
  const updated: Question = {
    ...q,
    working_answer: s.working_answer,
    confidence: s.confidence,
    open_gaps: s.open_gaps,
    evidence_concepts: merged,
    updated_at: (options.now ?? new Date()).toISOString()
  };
  ctx.vault.writeQuestion(updated);
  ctx.indexer.indexFile(filePath);
  const added = merged.filter((cid) => !q.evidence_concepts.includes(cid));
  const commit = await commitQuestion(
    ctx.vault,
    `question: ${id} re-synthesized (${q.confidence}% → ${s.confidence}%)${added.length ? `\n\nnew evidence: ${added.join(', ')}` : ''}`,
    filePath,
    options.commit
  );
  return { question: updated, filePath, commit, changed: true, previousConfidence: q.confidence, added };
}

export interface AutoResynthesisOutcome {
  id: string;
  ok: boolean;
  confidence?: number;
  previousConfidence?: number;
  error?: string;
}

/**
 * Auto-trigger for workflow 4: after an ingest links new evidence to open
 * questions, re-synthesize each active one (sequentially; failures are reported,
 * never thrown). No-op without a chat provider or when disabled in config.
 */
export async function resynthesizeLinkedQuestions(
  ctx: QuestionCtx,
  questionIds: readonly string[],
  deps: { chat: LlmProvider | null; embedder?: LlmProvider | null; signal?: AbortSignal },
  options: { now?: Date; commit?: boolean } = {}
): Promise<AutoResynthesisOutcome[]> {
  if (!deps.chat || !ctx.vault.config().questions.autoResynthesize) return [];
  const out: AutoResynthesisOutcome[] = [];
  for (const id of [...new Set(questionIds)].slice(0, 5)) {
    if (!ctx.vault.exists('question', id) || ctx.vault.readQuestion(id).status !== 'active') continue;
    try {
      const r = await resynthesizeQuestion(
        ctx,
        id,
        { chat: deps.chat, ...(deps.embedder !== undefined ? { embedder: deps.embedder } : {}), ...(deps.signal ? { signal: deps.signal } : {}) },
        options
      );
      out.push({ id, ok: true, confidence: r.question.confidence, previousConfidence: r.previousConfidence });
    } catch (err) {
      out.push({ id, ok: false, error: (err as Error).message });
    }
  }
  return out;
}
