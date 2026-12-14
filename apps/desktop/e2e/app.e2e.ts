/**
 * Phase 4 end-to-end check: launches the real built Electron app (out/) against a
 * temporary seeded vault and an offline OpenAI-compatible mock server, then drives
 * the UI with Playwright. Run: `pnpm --filter desktop e2e` (Linux: under xvfb-run).
 */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createServer } from 'node:http';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import Database from 'better-sqlite3';
import { heuristicResponder, logActivity, type ChatMessage } from '@foundry/core';
import { _electron as electron, type ElectronApplication, type Page } from 'playwright';
import { startMockOpenAi } from '../../../packages/core/test/mockOpenAiServer.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const appDir = path.resolve(here, '..');
const repoRoot = path.resolve(appDir, '../..');
const fixture = path.join(repoRoot, 'packages/core/fixtures/sample-article.html');
const shotsDir = process.env.FOUNDRY_E2E_SHOTS ?? path.join(repoRoot, 'docs/screenshots');
const electronBin = (await import('electron')).default as unknown as string;

const tmp = mkdtempSync(path.join(tmpdir(), 'foundry-e2e-'));
const vaultPath = path.join(tmp, 'vault');
const userData = path.join(tmp, 'userData');
mkdirSync(shotsDir, { recursive: true });

const mock = await startMockOpenAi({
  models: ['mock-chat', 'mock-embed'],
  reply: (body) => heuristicResponder(body.messages as ChatMessage[]),
  dims: 16
});

// Fake GitHub Releases feed for the in-app updater.
const fakeApp = path.join(tmp, 'pkg', 'Foundry KB.app', 'Contents', 'MacOS');
mkdirSync(fakeApp, { recursive: true });
writeFileSync(path.join(fakeApp, 'Foundry KB'), '#!/bin/sh\n');
const zipName = `Foundry-KB-99.0.0-mac-${process.arch}.zip`;
execFileSync('zip', ['-qry', path.join(tmp, zipName), 'Foundry KB.app'], { cwd: path.join(tmp, 'pkg') });
const zipBytes = readFileSync(path.join(tmp, zipName));
const feed = { tag: 'v99.0.0', digest: `sha256:${createHash('sha256').update(zipBytes).digest('hex')}` };
const feedServer = createServer((req, res) => {
  const base = `http://127.0.0.1:${(feedServer.address() as { port: number }).port}`;
  if (req.url === '/repos/test/foundry-kb/releases/latest') {
    res.setHeader('content-type', 'application/json');
    res.end(
      JSON.stringify({
        tag_name: feed.tag,
        name: `Foundry KB ${feed.tag}`,
        body: '## What’s new\n- Zebra stripes everywhere',
        html_url: 'https://github.com/test/foundry-kb/releases/tag/v99.0.0',
        published_at: '2026-12-14T00:00:00Z',
        draft: false,
        prerelease: false,
        assets: [{ name: zipName, size: zipBytes.length, digest: feed.digest, browser_download_url: `${base}/download/${zipName}` }]
      })
    );
  } else if (req.url === `/download/${zipName}`) {
    res.setHeader('content-length', String(zipBytes.length));
    res.end(zipBytes);
  } else {
    res.statusCode = 404;
    res.end();
  }
});
await new Promise<void>((r) => feedServer.listen(0, '127.0.0.1', () => r()));
const feedUrl = `http://127.0.0.1:${(feedServer.address() as { port: number }).port}`;

const consoleErrors: string[] = [];
let app: ElectronApplication | null = null;
let passed = 0;
let secretsNote = '';
const step = async (name: string, fn: () => Promise<void>): Promise<void> => {
  const t0 = Date.now();
  await fn();
  passed++;
  console.log(`  ✓ ${name} (${Date.now() - t0}ms)`);
};

