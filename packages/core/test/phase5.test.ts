import { readFileSync } from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  conceptGraph,
  createQuestion,
  getDrill,
  gradeRecall,
  listConcepts,
  listQuestions,
  MockProvider,
  recallCard,
  recallQueue,
  resynthesizeLinkedQuestions,
  resynthesizeQuestion,
  reviewDrill,
  setQuestionStatus,
  type ChatMessage,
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
  ctx = await openFoundryFixed(vaultPath);
});
afterEach(async () => {
  await ctx.close();
  cleanup();
});

async function openFoundryFixed(p: string): Promise<FoundryContext> {
  const { openFoundry } = await import('../src/index.js');
  return openFoundry({ vaultPath: p, seed: true, now: () => FIXED_NOW });
}

describe('03 / Focused Domain DAG', () => {
  it('lays out every concept in 3 deterministic layer columns', () => {
    const g = conceptGraph(ctx.db, { now: FIXED_NOW });
    expect(g.nodes).toHaveLength(listConcepts(ctx.db).length);
    for (const n of g.nodes) expect(n.x).toBe({ foundations: 115, internals: 380, applied: 655 }[n.layer]);
    // Same input → same layout.
    expect(conceptGraph(ctx.db, { now: FIXED_NOW })).toEqual(g);
    // No two nodes overlap.
    const spots = new Set(g.nodes.map((n) => `${n.x}:${n.y}`));
    expect(spots.size).toBe(g.nodes.length);
    expect(g.height).toBeGreaterThan(Math.max(...g.nodes.map((n) => n.y)));
  });

  it('orients edges from lower to higher layers and flags cross-domain bridges', () => {
    const g = conceptGraph(ctx.db);
    const byId = new Map(g.nodes.map((n) => [n.id, n]));
    const order = { foundations: 0, internals: 1, applied: 2 };
    expect(g.edges.length).toBeGreaterThan(3);
    for (const e of g.edges) {
      const a = byId.get(e.from)!;
      const b = byId.get(e.to)!;
      expect(order[a.layer]).toBeLessThanOrEqual(order[b.layer]);
      expect(e.bridge).toBe(a.domain !== b.domain);
    }
    expect(g.edges.some((e) => e.bridge)).toBe(true);
  });

  it('focuses a domain: its concepts plus direct neighbours, dimmed', () => {
    const g = conceptGraph(ctx.db, { domain: 'DATABASES' });
    const focused = g.nodes.filter((n) => n.focused);
    expect(focused.length).toBeGreaterThan(0);
    expect(focused.every((n) => n.domain === 'DATABASES' || n.secondaryDomains.includes('DATABASES'))).toBe(true);
    const context = g.nodes.filter((n) => !n.focused);
    for (const n of context) expect(g.edges.some((e) => e.from === n.id || e.to === n.id)).toBe(true);
    expect(g.nodes.length).toBeLessThan(listConcepts(ctx.db).length);
  });
});

