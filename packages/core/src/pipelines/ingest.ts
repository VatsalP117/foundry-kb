import { readFileSync } from 'node:fs';
import path from 'node:path';
import { z } from 'zod';
import { hybridSearch } from '../db/search.js';
import type { Indexer } from '../db/indexer.js';
import type { DB } from '../db/sqlite.js';
import { generateStructured, StructuredOutputError } from '../llm/structured.js';
import {
  buildIngestUserPrompt,
  INGEST_SYSTEM_PROMPT,
  IngestPlanSchema,
  type ConceptPlan,
  type IngestPlan
} from '../llm/prompts.js';
import { LlmError, type LlmProvider } from '../llm/types.js';
import { extractArticle, fetchPage, titleFromText } from '../vault/html.js';
import { parseConcept, parseQuestion, parseSource, serializeConcept, serializeQuestion, serializeSource } from '../vault/markdown.js';
import {
  CaptureChannelSchema,
  ConceptSchema,
  isDrillableKind,
  slugify,
  SourceTypeSchema,
  type CaptureChannel,
  type Concept,
  type Question,
  type Source
} from '../vault/schema.js';
import type { Vault } from '../vault/vault.js';
import { embedEntities } from './embed.js';

/**
 * End-to-end ingest: extract → snapshot raw → find candidate concepts →
 * LLM decides merge vs. create (or use a host-AI `preSynthesized` plan) →
 * nuances + drills + open-question links → write Markdown → re-index →
 * embed → Git commit.
 */

export const IngestRequestSchema = z
  .object({
    sourceType: SourceTypeSchema,
    /** HTML (html/url), raw text (text/chat), or a URL when sourceType is `url`. */
    content: z.string().optional(),
    /** Local file to ingest (.html/.htm → HTML, anything else → text). */
    filePath: z.string().optional(),
    url: z.url().optional(),
    title: z.string().trim().min(1).optional(),
    /** "What surprised you?" — becomes / extends the concept's Δ My Take. */
    userTake: z.string().trim().optional(),
    /** Domain hints (preferred labels for classification). */
    domains: z.array(z.string().trim().min(1)).optional(),
    capturedVia: CaptureChannelSchema.default('app'),
    /** Host-AI supplied synthesis (MCP fast path) — skips the in-app LLM call. */
    preSynthesized: IngestPlanSchema.optional(),
    /** Compute everything but write nothing (UI "preview & confirm"). */
    dryRun: z.boolean().default(false),
    commit: z.boolean().default(true)
  })
  .refine((r) => Boolean(r.content?.trim() || r.filePath || r.url), {
    message: 'one of content, filePath or url is required'
  });
export type IngestRequest = z.input<typeof IngestRequestSchema>;

export const INGEST_STEPS = ['extract', 'snapshot', 'candidates', 'plan', 'apply', 'write', 'index', 'embed', 'commit'] as const;
export type IngestStep = (typeof INGEST_STEPS)[number];

export interface IngestTraceEvent {
  step: IngestStep;
  status: 'start' | 'done' | 'skip' | 'error';
  message: string;
  at: string;
}

export interface IngestDeps {
  vault: Vault;
  db: DB;
  indexer: Indexer;
  /** Chat/synthesis provider; null → capture-only mode (source saved, no synthesis). */
  chat?: LlmProvider | null;
  /** Embedding provider; null → BM25-only candidates, no vectors written. */
  embedder?: LlmProvider | null;
  now?: () => Date;
  fetch?: typeof fetch;
  onTrace?: (event: IngestTraceEvent) => void;
  signal?: AbortSignal;
}

export interface IngestResult {
  status: 'ingested' | 'captured' | 'preview';
  sourceId: string;
  sourcePath: string;
  rawPath: string | null;
  title: string;
  plan: IngestPlan | null;
  created: string[];
  merged: string[];
  questionsLinked: string[];
  drillsAdded: string[];
  /** Vault-relative files written (or that would be written in a dry run). */
  files: string[];
  /** Dry-run only: file path → full Markdown that would be written. */
  previews?: Record<string, string>;
  commit: string | null;
  warnings: string[];
}

interface Extracted {
  title: string;
  text: string;
  rawHtml: string | null;
  originUrl: string | undefined;
  excerpt: string;
}

const CITATION_PLACEHOLDER = /\[(?:NEW(?:[ _-]?SOURCE)?|S[ _-]?NEW)\]/gi;

