import type { ConceptKind, EntityType } from '../vault/schema.js';
import type { DB } from './sqlite.js';

/**
 * Hybrid search: FTS5 BM25 + in-memory Float32Array cosine similarity, fused
 * with Reciprocal Rank Fusion. Without an embedder it degrades to pure BM25.
 */

export const RRF_K = 60;
export const CANDIDATES_PER_RETRIEVER = 30;
/** BM25 column weights: entity_type, entity_id (unindexed), title, domain, delta, body. */
const BM25_WEIGHTS = '0.0, 0.0, 4.0, 2.0, 3.0, 1.0';

export type SearchableType = Exclude<EntityType, never>;

export interface SearchFilters {
  /** Restrict to these entity types (default: concept, source, question). */
  types?: readonly SearchableType[];
  /** Concepts whose primary/secondary domain matches; questions by domain; sources via linked concepts. */
  domain?: string;
  /** Concept kind; implies concepts only. */
  kind?: ConceptKind;
}

export interface SearchOptions extends SearchFilters {
  limit?: number;
  /** Pre-computed query embedding. */
  queryVector?: Float32Array | null;
  /** Lazily embed the query (only called when embeddings exist). Errors fall back to BM25. */
  embed?: ((text: string) => Promise<Float32Array>) | null;
  /** Only compare against vectors produced by this model. */
  embeddingModel?: string;
  /** Highlight markers for snippets (default: none). */
  highlight?: { open: string; close: string };
}

export interface SearchHit {
  entityType: SearchableType;
  entityId: string;
  title: string;
  domain: string;
  kind: ConceptKind | null;
  filePath: string;
  snippet: string;
  /** Fused RRF score (higher is better). */
  score: number;
  ftsRank: number | null;
  vectorRank: number | null;
  similarity: number | null;
}

export interface SearchResponse {
  hits: SearchHit[];
  mode: 'hybrid' | 'bm25' | 'vector';
  /** Set when the embedder failed and we fell back to BM25. */
  warning?: string;
}

const key = (type: string, id: string): string => `${type}\u0000${id}`;

// ---------------------------------------------------------------------------
// FTS5 / BM25
// ---------------------------------------------------------------------------

/** Turn free text into a safe FTS5 MATCH expression (OR of quoted tokens, last token as prefix). */
export function toFtsQuery(query: string): string | null {
  const tokens = query.toLowerCase().match(/[\p{L}\p{N}_]+/gu) ?? [];
  const unique = [...new Set(tokens)].filter((t) => t.length > 0).slice(0, 24);
  if (unique.length === 0) return null;
  return unique
    .map((t, i) => (i === unique.length - 1 && t.length >= 2 ? `"${t}"*` : `"${t}"`))
    .join(' OR ');
}

export interface FtsHit {
  entityType: SearchableType;
  entityId: string;
  bm25: number;
  snippet: string;
}

export function ftsSearch(
  db: DB,
  query: string,
  limit = CANDIDATES_PER_RETRIEVER,
  highlight: { open: string; close: string } = { open: '', close: '' }
): FtsHit[] {
  const match = toFtsQuery(query);
  if (!match) return [];
  const rows = db
    .prepare(
      `SELECT entity_type AS entityType, entity_id AS entityId,
              bm25(search_fts, ${BM25_WEIGHTS}) AS bm25,
              snippet(search_fts, -1, ?, ?, '…', 18) AS snippet
       FROM search_fts WHERE search_fts MATCH ?
       ORDER BY bm25 LIMIT ?`
    )
    .all(highlight.open, highlight.close, match, limit) as FtsHit[];
  return rows;
}

// ---------------------------------------------------------------------------
// Vectors
// ---------------------------------------------------------------------------

export function vectorToBlob(vector: Float32Array): Buffer {
  return Buffer.from(vector.buffer, vector.byteOffset, vector.byteLength);
}

export function blobToVector(blob: Buffer): Float32Array {
  // Copy: SQLite buffers are not guaranteed to be 4-byte aligned.
  const copy = new Uint8Array(blob.byteLength);
  copy.set(blob);
  return new Float32Array(copy.buffer, 0, Math.floor(blob.byteLength / 4));
}

export function cosineSimilarity(a: Float32Array, b: Float32Array): number {
  if (a.length !== b.length || a.length === 0) return 0;
  let dot = 0;
  let na = 0;
  let nb = 0;
  for (let i = 0; i < a.length; i++) {
    const x = a[i] as number;
    const y = b[i] as number;
    dot += x * y;
    na += x * x;
    nb += y * y;
  }
  return na === 0 || nb === 0 ? 0 : dot / (Math.sqrt(na) * Math.sqrt(nb));
}

