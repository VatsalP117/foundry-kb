/**
 * Phase 4 end-to-end check: launches the real built Electron app (out/) against a
 * temporary seeded vault and an offline OpenAI-compatible mock server, then drives
 * the UI with Playwright. Run: `pnpm --filter desktop e2e` (Linux: under xvfb-run).
 */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import Database from 'better-sqlite3';
import { heuristicIngestResponder, logActivity, type ChatMessage } from '@foundry/core';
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
  reply: (body) => heuristicIngestResponder(body.messages as ChatMessage[]),
  dims: 16
});

const consoleErrors: string[] = [];
let app: ElectronApplication | null = null;
let passed = 0;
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
      ...process.env,
      FOUNDRY_VAULT_PATH: vaultPath,
      FOUNDRY_USER_DATA_DIR: userData,
      FOUNDRY_LLM_PRESET: 'custom',
      FOUNDRY_LLM_BASE_URL: mock.baseURL,
      FOUNDRY_LLM_MODEL: 'mock-chat',
      FOUNDRY_EMBED_MODEL: 'mock-embed',
      FOUNDRY_LLM_API_KEY: 'test-key',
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

  await step('boots, seeds a fresh vault and renders the Mastery Radar', async () => {
    await page.waitForSelector('[data-testid="radar-view"] [data-concept-tile]', { timeout: 30_000 });
    assert.equal(await page.locator('[data-concept-tile]').count(), 10);
    // First launch follows the OS colour scheme; pin dark (the mockup default) for the screenshots.
    if ((await page.getAttribute('[data-testid="app-shell"]', 'data-theme')) !== 'dark') await page.click('[data-testid="theme-toggle"]');
    await page.waitForSelector('[data-testid="app-shell"][data-theme="dark"]');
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

  let conceptId = '';
  await step('+ INGEST runs the real pipeline on an .html article with live trace', async () => {
    // Stub the native file dialog (the drop zone uses the same file-path code path).
    await app!.evaluate(({ dialog }, file) => {
      dialog.showOpenDialog = (async () => ({ canceled: false, filePaths: [file] })) as typeof dialog.showOpenDialog;
    }, fixture);
    await page.click('[data-testid="open-ingest"]');
    await page.click('text=CHOOSE FILE…');
    await page.waitForSelector('[data-testid="ingest-file"]');
    await page.fill('[data-testid="ingest-take"]', 'Bloom filters only save point lookups, never range scans.');
    await page.click('[data-testid="ingest-run"]');
    await page.waitForSelector('[data-testid="ingest-result"]', { timeout: 30_000 });
    const trace = await page.locator('[data-testid="ingest-trace"]').innerText();
    for (const s of ['[extract]', '[snapshot]', '[plan]', '[write]', '[commit]']) assert.ok(trace.includes(s), `trace has ${s}:\n${trace}`);
    assert.match(trace, /INGESTED/);
    await page.screenshot({ path: path.join(shotsDir, 'phase4-ingest.png') });
    const chip = page.locator('[data-result-concept]').first();
    conceptId = (await chip.getAttribute('data-result-concept')) ?? '';
    assert.ok(conceptId, 'result links a concept');
    await chip.click();
    await page.waitForSelector('[data-testid="wiki-view"] [data-testid="synthesis"]');
  });

  await step('Living Wiki: Δ edit saves to Markdown and auto-commits to Git', async () => {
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

  await step('no renderer errors or CSP violations', async () => {
    assert.deepEqual(consoleErrors, []);
  });

  console.log(`\nPhase 4 e2e: ${passed} checks passed. Screenshots → ${path.relative(repoRoot, shotsDir)}/`);
} catch (err) {
  console.error('\nE2E FAILED:', err);
  if (consoleErrors.length) console.error('renderer errors:', consoleErrors);
  process.exitCode = 1;
} finally {
  await app?.close().catch(() => undefined);
  await mock.close();
  rmSync(tmp, { recursive: true, force: true });
}
