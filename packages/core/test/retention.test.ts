import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  dueDrills,
  getConceptDetail,
  getContextBrief,
  getDrill,
  listConcepts,
  listQuestions,
  loadFsrsStateFile,
  openFoundry,
  radarStats,
  reviewDrill,
  updateConcept,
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

describe('FSRS scheduling', () => {
  it('lists due drills most-overdue first', () => {
    const due = dueDrills(ctx.db, { now: FIXED_NOW });
    expect(due.map((d) => d.id).sort()).toEqual(['drill-lsm-bloom', 'drill-mvcc-idle-tx', 'drill-speculative-speedup']);
  });

  it('a "good" review pushes due + stability forward and persists to SQLite, JSON and Git', async () => {
    const before = getDrill(ctx.db, 'drill-lsm-bloom')!;
    const res = await reviewDrill(ctx, 'drill-lsm-bloom', 'good', { now: FIXED_NOW });
    expect(res.after.stability).toBeGreaterThan(before.state.stability);
    expect(new Date(res.after.due).getTime()).toBeGreaterThan(FIXED_NOW.getTime());
    expect(res.after.reps).toBe(before.state.reps + 1);
    expect(res.intervalDays).toBeGreaterThan(1);

    const row = getDrill(ctx.db, 'drill-lsm-bloom')!;
    expect(row.state.due).toBe(res.after.due);
    expect(loadFsrsStateFile(ctx.vault.root).get('drill-lsm-bloom')?.due).toBe(res.after.due);
    expect(res.commit).not.toBeNull();
    expect((await ctx.vault.git.status()).clean).toBe(true);
    expect(dueDrills(ctx.db, { now: FIXED_NOW }).map((d) => d.id)).not.toContain('drill-lsm-bloom');
  });

  it('"again" counts a lapse and schedules sooner than "good"', async () => {
    const again = await reviewDrill(ctx, 'drill-mvcc-idle-tx', 'again', { now: FIXED_NOW, commit: false });
    const good = await reviewDrill(ctx, 'drill-speculative-speedup', 'good', { now: FIXED_NOW, commit: false });
    expect(again.after.lapses).toBe(1);
    expect(again.intervalDays).toBeLessThan(good.intervalDays);
  });

  it('rejects unknown drills', async () => {
    await expect(reviewDrill(ctx, 'nope', 'good')).rejects.toThrow(/unknown drill/);
  });
});