export async function ingest(requestInput: IngestRequest, deps: IngestDeps): Promise<IngestResult> {
  const request = IngestRequestSchema.parse(requestInput);
  const now = deps.now?.() ?? new Date();
  const nowIso = now.toISOString();
  const { vault, db } = deps;
  const config = vault.config();
  const warnings: string[] = [];
  const trace = (step: IngestStep, status: IngestTraceEvent['status'], message: string): void =>
    deps.onTrace?.({ step, status, message, at: new Date().toISOString() });

  // 1. Extract ------------------------------------------------------------
  trace('extract', 'start', 'Extracting readable content');
  const extracted = await extract(request, deps);
  const title = request.title ?? extracted.title;
  trace('extract', 'done', `"${title}" — ${extracted.text.length.toLocaleString('en-US')} chars`);

  const date = nowIso.slice(0, 10);
  const sourceId = vault.uniqueId('source', `${date}-${slugify(title, 48)}`);
  const sourcePath = vault.relativePathFor('source', sourceId);
  const rawPath = extracted.rawHtml !== null ? `raw/${sourceId}.html` : null;
  trace('snapshot', rawPath ? 'done' : 'skip', rawPath ? `Raw snapshot → ${rawPath}` : 'No raw HTML to archive');

  // 2. Candidates ---------------------------------------------------------
  trace('candidates', 'start', 'Finding similar concepts');
  const embedder = deps.embedder?.supportsEmbeddings ? deps.embedder : null;
  const search = await hybridSearch(db, `${title}\n${extracted.text.slice(0, 1500)}`, {
    types: ['concept'],
    limit: config.ingest.candidateConcepts,
    ...(embedder
      ? {
          embeddingModel: embedder.embeddingModel,
          embed: async (q: string) => {
            const [v] = await embedder.embed([q]);
            if (!v) throw new Error('empty embedding');
            return v;
          }
        }
      : {})
  });
  if (search.warning) warnings.push(search.warning);
  const candidates = search.hits.flatMap((h) => (vault.exists('concept', h.entityId) ? [vault.readConcept(h.entityId)] : []));
  const activeQuestions = vault
    .listFiles('question')
    .map((rel) => parseQuestion(vault.readText(rel), rel))
    .filter((q) => q.status === 'active');
  trace('candidates', 'done', candidates.length ? `Top matches: ${candidates.map((c) => c.id).join(', ')}` : 'No similar concepts');

  // 3. Plan ---------------------------------------------------------------
  let plan: IngestPlan | null = request.preSynthesized ?? null;
  if (plan) {
    trace('plan', 'done', 'Using host-provided synthesis (no in-app LLM call)');
  } else if (deps.chat) {
    trace('plan', 'start', `Synthesizing with ${deps.chat.chatModel}`);
    try {
      const result = await generateStructured({
        provider: deps.chat,
        schema: IngestPlanSchema,
        name: 'IngestPlan',
        system: INGEST_SYSTEM_PROMPT,
        user: buildIngestUserPrompt({
          sourceTitle: title,
          sourceType: request.sourceType,
          originUrl: extracted.originUrl,
          text: extracted.text,
          userTake: request.userTake,
          domains: [...new Set([...(request.domains ?? []), ...config.domains])],
          candidates,
          questions: activeQuestions
        }),
        options: { temperature: 0.2, ...(deps.signal ? { signal: deps.signal } : {}) }
      });
      plan = result.data;
      trace('plan', 'done', `Plan ready after ${result.attempts} attempt(s)`);
    } catch (err) {
      if (request.dryRun || !(err instanceof StructuredOutputError || err instanceof LlmError)) throw err;
      warnings.push(`synthesis failed, saved source only: ${(err as Error).message}`);
      trace('plan', 'error', (err as Error).message);
    }
  } else {
    warnings.push('no chat provider configured — saved the source without synthesis');
    trace('plan', 'skip', 'No LLM configured: capture-only');
  }

  // 4. Apply ---------------------------------------------------------------
  trace('apply', 'start', 'Merging into the Living Wiki');
  const conceptsOut = new Map<string, Concept>();
  const created: string[] = [];
  const merged: string[] = [];
  const drillsAdded: string[] = [];
  const takenDrillIds = new Set(
    (db.prepare('SELECT id FROM drills').all() as Array<{ id: string }>).map((r) => r.id)
  );

  if (plan) {
    // Resolve ids first so links between concepts created in the same plan work.
    const resolved = plan.concepts.map((cp) => {
      const exists = vault.exists('concept', cp.concept_id);
      if (cp.action === 'merge' && exists) return { cp, id: cp.concept_id, mode: 'merge' as const };
      if (cp.action === 'create' && exists) {
        warnings.push(`concept "${cp.concept_id}" already exists — merged instead of overwriting`);
        return { cp, id: cp.concept_id, mode: 'merge' as const };
      }
      if (cp.action === 'merge') warnings.push(`merge target "${cp.concept_id}" not found — created a new concept`);
      return { cp, id: uniqueConceptId(vault, cp.concept_id, conceptsOut), mode: 'create' as const };
    });
    const knownIds = new Set([...vault.listFiles('concept').map((f) => path.basename(f, '.md')), ...resolved.map((r) => r.id)]);

    for (const { cp, id, mode } of resolved) {
      const base = conceptsOut.get(id) ?? (mode === 'merge' ? vault.readConcept(id) : null);
      const next = applyConceptPlan(base, cp, {
        id,
        sourceId,
        nowIso,
        userTake: request.userTake,
        knownIds,
        maxDrills: config.ingest.maxDrillsPerConcept,
        takenDrillIds
      });
      drillsAdded.push(...next.addedDrills);
      conceptsOut.set(id, next.concept);
      (mode === 'merge' ? merged : created).push(id);
    }
  }

  // Open questions: link evidence both ways.
  const questionsOut = new Map<string, Question>();
  const touchedConceptIds = [...conceptsOut.keys()];
  if (plan && touchedConceptIds.length) {
    for (const mq of plan.matched_questions) {
      if (!vault.exists('question', mq.question_id)) {
        warnings.push(`matched question "${mq.question_id}" not found — ignored`);
        continue;
      }
      const q = questionsOut.get(mq.question_id) ?? vault.readQuestion(mq.question_id);
      questionsOut.set(q.id, {
        ...q,
        evidence_concepts: union(q.evidence_concepts, touchedConceptIds),
        updated_at: nowIso
      });
      for (const cid of touchedConceptIds) {
        const c = conceptsOut.get(cid);
        if (c) conceptsOut.set(cid, { ...c, questions: union(c.questions, [q.id]) });
      }
    }
  }

  const source: Source = {
    id: sourceId,
    title,
    source_type: request.sourceType,
    ...(extracted.originUrl ? { origin_url: extracted.originUrl } : {}),
    ...(rawPath ? { raw_file: rawPath } : {}),
    captured_via: request.capturedVia as CaptureChannel,
    concepts: touchedConceptIds,
    captured_at: nowIso,
    why_saved: request.userTake ?? plan?.source.why_saved ?? '',
    excerpts: plan?.source.key_excerpts.length ? plan.source.key_excerpts : extracted.excerpt ? [extracted.excerpt] : [],
    clean_text: extracted.text,
    extra_sections: []
  };
  trace(
    'apply',
    'done',
    `${created.length} created, ${merged.length} merged, ${questionsOut.size} question(s) linked, ${drillsAdded.length} drill(s)`
  );

  // 5. Serialize + validate (round-trip guard) ------------------------------
  const outputs = new Map<string, string>();
  outputs.set(sourcePath, roundTrip(serializeSource(source), parseSource, sourcePath));
  for (const c of conceptsOut.values()) {
    const rel = vault.relativePathFor('concept', c.id);
    outputs.set(rel, roundTrip(serializeConcept(c), parseConcept, rel));
  }
  for (const q of questionsOut.values()) {
    const rel = vault.relativePathFor('question', q.id);
    outputs.set(rel, roundTrip(serializeQuestion(q), parseQuestion, rel));
  }
  const files = [...(rawPath ? [rawPath] : []), ...outputs.keys()];
  const status: IngestResult['status'] = request.dryRun ? 'preview' : plan && conceptsOut.size ? 'ingested' : 'captured';
  const baseResult = {
    status,
    sourceId,
    sourcePath,
    rawPath,
    title,
    plan,
    created,
    merged,
    questionsLinked: [...questionsOut.keys()],
    drillsAdded,
    files,
    warnings
  };

  if (request.dryRun) {
    trace('write', 'skip', 'Dry run — nothing written');
    return { ...baseResult, previews: Object.fromEntries(outputs), commit: null };
  }

  // 6. Write ---------------------------------------------------------------
  trace('write', 'start', `Writing ${files.length} file(s)`);
  if (rawPath && extracted.rawHtml !== null) vault.writeRawArtifact(path.basename(rawPath), extracted.rawHtml);
  for (const [rel, content] of outputs) vault.writeRaw(rel, content);
  trace('write', 'done', files.join(', '));

  // 7. Index ---------------------------------------------------------------
  trace('index', 'start', 'Re-indexing');
  for (const rel of outputs.keys()) {
    const r = deps.indexer.indexFile(rel);
    if (r.status === 'error') warnings.push(`index error: ${r.error ?? rel}`);
  }
  trace('index', 'done', 'Index updated');

  // 8. Embed ---------------------------------------------------------------
  if (embedder) {
    trace('embed', 'start', `Embedding with ${embedder.embeddingModel}`);
    try {
      const n = await embedEntities(
        { db, vault, embedder, now },
        [
          { type: 'source', id: sourceId },
          ...touchedConceptIds.map((id) => ({ type: 'concept' as const, id })),
          ...[...questionsOut.keys()].map((id) => ({ type: 'question' as const, id }))
        ]
      );
      trace('embed', 'done', `${n} vector(s) stored`);
    } catch (err) {
      warnings.push(`embedding failed (BM25 search still works): ${(err as Error).message}`);
      trace('embed', 'error', (err as Error).message);
    }
  } else {
    trace('embed', 'skip', 'No embedding model configured');
  }

  // 9. Commit --------------------------------------------------------------
  let commit: string | null = null;
  if (request.commit && config.git.autoCommit) {
    trace('commit', 'start', 'Committing to Git');
    try {
      const lines = [
        created.length ? `created: ${created.join(', ')}` : '',
        merged.length ? `merged: ${merged.join(', ')}` : '',
        questionsOut.size ? `questions: ${[...questionsOut.keys()].join(', ')}` : '',
        `via: ${request.capturedVia}`
      ].filter(Boolean);
      const res = await vault.git.commit(`ingest: ${title}\n\n${lines.join('\n')}`, files);
      commit = res.hash;
      trace('commit', 'done', commit ? `Committed ${commit.slice(0, 7)}` : 'Nothing to commit');
    } catch (err) {
      warnings.push(`git commit failed: ${(err as Error).message}`);
      trace('commit', 'error', (err as Error).message);
    }
  } else {
    trace('commit', 'skip', 'Auto-commit disabled');
  }

  return { ...baseResult, commit };
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

async function extract(request: z.output<typeof IngestRequestSchema>, deps: IngestDeps): Promise<Extracted> {
  let html: string | null = null;
  let text: string | null = null;
  let originUrl = request.url;

  if (request.filePath) {
    const content = readFileSync(request.filePath, 'utf8');
    if (/\.x?html?$/i.test(request.filePath)) html = content;
    else text = content;
  } else if (request.sourceType === 'url' && !request.content?.trim().startsWith('<')) {
    const target = request.url ?? request.content?.trim();
    if (!target) throw new Error('url ingest needs a URL');
    originUrl = target;
    const page = await fetchPage(target, deps.fetch ? { fetch: deps.fetch } : {});
    originUrl = page.finalUrl;
    if (/html|xml/i.test(page.contentType) || page.html.trimStart().startsWith('<')) html = page.html;
    else text = page.html;
  } else if (request.sourceType === 'html' || request.sourceType === 'url') {
    html = request.content ?? '';
  } else {
    text = request.content ?? '';
  }

  if (html !== null) {
    const article = extractArticle(html, originUrl);
    if (!article.markdown.trim()) throw new Error('could not extract any readable text from the HTML');
    return {
      title: article.title,
      text: article.markdown,
      rawHtml: html,
      originUrl: originUrl ?? undefined,
      excerpt: article.excerpt
    };
  }
  const body = (text ?? '').trim();
  if (!body) throw new Error('nothing to ingest: content is empty');
  return { title: titleFromText(body), text: body, rawHtml: null, originUrl: originUrl ?? undefined, excerpt: '' };
}

interface ApplyContext {
  id: string;
  sourceId: string;
  nowIso: string;
  userTake: string | undefined;
  knownIds: Set<string>;
  maxDrills: number;
  takenDrillIds: Set<string>;
}

const normalizeBullet = (s: string): string =>
  s
    .replace(/\[S\d+\]|\[NEW[^\]]*\]/gi, '')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim()
    .toLowerCase();