describe('04 / Daily Recall', () => {
  it('builds the due queue with interval previews', () => {
    const q = recallQueue(ctx.db, { now: FIXED_NOW });
    expect(q.map((c) => c.drillId).sort()).toEqual(['drill-lsm-bloom', 'drill-mvcc-idle-tx', 'drill-speculative-speedup']);
    const lsm = q.find((c) => c.drillId === 'drill-lsm-bloom')!;
    expect(lsm.conceptTitle).toMatch(/LSM/);
    expect(lsm.freshness).toBe(0);
    expect(lsm.preview.again.days).toBeLessThan(lsm.preview.good.days);
    expect(lsm.preview.good.days).toBeLessThan(lsm.preview.easy.days);
  });

  it('streams a Feynman grade, validates it, and falls back to repair on junk', async () => {
    const chat = new MockProvider();
    const tokens: string[] = [];
    const grade = await gradeRecall(
      {
        drillId: 'drill-lsm-bloom',
        answer:
          'Point lookups for missing keys mean multi-level SSTable probing (worst case). A per-SSTable in-memory Bloom filter guarantees zero false negatives.'
      },
      { db: ctx.db, vault: ctx.vault, chat, onToken: (t) => tokens.push(t) }
    );
    expect(tokens.length).toBeGreaterThan(3);
    expect(grade.nailed.length).toBe(2);
    expect(grade.missed.join(' ')).toMatch(/range scans/i);
    expect(grade.suggestedRating).toBe('good');

    // A model that streams garbage first, then answers properly in JSON mode.
    let n = 0;
    const flaky = new MockProvider({
      responder: () => (n++ === 0 ? 'Sure! Here is my evaluation: great job' : JSON.stringify({ nailed: [], missed: ['x'], suggestedRating: 'again' }))
    });
    const g2 = await gradeRecall({ drillId: 'drill-lsm-bloom', answer: 'no idea' }, { db: ctx.db, vault: ctx.vault, chat: flaky });
    expect(g2.suggestedRating).toBe('again');
    expect(flaky.calls[1]?.options.json).toBe(true);
  });

  it('full drill: grade → review updates SQLite, fsrs-state.json and radar freshness', async () => {
    const before = listConcepts(ctx.db, { now: FIXED_NOW }).find((c) => c.id === 'lsm-vs-btree')!;
    expect(before.status).toBe('decaying');
    const grade = await gradeRecall(
      { drillId: 'drill-lsm-bloom', answer: 'Point lookups on missing keys cause multi-level SSTable probing (worst case). A per-SSTable in-memory Bloom filter guarantees zero false negatives. Edge case: range scans cannot use Bloom filters.' },
      { db: ctx.db, vault: ctx.vault, chat: new MockProvider() }
    );
    expect(grade.suggestedRating).toBe('easy');
    const res = await reviewDrill(ctx, 'drill-lsm-bloom', grade.suggestedRating, { now: FIXED_NOW });
    expect(res.after.stability).toBeGreaterThan(res.before.stability);
    expect(getDrill(ctx.db, 'drill-lsm-bloom')!.state.due).toBe(res.after.due);
    const json = JSON.parse(readFileSync(path.join(vaultPath, '.foundry/fsrs-state.json'), 'utf8')) as { drills: Record<string, { due: string; stability: number }> };
    expect(json.drills['drill-lsm-bloom']?.due).toBe(res.after.due);
    const after = listConcepts(ctx.db, { now: FIXED_NOW }).find((c) => c.id === 'lsm-vs-btree')!;
    expect(after.status).toBe('fresh');
    expect(after.freshness).toBe(100);
    expect(recallQueue(ctx.db, { now: FIXED_NOW }).some((c) => c.drillId === 'drill-lsm-bloom')).toBe(false);
    expect(recallCard(ctx.db, 'drill-lsm-bloom', FIXED_NOW)?.isNew).toBe(false);
  });

  it('rejects empty answers and unknown drills', async () => {
    const deps = { db: ctx.db, vault: ctx.vault, chat: new MockProvider() };
    await expect(gradeRecall({ drillId: 'drill-lsm-bloom', answer: '  ' }, deps)).rejects.toThrow(/explanation/);
    await expect(gradeRecall({ drillId: 'nope', answer: 'x' }, deps)).rejects.toThrow(/unknown drill/);
  });
});

