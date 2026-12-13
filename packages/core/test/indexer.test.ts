import { existsSync, readFileSync, rmSync, unlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  Indexer,
  openDatabase,
  openFoundry,
  readDrillStates,
  exportFsrsState,
  loadFsrsStateFile,
  seedVault,
  Vault,
  SEED_CONCEPTS,
  type DB
} from '../src/index.js';
import { FIXED_NOW, tempDir } from './helpers.js';

let dir: string;
let cleanup: () => void;
let vault: Vault;
let db: DB;
let indexer: Indexer;

beforeEach(async () => {
  ({ dir, cleanup } = tempDir());
  vault = new Vault(path.join(dir, 'vault'));
  await vault.init();
  await seedVault(vault, { now: FIXED_NOW });
  db = openDatabase(vault.paths.indexDb);
  indexer = new Indexer(db, vault, () => FIXED_NOW);
});

afterEach(() => {
  db.close();
  cleanup();
});

const count = (sql: string, ...params: unknown[]): number =>
  (db.prepare(sql).get(...params) as { n: number }).n;

describe('vault init + seed', () => {
  it('creates the on-disk layout, config, gitignore and commits to Git', async () => {
    for (const d of ['concepts', 'sources', 'raw', 'questions', 'digests', '.foundry']) {
      expect(existsSync(path.join(vault.root, d))).toBe(true);
    }
    expect(readFileSync(path.join(vault.root, '.gitignore'), 'utf8')).toContain('.foundry/index.sqlite');
    expect(existsSync(vault.paths.config)).toBe(true);
    const status = await vault.git.status();
    expect(status.isRepo).toBe(true);
    expect(status.clean).toBe(true);
    expect(status.lastCommit?.message).toContain('seed');
    expect(vault.listFiles('concept')).toHaveLength(SEED_CONCEPTS.length);
  });

  it('does not re-seed a populated vault', async () => {
    const again = await seedVault(vault, { now: FIXED_NOW });
    expect(again.seeded).toBe(false);
  });
});

