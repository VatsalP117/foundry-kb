/**
 * Phase 2 smoke test: ingest a local .html file end-to-end.
 *
 *   pnpm --filter @foundry/core run smoke:ingest                 # mock LLM, temp seeded vault
 *   pnpm --filter @foundry/core run smoke:ingest -- --html ~/Downloads/article.html --vault ~/FoundryVault
 *
 * Real OpenAI-compatible endpoint (any of OpenAI / OpenRouter / Ollama / LM Studio / LiteLLM …):
 *   FOUNDRY_LLM_PRESET=ollama FOUNDRY_LLM_MODEL=qwen2.5:14b FOUNDRY_EMBED_MODEL=nomic-embed-text pnpm … smoke:ingest
 *   FOUNDRY_LLM_BASE_URL=https://openrouter.ai/api/v1 FOUNDRY_LLM_API_KEY=sk-… FOUNDRY_LLM_MODEL=anthropic/claude-sonnet-4 pnpm … smoke:ingest
 *   FOUNDRY_LLM_PRESET=claude-cli pnpm … smoke:ingest            # local `claude -p` bridge
 */
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';
import {
  createProvider,
  hybridSearch,
  ingest,
  MockProvider,
  openFoundry,
  PROVIDER_PRESETS,
  profileFromPreset,
  type LlmProvider,
  type ProviderPreset
} from '../src/index.js';

const { values } = parseArgs({
  options: {
    html: { type: 'string', default: path.resolve(import.meta.dirname, '../fixtures/sample-article.html') },
    vault: { type: 'string' },
    take: { type: 'string', default: 'Bloom filters do nothing for range scans — that was the surprise.' },
    mock: { type: 'boolean', default: false },
    'dry-run': { type: 'boolean', default: false }
  },
  allowPositionals: true
});

function providerFromEnv(): { chat: LlmProvider; embedder: LlmProvider | null; label: string } {
  const env = process.env;
  const presetRaw = env.FOUNDRY_LLM_PRESET ?? (env.FOUNDRY_LLM_BASE_URL ? 'custom' : '');
  if (values.mock || !presetRaw) {
    const mock = new MockProvider();
    return { chat: mock, embedder: mock, label: 'mock (deterministic heuristic — set FOUNDRY_LLM_* to use a real model)' };
  }
  if (!(PROVIDER_PRESETS as readonly string[]).includes(presetRaw)) throw new Error(`unknown FOUNDRY_LLM_PRESET "${presetRaw}"`);
  const preset = presetRaw as ProviderPreset;
  const profile = profileFromPreset(preset, {
    id: 'smoke',
    ...(env.FOUNDRY_LLM_BASE_URL ? { baseURL: env.FOUNDRY_LLM_BASE_URL } : {}),
    ...(env.FOUNDRY_LLM_MODEL ? { chatModel: env.FOUNDRY_LLM_MODEL } : {}),
    ...(env.FOUNDRY_EMBED_MODEL !== undefined ? { embeddingModel: env.FOUNDRY_EMBED_MODEL } : {})
  });
  const chat = createProvider({ profile, apiKey: env.FOUNDRY_LLM_API_KEY ?? null });
  let embedder: LlmProvider | null = chat.supportsEmbeddings ? chat : null;
  if (env.FOUNDRY_EMBED_BASE_URL) {
    embedder = createProvider({
      profile: profileFromPreset('custom', { id: 'smoke-embed', baseURL: env.FOUNDRY_EMBED_BASE_URL, embeddingModel: env.FOUNDRY_EMBED_MODEL ?? '' }),
      apiKey: env.FOUNDRY_EMBED_API_KEY ?? env.FOUNDRY_LLM_API_KEY ?? null
    });
  }
  return { chat, embedder, label: `${preset} · chat=${chat.chatModel || '(none)'} · embed=${embedder?.embeddingModel || '(none: BM25 only)'}` };
}

const vaultPath = values.vault ?? path.join(mkdtempSync(path.join(tmpdir(), 'foundry-smoke-')), 'vault');
const { chat, embedder, label } = providerFromEnv();
console.log(`▸ provider : ${label}`);
console.log(`▸ vault    : ${vaultPath}${values.vault ? '' : ' (temporary, seeded)'}`);
console.log(`▸ input    : ${values.html}\n`);

const ctx = await openFoundry({ vaultPath, seed: !values.vault });
let failed = false;
try {
  const result = await ingest(
    { sourceType: 'html', filePath: values.html, userTake: values.take, dryRun: values['dry-run'] },
    {
      vault: ctx.vault,
      db: ctx.db,
      indexer: ctx.indexer,
      chat,
      embedder,
      onTrace: (e) => {
        const icon = { start: '…', done: '✓', skip: '·', error: '✗' }[e.status];
        if (e.status !== 'start') console.log(`  ${icon} ${e.step.padEnd(10)} ${e.message}`);
      }
    }
  );

  console.log(`\n▸ status   : ${result.status}`);
  console.log(`▸ created  : ${result.created.join(', ') || '—'}`);
  console.log(`▸ merged   : ${result.merged.join(', ') || '—'}`);
  console.log(`▸ questions: ${result.questionsLinked.join(', ') || '—'}`);
  console.log(`▸ drills   : ${result.drillsAdded.join(', ') || '—'}`);
  console.log(`▸ commit   : ${result.commit ?? '—'}`);
  for (const w of result.warnings) console.log(`⚠ ${w}`);

  // Verification: every written file re-parses through the Zod schemas.
  if (!values['dry-run']) {
    for (const rel of result.files.filter((f) => f.endsWith('.md'))) ctx.vault.readDocument(rel);
    console.log(`\n✓ ${result.files.length} file(s) written and Zod-validated`);
    const touched = [...result.created, ...result.merged][0];
    if (touched) {
      console.log(`\n──── concepts/${touched}.md ────\n${ctx.vault.readText(`concepts/${touched}.md`)}`);
    }
    const hits = await hybridSearch(ctx.db, result.title, { limit: 3 });
    console.log(`✓ search "${result.title}" → ${hits.hits.map((h) => `${h.entityType}:${h.entityId}`).join(', ')}`);
    const status = await ctx.vault.git.status();
    if (!status.clean) throw new Error(`vault has uncommitted changes: ${status.modified.join(', ')}`);
    console.log(`✓ git clean — last commit: ${status.lastCommit?.message.split('\n')[0]}`);
    if (result.status !== 'ingested') {
      failed = true;
      console.error('✗ expected status "ingested"');
    }
  } else {
    for (const [file, content] of Object.entries(result.previews ?? {})) console.log(`\n──── ${file} (preview) ────\n${content}`);
  }
} catch (err) {
  failed = true;
  console.error(`\n✗ smoke ingest failed: ${(err as Error).stack ?? String(err)}`);
} finally {
  await ctx.close();
}
process.exit(failed ? 1 : 0);