describe('read model', () => {
  it('summarizes concepts with retention status', () => {
    const all = listConcepts(ctx.db, { now: FIXED_NOW });
    expect(all).toHaveLength(10);
    const ref = all.find((c) => c.id === 'pgbouncer-pooling')!;
    expect(ref.status).toBe('reference');
    expect(ref.retention).toBeNull();
    const lsm = all.find((c) => c.id === 'lsm-vs-btree')!;
    expect(lsm.dueNow).toBe(true);
    expect(lsm.sourceCount).toBe(3);
    expect(lsm.retention).toBeGreaterThan(0);
    const kv = all.find((c) => c.id === 'kv-cache-paged')!;
    expect(kv.retention!).toBeGreaterThan(lsm.retention!);
    expect(['fresh', 'cooling']).toContain(kv.status);
  });

  it('bands status on the review schedule: due → decaying, past half-interval → cooling', async () => {
    const all = listConcepts(ctx.db, { now: FIXED_NOW });
    const lsm = all.find((c) => c.id === 'lsm-vs-btree')!;
    // FSRS schedules at ~90% recall, so a due card still has high retrievability…
    expect(lsm.retention!).toBeGreaterThan(80);
    // …but it is due, hence decaying, with no interval left.
    expect(lsm.status).toBe('decaying');
    expect(lsm.freshness).toBe(0);
    const wal = all.find((c) => c.id === 'wal-durability')!;
    expect(wal.freshness!).toBeGreaterThan(50);
    expect(wal.status).toBe('fresh');
    expect(radarStats(ctx.db, FIXED_NOW).decaying).toBe(all.filter((c) => c.dueNow).length);

    // Reviewing a due drill makes the concept fresh again.
    for (const d of dueDrills(ctx.db, { now: FIXED_NOW }).filter((d) => d.concept_id === 'lsm-vs-btree')) {
      await reviewDrill(ctx, d.id, 'good', { now: FIXED_NOW, commit: false });
    }
    const after = listConcepts(ctx.db, { now: FIXED_NOW }).find((c) => c.id === 'lsm-vs-btree')!;
    expect(after.status).toBe('fresh');
    expect(after.freshness).toBe(100);
  });

  it('builds full concept detail with S# labels, drills, links and questions', () => {
    const d = getConceptDetail(ctx.vault, ctx.db, 'lsm-vs-btree', FIXED_NOW)!;
    expect(d.sources.map((s) => s.label)).toEqual(['S1', 'S2', 'S3']);
    expect(d.sources[0]!.rawFile).toMatch(/^raw\/.+\.html$/);
    expect(d.drills[0]!.nextIntervals.easy.days).toBeGreaterThan(d.drills[0]!.nextIntervals.again.days);
    expect(d.links.find((l) => l.id === 'hnsw-vector-index')?.crossDomain).toBe(false);
    expect(d.backlinks.map((b) => b.id)).toContain('postgres-mvcc');
    expect(d.questions.map((q) => q.id)).toContain('q-pgvector-vs-dedicated');
  });

  it('lists questions and radar stats', () => {
    const qs = listQuestions(ctx.db);
    expect(qs).toHaveLength(3);
    expect(qs.find((q) => q.id === 'q-idempotent-jobs')?.evidence).toHaveLength(4);
    const stats = radarStats(ctx.db, FIXED_NOW);
    expect(stats.totalConcepts).toBe(10);
    expect(stats.dueNow).toBe(3);
    expect(stats.crossDomainLinks).toBeGreaterThan(0);
    expect(stats.domains[0]!.domain).toBe('DATABASES');
  });

  it('builds a context brief with takes, gaps and related open questions', async () => {
    const brief = await getContextBrief(ctx.vault, ctx.db, 'pgvector HNSW filtering', { now: FIXED_NOW });
    expect(brief.concepts[0]?.id).toBe('hnsw-vector-index');
    expect(brief.markdown).toContain('Δ Their own take');
    expect(brief.openQuestions.map((q) => q.id)).toContain('q-pgvector-vs-dedicated');
    const empty = await getContextBrief(ctx.vault, ctx.db, 'quantum chromodynamics', { now: FIXED_NOW });
    expect(empty.concepts).toEqual([]);
    expect(empty.markdown).toContain('Nothing in the knowledge base');
  });
});

describe('updateConcept', () => {
  it('replaces Δ My Take, re-indexes and commits', async () => {
    const res = await updateConcept(ctx, { conceptId: 'wal-durability', delta: 'WAL = the log is the database.' }, { now: FIXED_NOW });
    expect(res.changed).toBe(true);
    expect(ctx.vault.readConcept('wal-durability').delta).toBe('WAL = the log is the database.');
    expect((ctx.db.prepare(`SELECT delta FROM concepts WHERE id = 'wal-durability'`).get() as { delta: string }).delta).toBe(
      'WAL = the log is the database.'
    );
    expect((await ctx.vault.git.status()).lastCommit?.message).toContain('take: wal-durability');
  });

  it('appends dated notes and bumps maturity; no-op when nothing changes', async () => {
    const before = ctx.vault.readConcept('llm-evals').delta;
    await updateConcept(ctx, { conceptId: 'llm-evals', delta: 'Also: track judge drift.', deltaMode: 'append', maturity: 'retained' }, { now: FIXED_NOW });
    const after = ctx.vault.readConcept('llm-evals');
    expect(after.delta).toBe(`${before}\n\n_2026-12-13:_ Also: track judge drift.`);
    expect(after.maturity).toBe('retained');
    const again = await updateConcept(ctx, { conceptId: 'llm-evals', maturity: 'retained' });
    expect(again.changed).toBe(false);
    await expect(updateConcept(ctx, { conceptId: 'llm-evals' })).rejects.toThrow(/nothing to update/);
  });
});
