import { writeFileSync, unlinkSync } from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { hybridSearch, openFoundry, serializeConcept, type FoundryContext, type IndexFileResult } from '../src/index.js';
import { FIXED_NOW, tempDir, waitFor } from './helpers.js';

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

describe('vault watcher', () => {
  it('re-indexes when a .md file is modified externally', async () => {
    const watcher = await ctx.watch({ debounceMs: 50 });
    const events: IndexFileResult[] = [];
    watcher.on('indexed', (r) => events.push(r));

    const rel = 'concepts/backpressure-shedding.md';
    const edited = ctx.vault.readText(rel).replace('retry storms', 'retry storms and thundering herds of zygomorphic clients');
    writeFileSync(ctx.vault.absolute(rel), edited);

    await waitFor(() => events.some((e) => e.path === rel && e.status === 'indexed'));
    const res = await hybridSearch(ctx.db, 'zygomorphic');
    expect(res.hits[0]?.entityId).toBe('backpressure-shedding');
  });

  it('indexes newly created files and drops deleted ones', async () => {
    const watcher = await ctx.watch({ debounceMs: 50 });
    const events: IndexFileResult[] = [];
    watcher.on('indexed', (r) => events.push(r));

    const rel = 'concepts/raft-consensus.md';
    writeFileSync(
      ctx.vault.absolute(rel),
      serializeConcept({
        id: 'raft-consensus',
        title: 'Raft Consensus',
        domain: 'SYSTEMS',
        kind: 'mental-model',
        created_at: '2026-12-13T00:00:00Z',
        updated_at: '2026-12-13T00:00:00Z',
        delta: 'Leader election is just randomized timeouts.',
        drills: [{ id: 'drill-raft-election', prompt: 'Why randomized election timeouts?', rubric: ['Avoid split votes'] }]
      })
    );
    await waitFor(() => events.some((e) => e.path === rel && e.status === 'indexed'));
    expect(ctx.db.prepare(`SELECT COUNT(*) n FROM drills WHERE id = 'drill-raft-election'`).get()).toEqual({ n: 1 });

    unlinkSync(ctx.vault.absolute(rel));
    await waitFor(() => events.some((e) => e.path === rel && e.status === 'removed'));
    expect(ctx.db.prepare(`SELECT COUNT(*) n FROM concepts WHERE id = 'raft-consensus'`).get()).toEqual({ n: 0 });
  });

  it('ignores non-markdown files', async () => {
    const watcher = await ctx.watch({ debounceMs: 50 });
    const events: IndexFileResult[] = [];
    watcher.on('indexed', (r) => events.push(r));
    writeFileSync(path.join(ctx.vault.paths.concepts, 'notes.txt'), 'hello');
    writeFileSync(ctx.vault.absolute('concepts/x.md.tmp'), 'partial');
    await new Promise((r) => setTimeout(r, 400));
    expect(events).toEqual([]);
  });
});
