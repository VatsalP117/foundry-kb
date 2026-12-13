import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  blobToVector,
  cosineSimilarity,
  hybridSearch,
  openFoundry,
  reciprocalRankFusion,
  toFtsQuery,
  upsertEmbedding,
  vectorToBlob,
  type FoundryContext
} from '../src/index.js';
import { FIXED_NOW, tempDir } from './helpers.js';

let ctx: FoundryContext;
let cleanup: () => void;

beforeAll(async () => {
  const t = tempDir();
  cleanup = t.cleanup;
  ctx = await openFoundry({ vaultPath: path.join(t.dir, 'vault'), seed: true, now: () => FIXED_NOW });
});

afterAll(async () => {
  await ctx.close();
  cleanup();
});

describe('FTS5 BM25', () => {
  it('builds safe MATCH expressions', () => {
    expect(toFtsQuery('Bloom filters?')).toBe('"bloom" OR "filters"*');
    expect(toFtsQuery('"); DROP TABLE x; --')).toBe('"drop" OR "table" OR "x"');
    expect(toFtsQuery('  ')).toBeNull();
  });

  it('ranks the most relevant concept first', async () => {
    const res = await hybridSearch(ctx.db, 'bloom filter sstable');
    expect(res.mode).toBe('bm25');
    expect(res.hits[0]?.entityType).toBe('concept');
    expect(res.hits[0]?.entityId).toBe('lsm-vs-btree');
    expect(res.hits[0]?.ftsRank).toBe(1);
    expect(res.hits[0]?.snippet.length).toBeGreaterThan(0);
  });

  it('weights titles above body text', async () => {
    // "postgres" appears in many concept bodies but only one concept title.
    const res = await hybridSearch(ctx.db, 'postgres', { types: ['concept'] });
    expect(res.hits.length).toBeGreaterThan(2);
    expect(res.hits[0]?.entityId).toBe('postgres-mvcc');
  });

  it('applies stemming (porter)', async () => {
    const res = await hybridSearch(ctx.db, 'compacting');
    expect(res.hits.map((h) => h.entityId)).toContain('lsm-vs-btree');
  });

  it('filters by kind and domain', async () => {
    const refs = await hybridSearch(ctx.db, 'postgres', { kind: 'reference' });
    expect(refs.hits.length).toBeGreaterThan(0);
    expect(refs.hits.every((h) => h.kind === 'reference')).toBe(true);

    const ai = await hybridSearch(ctx.db, 'memory', { domain: 'AI / LLMs' });
    expect(ai.hits.length).toBeGreaterThan(0);
    for (const h of ai.hits) {
      if (h.entityType === 'concept') {
        const row = ctx.db.prepare('SELECT domain, secondary_domains FROM concepts WHERE id = ?').get(h.entityId) as {
          domain: string;
          secondary_domains: string;
        };
        expect([row.domain, ...JSON.parse(row.secondary_domains)]).toContain('AI / LLMs');
      }
    }
  });

  it('searches sources and questions too', async () => {
    const res = await hybridSearch(ctx.db, 'dedicated vector DB', { limit: 20 });
    expect(res.hits.some((h) => h.entityType === 'question' && h.entityId === 'q-pgvector-vs-dedicated')).toBe(true);
    const src = await hybridSearch(ctx.db, 'idempotency keys retries', { types: ['source'] });
    expect(src.hits[0]?.entityType).toBe('source');
  });

  it('returns nothing (no error) for empty queries', async () => {
    expect((await hybridSearch(ctx.db, '')).hits).toEqual([]);
  });
});

describe('vectors + RRF', () => {
  it('cosine similarity and blob round trip', () => {
    const v = new Float32Array([0.1, -0.5, 2, 3.25]);
    expect(Array.from(blobToVector(vectorToBlob(v)))).toEqual(Array.from(v));
    expect(cosineSimilarity(v, v)).toBeCloseTo(1, 6);
    expect(cosineSimilarity(new Float32Array([1, 0]), new Float32Array([0, 1]))).toBe(0);
    expect(cosineSimilarity(new Float32Array([1, 0]), new Float32Array([-1, 0]))).toBe(-1);
  });

  it('RRF sums 1/(60 + rank)', () => {
    const scores = reciprocalRankFusion([
      ['a', 'b', 'c'],
      ['c', 'a']
    ]);
    expect(scores.get('a')).toBeCloseTo(1 / 61 + 1 / 62, 10);
    expect(scores.get('b')).toBeCloseTo(1 / 62, 10);
    expect(scores.get('c')).toBeCloseTo(1 / 63 + 1 / 61, 10);
    const order = [...scores.entries()].sort((x, y) => y[1] - x[1]).map(([k]) => k);
    expect(order).toEqual(['a', 'c', 'b']);
  });

  it('fuses BM25 and semantic rankings; semantic-only matches surface', async () => {
    // Toy 3-d embedding space: axis 0 = storage, axis 1 = LLM inference, axis 2 = queues.
    const vectors: Record<string, [number, number, number]> = {
      'lsm-vs-btree': [1, 0, 0],
      'wal-durability': [0.9, 0, 0.1],
      'kv-cache-paged': [0, 1, 0],
      'speculative-decoding': [0.05, 0.95, 0],
      'idempotent-queues': [0.1, 0, 0.9],
      'backpressure-shedding': [0, 0, 1]
    };
    for (const [id, v] of Object.entries(vectors)) {
      upsertEmbedding(ctx.db, { entityType: 'concept', entityId: id, model: 'toy', vector: new Float32Array(v) });
    }
    // Query text has no lexical overlap with "speculative-decoding" but is semantically on the LLM axis.
    let embedCalls = 0;
    const res = await hybridSearch(ctx.db, 'gpu vram fragmentation', {
      embeddingModel: 'toy',
      embed: async () => {
        embedCalls++;
        return new Float32Array([0, 1, 0]);
      }
    });
    expect(embedCalls).toBe(1);
    expect(res.mode).toBe('hybrid');
    expect(res.hits[0]?.entityId).toBe('kv-cache-paged'); // top in both lists
    expect(res.hits[0]?.ftsRank).not.toBeNull();
    expect(res.hits[0]?.vectorRank).toBe(1);
    const spec = res.hits.find((h) => h.entityId === 'speculative-decoding');
    expect(spec?.vectorRank).toBe(2);
    expect(spec?.score).toBeCloseTo(1 / 62 + (spec?.ftsRank ? 1 / (60 + spec.ftsRank) : 0), 10);
  });

  it('falls back to pure BM25 when the embedder fails', async () => {
    const res = await hybridSearch(ctx.db, 'bloom filter', {
      embeddingModel: 'toy',
      embed: async () => {
        throw new Error('connection refused');
      }
    });
    expect(res.mode).toBe('bm25');
    expect(res.warning).toContain('connection refused');
    expect(res.hits[0]?.entityId).toBe('lsm-vs-btree');
  });
});