/** Merge (or create) one concept from a plan entry. Never overwrites the learner's Δ My Take. */
export function applyConceptPlan(
  base: Concept | null,
  plan: ConceptPlan,
  ctx: ApplyContext
): { concept: Concept; addedDrills: string[] } {
  const concept: Concept = base
    ? structuredClone(base)
    : ConceptSchema.parse({
        id: ctx.id,
        title: plan.title,
        domain: plan.domain,
        secondary_domains: plan.secondary_domains.filter((d) => d !== plan.domain),
        kind: plan.kind,
        maturity: 'captured',
        layer: plan.layer,
        created_at: ctx.nowIso,
        updated_at: ctx.nowIso,
        delta: ctx.userTake ?? ''
      });

  // Source list + citation index for the new source.
  if (!concept.sources.includes(ctx.sourceId)) concept.sources.push(ctx.sourceId);
  const cite = `[S${concept.sources.indexOf(ctx.sourceId) + 1}]`;
  const withCitation = (s: string): string => s.replace(CITATION_PLACEHOLDER, cite).trim();

  const seen = new Set(concept.synthesis.map(normalizeBullet));
  for (const bullet of plan.new_synthesis.map(withCitation)) {
    const key = normalizeBullet(bullet);
    if (key && !seen.has(key)) {
      concept.synthesis.push(bullet);
      seen.add(key);
    }
  }
  const seenNuance = new Set(concept.nuances.map(normalizeBullet));
  for (const n of plan.nuances.map(withCitation)) {
    const key = normalizeBullet(n);
    if (key && !seenNuance.has(key)) {
      concept.nuances.push(n);
      seenNuance.add(key);
    }
  }

  concept.links = union(
    concept.links,
    plan.links.filter((l) => l !== concept.id && ctx.knownIds.has(l))
  );

  // Δ My Take is the learner's — only ever filled or appended, never rewritten.
  if (base && ctx.userTake && !concept.delta.includes(ctx.userTake)) {
    concept.delta = concept.delta ? `${concept.delta}\n\n_${ctx.nowIso.slice(0, 10)}:_ ${ctx.userTake}` : ctx.userTake;
  }

  const addedDrills: string[] = [];
  if (isDrillableKind(concept.kind)) {
    const room = Math.max(0, ctx.maxDrills - concept.drills.length);
    const existingPrompts = new Set(concept.drills.map((d) => normalizeBullet(d.prompt)));
    for (const d of plan.drills.slice(0, room)) {
      if (existingPrompts.has(normalizeBullet(d.prompt))) continue;
      const drillId = nextDrillId(concept.id, ctx.takenDrillIds, concept.drills.map((x) => x.id));
      ctx.takenDrillIds.add(drillId);
      concept.drills.push({ id: drillId, prompt: d.prompt, rubric: d.rubric });
      addedDrills.push(drillId);
    }
  }

  if (base && concept.maturity === 'captured' && concept.sources.length >= 2) concept.maturity = 'synthesized';
  concept.updated_at = ctx.nowIso;
  return { concept: ConceptSchema.parse(concept), addedDrills };
}

function nextDrillId(conceptId: string, taken: Set<string>, local: string[]): string {
  const stem = `drill-${conceptId.slice(0, 80)}`.replace(/-+$/, '');
  for (let i = 1; ; i++) {
    const id = `${stem}-${i}`;
    if (!taken.has(id) && !local.includes(id)) return id;
  }
}

function uniqueConceptId(vault: Vault, proposed: string, pending: Map<string, Concept>): string {
  const base = slugify(proposed, 80);
  if (!vault.exists('concept', base) && !pending.has(base)) return base;
  for (let i = 2; ; i++) {
    const id = `${base}-${i}`;
    if (!vault.exists('concept', id) && !pending.has(id)) return id;
  }
}

function union<T>(a: readonly T[], b: readonly T[]): T[] {
  return [...new Set([...a, ...b])];
}

function roundTrip<T>(content: string, parse: (c: string, p?: string) => T, rel: string): string {
  parse(content, rel); // throws VaultParseError if the serialized doc would not re-parse
  return content;
}