export function upsertEmbedding(
  db: DB,
  entry: { entityType: SearchableType; entityId: string; model: string; vector: Float32Array; contentHash?: string },
  now: Date = new Date()
): void {
  db.prepare(
    `INSERT INTO embeddings (entity_type, entity_id, model, dims, vector, content_hash, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(entity_type, entity_id) DO UPDATE SET model = excluded.model, dims = excluded.dims,
       vector = excluded.vector, content_hash = excluded.content_hash, updated_at = excluded.updated_at`
  ).run(
    entry.entityType,
    entry.entityId,
    entry.model,
    entry.vector.length,
    vectorToBlob(entry.vector),
    entry.contentHash ?? '',
    now.toISOString()
  );
}

export function hasEmbeddings(db: DB, model?: string): boolean {
  const row = model
    ? db.prepare('SELECT 1 FROM embeddings WHERE model = ? LIMIT 1').get(model)
    : db.prepare('SELECT 1 FROM embeddings LIMIT 1').get();
  return row !== undefined;
}

export interface VectorHit {
  entityType: SearchableType;
  entityId: string;
  similarity: number;
}

export function vectorSearch(db: DB, queryVector: Float32Array, limit = CANDIDATES_PER_RETRIEVER, model?: string): VectorHit[] {
  const rows = (
    model
      ? db.prepare('SELECT entity_type, entity_id, dims, vector FROM embeddings WHERE model = ? AND dims = ?').all(model, queryVector.length)
      : db.prepare('SELECT entity_type, entity_id, dims, vector FROM embeddings WHERE dims = ?').all(queryVector.length)
  ) as Array<{ entity_type: SearchableType; entity_id: string; dims: number; vector: Buffer }>;
  return rows
    .map((r) => ({ entityType: r.entity_type, entityId: r.entity_id, similarity: cosineSimilarity(queryVector, blobToVector(r.vector)) }))
    .sort((a, b) => b.similarity - a.similarity)
    .slice(0, limit);
}

// ---------------------------------------------------------------------------
// Reciprocal Rank Fusion
// ---------------------------------------------------------------------------

/** score(d) = Σ_i 1 / (k + rank_i(d)), ranks are 1-based. */
export function reciprocalRankFusion(rankings: ReadonlyArray<readonly string[]>, k = RRF_K): Map<string, number> {
  const scores = new Map<string, number>();
  for (const ranking of rankings) {
    ranking.forEach((id, index) => scores.set(id, (scores.get(id) ?? 0) + 1 / (k + index + 1)));
  }
  return scores;
}

// ---------------------------------------------------------------------------
// Metadata + filters
// ---------------------------------------------------------------------------

interface EntityMeta {
  title: string;
  domains: string[];
  kind: ConceptKind | null;
  filePath: string;
  fallbackSnippet: string;
}

function entityMeta(db: DB, type: SearchableType, id: string): EntityMeta | null {
  switch (type) {
    case 'concept': {
      const r = db.prepare('SELECT title, domain, secondary_domains, kind, file_path, delta FROM concepts WHERE id = ?').get(id) as
        | { title: string; domain: string; secondary_domains: string; kind: ConceptKind; file_path: string; delta: string }
        | undefined;
      if (!r) return null;
      return {
        title: r.title,
        domains: [r.domain, ...(JSON.parse(r.secondary_domains) as string[])],
        kind: r.kind,
        filePath: r.file_path,
        fallbackSnippet: r.delta
      };
    }
    case 'source': {
      const r = db.prepare('SELECT title, file_path, excerpt, why_saved FROM sources WHERE id = ?').get(id) as
        | { title: string; file_path: string; excerpt: string; why_saved: string }
        | undefined;
      if (!r) return null;
      const domains = (
        db
          .prepare(
            `SELECT DISTINCT c.domain FROM concept_sources cs JOIN concepts c ON c.id = cs.concept_id WHERE cs.source_id = ?`
          )
          .all(id) as Array<{ domain: string }>
      ).map((d) => d.domain);
      return { title: r.title, domains, kind: null, filePath: r.file_path, fallbackSnippet: r.excerpt || r.why_saved };
    }
    case 'question': {
      const r = db.prepare('SELECT title, domain, file_path, working_answer FROM questions WHERE id = ?').get(id) as
        | { title: string; domain: string; file_path: string; working_answer: string }
        | undefined;
      if (!r) return null;
      return { title: r.title, domains: [r.domain], kind: null, filePath: r.file_path, fallbackSnippet: r.working_answer };
    }
    case 'digest': {
      const r = db.prepare('SELECT title, file_path, body FROM digests WHERE id = ?').get(id) as
        | { title: string; file_path: string; body: string }
        | undefined;
      if (!r) return null;
      return { title: r.title, domains: [], kind: null, filePath: r.file_path, fallbackSnippet: r.body };
    }
  }
}

