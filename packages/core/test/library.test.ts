import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { dueDrills, listSources, openFoundry, reviewDrill, reviewPulse, type FoundryContext } from '../src/index.js';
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

describe('library read model', () => {
  it('lists saved sources newest first with the topics they feed', () => {
    const sources = listSources(ctx.db);
    expect(sources.length).toBeGreaterThan(0);
    const dates = sources.map((s) => s.capturedAt);
    expect([...dates].sort().reverse()).toEqual(dates);
    const linked = sources.filter((s) => s.concepts.length > 0);
    expect(linked.length).toBeGreaterThan(0);
    expect(linked[0]!.concepts[0]).toMatchObject({ id: expect.any(String), title: expect.any(String) });
    expect(listSources(ctx.db, { limit: 2 })).toHaveLength(2);
  });

  it('reports the review pulse: due now, reviewed today, next due', async () => {
    const before = reviewPulse(ctx.db, FIXED_NOW);
    expect(before.dueNow).toBeGreaterThan(0);
    expect(before.reviewedToday).toBe(0);
    for (const d of dueDrills(ctx.db, { now: FIXED_NOW })) await reviewDrill(ctx, d.id, 'good', { now: FIXED_NOW, commit: false });
    const after = reviewPulse(ctx.db, FIXED_NOW);
    expect(after.dueNow).toBe(0);
    expect(after.reviewedToday).toBe(before.dueNow);
    expect(after.nextDueAt && after.nextDueAt > FIXED_NOW.toISOString()).toBe(true);
  });
});
