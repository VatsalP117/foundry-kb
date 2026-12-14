import { existsSync } from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { clearSamples, listConcepts, loadFsrsStateFile, openFoundry, sampleStatus, SEED_CONCEPTS, type FoundryContext } from '../src/index.js';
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

describe('clear sample topics', () => {
  it('removes untouched samples, keeps anything with the person’s own sources or notes', async () => {
    const { vault } = ctx;
    expect(sampleStatus(vault)).toEqual({ concepts: SEED_CONCEPTS.length, removable: SEED_CONCEPTS.length });

    // A sample topic the person saved their own article into.
    vault.writeSource({
      id: '2026-12-13-my-own-article',
      title: 'My own article',
      source_type: 'text',
      captured_via: 'app',
      concepts: ['lsm-vs-btree'],
      captured_at: '2026-12-13T09:00:00Z',
      why_saved: 'mine',
      excerpts: [],
      clean_text: 'my text',
      extra_sections: []
    });
    const lsm = vault.readConcept('lsm-vs-btree');
    vault.writeConcept({ ...lsm, sources: [...lsm.sources, '2026-12-13-my-own-article'] });
    // A sample topic the person wrote their own notes on.
    const wal = vault.readConcept('wal-durability');
    vault.writeConcept({ ...wal, delta: 'My own words about WAL.' });
    // One of their own topics that links to a sample.
    vault.writeConcept({ ...vault.readConcept('postgres-mvcc'), id: 'my-topic', title: 'My topic', sources: ['2026-12-13-my-own-article'], links: ['postgres-mvcc', 'lsm-vs-btree'], delta: 'mine' });
    expect(sampleStatus(vault).removable).toBe(SEED_CONCEPTS.length - 2);

    const res = await clearSamples(ctx, { now: FIXED_NOW });

    expect(res.keptConcepts.sort()).toEqual(['lsm-vs-btree', 'wal-durability']);
    expect(res.removedConcepts).toHaveLength(SEED_CONCEPTS.length - 2);
    expect(res.commit).toBeTruthy();
    expect(listConcepts(ctx.db).map((c) => c.id).sort()).toEqual(['lsm-vs-btree', 'my-topic', 'wal-durability']);
    // Links to removed samples are pruned; links to kept ones stay.
    expect(vault.readConcept('my-topic').links).toEqual(['lsm-vs-btree']);
    // Sources cited by kept topics survive; the rest (and their raw snapshots) are gone.
    for (const s of vault.readConcept('lsm-vs-btree').sources) expect(vault.exists('source', s)).toBe(true);
    for (const id of res.removedSources) expect(vault.exists('source', id)).toBe(false);
    expect(res.removedSources.length).toBeGreaterThan(0);
    // Review history only for what's left.
    const fsrs = loadFsrsStateFile(vault.root);
    for (const state of fsrs.values()) expect(['lsm-vs-btree', 'wal-durability']).toContain(state.concept_id);
    expect(res.removedDrills).toBeGreaterThan(0);
    // Questions whose evidence is all gone are removed; the rest point only at live topics.
    for (const q of res.removedQuestions) expect(vault.exists('question', q)).toBe(false);
    expect(sampleStatus(vault)).toEqual({ concepts: 2, removable: 0 });
    expect(existsSync(vault.absolute('sources/2026-12-13-my-own-article.md'))).toBe(true);

    // Idempotent.
    const again = await clearSamples(ctx, { now: FIXED_NOW });
    expect(again.removedConcepts).toEqual([]);
    expect(again.commit).toBeNull();
  });
});
