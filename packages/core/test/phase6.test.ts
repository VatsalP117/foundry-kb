import { readFileSync } from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  askVault,
  buildAskContext,
  generateDigest,
  getConceptDetail,
  getDigest,
  isoWeek,
  listDigests,
  MockProvider,
  openFoundry,
  saveTakeaway,
  weekActivity,
  type FoundryContext
} from '../src/index.js';
import { FIXED_NOW, tempDir } from './helpers.js';

let ctx: FoundryContext;
let cleanup: () => void;
let vaultPath: string;

beforeEach(async () => {
  const t = tempDir();
  cleanup = t.cleanup;
  vaultPath = path.join(t.dir, 'vault');
  ctx = await openFoundry({ vaultPath, seed: true, now: () => FIXED_NOW });
});
afterEach(async () => {
  await ctx.close();
  cleanup();
});

describe('Ask My Vault', () => {
  it('retrieves concepts and renumbers [S#] into one global citation list', async () => {
    const built = await buildAskContext(ctx, 'bloom filters LSM read latency');
    expect(built.concepts[0]?.id).toBe('lsm-vs-btree');
    expect(built.concepts.length).toBeLessThanOrEqual(6);
    const labels = built.citations.map((c) => c.label);
    expect(labels).toEqual(labels.map((_, i) => `S${i + 1}`));
    expect(new Set(built.citations.map((c) => c.sourceId)).size).toBe(built.citations.length);
    // Every [S#] in the context exists in the global table.
    for (const m of built.context.matchAll(/\[(S\d+)\]/g)) expect(labels).toContain(m[1]);
    expect(built.context).toMatch(/Δ My Take/);
  });

  it('streams a grounded answer and strips invented citations', async () => {
    const tokens: string[] = [];
    const res = await askVault(ctx, { question: 'How do Bloom filters help LSM trees?' }, { chat: new MockProvider(), onToken: (t) => tokens.push(t) });
    expect(tokens.length).toBeGreaterThan(3);
    expect(res.answer).toMatch(/\[\[lsm-vs-btree\]\]/);
    expect(res.citations.length).toBeGreaterThan(0);

    const liar = new MockProvider({ responder: () => 'See [S1] and [S99].' });
    const r2 = await askVault(ctx, { question: 'bloom filters', history: [{ role: 'user', content: 'hi' }] }, { chat: liar });
    expect(r2.answer).toBe('See [S1] and .');
    // History is passed between system and the new question.
    expect(liar.calls[0]?.messages.map((m) => m.role)).toEqual(['system', 'user', 'user']);
  });

  it('saves a takeaway as a chat source merged into the concept', async () => {
    const before = getConceptDetail(ctx.vault, ctx.db, 'lsm-vs-btree')!;
    const res = await saveTakeaway(
      ctx,
      { conceptId: 'lsm-vs-btree', takeaway: 'Bloom filters only help point lookups, never range scans.', question: 'Bloom?', answer: 'They help [S1].' },
      { now: () => FIXED_NOW }
    );
    expect(res.status).toBe('ingested');
    expect(res.merged).toEqual(['lsm-vs-btree']);
    const after = getConceptDetail(ctx.vault, ctx.db, 'lsm-vs-btree')!;
    expect(after.sources.length).toBe(before.sources.length + 1);
    const last = after.sources.at(-1)!;
    expect(last.sourceType).toBe('chat');
    expect(after.concept.synthesis.some((s) => s.includes('never range scans') && s.includes(`[${last.label}]`))).toBe(true);
    expect(after.concept.delta).toBe(before.concept.delta);
  });
});

describe('Weekly Synthesis Digest', () => {
  it('computes ISO weeks', () => {
    expect(isoWeek(new Date('2026-12-13T12:00:00Z'))).toEqual({ id: '2026-W50', start: '2026-12-07', end: '2026-12-13' });
    expect(isoWeek(new Date('2027-01-01T00:00:00Z')).id).toBe('2026-W53');
    expect(isoWeek(new Date('2024-12-30T00:00:00Z')).id).toBe('2025-W01');
  });

  it('writes digests/YYYY-Www.md, indexes and commits it', async () => {
    const act = weekActivity(ctx.db, FIXED_NOW);
    expect(act.concepts.length + act.sources.length).toBeGreaterThan(0);
    const res = await generateDigest(ctx, { chat: new MockProvider() }, { now: FIXED_NOW });
    expect(res.filePath).toBe('digests/2026-W50.md');
    const md = readFileSync(path.join(vaultPath, res.filePath), 'utf8');
    for (const h of ['## Highlights', '## Cross-Domain Connections', '## Blind Spots', '## Mini-Project', '## This Week in the Vault']) expect(md).toContain(h);
    expect(listDigests(ctx.db).map((d) => d.id)).toEqual(['2026-W50']);
    expect(getDigest(ctx.vault, '2026-W50')?.title).toBe(res.digest.title);
    expect(res.commit).toBeTruthy();
    const again = await generateDigest(ctx, { chat: new MockProvider() }, { now: FIXED_NOW });
    expect(again.replaced).toBe(true);
  });

  it('refuses an empty week', async () => {
    await expect(generateDigest(ctx, { chat: new MockProvider() }, { now: new Date('2030-01-01T00:00:00Z') })).rejects.toThrow(/Nothing was captured/);
  });
});
