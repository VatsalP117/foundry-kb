import { z } from 'zod';
import type { Indexer } from '../db/indexer.js';
import { hybridSearch, type SearchResponse } from '../db/search.js';
import type { DB } from '../db/sqlite.js';
import { NEW_SOURCE_CITATION } from '../llm/prompts.js';
import type { ChatMessage, LlmProvider } from '../llm/types.js';
import { getConceptDetail } from '../queries.js';
import type { Vault } from '../vault/vault.js';
import { ingest, type IngestResult } from './ingest.js';

/**
 * "Ask My Vault" (⌘J): hybrid-retrieve the top concepts (+ source excerpts),
 * renumber their [S#] citations into one global list, and stream an answer
 * grounded in the learner's own knowledge base.
 */

export interface AskCitation {
  /** Global label used in the answer, e.g. "S3". */
  label: string;
  sourceId: string;
  title: string;
  conceptId: string;
}

export interface AskContextConcept {
  id: string;
  title: string;
  domain: string;
}

export interface AskVaultResult {
  answer: string;
  concepts: AskContextConcept[];
  citations: AskCitation[];
  mode: SearchResponse['mode'];
}

export const AskTurnSchema = z.object({ role: z.enum(['user', 'assistant']), content: z.string().max(20_000) });
export type AskTurn = z.infer<typeof AskTurnSchema>;

export const ASK_SYSTEM_PROMPT = `You are "Ask My Vault", the research assistant inside Foundry KB, the learner's personal knowledge base.
Answer using ONLY the vault context below. If the vault does not cover something, say so plainly and suggest what to read or ingest next.

Rules:
- Be concise and technical: a direct answer first, then 2-5 supporting bullets.
- Cite concepts inline as [[concept-id]] and sources as [S#] exactly as labelled in the context.
- Quote the learner's own takes (Δ My Take) when relevant and point out where sources disagree with them.
- Never invent citations, sources or concept ids.`;

interface RetrievedConcept {
  id: string;
  title: string;
  domain: string;
  delta: string;
  synthesis: string[];
  nuances: string[];
}