try {
  app = await electron.launch({
    executablePath: electronBin,
    args: [
      ...(process.platform === 'linux' ? ['--no-sandbox'] : []),
      `--force-device-scale-factor=${process.env.FOUNDRY_E2E_DSF ?? '2'}`,
      path.join(appDir, 'out/main/index.js')
    ],
    env: {
      ...Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('FOUNDRY_LLM_') && !k.startsWith('FOUNDRY_EMBED_'))),
      FOUNDRY_VAULT_PATH: vaultPath,
      FOUNDRY_USER_DATA_DIR: userData,
      FOUNDRY_UPDATE_TEST: '1',
      FOUNDRY_UPDATE_API: feedUrl,
      FOUNDRY_UPDATE_REPO: 'test/foundry-kb',
      NO_PROXY: '127.0.0.1,localhost',
      no_proxy: '127.0.0.1,localhost'
    }
  });
  const page: Page = await app.firstWindow();
  page.on('console', (msg) => {
    if (msg.type() === 'error') consoleErrors.push(`${msg.text()} @ ${msg.location().url || '?'} [step ${passed + 1}]`);
  });
  page.on('pageerror', (err) => consoleErrors.push(err.message));
  await page.setViewportSize({ width: 1440, height: 900 }).catch(() => undefined);

  await step('boots into Today: one next step, quick capture, getting-started checklist', async () => {
    await page.waitForSelector('[data-testid="today-view"] [data-testid="today-next"]', { timeout: 30_000 });
    // First launch follows the OS colour scheme; pin dark (the mockup default) for the screenshots.
    if ((await page.getAttribute('[data-testid="app-shell"]', 'data-theme')) !== 'dark') await page.click('[data-testid="theme-toggle"]');
    await page.waitForSelector('[data-testid="app-shell"][data-theme="dark"]');
    // The seeded vault has overdue cards: the one primary action is "start review".
    await page.waitForSelector('[data-testid="today-next"][data-state="review"]', { timeout: 10_000 });
    assert.match(await page.locator('[data-testid="today-next"]').innerText(), /cards? ready to review/);
    assert.ok(Number(await page.locator('[data-nav-badge="recall"]').innerText()) >= 3, 'Review badge shows due count');
    assert.match(await page.locator('[data-testid="how-it-works"]').innerText(), /Save[\s\S]*topics[\s\S]*reviews/);
    assert.equal(await page.locator('[data-testid="getting-started"] [data-done="1"]').count(), 0);
    assert.ok((await page.locator('[data-testid="today-recent"] [data-recent-source]').count()) > 0, 'recently saved list');
    // Only three primary destinations + an Explore group.
    for (const id of ['today', 'recall', 'library', 'radar', 'graph', 'questions', 'digests', 'settings']) assert.equal(await page.locator(`[data-nav="${id}"]`).count(), 1, id);
    await page.screenshot({ path: path.join(shotsDir, 'today-dark.png') });
  });

  await step('Explore › Progress renders the memory heatmap (decay first)', async () => {
    await page.click('[data-nav="radar"]');
    await page.waitForSelector('[data-testid="radar-view"] [data-concept-tile]', { timeout: 10_000 });
    assert.equal(await page.locator('[data-concept-tile]').count(), 10);
    assert.equal(
      await page.evaluate(() => getComputedStyle(document.querySelector('[data-testid="app-shell"]')!).backgroundColor),
      'rgb(8, 8, 10)'
    );
    assert.match((await page.locator('[data-testid="kpi-concepts"]').innerText()), /10/);
    assert.match(await page.locator('[data-testid="titlebar"]').innerText(), /FOUNDRY \/\/ KB/);
    // Decay-first sort: the first tile is a decaying concept.
    assert.match(await page.locator('[data-concept-tile]').first().innerText(), /DECAYING/);
    // Context isolation + sandbox: no Node globals in the renderer, only the typed bridge.
    const globals = await page.evaluate(() => ({
      require: typeof (window as unknown as { require?: unknown }).require,
      process: typeof (window as unknown as { process?: unknown }).process,
      bridge: typeof (window as unknown as { foundry?: { concepts?: { list?: unknown } } }).foundry?.concepts?.list
    }));
    assert.deepEqual(globals, { require: 'undefined', process: 'undefined', bridge: 'function' });
    await page.screenshot({ path: path.join(shotsDir, 'phase4-radar-dark.png') });
  });


  await step('Settings: add an OpenAI-compatible provider, fetch models, test, save (key never in vault)', async () => {
    await page.click('[data-nav="settings"]');
    await page.waitForSelector('[data-testid="settings-providers"]');
    assert.equal(await page.locator('[data-testid="env-override"]').count(), 0);
    const secrets = await page.evaluate(() =>
      (window as unknown as { foundry: import('../src/shared/api.js').FoundryApi }).foundry.settings.get().then((s) => s.secrets)
    );
    await page.click('[data-preset="custom"]');
    await page.fill('[data-testid="profile-name"]', 'Mock Local');
    await page.fill('[data-testid="profile-baseurl"]', mock.baseURL);
    if (secrets.available) await page.fill('[data-testid="profile-key"]', 'sk-e2e-secret-value');
    await page.click('[data-testid="profile-fetch"]');
    await page.waitForSelector('[data-testid="profile-status"]:has-text("2 models")', { timeout: 10_000 });
    await page.fill('[data-testid="profile-chat-model"]', 'mock-chat');
    await page.fill('[data-testid="profile-embed-model"]', 'mock-embed');
    await page.click('[data-testid="profile-test"]');
    await page.waitForSelector('[data-testid="profile-status"]:has-text("CONNECTED")', { timeout: 15_000 });
    assert.match(await page.locator('[data-testid="profile-status"]').innerText(), /embeddings 16-d/);
    await page.screenshot({ path: path.join(shotsDir, 'phase6-settings-editor.png') });
    await page.click('[data-testid="profile-save"]');
    const row = page.locator('[data-profile="mock-local"]');
    await row.waitFor({ timeout: 10_000 });
    assert.match(await row.innerText(), /CHAT[\s\S]*EMBED/);
    assert.equal(await page.locator('[data-testid="active-chat"]').inputValue(), 'mock-local');
    const config = readFileSync(path.join(vaultPath, '.foundry/config.json'), 'utf8');
    assert.match(config, /"activeChatProfileId": "mock-local"/);
    assert.doesNotMatch(config, /sk-e2e-secret-value/);
    if (secrets.available) {
      const stored = readFileSync(path.join(userData, 'secrets.json'), 'utf8');
      assert.match(stored, /provider:mock-local/);
      assert.doesNotMatch(stored, /sk-e2e-secret-value/);
      assert.match(await row.innerText(), /KEY STORED/);
    }
    await page.waitForFunction(() => document.querySelector('[data-testid="ai-connections"]')?.textContent?.includes('mock-chat'), undefined, { timeout: 5_000 });
    secretsNote = secrets.available ? `secrets: ${secrets.backend}` : 'secrets: unavailable here (key step skipped)';
  });

  let conceptId = '';
  await step('+ SAVE: one box, plain-language summary of topics + review questions, details on demand', async () => {
    // Stub the native file dialog (the drop zone uses the same file-path code path).
    await app!.evaluate(({ dialog }, file) => {
      dialog.showOpenDialog = (async () => ({ canceled: false, filePaths: [file] })) as typeof dialog.showOpenDialog;
    }, fixture);
    await page.click('[data-testid="open-ingest"]');
    await page.click('text=CHOOSE FILE…');
    await page.waitForSelector('[data-testid="ingest-file"]');
    await page.fill('[data-testid="ingest-take"]', 'Bloom filters only save point lookups, never range scans.');
    assert.equal(await page.locator('[data-testid="ingest-kind"]').innerText(), 'FILE');
    await page.click('[data-testid="ingest-run"]');
    await page.waitForSelector('[data-testid="ingest-result"]', { timeout: 30_000 });
    const summary = await page.locator('[data-testid="ingest-result"]').innerText();
    assert.match(summary, /Saved/);
    assert.match(summary, /Added to/);
    assert.match(await page.locator('[data-testid="ingest-drills"]').innerText(), /review questions? created[\s\S]*first review/);
    // The raw pipeline log is still there for those who want it.
    assert.equal(await page.locator('[data-testid="ingest-trace"]').count(), 0);
    await page.click('[data-testid="ingest-details-toggle"]');
    const trace = await page.locator('[data-testid="ingest-trace"]').innerText();
    for (const s of ['[extract]', '[snapshot]', '[plan]', '[write]', '[commit]']) assert.ok(trace.includes(s), `trace has ${s}:\n${trace}`);
    await page.screenshot({ path: path.join(shotsDir, 'save-summary.png') });
    const chip = page.locator('[data-result-concept]').first();
    conceptId = (await chip.getAttribute('data-result-concept')) ?? '';
    assert.ok(conceptId, 'result links a concept');
    await chip.click();
    await page.waitForSelector('[data-testid="wiki-view"] [data-testid="synthesis"]');
  });

  await step('Today quick capture: paste text, save, checklist ticks itself off', async () => {
    await page.click('[data-nav="today"]');
    await page.waitForSelector('[data-testid="getting-started"] [data-step="saved"][data-done="1"]', { timeout: 5_000 });
    await page.fill(
      '[data-testid="quick-capture-input"]',
      'Notes on Bloom filters in LSM trees.\nA Bloom filter per SSTable lets point lookups skip files that cannot contain the key.\nThey do nothing for range scans.'
    );
    await page.fill('[data-testid="quick-capture-why"]', 'Range scans were my blind spot.');
    await page.click('[data-testid="quick-capture-save"]');
    await page.waitForSelector('[data-testid="quick-capture"] [data-testid="ingest-result"]', { timeout: 30_000 });
    assert.match(await page.locator('[data-testid="quick-capture"]').innerText(), /Saved/);
    await page.click('[data-testid="save-another"]');
    await page.waitForSelector('[data-testid="quick-capture-input"]');
  });

  await step('Library: topics and everything saved, filterable', async () => {
    await page.click('[data-nav="library"]');
    await page.waitForSelector('[data-testid="library-view"] [data-library-topic]');
    assert.ok((await page.locator('[data-library-topic]').count()) >= 10);
    await page.screenshot({ path: path.join(shotsDir, 'library-topics.png') });
    await page.click('[data-library-tab="saved"]');
    await page.waitForSelector('[data-library-source]');
    const savedText = await page.locator('[data-testid="library-view"]').innerText();
    assert.match(savedText, /Bloom filters only save point lookups/, 'why-saved shown');
    await page.fill('[data-testid="library-filter"]', 'zzz-nothing');
    await page.waitForSelector('text=Nothing matches this filter.');
    await page.fill('[data-testid="library-filter"]', '');
    await page.click('[data-library-tab="topics"]');
    await page.click(`[data-library-topic="${conceptId}"]`);
    await page.waitForSelector('[data-testid="wiki-view"] [data-testid="synthesis"]');
    assert.equal(await page.getAttribute('[data-nav="library"]', 'aria-selected'), 'true');
  });

  await step('Topic page: "my notes" edit saves to Markdown and auto-commits to Git', async () => {
    const editor = page.locator('[data-testid="delta-editor"]');
    await editor.click();
    await page.keyboard.press(process.platform === 'darwin' ? 'Meta+A' : 'Control+A');
    await page.keyboard.type('Zebracorn insight: compaction debt is paid by readers.');
    await page.locator('[data-testid="concept-title"]').click();
    await page.waitForSelector('[data-testid="delta-status"]:has-text("SAVED")', { timeout: 15_000 });
    const md = readFileSync(path.join(vaultPath, 'concepts', `${conceptId}.md`), 'utf8');
    assert.match(md, /Zebracorn insight: compaction debt is paid by readers\./);
    const log = execFileSync('git', ['-C', vaultPath, 'log', '-1', '--pretty=%s'], { encoding: 'utf8' });
    assert.match(log, new RegExp(`take: ${conceptId}`));
    await page.screenshot({ path: path.join(shotsDir, 'phase4-wiki.png') });
    await page.click('[data-nav="today"]');
    await page.waitForSelector('[data-testid="getting-started"] [data-step="noted"][data-done="1"]', { timeout: 5_000 });
    await page.click('[data-nav="library"]');
    await page.click(`[data-library-topic="${conceptId}"]`);
    await page.waitForSelector('[data-testid="wiki-view"] [data-testid="synthesis"]');
  });

  await step('RAW SOURCES renders the snapshot in <iframe sandbox=""> with scripts stripped', async () => {
    await page.click('[data-wiki-tab="raw"]');
    const btn = page.locator('[data-open-snapshot]').last();
    await btn.click();
    const frame = page.locator('iframe[title^="Archived snapshot"]');
    await frame.waitFor();
    assert.equal(await frame.getAttribute('sandbox'), '');
    const srcdoc = (await frame.getAttribute('srcdoc')) ?? '';
    assert.ok(srcdoc.includes('Bloom'), 'article content present');
    assert.ok(!/<script/i.test(srcdoc), 'no <script> in srcdoc');
    assert.ok(!/onclick=/i.test(srcdoc), 'no inline handlers in srcdoc');
    assert.ok(!srcdoc.includes('evil.example.com'), 'no remote script URL');
    await frame.scrollIntoViewIfNeeded();
    await page.screenshot({ path: path.join(shotsDir, 'phase4-raw-source.png') });
  });

  await step('⌘K hybrid search finds the edited take', async () => {
    await page.keyboard.press(process.platform === 'darwin' ? 'Meta+K' : 'Control+K');
    await page.waitForSelector('[data-testid="search-palette"]');
    await page.fill('[data-testid="search-input"]', 'zebracorn');
    const hit = page.locator(`[data-search-hit="${conceptId}"]`);
    await hit.waitFor({ timeout: 10_000 });
    assert.match(await page.locator('[data-testid="search-results"]').innerText(), /Zebracorn/i);
    assert.match(await page.locator('[data-testid="search-ask"]').innerText(), /ASK[\s\S]*zebracorn/);
    await page.screenshot({ path: path.join(shotsDir, 'phase4-search.png') });
    await page.keyboard.press('Escape');
  });

  await step('MCP activity from another process shows up live', async () => {
    // Exactly what the stdio MCP server does on every tool call.
    const db = new Database(path.join(vaultPath, '.foundry/index.sqlite'));
    logActivity(db, { agent: 'claude-code', toolName: 'kb_get_context', summary: 'context for "bloom filters"' });
    db.close();
    await page.click('[data-nav="radar"]');
    await page.waitForSelector('[data-testid="mcp-activity"]:has-text("kb_get_context")', { timeout: 10_000 });
    await page.waitForSelector('[data-testid="mcp-badge"]:has-text("MCP LIVE")', { timeout: 10_000 });
    assert.match(await page.locator('[data-testid="ai-connections"]').innerText(), /Claude Code/);
  });

  await step('warm light theme toggles and persists', async () => {
    await page.click('[data-testid="theme-toggle"]');
    await page.waitForSelector('[data-testid="app-shell"][data-theme="light"]', { timeout: 5_000 });
    const bg = await page.evaluate(() => getComputedStyle(document.querySelector('[data-testid="app-shell"]')!).backgroundColor);
    assert.equal(bg, 'rgb(246, 245, 242)');
    assert.equal(await page.evaluate(() => localStorage.getItem('foundry.theme')), 'light');
    await page.evaluate(() => document.querySelector('main')!.scrollTo(0, 0));
    await page.waitForTimeout(400); // let the 140ms colour transitions settle
    await page.screenshot({ path: path.join(shotsDir, 'phase4-radar-light.png') });
    await page.click('[data-testid="theme-toggle"]');
  });

  await step('Explore › Map: deterministic layered graph, bridges, domain focus, inspector', async () => {
    await page.click('[data-nav="graph"]');
    await page.waitForSelector('[data-testid="dag-svg"] [data-graph-node]', { timeout: 10_000 });
    const nodes = await page.locator('[data-graph-node]').count();
    assert.ok(nodes >= 10, `expected ≥10 nodes, got ${nodes}`);
    assert.ok((await page.locator('[data-bridge="1"]').count()) > 0, 'cross-domain bridges are drawn');
    for (const label of ['01 FOUNDATIONS', '02 INTERNALS', '03 APPLIED PATTERNS']) assert.ok(await page.locator(`svg text:has-text("${label}")`).count());
    await page.click('[data-graph-node="wal-durability"]');
    await page.waitForSelector('[data-testid="graph-inspector"]:has-text("Write-Ahead")', { timeout: 5_000 });
    await page.screenshot({ path: path.join(shotsDir, 'phase5-dag.png') });
    await page.click('[data-graph-domain="AI / LLMs"]');
    await page.waitForFunction(() => document.querySelectorAll('[data-graph-node]').length < 10, undefined, { timeout: 5_000 });
    await page.click('[data-graph-domain="ALL"]');
  });

  await step('Review: full session updates FSRS state, JSON, Progress and Today', async () => {
    const statePath = path.join(vaultPath, '.foundry/fsrs-state.json');
    const before = JSON.parse(readFileSync(statePath, 'utf8')) as { drills: Record<string, { due: string; stability: number }> };
    await page.click('[data-nav="recall"]');
    await page.waitForSelector('[data-testid="recall-prompt"]', { timeout: 10_000 });
    const total = Number(/\/ (\d+)/.exec(await page.locator('[data-testid="recall-counter"]').innerText())?.[1]);
    assert.ok(total >= 3, `expected ≥3 due cards, got ${total}`);
    for (let i = 0; i < total; i++) {
      await page.waitForSelector('[data-testid="recall-answer"]:not([disabled])');
      const prompt = await page.locator('[data-testid="recall-prompt"]').innerText();
      await page.fill(
        '[data-testid="recall-answer"]',
        /Bloom/.test(prompt)
          ? 'Point lookups on missing keys cause multi-level SSTable probing (worst case). A per-SSTable in-memory Bloom filter guarantees zero false negatives.'
          : 'It trades latency for throughput; I do not remember the details.'
      );
      await page.click('[data-testid="recall-evaluate"]');
      await page.waitForSelector('[data-testid="recall-grade"]', { timeout: 15_000 });
      if (i === 0) await page.screenshot({ path: path.join(shotsDir, 'phase5-recall-graded.png') });
      // Accept the suggested rating (highlighted), or GOOD.
      const suggested = (await page.locator('text=SUGGESTED:').innerText()).match(/SUGGESTED: (\w+)/)?.[1]?.toLowerCase() ?? 'good';
      await page.click(`[data-rating="${suggested}"]`);
      await page.waitForSelector('[data-testid="recall-scheduled"]', { timeout: 10_000 });
      assert.match(await page.locator('[data-testid="recall-scheduled"]').innerText(), /FSRS SCHEDULE UPDATED/);
      await page.click('[data-testid="recall-next"]');
    }
    await page.waitForSelector('[data-testid="recall-done"]:has-text("Complete")', { timeout: 10_000 });
    await page.screenshot({ path: path.join(shotsDir, 'review-done.png') });
    const after = JSON.parse(readFileSync(statePath, 'utf8')) as { drills: Record<string, { due: string; stability: number }> };
    const lsm = after.drills['drill-lsm-bloom']!;
    assert.ok(new Date(lsm.due) > new Date(), 'drill rescheduled into the future');
    assert.ok(lsm.stability > before.drills['drill-lsm-bloom']!.stability, 'stability grew');
    const db = new Database(path.join(vaultPath, '.foundry/index.sqlite'), { readonly: true });
    const row = db.prepare('SELECT due, stability FROM drills WHERE id = ?').get('drill-lsm-bloom') as { due: string; stability: number };
    db.close();
    assert.equal(row.due, lsm.due);
    await page.click('[data-nav="radar"]');
    // The radar refreshes on the vault:changed event (debounced): wait for it, don't race it.
    await page.waitForSelector('[data-concept-tile="lsm-vs-btree"]:has-text("FRESH")', { timeout: 10_000 });
    assert.doesNotMatch(await page.locator('[data-concept-tile="lsm-vs-btree"]').innerText(), /DECAYING/);
    // Today flips from "review" to "done for today"; the checklist ticks the review step.
    await page.click('[data-nav="today"]');
    await page.waitForSelector('[data-testid="today-next"][data-state="clear"]:has-text("Done for today")', { timeout: 10_000 });
    await page.waitForSelector('[data-testid="getting-started"] [data-step="reviewed"][data-done="1"]');
    await page.screenshot({ path: path.join(shotsDir, 'today-done.png') });
  });

  await step('Explore › Questions: create, LLM re-synthesis, auto-linked evidence', async () => {
    await page.click('[data-nav="questions"]');
    await page.waitForSelector('[data-testid="questions-view"] [data-question]');
    await page.click('[data-testid="new-question-toggle"]');
    await page.fill('[data-testid="new-question-input"]', 'When do Bloom filters stop helping LSM-tree read latency?');
    await page.click('[data-testid="new-question-save"]');
    const card = page.locator('[data-question^="q-when-do-bloom-filters"]');
    await card.waitFor({ timeout: 10_000 });
    assert.match(await card.innerText(), /15%/);
    await card.locator('[data-testid="question-resynthesize"]').click();
    await card.locator('[data-testid="question-flash"]:has-text("UPDATED")').waitFor({ timeout: 15_000 });
    assert.match(await card.locator('[data-testid="question-evidence"]').innerText(), /LSM/);
    const conf = Number((await card.locator('[data-testid="question-confidence"]').innerText()).replace('%', ''));
    assert.ok(conf > 15, `confidence rose (${conf}%)`);
    const md = readFileSync(path.join(vaultPath, 'questions', 'q-when-do-bloom-filters-stop-helping-lsm-tree-read-latency.md'), 'utf8');
    assert.match(md, /lsm-vs-btree/);
    await page.evaluate(() => document.querySelector('main')!.scrollTo(0, 0));
    await page.screenshot({ path: path.join(shotsDir, 'phase5-questions.png') });
  });

  await step('⌘K → Ask hands the query to the Ask drawer and answers it', async () => {
    await page.keyboard.press(process.platform === 'darwin' ? 'Meta+K' : 'Control+K');
    await page.fill('[data-testid="search-input"]', 'Why do range scans not benefit from Bloom filters?');
    await page.click('[data-testid="search-ask"]');
    await page.waitForSelector('[data-testid="ask-drawer"]');
    await page.locator('[data-testid="ask-answer"] [data-testid="ask-save"]').first().waitFor({ timeout: 15_000 });
    await page.keyboard.press('Escape');
    await page.waitForSelector('[data-testid="ask-drawer"]', { state: 'detached' });
  });

  await step('⌘J Ask: streamed grounded answer, citations, save takeaway', async () => {
    await page.click('[data-nav="radar"]');
    await page.keyboard.press(process.platform === 'darwin' ? 'Meta+j' : 'Control+j');
    await page.waitForSelector('[data-testid="ask-drawer"]');
    await page.fill('[data-testid="ask-input"]', 'How do Bloom filters help LSM-tree reads?');
    await page.click('[data-testid="ask-send"]');
    const answer = page.locator('[data-testid="ask-answer"]').last();
    await answer.locator('[data-testid="ask-save"]').waitFor({ timeout: 15_000 });
    const text = await answer.innerText();
    assert.match(text, /LSM/);
    assert.ok((await answer.locator('[data-citation]').count()) > 0, 'answer carries [S#] citation chips');
    await answer.locator('[data-testid="ask-save"]').click();
    await page.fill('[data-testid="ask-takeaway"]', 'Bloom filters only help point lookups; range scans still touch every level.');
    await page.screenshot({ path: path.join(shotsDir, 'phase6-ask.png') });
    await page.click('[data-testid="ask-save-confirm"]');
    await page.waitForSelector('[data-testid="ask-saved"]:has-text("SAVED")', { timeout: 15_000 });
    const md = readFileSync(path.join(vaultPath, 'concepts/lsm-vs-btree.md'), 'utf8');
    assert.match(md, /range scans still touch every level\. \[S\d+\]/);
    await page.keyboard.press('Escape');
    await page.waitForSelector('[data-testid="ask-drawer"]', { state: 'detached' });
  });

  await step('Weekly digest (from Today): generate → digests/YYYY-Www.md → reader', async () => {
    await page.click('[data-nav="today"]');
    await page.click('[data-testid="today-digest"]');
    await page.waitForSelector('[data-testid="digest-view"]');
    await page.click('[data-testid="digest-generate"]');
    await page.waitForSelector('[data-testid="digest-reader"] h2', { timeout: 15_000 });
    const reader = await page.locator('[data-testid="digest-reader"]').innerText();
    for (const h of ['HIGHLIGHTS', 'CROSS-DOMAIN CONNECTIONS', 'BLIND SPOTS', 'MINI-PROJECT']) assert.match(reader, new RegExp(h));
    const id = (await page.locator('[data-testid="digest-reader"] .kb-mono').first().innerText()).split(' ')[0]!;
    assert.match(id, /^\d{4}-W\d{2}$/);
    assert.ok(readdirSync(path.join(vaultPath, 'digests')).includes(`${id}.md`), `digests/${id}.md written`);
    await page.screenshot({ path: path.join(shotsDir, 'phase6-digest.png') });
  });

  await step('Global capture shortcut opens Save prefilled with the clipboard; reminder prefs persist', async () => {
    await app!.evaluate(({ BrowserWindow }) => {
      BrowserWindow.getAllWindows()[0]!.webContents.send('capture:clipboard', { text: 'https://example.com/an-article-i-was-reading' });
    });
    await page.waitForSelector('[data-testid="ingest-modal"] [data-testid="ingest-kind"]:has-text("LINK")', { timeout: 5_000 });
    assert.equal(await page.locator('[data-testid="ingest-text"]').inputValue(), 'https://example.com/an-article-i-was-reading');
    await page.screenshot({ path: path.join(shotsDir, 'save-modal.png') });
    await page.keyboard.press('Escape');
    await page.waitForSelector('[data-testid="ingest-modal"]', { state: 'detached' });

    await page.click('[data-nav="settings"]');
    await page.waitForSelector('[data-testid="settings-habits"] [data-testid="reminder-toggle"]:has-text("ON")');
    await page.click('[data-testid="reminder-toggle"]');
    await page.waitForSelector('[data-testid="reminder-toggle"]:has-text("OFF")');
    const stored = JSON.parse(readFileSync(path.join(userData, 'settings.json'), 'utf8')) as { prefs?: { reminderEnabled?: boolean } };
    assert.equal(stored.prefs?.reminderEnabled, false);
    await page.click('[data-testid="reminder-toggle"]');
    await page.waitForSelector('[data-testid="reminder-toggle"]:has-text("ON")');
    // Nav: ⌘1/⌘2/⌘3 jump between the three core places.
    await page.keyboard.press(process.platform === 'darwin' ? 'Meta+3' : 'Control+3');
    await page.waitForSelector('[data-testid="library-view"]');
    await page.keyboard.press(process.platform === 'darwin' ? 'Meta+1' : 'Control+1');
    await page.waitForSelector('[data-testid="today-view"]');
  });

  await step('Settings: MCP snippets copy a working launch command', async () => {
    await page.click('[data-nav="settings"]');
    await page.waitForSelector('[data-testid="settings-mcp"]');
    await page.click('[data-testid="copy-claude-desktop"]');
    await page.waitForSelector('[data-testid="copy-claude-desktop"]:has-text("COPIED")');
    const copied = await app!.evaluate(({ clipboard }) => clipboard.readText());
    const cfg = JSON.parse(copied) as { mcpServers: { 'foundry-kb': { command: string; args: string[]; env: Record<string, string> } } };
    const server = cfg.mcpServers['foundry-kb'];
    assert.equal(server.env.FOUNDRY_VAULT_PATH, vaultPath);
    assert.ok(existsSync(server.args[0]!), `MCP entry point exists: ${server.args[0]}`);
    assert.match(await page.locator('[data-testid="copy-claude-code"]').locator('..').locator('..').innerText(), /claude mcp add foundry-kb/);
    await page.evaluate(() => document.querySelector('main')!.scrollTo(0, 0));
    await page.screenshot({ path: path.join(shotsDir, 'phase6-settings.png') });
  });

  await step('Settings: Rebuild index restores a damaged SQLite index from the vault', async () => {
    const db = new Database(path.join(vaultPath, '.foundry/index.sqlite'));
    db.prepare("UPDATE concepts SET title = 'CORRUPTED' WHERE id = 'wal-durability'").run();
    const due = (db.prepare("SELECT due FROM drills WHERE id = 'drill-lsm-bloom'").get() as { due: string }).due;
    db.close();
    await page.click('[data-testid="rebuild-index"]');
    await page.waitForSelector('[data-testid="rebuild-result"]:has-text("RE-INDEXED")', { timeout: 20_000 });
    assert.match(await page.locator('[data-testid="rebuild-result"]').innerText(), /EMBEDDED/);
    const check = new Database(path.join(vaultPath, '.foundry/index.sqlite'), { readonly: true });
    assert.match((check.prepare("SELECT title FROM concepts WHERE id = 'wal-durability'").get() as { title: string }).title, /Write-Ahead/);
    assert.equal((check.prepare("SELECT due FROM drills WHERE id = 'drill-lsm-bloom'").get() as { due: string }).due, due);
    check.close();
  });

  await step('Clear sample topics: inline confirm, keeps topics with your own saves, one Git commit', async () => {
    await page.click('[data-nav="library"]');
    await page.click('[data-library-tab="topics"]');
    await page.waitForSelector('[data-testid="samples-banner"] [data-testid="clear-samples"]');
    const before = await page.locator('[data-library-topic]').count();
    await page.screenshot({ path: path.join(shotsDir, 'library-samples-banner.png') });
    await page.click('[data-testid="samples-banner"] [data-testid="clear-samples"]');
    assert.match(await page.locator('[data-testid="samples-banner"]').innerText(), /Your own saves stay/);
    await page.click('[data-testid="clear-samples-confirm"]');
    const result = page.locator('[data-testid="clear-samples-result"]');
    await result.waitFor({ timeout: 20_000 });
    assert.match(await result.innerText(), /Removed \d+ sample topics?\. Kept \d+/);
    // The sample the e2e saved an article into (and wrote notes on) survives.
    await page.waitForFunction((n) => document.querySelectorAll('[data-library-topic]').length < n, before, { timeout: 10_000 });
    assert.equal(await page.locator('[data-library-topic="lsm-vs-btree"]').count(), 1);
    assert.equal(await page.locator('[data-library-topic="kv-cache-paged"]').count(), 0);
    assert.ok(!existsSync(path.join(vaultPath, 'concepts/kv-cache-paged.md')));
    const log = execFileSync('git', ['-C', vaultPath, 'log', '-1', '--pretty=%s'], { encoding: 'utf8' });
    assert.match(log, /remove sample topics/);
    await page.click('[data-testid="samples-banner"] >> text=OK');
    await page.waitForSelector('[data-testid="samples-banner"]', { state: 'detached' });
  });

  await step('Updates: finds the new release, downloads + verifies it in the background, offers restart', async () => {
    await page.click('[data-nav="settings"]');
    await page.waitForSelector('[data-testid="settings-updates"] [data-testid="update-status"][data-status="ready"]', { timeout: 15_000 });
    assert.match(await page.locator('[data-testid="settings-updates"]').innerText(), /Foundry KB v[\d.]+ → v99\.0\.0/);
    await page.waitForSelector('[data-testid="update-pill"]:has-text("UPDATE READY")');
    assert.match(await page.locator('[data-testid="app-version"]').innerText(), /update 99\.0\.0/);
    await page.click('[data-testid="update-notes"] summary');
    assert.match(await page.locator('[data-testid="update-notes"]').innerText(), /Zebra stripes/);
    // Extracted bundle is staged in userData; install itself only runs from a packaged macOS app.
    assert.ok(existsSync(path.join(userData, 'updates', 'Foundry-KB-99.0.0', 'Foundry KB.app', 'Contents', 'MacOS')));
    assert.match(await page.locator('[data-testid="update-blocker"]').innerText(), /test mode/);
    await page.locator('[data-testid="settings-updates"]').scrollIntoViewIfNeeded();
    await page.screenshot({ path: path.join(shotsDir, 'settings-updates.png') });

    // Release pulled → back to up to date.
    feed.tag = 'v0.0.0';
    await page.click('[data-testid="update-check"]');
    await page.waitForSelector('[data-testid="update-status"][data-status="up-to-date"]', { timeout: 10_000 });
    await page.waitForSelector('[data-testid="update-pill"]', { state: 'detached' });

    // A corrupted download is refused.
    feed.tag = 'v99.0.1';
    feed.digest = 'sha256:' + '0'.repeat(64);
    await page.click('[data-testid="update-check"]');
    await page.waitForSelector('[data-testid="update-status"][data-status="error"]:has-text("checksum mismatch")', { timeout: 10_000 });
  });

  await step('no renderer errors or CSP violations', async () => {
    assert.deepEqual(consoleErrors, []);
  });

  console.log(`\nDesktop e2e: ${passed} checks passed (${secretsNote}). Screenshots → ${path.relative(repoRoot, shotsDir)}/`);
} catch (err) {
  console.error('\nE2E FAILED:', err);
  if (consoleErrors.length) console.error('renderer errors:', consoleErrors);
  process.exitCode = 1;
} finally {
  await app?.close().catch(() => undefined);
  await mock.close();
  feedServer.close();
  rmSync(tmp, { recursive: true, force: true });
}
