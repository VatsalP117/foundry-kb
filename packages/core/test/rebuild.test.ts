import { rmSync } from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  embedStale,
  getDrill,
  hybridSearch,
  listActivity,
  listConcepts,
  logActivity,
  MockProvider,
  openFoundry,
  rebuildIndex,
  reviewDrill,
  type FoundryContext
} from '../src/index.js';
import { FIXED_NOW, tempDir } from './helpers.js';

let ctx: FoundryContext;
let cleanup: () => void;

beforeEach(async () => {
  const t = tempDir();
  cleanup = t.cleanup;
  ctx = await openFoundry({ vaultPath: path.join(t.dir, 'vault'), seed: true, now: () => FIXED_NOW });
});
afterEach(async () => {
  await ctx.close();
  cleanup();
});

describe('rebuildIndex', () => {
  it('restores a damaged index from Markdown + fsrs-state.json, keeping activity and embeddings', async () => {
    const reviewed = await reviewDrill(ctx, 'drill-lsm-bloom', 'good', { now: FIXED_NOW });
    logActivity(ctx.db, { agent: 'claude-code', toolName: 'kb_search', summary: 'x' }, FIXED_NOW);
    const embedder = new MockProvider();
    await embedStale({ db: ctx.db, vault: ctx.vault, embedder });
    const before = listConcepts(ctx.db, { now: FIXED_NOW }).length;

    // Damage the derived index in ways a crash or a bad migration could.
    ctx.db.prepare("UPDATE concepts SET title = 'garbage' WHERE id = 'lsm-vs-btree'").run();
    ctx.db.prepare("UPDATE drills SET due = '2000-01-01T00:00:00.000Z' WHERE id = 'drill-lsm-bloom'").run();
    ctx.db.prepare("DELETE FROM search_fts WHERE entity_id = 'wal-durability'").run();
    ctx.db
      .prepare("INSERT INTO embeddings (entity_type, entity_id, model, dims, vector, content_hash, updated_at) VALUES ('concept', 'ghost', 'm', 1, x'00000000', '', '')")
      .run();

    const res = await rebuildIndex(ctx, { embedder });
    expect(res.errors).toEqual([]);
    expect(res.indexed).toBeGreaterThanOrEqual(before);
    expect(res.orphanEmbeddingsRemoved).toBe(1);
    expect(res.embedded).toBe(0); // cache kept: unchanged text is not re-embedded

    const concepts = listConcepts(ctx.db, { now: FIXED_NOW });
    expect(concepts).toHaveLength(before);
    expect(concepts.find((c) => c.id === 'lsm-vs-btree')?.title).toMatch(/LSM/);
    expect(getDrill(ctx.db, 'drill-lsm-bloom')?.state.due).toBe(reviewed.after.due);
    expect(listActivity(ctx.db, { limit: 5 }).some((a) => a.tool_name === 'kb_search')).toBe(true);
    const hits = await hybridSearch(ctx.db, 'write-ahead log', { limit: 5 });
    expect(hits.hits.map((h) => h.entityId)).toContain('wal-durability');
  });

  it('writes fsrs-state.json from SQLite first if the mirror is missing', async () => {
    const reviewed = await reviewDrill(ctx, 'drill-lsm-bloom', 'easy', { now: FIXED_NOW, commit: false });
    rmSync(ctx.vault.paths.fsrsState);
    await rebuildIndex(ctx);
    expect(getDrill(ctx.db, 'drill-lsm-bloom')?.state.due).toBe(reviewed.after.due);
  });
});