/** Build the grounded context block and the global citation table. */
export async function buildAskContext(
  ctx: { vault: Vault; db: DB },
  question: string,
  options: { embedder?: LlmProvider | null; limit?: number } = {}
): Promise<{ context: string; concepts: RetrievedConcept[]; citations: AskCitation[]; mode: SearchResponse['mode'] }> {
  const embedder = options.embedder;
  const res = await hybridSearch(ctx.db, question, {
    limit: 12,
    types: ['concept', 'source'],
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

  // Concepts first; a source hit pulls in the concepts that cite it.
  const ids: string[] = [];
  const push = (id: string): void => {
    if (!ids.includes(id) && ctx.vault.exists('concept', id)) ids.push(id);
  };
  const citedBy = ctx.db.prepare('SELECT DISTINCT concept_id FROM concept_sources WHERE source_id = ?');
  for (const hit of res.hits) {
    if (hit.entityType === 'concept') push(hit.entityId);
    else if (hit.entityType === 'source') for (const r of citedBy.all(hit.entityId) as Array<{ concept_id: string }>) push(r.concept_id);
  }
  const top = ids.slice(0, options.limit ?? 6);

  const citations: AskCitation[] = [];
  const concepts: RetrievedConcept[] = [];
  const blocks: string[] = [];
  for (const id of top) {
    const detail = getConceptDetail(ctx.vault, ctx.db, id);
    if (!detail) continue;
    const local = new Map<string, string>();
    for (const s of detail.sources) {
      let c = citations.find((x) => x.sourceId === s.id);
      if (!c) {
        c = { label: `S${citations.length + 1}`, sourceId: s.id, title: s.title, conceptId: id };
        citations.push(c);
      }
      local.set(s.label, c.label);
    }
    const relabel = (text: string): string => text.replace(/\[(S\d+)\]/g, (m, l: string) => (local.has(l) ? `[${local.get(l)}]` : m));
    const c = detail.concept;
    const item: RetrievedConcept = {
      id,
      title: c.title,
      domain: c.domain,
      delta: c.delta,
      synthesis: c.synthesis.map(relabel),
      nuances: c.nuances.map(relabel)
    };
    concepts.push(item);
    const excerpts = detail.sources
      .filter((s) => s.excerpt)
      .slice(0, 2)
      .map((s) => `> [${local.get(s.label)}] ${s.excerpt.slice(0, 300)}`);
    blocks.push(
      [
        `### [[${id}]] — ${c.title} (${c.domain})`,
        c.delta ? `Δ My Take: ${c.delta}` : '',
        item.synthesis.map((b) => `- ${b}`).join('\n'),
        item.nuances.length ? `Nuances:\n${item.nuances.map((n) => `- ${n}`).join('\n')}` : '',
        excerpts.join('\n')
      ]
        .filter(Boolean)
        .join('\n')
    );
  }
  const sourceList = citations.map((c) => `- [${c.label}] ${c.title}`).join('\n');
  const context = blocks.length
    ? `## Vault context\n\n${blocks.join('\n\n')}\n\n## Sources\n${sourceList || '(none)'}`
    : '## Vault context\n\n(no matching concepts in the vault)';
  return { context, concepts, citations, mode: res.mode };
}

export async function askVault(
  ctx: { vault: Vault; db: DB },
  input: { question: string; history?: AskTurn[] },
  deps: { chat: LlmProvider; embedder?: LlmProvider | null; onToken?: (text: string) => void; signal?: AbortSignal }
): Promise<AskVaultResult> {
  const question = input.question.trim();
  if (!question) throw new Error('ask a question first');
  const built = await buildAskContext(ctx, question, { embedder: deps.embedder ?? null });
  const history = (input.history ?? []).slice(-8).map((t): ChatMessage => ({ role: t.role, content: t.content }));
  const messages: ChatMessage[] = [
    { role: 'system', content: `${ASK_SYSTEM_PROMPT}\n\n${built.context}` },
    ...history,
    { role: 'user', content: question }
  ];
  let answer = '';
  for await (const piece of deps.chat.streamChat(messages, { temperature: 0.3, ...(deps.signal ? { signal: deps.signal } : {}) })) {
    answer += piece;
    deps.onToken?.(piece);
  }
  // Drop citations the model invented.
  const valid = new Set(built.citations.map((c) => c.label));
  answer = answer.replace(/\[(S\d+)\]/g, (m, l: string) => (valid.has(l) ? m : ''));
  return {
    answer: answer.trim(),
    concepts: built.concepts.map(({ id, title, domain }) => ({ id, title, domain })),
    citations: built.citations,
    mode: built.mode
  };
}

export const SaveTakeawayRequestSchema = z.object({
  conceptId: z.string().min(1),
  takeaway: z.string().trim().min(5).max(2000),
  question: z.string().trim().max(2000).default(''),
  answer: z.string().max(40_000).default('')
});
export type SaveTakeawayRequest = z.input<typeof SaveTakeawayRequestSchema>;

/**
 * "Save takeaway to concept": archives the exchange as an immutable chat source
 * and merges the takeaway into the concept as a new cited synthesis bullet —
 * the same two-layer path as any other ingest (no in-app LLM call).
 */
export async function saveTakeaway(
  ctx: { vault: Vault; db: DB; indexer: Indexer },
  input: SaveTakeawayRequest,
  options: { now?: () => Date; embedder?: LlmProvider | null } = {}
): Promise<IngestResult> {
  const req = SaveTakeawayRequestSchema.parse(input);
  if (!ctx.vault.exists('concept', req.conceptId)) throw new Error(`unknown concept "${req.conceptId}"`);
  const c = ctx.vault.readConcept(req.conceptId);
  const title = `Ask My Vault: ${(req.question || req.takeaway).replace(/\s+/g, ' ').slice(0, 90)}`;
  const transcript = [req.question ? `User: ${req.question}` : '', req.answer ? `Assistant: ${req.answer}` : '', `Takeaway: ${req.takeaway}`]
    .filter(Boolean)
    .join('\n\n');
  return ingest(
    {
      sourceType: 'chat',
      content: transcript,
      title,
      capturedVia: 'app',
      preSynthesized: {
        source: { title, why_saved: 'Takeaway saved from Ask My Vault', key_excerpts: [req.takeaway.slice(0, 280)] },
        concepts: [
          {
            action: 'merge',
            concept_id: c.id,
            title: c.title,
            domain: c.domain,
            secondary_domains: c.secondary_domains,
            kind: c.kind,
            layer: c.layer,
            new_synthesis: [`${req.takeaway.replace(/\s*\[S\d+\]/g, '')} ${NEW_SOURCE_CITATION}`],
            nuances: [],
            links: [],
            drills: []
          }
        ],
        matched_questions: []
      }
    },
    { vault: ctx.vault, db: ctx.db, indexer: ctx.indexer, chat: null, embedder: options.embedder ?? null, ...(options.now ? { now: options.now } : {}) }
  );
}
