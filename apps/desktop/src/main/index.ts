import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { app, BrowserWindow, nativeTheme, shell } from 'electron';
import { listActivity, openFoundry, resolveVaultPath, Vault, type FoundryContext } from '@foundry/core';
import { IPC, type VaultChangedEvent } from '../shared/api.js';
import { registerHabits } from './habits.js';
import { registerUpdater } from './updater.js';
import { registerIpc } from './ipc.js';
// electron-vite copies the asset into out/ and resolves its path at runtime.
import appIcon from '../../resources/icon.png?asset';

const here = path.dirname(fileURLToPath(import.meta.url));
const isMac = process.platform === 'darwin';

let ctx: FoundryContext | null = null;
let mainWindow: BrowserWindow | null = null;
let activityTimer: NodeJS.Timeout | null = null;
let habits: ReturnType<typeof registerHabits> | null = null;
let updater: ReturnType<typeof registerUpdater> | null = null;

function broadcast(channel: string, payload: unknown): void {
  for (const win of BrowserWindow.getAllWindows()) if (!win.isDestroyed()) win.webContents.send(channel, payload);
}

/** Vault location: FOUNDRY_VAULT_PATH → userData/settings.json → ~/FoundryVault. */
function configuredVaultPath(): string {
  if (process.env.FOUNDRY_VAULT_PATH) return resolveVaultPath(process.env.FOUNDRY_VAULT_PATH);
  const settings = path.join(app.getPath('userData'), 'settings.json');
  try {
    if (existsSync(settings)) {
      const parsed = JSON.parse(readFileSync(settings, 'utf8')) as { vaultPath?: string };
      if (parsed.vaultPath) return resolveVaultPath(parsed.vaultPath);
    }
  } catch {
    // fall through to the default
  }
  return resolveVaultPath();
}

async function bootCore(): Promise<FoundryContext> {
  const vaultPath = configuredVaultPath();
  // Seed the sample knowledge base only when the vault is created for the first time.
  const fresh = !new Vault(vaultPath).isInitialized();
  const context = await openFoundry({ vaultPath, seed: fresh });
  const watcher = await context.watch();
  watcher.on('indexed', (r) =>
    broadcast(IPC.evVaultChanged, {
      path: r.path,
      ...(r.entityType ? { entityType: r.entityType } : {}),
      ...(r.entityId ? { entityId: r.entityId } : {}),
      reason: 'watcher'
    } satisfies VaultChangedEvent)
  );
  watcher.on('error', (err) => console.error('[foundry] watcher:', err.message));

  // The MCP server runs in another process: poll its activity log (cheap indexed query).
  let lastId = (context.db.prepare('SELECT COALESCE(MAX(id), 0) AS id FROM mcp_activity').get() as { id: number }).id;
  activityTimer = setInterval(() => {
    try {
      const rows = listActivity(context.db, { sinceId: lastId, limit: 50 });
      if (rows.length === 0) return;
      lastId = Math.max(lastId, ...rows.map((r) => r.id));
      broadcast(IPC.evActivity, rows);
      // MCP writes are indexed by the MCP process itself, so our watcher sees no change: refresh explicitly.
      broadcast(IPC.evVaultChanged, { reason: 'mcp' } satisfies VaultChangedEvent);
    } catch (err) {
      console.error('[foundry] activity poll:', (err as Error).message);
    }
  }, 2000);
  return context;
}

function createWindow(): BrowserWindow {
  const win = new BrowserWindow({
    width: 1440,
    height: 900,
    minWidth: 1024,
    minHeight: 680,
    show: false,
    title: 'Foundry KB',
    // macOS takes the icon from the bundle (.icns); Linux/Windows windows need it explicitly.
    ...(isMac ? {} : { icon: appIcon }),
    backgroundColor: nativeTheme.shouldUseDarkColors ? '#08080a' : '#f6f5f2',
    ...(isMac ? { titleBarStyle: 'hiddenInset' as const, trafficLightPosition: { x: 14, y: 15 } } : {}),
    webPreferences: {
      preload: path.join(here, '../preload/index.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
      spellcheck: true
    }
  });

  win.once('ready-to-show', () => win.show());

  // Never open new Electron windows; send http(s) links to the default browser.
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//i.test(url)) void shell.openExternal(url);
    return { action: 'deny' };
  });
  win.webContents.on('will-navigate', (event, url) => {
    const devUrl = process.env.ELECTRON_RENDERER_URL;
    if (devUrl && url.startsWith(devUrl)) return;
    event.preventDefault();
    if (/^https?:\/\//i.test(url)) void shell.openExternal(url);
  });

  if (process.env.ELECTRON_RENDERER_URL) void win.loadURL(process.env.ELECTRON_RENDERER_URL);
  else void win.loadFile(path.join(here, '../renderer/index.html'));
  return win;
}

app.setName('Foundry KB');
// Isolated profile for tests / multiple vaults (settings.json + encrypted secrets live here).
if (process.env.FOUNDRY_USER_DATA_DIR) app.setPath('userData', path.resolve(process.env.FOUNDRY_USER_DATA_DIR));

void app.whenReady().then(async () => {
  // In `pnpm dev` the Dock would show the stock Electron icon.
  if (isMac && !app.isPackaged) app.dock?.setIcon(appIcon);
  try {
    ctx = await bootCore();
  } catch (err) {
    console.error('[foundry] failed to open vault:', err);
    app.exit(1);
    return;
  }
  registerIpc({
    ctx,
    broadcast: (channel, payload) => {
      broadcast(channel, payload);
      // Reviews and ingests change what's due: keep the badge / menu bar honest.
      if (channel === IPC.evVaultChanged) habits?.refresh();
    }
  });
  mainWindow = createWindow();
  updater = registerUpdater({ broadcast });
  habits = registerHabits({ ctx, getWindow: () => (mainWindow && !mainWindow.isDestroyed() ? mainWindow : null), icon: appIcon });

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) mainWindow = createWindow();
  });
});

app.on('window-all-closed', () => {
  if (!isMac) app.quit();
});

let shuttingDown = false;
app.on('before-quit', (event) => {
  if (shuttingDown || !ctx) return;
  event.preventDefault();
  shuttingDown = true;
  if (activityTimer) clearInterval(activityTimer);
  habits?.dispose();
  updater?.dispose();
  void ctx.close().finally(() => app.quit());
});
