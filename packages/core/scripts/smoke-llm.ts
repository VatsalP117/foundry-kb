/**
 * Live LLM smoke test: exercises every in-app LLM feature against a real
 * OpenAI-compatible endpoint, on a temporary seeded vault.
 *
 *   FOUNDRY_LLM_PRESET=opencode-go FOUNDRY_LLM_API_KEY=… pnpm --filter @foundry/core run smoke:llm
 *
 * Steps: connection test → embed vault → hybrid (vector) search → Ask My Vault
 * (streaming) → Feynman recall grading → open-question re-synthesis → weekly digest.
 * Exits non-zero if any step fails.
 */
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import {
  askVault,
  embedStale,
  generateDigest,
  gradeRecall,
  hybridSearch,
  openFoundry,
  providersFromEnv,
  recallQueue,
  resynthesizeQuestion
} from '../src/index.js';

const { chat, embedder, label } = providersFromEnv();
if (!chat) {
  console.error('✗ no LLM configured — set FOUNDRY_LLM_PRESET / FOUNDRY_LLM_BASE_URL (+ FOUNDRY_LLM_API_KEY)');
  process.exit(2);
}

const vaultPath = path.join(mkdtempSync(path.join(tmpdir(), 'foundry-llm-')), 'vault');
console.log(`▸ provider : ${label}`);
console.log(`▸ vault    : ${vaultPath} (temporary, seeded)\n`);

const ctx = await openFoundry({ vaultPath, seed: true });
const results: Array<{ step: string; ok: boolean; ms: number; note: string }> = [];

async function step(name: string, fn: () => Promise<string>): Promise<void> {
  const started = performance.now();
  try {
    const note = await fn();
    results.push({ step: name, ok: true, ms: Math.round(performance.now() - started), note });
    console.log(`  ✓ ${name.padEnd(12)} ${note}`);
  } catch (err) {
    results.push({ step: name, ok: false, ms: Math.round(performance.now() - started), note: (err as Error).message });
    console.log(`  ✗ ${name.padEnd(12)} ${(err as Error).message}`);
  }
}

try {
  await step('connection', async () => {
    const res = await chat.testConnection();
    if (!res.ok) throw new Error(res.error ?? 'connection test failed');
    return `reply=${JSON.stringify(res.reply)} · ${res.models?.length ?? '?'} models · ${res.latencyMs}ms`;
  });

  if (embedder) {
    await step('embed', async () => {
      const r = await embedStale({ db: ctx.db, vault: ctx.vault, embedder });
      if (r.embedded === 0) throw new Error('no vectors stored');
      return `${r.embedded} vector(s) stored with ${embedder.embeddingModel}`;
    });
    await step('search', async () => {
      const res = await hybridSearch(ctx.db, 'why are writes cheap but reads expensive in some storage engines', {
        limit: 3,
        embeddingModel: embedder.embeddingModel,
        embed: async (t) => (await embedder.embed([t]))[0]!
      });
      if (res.mode !== 'hybrid') throw new Error(`expected hybrid mode, got ${res.mode}`);
      return `mode=${res.mode} → ${res.hits.map((h) => `${h.entityType}:${h.entityId}`).join(', ')}`;
    });
  } else {
    console.log('  · embed/search skipped (no embedding model)');
  }

  await step('ask', async () => {
    let tokens = 0;
    const res = await askVault(
      ctx,
      { question: 'What is the core trade-off between LSM-trees and B-trees? Answer in 3 bullets.' },
      { chat, embedder, onToken: () => tokens++ }
    );
    if (!res.answer) throw new Error('empty answer');
    if (tokens < 2) throw new Error(`expected a streamed answer, got ${tokens} chunk(s)`);
    console.log(`\n${res.answer.replace(/^/gm, '      │ ')}\n`);
    return `${tokens} streamed chunk(s) · ${res.citations.length} citation(s) · context=${res.concepts.map((c) => c.id).join(', ')}`;
  });

  await step('recall', async () => {
    const card = recallQueue(ctx.db, { limit: 50 }).find((c) => c.conceptId === 'lsm-vs-btree') ?? recallQueue(ctx.db, { limit: 1 })[0];
    if (!card) throw new Error('no drills due in the seeded vault');
    const grade = await gradeRecall(
      {
        drillId: card.drillId,
        answer:
          'LSM trees can be slow on reads because a lookup may have to check the memtable and several SSTable levels. ' +
          'Bloom filters let you skip SSTables that definitely do not contain the key.'
      },
      { db: ctx.db, vault: ctx.vault, chat }
    );
    return `${card.drillId} → rating=${grade.suggestedRating} · nailed ${grade.nailed.length} · missed ${grade.missed.length}`;
  });

  await step('question', async () => {
    const r = await resynthesizeQuestion(ctx, 'q-pgvector-vs-dedicated', { chat, embedder }, { commit: true });
    return `confidence ${r.previousConfidence} → ${ctx.vault.readQuestion('q-pgvector-vs-dedicated').confidence} · +${r.added.length} linked`;
  });

  await step('digest', async () => {
    const r = await generateDigest(ctx, { chat }, { commit: true });
    return `"${r.digest.title}" · ${r.digest.concepts.length} concept(s) · ${r.filePath}`;
  });

  const status = await ctx.vault.git.status();
  if (!status.clean) results.push({ step: 'git', ok: false, ms: 0, note: `uncommitted: ${status.modified.join(', ')}` });
} finally {
  await ctx.close();
}

const failed = results.filter((r) => !r.ok);
console.log(`\n${failed.length ? '✗' : '✓'} ${results.length - failed.length}/${results.length} steps passed`);
process.exit(failed.length ? 1 : 0);