const norm = (s: string): string => s.trim().toLowerCase();

function passesFilters(type: SearchableType, meta: EntityMeta, filters: SearchFilters): boolean {
  const types = filters.kind ? ['concept'] : (filters.types ?? ['concept', 'source', 'question']);
  if (!types.includes(type)) return false;
  if (filters.kind && meta.kind !== filters.kind) return false;
  if (filters.domain) {
    const wanted = norm(filters.domain);
    if (!meta.domains.some((d) => norm(d) === wanted || norm(d).includes(wanted))) return false;
  }
  return true;
}

// ---------------------------------------------------------------------------
// Hybrid
// ---------------------------------------------------------------------------

export async function hybridSearch(db: DB, query: string, options: SearchOptions = {}): Promise<SearchResponse> {
  const limit = Math.max(1, Math.min(options.limit ?? 8, 100));
  const filtered = Boolean(options.domain || options.kind || options.types);
  const candidateLimit = filtered ? CANDIDATES_PER_RETRIEVER * 4 : CANDIDATES_PER_RETRIEVER;

  const fts = ftsSearch(db, query, candidateLimit, options.highlight);

  let vectorHits: VectorHit[] = [];
  let warning: string | undefined;
  let queryVector = options.queryVector ?? null;
  if (!queryVector && options.embed && query.trim() && hasEmbeddings(db, options.embeddingModel)) {
    try {
      queryVector = await options.embed(query);
    } catch (err) {
      warning = `semantic search unavailable, using BM25 only: ${(err as Error).message}`;
    }
  }
  if (queryVector) vectorHits = vectorSearch(db, queryVector, candidateLimit, options.embeddingModel);

  // Apply filters before ranking so RRF ranks reflect the filtered lists.
  const metaCache = new Map<string, EntityMeta | null>();
  const meta = (type: SearchableType, id: string): EntityMeta | null => {
    const k = key(type, id);
    if (!metaCache.has(k)) metaCache.set(k, entityMeta(db, type, id));
    return metaCache.get(k) ?? null;
  };
  const keep = (type: SearchableType, id: string): boolean => {
    const m = meta(type, id);
    return m !== null && passesFilters(type, m, options);
  };

  const ftsList = fts.filter((h) => keep(h.entityType, h.entityId)).slice(0, CANDIDATES_PER_RETRIEVER);
  const vecList = vectorHits.filter((h) => keep(h.entityType, h.entityId)).slice(0, CANDIDATES_PER_RETRIEVER);

  const ftsKeys = ftsList.map((h) => key(h.entityType, h.entityId));
  const vecKeys = vecList.map((h) => key(h.entityType, h.entityId));
  const fused = reciprocalRankFusion([ftsKeys, vecKeys].filter((l) => l.length > 0));

  const snippets = new Map(ftsList.map((h) => [key(h.entityType, h.entityId), h.snippet]));
  const sims = new Map(vecList.map((h) => [key(h.entityType, h.entityId), h.similarity]));

  const hits: SearchHit[] = [...fused.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, limit)
    .map(([k, score]) => {
      const [entityType, entityId] = k.split('\u0000') as [SearchableType, string];
      const m = meta(entityType, entityId) as EntityMeta;
      const ftsIdx = ftsKeys.indexOf(k);
      const vecIdx = vecKeys.indexOf(k);
      const snippet = snippets.get(k)?.trim() || truncate(m.fallbackSnippet, 220);
      return {
        entityType,
        entityId,
        title: m.title,
        domain: m.domains[0] ?? '',
        kind: m.kind,
        filePath: m.filePath,
        snippet,
        score,
        ftsRank: ftsIdx >= 0 ? ftsIdx + 1 : null,
        vectorRank: vecIdx >= 0 ? vecIdx + 1 : null,
        similarity: sims.get(k) ?? null
      };
    });

  const mode = ftsKeys.length > 0 && vecKeys.length > 0 ? 'hybrid' : vecKeys.length > 0 ? 'vector' : 'bm25';
  return warning ? { hits, mode, warning } : { hits, mode };
}

function truncate(text: string, max: number): string {
  const flat = text.replace(/\s+/g, ' ').trim();
  return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat;
}