describe('05 / Open Questions', () => {
  it('creates a question file, indexes and commits it', async () => {
    const res = await createQuestion(ctx, { title: 'How do LSM compaction strategies trade write amplification for reads?' }, { now: FIXED_NOW });
    expect(res.question.id).toBe('q-how-do-lsm-compaction-strategies-trade-write-amplification');
    expect(readFileSync(path.join(vaultPath, res.filePath), 'utf8')).toMatch(/status: active/);
    expect(res.commit).toMatch(/^[0-9a-f]{7,}/);
    expect(listQuestions(ctx.db, { status: 'all' }).some((q) => q.id === res.question.id)).toBe(true);
    const dup = await createQuestion(ctx, { title: 'How do LSM compaction strategies trade write amplification for reads?' }, { now: FIXED_NOW });
    expect(dup.question.id).toMatch(/-2$/);
  });

  it('re-synthesizes the working answer and auto-links new evidence', async () => {
    const created = await createQuestion(ctx, { title: 'When do Bloom filters stop helping LSM-tree read latency?' }, { now: FIXED_NOW });
    const res = await resynthesizeQuestion(ctx, created.question.id, { chat: new MockProvider() }, { now: FIXED_NOW });
    expect(res.added).toContain('lsm-vs-btree');
    expect(res.question.confidence).toBeGreaterThan(res.previousConfidence);
    expect(res.question.working_answer).toMatch(/\[\[lsm-vs-btree\]\]/);
    const md = readFileSync(path.join(vaultPath, res.filePath), 'utf8');
    expect(md).toMatch(/## Current Working Answer/);
    expect(md).toMatch(/lsm-vs-btree/);
    const listed = listQuestions(ctx.db, { status: 'all' }).find((q) => q.id === created.question.id)!;
    expect(listed.evidence.map((e) => e.id)).toContain('lsm-vs-btree');
    expect((await ctx.vault.git.log(1))[0]?.message).toMatch(/re-synthesized/);
  });

  it('never drops evidence the learner linked and ignores invented ids', async () => {
    const q = listQuestions(ctx.db, { status: 'all' })[0]!;
    const chat = new MockProvider({
      responder: (msgs: ChatMessage[]) => {
        void msgs;
        return JSON.stringify({ working_answer: 'Short.', confidence: 55.6, open_gaps: [], evidence_concepts: ['made-up-concept'] });
      }
    });
    const res = await resynthesizeQuestion(ctx, q.id, { chat }, { now: FIXED_NOW });
    expect(res.question.evidence_concepts).toEqual(q.evidence.map((e) => e.id));
    expect(res.question.confidence).toBe(56);
  });

  it('auto re-synthesizes active questions that received new evidence', async () => {
    const qs = listQuestions(ctx.db, { status: 'all' });
    const [a, b] = [qs[0]!, qs[1]!];
    await setQuestionStatus(ctx, b.id, 'parked', { now: FIXED_NOW });
    const out = await resynthesizeLinkedQuestions(ctx, [a.id, b.id, a.id, 'q-missing'], { chat: new MockProvider() }, { now: FIXED_NOW });
    expect(out.map((o) => o.id)).toEqual([a.id]);
    expect(out[0]!.ok).toBe(true);
    expect((await ctx.vault.git.log(1))[0]?.message).toMatch(new RegExp(`question: ${a.id} re-synthesized`));
    // No provider or disabled in config → no-op.
    expect(await resynthesizeLinkedQuestions(ctx, [a.id], { chat: null })).toEqual([]);
    ctx.vault.saveConfig({ ...ctx.vault.config(), questions: { autoResynthesize: false } });
    expect(await resynthesizeLinkedQuestions(ctx, [a.id], { chat: new MockProvider() })).toEqual([]);
    // A failing model is reported, not thrown.
    ctx.vault.saveConfig({ ...ctx.vault.config(), questions: { autoResynthesize: true } });
    const broken = new MockProvider({ responder: () => 'not json' });
    const failed = await resynthesizeLinkedQuestions(ctx, [a.id], { chat: broken });
    expect(failed[0]).toMatchObject({ id: a.id, ok: false });
  });

  it('changes status', async () => {
    const q = listQuestions(ctx.db, { status: 'all' })[0]!;
    await setQuestionStatus(ctx, q.id, 'answered', { now: FIXED_NOW });
    expect(listQuestions(ctx.db, { status: 'answered' }).map((x) => x.id)).toContain(q.id);
  });
});
