import path from 'node:path';
import Database from 'better-sqlite3';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { hybridSearch, openFoundry, upsertEmbedding, type FoundryContext } from '../src/index.js';
import { vectorSearch } from '../src/db/search.js';
import { migrate, SCHEMA_VERSION } from '../src/db/sqlite.js';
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

const unit = (dims: number, hot: number): Float32Array => {
  const v = new Float32Array(dims);
  v[hot] = 1;
  return v;
};

describe('vector matrix cache', () => {
  it('sees inserts, updates and deletes made after the first query', () => {
    const [a, b] = (ctx.db.prepare('SELECT id FROM concepts ORDER BY id LIMIT 2').all() as Array<{ id: string }>).map((r) => r.id);
    upsertEmbedding(ctx.db, { entityType: 'concept', entityId: a!, model: 'cache-test', vector: unit(4, 0) });
    expect(vectorSearch(ctx.db, unit(4, 1), 5, 'cache-test').map((h) => h.entityId)).toEqual([a]);

    upsertEmbedding(ctx.db, { entityType: 'concept', entityId: b!, model: 'cache-test', vector: unit(4, 1) });
    expect(vectorSearch(ctx.db, unit(4, 1), 5, 'cache-test')[0]).toMatchObject({ entityId: b, similarity: 1 });

    upsertEmbedding(ctx.db, { entityType: 'concept', entityId: a!, model: 'cache-test', vector: unit(4, 1) });
    expect(vectorSearch(ctx.db, unit(4, 1), 5, 'cache-test').every((h) => h.similarity === 1)).toBe(true);

    ctx.db.prepare("DELETE FROM embeddings WHERE model = 'cache-test' AND entity_id = ?").run(b);
    expect(vectorSearch(ctx.db, unit(4, 1), 5, 'cache-test').map((h) => h.entityId)).toEqual([a]);
  });

  it('returns the true top-k when there are many more vectors than k', () => {
    const ids = (ctx.db.prepare('SELECT id FROM concepts ORDER BY id').all() as Array<{ id: string }>).map((r) => r.id);
    const dims = 8;
    ids.forEach((id, i) => {
      const v = new Float32Array(dims).fill(0.01);
      v[0] = i; // larger i → closer to the query direction
      upsertEmbedding(ctx.db, { entityType: 'concept', entityId: id, model: 'topk-test', vector: v });
    });
    const hits = vectorSearch(ctx.db, unit(dims, 0), 2, 'topk-test');
    expect(hits.map((h) => h.entityId)).toEqual([ids.at(-1), ids.at(-2)]);
  });
});

describe('FTS rowid map', () => {
  it('re-indexing a file replaces (not duplicates) its search row', async () => {
    const before = (ctx.db.prepare('SELECT count(*) AS n FROM search_fts').get() as { n: number }).n;
    ctx.indexer.indexAll({ force: true });
    ctx.indexer.indexAll({ force: true });
    expect((ctx.db.prepare('SELECT count(*) AS n FROM search_fts').get() as { n: number }).n).toBe(before);
    expect((ctx.db.prepare('SELECT count(*) AS n FROM search_docs').get() as { n: number }).n).toBe(before);
    expect((await hybridSearch(ctx.db, 'bloom filter')).hits.length).toBeGreaterThan(0);
  });

  it('migrating a v1 index backfills the map from existing FTS rows', () => {
    const db = new Database(':memory:');
    migrate(db);
    expect(SCHEMA_VERSION).toBe(2);
    // Roll back to the v1 shape, add an FTS row the v1 way, then run the real v2 migration.
    db.exec(`DROP TABLE search_docs; DROP TABLE embeddings_version;
      DROP TRIGGER embeddings_ai; DROP TRIGGER embeddings_au; DROP TRIGGER embeddings_ad;
      DROP INDEX idx_concepts_file; DROP INDEX idx_sources_file; DROP INDEX idx_questions_file; DROP INDEX idx_digests_file;`);
    db.pragma('user_version = 1');
    const { lastInsertRowid } = db
      .prepare(`INSERT INTO search_fts (entity_type, entity_id, title, domain, delta, body) VALUES ('concept', 'x', 't', '', '', '')`)
      .run();
    migrate(db);
    expect(db.pragma('user_version', { simple: true })).toBe(2);
    expect(db.prepare('SELECT rowid, entity_type, entity_id FROM search_docs').all()).toEqual([
      { rowid: Number(lastInsertRowid), entity_type: 'concept', entity_id: 'x' }
    ]);
    db.close();
  });
});