describe('indexer', () => {
  it('indexes every entity type with relations', () => {
    const result = indexer.indexAll();
    expect(result.errors).toEqual([]);
    expect(result.indexed).toBe(vault.listFiles().length);
    expect(count('SELECT COUNT(*) n FROM concepts')).toBe(10);
    expect(count('SELECT COUNT(*) n FROM questions')).toBe(3);
    expect(count('SELECT COUNT(*) n FROM sources')).toBe(vault.listFiles('source').length);
    expect(count(`SELECT COUNT(*) n FROM concept_sources WHERE concept_id = 'lsm-vs-btree' AND origin = 'concept'`)).toBe(3);
    // Reference concepts never get FSRS drills.
    expect(count(`SELECT COUNT(*) n FROM drills d JOIN concepts c ON c.id = d.concept_id WHERE c.kind = 'reference'`)).toBe(0);
    expect(count('SELECT COUNT(*) n FROM drills')).toBe(8);
  });

  it('flags cross-domain links', () => {
    indexer.indexAll();
    const row = db
      .prepare(`SELECT is_cross_domain FROM concept_links WHERE from_concept_id = 'lsm-vs-btree' AND to_concept_id = 'hnsw-vector-index'`)
      .get() as { is_cross_domain: number };
    expect(row.is_cross_domain).toBe(0); // both DATABASES
    const cross = db
      .prepare(`SELECT is_cross_domain FROM concept_links WHERE from_concept_id = 'kv-cache-paged' AND to_concept_id = 'hnsw-vector-index'`)
      .get() as { is_cross_domain: number };
    expect(cross.is_cross_domain).toBe(1); // AI / LLMs → DATABASES
  });

  it('is incremental: unchanged files are skipped by content hash', () => {
    indexer.indexAll();
    const second = indexer.indexAll();
    expect(second.indexed).toBe(0);
    expect(second.unchanged).toBe(vault.listFiles().length);
  });

  it('re-indexes a modified file and removes deleted files', () => {
    indexer.indexAll();
    const rel = 'concepts/wal-durability.md';
    const text = vault.readText(rel).replace('universal primitive', 'universal durability primitive');
    writeFileSync(vault.absolute(rel), text);
    expect(indexer.indexFile(rel).status).toBe('indexed');
    const delta = (db.prepare(`SELECT delta FROM concepts WHERE id = 'wal-durability'`).get() as { delta: string }).delta;
    expect(delta).toContain('universal durability primitive');

    unlinkSync(vault.absolute(rel));
    const result = indexer.indexAll();
    expect(result.removed).toBe(1);
    expect(count(`SELECT COUNT(*) n FROM concepts WHERE id = 'wal-durability'`)).toBe(0);
    expect(count(`SELECT COUNT(*) n FROM search_fts WHERE entity_id = 'wal-durability'`)).toBe(0);
    expect(count(`SELECT COUNT(*) n FROM drills WHERE concept_id = 'wal-durability'`)).toBe(0);
  });

  it('records parse errors without aborting and clears them once fixed', () => {
    indexer.indexAll();
    const rel = 'concepts/broken.md';
    writeFileSync(vault.absolute(rel), '---\nid: broken\ntitle: Broken\n---\n\n## My Take (Delta)\nx\n');
    const result = indexer.indexAll();
    expect(result.errors.map((e) => e.path)).toEqual([rel]);
    expect(count('SELECT COUNT(*) n FROM index_errors')).toBe(1);
    rmSync(vault.absolute(rel));
    indexer.indexAll();
    expect(count('SELECT COUNT(*) n FROM index_errors')).toBe(0);
  });

  it('preserves FSRS state across a full SQLite rebuild via fsrs-state.json', () => {
    indexer.indexAll();
    const before = readDrillStates(db).get('drill-lsm-bloom');
    expect(before?.state).toBe(2);
    expect(new Date(before!.due).getTime()).toBeLessThan(FIXED_NOW.getTime()); // due today

    // Simulate a review, export, then blow away the index.
    db.prepare(`UPDATE drills SET stability = 11.4, reps = 4, due = '2026-12-24T12:00:00.000Z' WHERE id = 'drill-lsm-bloom'`).run();
    exportFsrsState(db, vault.root, FIXED_NOW);
    expect(loadFsrsStateFile(vault.root).get('drill-lsm-bloom')?.stability).toBe(11.4);
    db.close();
    rmSync(vault.paths.indexDb);
    for (const suffix of ['-wal', '-shm']) rmSync(vault.paths.indexDb + suffix, { force: true });

    db = openDatabase(vault.paths.indexDb);
    indexer = new Indexer(db, vault, () => FIXED_NOW);
    indexer.indexAll();
    const after = readDrillStates(db).get('drill-lsm-bloom');
    expect(after?.stability).toBe(11.4);
    expect(after?.reps).toBe(4);
    expect(after?.due).toBe('2026-12-24T12:00:00.000Z');
  });

  it('keeps FSRS state when a drill prompt is edited in Markdown', () => {
    indexer.indexAll();
    db.prepare(`UPDATE drills SET stability = 42 WHERE id = 'drill-lsm-bloom'`).run();
    const rel = 'concepts/lsm-vs-btree.md';
    writeFileSync(vault.absolute(rel), vault.readText(rel).replace('When does an LSM-tree', 'When exactly does an LSM-tree'));
    indexer.indexFile(rel);
    const row = db.prepare(`SELECT prompt, stability FROM drills WHERE id = 'drill-lsm-bloom'`).get() as { prompt: string; stability: number };
    expect(row.prompt).toMatch(/^When exactly/);
    expect(row.stability).toBe(42);
  });
});

describe('openFoundry', () => {
  it('bootstraps a fresh seeded vault in one call', async () => {
    const ctx = await openFoundry({ vaultPath: path.join(dir, 'fresh'), seed: true, now: () => FIXED_NOW });
    expect(ctx.initialIndex.errors).toEqual([]);
    expect((ctx.db.prepare('SELECT COUNT(*) n FROM concepts').get() as { n: number }).n).toBe(10);
    await ctx.close();
  });
});
