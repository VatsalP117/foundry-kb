import { spawn, execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { accessSync, constants, createWriteStream, existsSync, mkdirSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import { app, ipcMain, net } from 'electron';
import { IPC, type UpdateState } from '../shared/api.js';
import { readUserSettings, writeUserSettings } from './settings.js';

/**
 * In-app updates from GitHub Releases.
 *
 * The build is not signed with an Apple Developer ID, so Squirrel.Mac (Electron's
 * built-in updater) can't be used. Instead:
 *   1. check   GET /repos/{repo}/releases/latest, compare semver with app.getVersion()
 *   2. download the `…-mac-<arch>.zip` asset into userData/updates, verify its size and
 *              (when GitHub provides it) its sha256 digest
 *   3. extract with `ditto` (keeps the bundle's symlinks + permissions), drop quarantine
 *   4. install on "Restart to update": a detached shell script waits for this process
 *              to exit, swaps the .app bundle in place (rolling back on failure) and relaunches.
 */

const execFileP = promisify(execFile);
const REPO = process.env.FOUNDRY_UPDATE_REPO ?? 'VatsalP117/foundry-kb';
const API = (process.env.FOUNDRY_UPDATE_API ?? 'https://api.github.com').replace(/\/$/, '');
const CHECK_EVERY_MS = 6 * 60 * 60_000;
const isMac = process.platform === 'darwin';
/** e2e: exercise check / download / extract outside a packaged macOS app (install stays disabled). */
const testMode = process.env.FOUNDRY_UPDATE_TEST === '1';

interface ReleaseAsset {
  name: string;
  size: number;
  browser_download_url: string;
  digest?: string | null;
}
interface Release {
  tag_name: string;
  name: string | null;
  body: string | null;
  html_url: string;
  published_at: string | null;
  draft: boolean;
  prerelease: boolean;
  assets: ReleaseAsset[];
}

/** Compare dotted numeric versions ("v1.2.10" > "1.2.9"); pre-release suffixes sort before the release. */
export function compareVersions(a: string, b: string): number {
  const parse = (v: string): { nums: number[]; pre: string } => {
    const [core, pre = ''] = v.replace(/^v/i, '').split('-', 2) as [string, string?];
    return { nums: core.split('.').map((n) => Number.parseInt(n, 10) || 0), pre };
  };
  const x = parse(a);
  const y = parse(b);
  for (let i = 0; i < Math.max(x.nums.length, y.nums.length); i++) {
    const d = (x.nums[i] ?? 0) - (y.nums[i] ?? 0);
    if (d !== 0) return d > 0 ? 1 : -1;
  }
  if (x.pre === y.pre) return 0;
  if (!x.pre) return 1;
  if (!y.pre) return -1;
  return x.pre < y.pre ? -1 : 1;
}

export function pickAsset(assets: ReleaseAsset[], arch: string = process.arch): ReleaseAsset | null {
  return assets.find((a) => a.name.endsWith(`-mac-${arch}.zip`)) ?? null;
}

interface Prefs {
  autoUpdate: boolean;
}
function loadPrefs(): Prefs {
  const raw = readUserSettings().prefs ?? {};
  return { autoUpdate: raw.autoUpdate !== false };
}

/** The .app bundle this process runs from, e.g. /Applications/Foundry KB.app */
function currentBundle(): string | null {
  const exe = app.getPath('exe');
  const bundle = path.resolve(exe, '../../..');
  return bundle.endsWith('.app') ? bundle : null;
}

function installBlocker(): string | null {
  if (testMode) return 'Install is disabled in test mode.';
  if (!isMac) return 'In-app updates are available on macOS.';
  if (!app.isPackaged) return 'Running from source: pull and rebuild to update (pnpm --filter desktop build:mac).';
  const bundle = currentBundle();
  if (!bundle) return 'Could not locate the app bundle.';
  if (bundle.includes('/AppTranslocation/')) return 'Move Foundry KB to your Applications folder, then reopen it to enable updates.';
  try {
    accessSync(path.dirname(bundle), constants.W_OK);
  } catch {
    return `No permission to replace the app in ${path.dirname(bundle)}.`;
  }
  return null;
}

export function registerUpdater(deps: { broadcast: (channel: string, payload: unknown) => void }): { dispose: () => void } {
  const updatesDir = path.join(app.getPath('userData'), 'updates');
  let state: UpdateState = {
    status: 'idle',
    currentVersion: app.getVersion(),
    autoUpdate: loadPrefs().autoUpdate,
    canInstall: installBlocker() === null,
    blocker: installBlocker(),
    lastCheckedAt: null
  };
  let pending: { release: Release; asset: ReleaseAsset } | null = null;
  let readyApp: string | null = null;
  let busy = false;
  let timer: NodeJS.Timeout | null = null;

  const set = (patch: Partial<UpdateState>): void => {
    state = { ...state, ...patch };
    deps.broadcast(IPC.evUpdate, state);
  };

  const fail = (message: string): void => set({ status: 'error', error: message });

  async function check(opts: { userInitiated?: boolean } = {}): Promise<UpdateState> {
    if (busy) return state;
    if (!isMac && !testMode && !opts.userInitiated) return state;
    busy = true;
    set({ status: 'checking', error: undefined });
    try {
      const res = await net.fetch(`${API}/repos/${REPO}/releases/latest`, {
        headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'foundry-kb-updater' }
      });
      if (res.status === 404) {
        set({ status: 'up-to-date', lastCheckedAt: new Date().toISOString() });
        return state;
      }
      if (!res.ok) throw new Error(`GitHub answered ${res.status}`);
      const release = (await res.json()) as Release;
      const version = release.tag_name.replace(/^v/i, '');
      const checked = new Date().toISOString();
      if (release.draft || release.prerelease || compareVersions(version, app.getVersion()) <= 0) {
        pending = null;
        readyApp = null; // a release that was pulled must not be installed
        set({ status: 'up-to-date', lastCheckedAt: checked, latestVersion: version, notes: undefined, error: undefined });
        return state;
      }
      if (state.status === 'ready' && readyApp && state.latestVersion === version) {
        set({ lastCheckedAt: checked });
        return state;
      }
      const asset = pickAsset(release.assets);
      pending = asset ? { release, asset } : null;
      set({
        status: 'available',
        lastCheckedAt: checked,
        latestVersion: version,
        notes: (release.body ?? '').slice(0, 4000),
        releaseUrl: release.html_url,
        publishedAt: release.published_at,
        downloadSize: asset?.size ?? null,
        ...(asset ? {} : { error: `This release has no build for ${process.arch} Macs yet.` })
      });
      busy = false;
      if (asset && state.autoUpdate && (state.canInstall || testMode)) void download();
      return state;
    } catch (err) {
      fail(`Couldn’t check for updates: ${(err as Error).message}`);
      return state;
    } finally {
      busy = false;
    }
  }

  async function download(): Promise<UpdateState> {
    if (!pending || busy || state.status === 'downloading' || state.status === 'ready') return state;
    busy = true;
    const { release, asset } = pending;
    const version = release.tag_name.replace(/^v/i, '');
    try {
      rmSync(updatesDir, { recursive: true, force: true });
      mkdirSync(updatesDir, { recursive: true });
      const zipPath = path.join(updatesDir, asset.name);
      set({ status: 'downloading', progress: 0 });

      const res = await net.fetch(asset.browser_download_url, { headers: { 'User-Agent': 'foundry-kb-updater', Accept: 'application/octet-stream' } });
      if (!res.ok || !res.body) throw new Error(`download failed (${res.status})`);
      const hash = createHash('sha256');
      const out = createWriteStream(zipPath);
      let received = 0;
      let lastPct = -1;
      const reader = res.body.getReader();
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        hash.update(value);
        received += value.byteLength;
        if (!out.write(value)) await new Promise<void>((r) => out.once('drain', () => r()));
        const pct = asset.size ? Math.floor((received / asset.size) * 100) : 0;
        if (pct !== lastPct) {
          lastPct = pct;
          set({ progress: pct });
        }
      }
      await new Promise<void>((resolve, reject) => out.end((err?: Error | null) => (err ? reject(err) : resolve())));

      if (asset.size && received !== asset.size) throw new Error(`size mismatch (${received} of ${asset.size} bytes)`);
      const digest = asset.digest?.startsWith('sha256:') ? asset.digest.slice(7) : null;
      if (digest && digest !== hash.digest('hex')) throw new Error('checksum mismatch — the download was corrupted');

      set({ status: 'verifying', progress: 100 });
      const extractDir = path.join(updatesDir, `Foundry-KB-${version}`);
      mkdirSync(extractDir, { recursive: true });
      if (isMac) {
        await execFileP('/usr/bin/ditto', ['-x', '-k', zipPath, extractDir]);
      } else {
        await execFileP('unzip', ['-q', zipPath, '-d', extractDir]);
      }
      rmSync(zipPath, { force: true });
      const bundle = readdirSync(extractDir).find((n) => n.endsWith('.app'));
      if (!bundle) throw new Error('the update archive has no .app inside');
      readyApp = path.join(extractDir, bundle);
      if (isMac) {
        await execFileP('/usr/bin/xattr', ['-dr', 'com.apple.quarantine', readyApp]).catch(() => undefined);
        if (!existsSync(path.join(readyApp, 'Contents', 'MacOS'))) throw new Error('the downloaded app looks incomplete');
      }
      set({ status: 'ready', progress: 100, error: undefined });
    } catch (err) {
      readyApp = null;
      fail(`Update download failed: ${(err as Error).message}`);
    } finally {
      busy = false;
    }
    return state;
  }

  function install(): { ok: boolean; error?: string } {
    const blocker = installBlocker();
    if (blocker) return { ok: false, error: blocker };
    const bundle = currentBundle();
    if (!readyApp || !bundle || state.status !== 'ready') return { ok: false, error: 'No downloaded update to install.' };
    const script = path.join(updatesDir, 'install.sh');
    const q = (s: string): string => `'${s.replace(/'/g, `'\\''`)}'`;
    // Wait for us to quit, swap bundles (keeping the old one until the new one is in place), relaunch.
    writeFileSync(
      script,
      `#!/bin/sh
PID=${process.pid}
OLD=${q(bundle)}
NEW=${q(readyApp)}
BAK="$OLD.previous"
for i in $(seq 1 120); do kill -0 "$PID" 2>/dev/null || break; sleep 0.5; done
rm -rf "$BAK"
if mv "$OLD" "$BAK" && /usr/bin/ditto "$NEW" "$OLD"; then
  rm -rf "$BAK" ${q(updatesDir)}
else
  rm -rf "$OLD"; mv "$BAK" "$OLD"
fi
/usr/bin/open "$OLD"
`,
      { mode: 0o755 }
    );
    const child = spawn('/bin/sh', [script], { detached: true, stdio: 'ignore' });
    child.unref();
    setTimeout(() => app.quit(), 150);
    return { ok: true };
  }

  ipcMain.handle(IPC.updateGetState, () => state);
  ipcMain.handle(IPC.updateCheck, () => check({ userInitiated: true }));
  ipcMain.handle(IPC.updateDownload, () => download());
  ipcMain.handle(IPC.updateInstall, () => install());
  ipcMain.handle(IPC.updateSetAuto, (_e, raw: unknown) => {
    const autoUpdate = raw === true;
    writeUserSettings({ prefs: { ...(readUserSettings().prefs ?? {}), autoUpdate } });
    set({ autoUpdate });
    if (autoUpdate && state.status === 'available') void download();
    return state;
  });

  // Quietly check shortly after launch, then a few times a day.
  if (isMac || testMode) {
    const initial = setTimeout(() => {
      if (loadPrefs().autoUpdate) void check();
    }, testMode ? 500 : 15_000);
    timer = setInterval(() => {
      if (loadPrefs().autoUpdate && state.status !== 'ready' && state.status !== 'downloading') void check();
    }, CHECK_EVERY_MS);
    return {
      dispose: () => {
        clearTimeout(initial);
        if (timer) clearInterval(timer);
      }
    };
  }
  return { dispose: () => undefined };
}
