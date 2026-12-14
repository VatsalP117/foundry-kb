import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';
import { app, BrowserWindow, clipboard, dialog, ipcMain } from 'electron';
import {
  createProvider,
  PRESET_DEFAULTS,
  rebuildIndex,
  ProviderPresetSchema,
  ProviderProfileSchema,
  slugify,
  type FoundryContext,
  type ProviderProfile
} from '@foundry/core';
import { z } from 'zod';
import { IPC, type McpSetup, type ProfileActionResult, type RebuildIndexUiResult, type SettingsInfo } from '../shared/api.js';
import { resolveAppProviders } from './providers.js';
import { getSecret, hasSecret, secretBackend, secretsAvailable, setSecret } from './secrets.js';

/** 06 / Settings: provider profiles, Keychain-held API keys, vault location, MCP setup. */

const secretId = (profileId: string): string => `provider:${profileId}`;

const ProfileDraftSchema = z.object({
  id: z.string().max(80).optional(),
  name: z.string().trim().min(1).max(80),
  preset: ProviderPresetSchema,
  baseURL: z.string().trim().max(500).default(''),
  chatModel: z.string().trim().max(200).default(''),
  embeddingModel: z.string().trim().max(200).default(''),
  headers: z.record(z.string(), z.string()).default({}),
  cliPath: z.string().trim().max(500).optional()
});
type ProfileDraft = z.infer<typeof ProfileDraftSchema>;

/** `undefined` = keep the stored key; `null` / '' = remove it; string = replace it. */
const ApiKeyArgSchema = z.string().max(1000).nullable().optional();

export function userSettingsFile(): string {
  return path.join(app.getPath('userData'), 'settings.json');
}

/** Machine-level settings (not in the vault): vault location + habit preferences. */
export interface UserSettings {
  vaultPath?: string;
  prefs?: Record<string, unknown>;
  /** YYYY-MM-DD of the last daily review reminder shown. */
  lastReminderDay?: string;
}

export function readUserSettings(): UserSettings {
  try {
    const f = userSettingsFile();
    return existsSync(f) ? (JSON.parse(readFileSync(f, 'utf8')) as UserSettings) : {};
  } catch {
    return {};
  }
}

export function writeUserSettings(next: Partial<UserSettings>): void {
  const f = userSettingsFile();
  mkdirSync(path.dirname(f), { recursive: true });
  writeFileSync(f, `${JSON.stringify({ ...readUserSettings(), ...next }, null, 2)}\n`);
}

function toProfile(draft: ProfileDraft, id: string): ProviderProfile {
  if (draft.preset !== 'claude-cli' && !/^https?:\/\//i.test(draft.baseURL)) throw new Error('Base URL must start with http:// or https://');
  return ProviderProfileSchema.parse({ ...draft, id, hasApiKey: hasSecret(secretId(id)) });
}

/** Resolve the key for an ad-hoc (possibly unsaved) profile: explicit → stored → none. */
function keyFor(id: string | undefined, apiKey: string | null | undefined): string | null {
  if (typeof apiKey === 'string' && apiKey.length > 0) return apiKey;
  return id ? getSecret(secretId(id)) : null;
}

/** How an MCP host should launch the stdio server for this vault. */
export function mcpSetup(vaultPath: string): McpSetup {
  const env = { FOUNDRY_VAULT_PATH: vaultPath };
  let command: string;
  let args: string[];
  let launchEnv: Record<string, string>;
  if (app.isPackaged) {
    // The app binary doubles as Node: no separate Node.js install needed.
    command = process.execPath;
    args = [path.join(app.getAppPath(), 'out/main/mcp.js')];
    launchEnv = { ELECTRON_RUN_AS_NODE: '1', ...env };
  } else {
    command = 'node';
    // Dev / source checkout: find the monorepo's built MCP server above the app.
    let dir = app.getAppPath();
    let entry = path.resolve(dir, '../../packages/mcp-server/dist/index.js');
    for (let i = 0; i < 6; i++) {
      const candidate = path.join(dir, 'packages/mcp-server/dist/index.js');
      if (existsSync(candidate)) {
        entry = candidate;
        break;
      }
      dir = path.dirname(dir);
    }
    args = [entry];
    launchEnv = env;
  }
  const json = JSON.stringify({ mcpServers: { 'foundry-kb': { command, args, env: launchEnv } } }, null, 2);
  const q = (s: string): string => (/^[\w./:@=+-]+$/.test(s) ? s : `'${s.replace(/'/g, `'\\''`)}'`);
  const claudeCode = [
    'claude mcp add foundry-kb',
    ...Object.entries(launchEnv).map(([k, v]) => `-e ${k}=${q(v)}`),
    '--',
    q(command),
    ...args.map(q)
  ].join(' ');
  return { command, args, env: launchEnv, json, claudeCode, packaged: app.isPackaged };
}

export function registerSettingsIpc({ ctx, broadcast }: { ctx: FoundryContext; broadcast: (channel: string, payload: unknown) => void }): void {
  const handle = (channel: string, fn: (...args: unknown[]) => unknown): void => {
    ipcMain.handle(channel, (_e, ...args: unknown[]) => fn(...args));
  };
  // .foundry/config.json is part of the vault (non-secret): commit it like any other edit.
  const changed = async (message: string): Promise<void> => {
    if (ctx.vault.config().git.autoCommit) {
      await ctx.vault.git.commit(`settings: ${message}`, ['.foundry/config.json']).catch((err: Error) => console.error('[foundry] settings commit:', err.message));
    }
    broadcast(IPC.evVaultChanged, { reason: 'edit' });
  };

  handle(IPC.settingsGet, async (): Promise<SettingsInfo> => {
    const config = ctx.vault.config();
    const home = homedir();
    const envOverride = process.env.FOUNDRY_LLM_PRESET || process.env.FOUNDRY_LLM_BASE_URL
      ? `FOUNDRY_LLM_PRESET=${process.env.FOUNDRY_LLM_PRESET ?? 'custom'}${process.env.FOUNDRY_LLM_MODEL ? ` · ${process.env.FOUNDRY_LLM_MODEL}` : ''}`
      : null;
    return {
      vaultPath: ctx.vault.root,
      vaultDisplay: ctx.vault.root.startsWith(home) ? `~${ctx.vault.root.slice(home.length)}` : ctx.vault.root,
      vaultFromEnv: Boolean(process.env.FOUNDRY_VAULT_PATH),
      git: await ctx.vault.git.status(),
      providers: config.providers.map((p) => ({ ...p, hasApiKey: hasSecret(secretId(p.id)) })),
      activeChatProfileId: config.activeChatProfileId,
      activeEmbeddingProfileId: config.activeEmbeddingProfileId,
      envOverride,
      secrets: { available: secretsAvailable(), backend: secretBackend() },
      presets: PRESET_DEFAULTS,
      mcp: mcpSetup(ctx.vault.root)
    };
  });

  handle(IPC.settingsSaveProfile, async (rawDraft: unknown, rawKey: unknown): Promise<ProfileActionResult> => {
    try {
      const draft = ProfileDraftSchema.parse(rawDraft);
      const apiKey = ApiKeyArgSchema.parse(rawKey);
      const config = ctx.vault.config();
      let id = draft.id && config.providers.some((p) => p.id === draft.id) ? draft.id : '';
      if (!id) {
        const base = slugify(draft.name, 40);
        id = base;
        for (let n = 2; config.providers.some((p) => p.id === id); n++) id = `${base}-${n}`;
      }
      // Store the secret first so a Keychain failure never leaves a half-saved profile.
      if (apiKey !== undefined) setSecret(secretId(id), apiKey);
      const profile = toProfile(draft, id);
      const providers = config.providers.some((p) => p.id === id)
        ? config.providers.map((p) => (p.id === id ? profile : p))
        : [...config.providers, profile];
      ctx.vault.saveConfig({
        ...config,
        providers,
        // The first profile becomes active automatically.
        activeChatProfileId: config.activeChatProfileId ?? id,
        activeEmbeddingProfileId: config.activeEmbeddingProfileId ?? (profile.embeddingModel ? id : null)
      });
      await changed(`provider ${id} saved`);
      return { ok: true, profile };
    } catch (err) {
      return { ok: false, error: (err as Error).message };
    }
  });

  handle(IPC.settingsDeleteProfile, async (rawId: unknown): Promise<ProfileActionResult> => {
    const id = z.string().min(1).parse(rawId);
    const config = ctx.vault.config();
    setSecret(secretId(id), null);
    ctx.vault.saveConfig({
      ...config,
      providers: config.providers.filter((p) => p.id !== id),
      activeChatProfileId: config.activeChatProfileId === id ? null : config.activeChatProfileId,
      activeEmbeddingProfileId: config.activeEmbeddingProfileId === id ? null : config.activeEmbeddingProfileId
    });
    await changed(`provider ${id} removed`);
    return { ok: true };
  });

  handle(IPC.settingsSetActive, async (rawChat: unknown, rawEmbed: unknown): Promise<ProfileActionResult> => {
    const chat = z.string().nullable().parse(rawChat);
    const embed = z.string().nullable().parse(rawEmbed);
    const config = ctx.vault.config();
    const known = (id: string | null): boolean => id === null || config.providers.some((p) => p.id === id);
    if (!known(chat) || !known(embed)) return { ok: false, error: 'unknown profile' };
    ctx.vault.saveConfig({ ...config, activeChatProfileId: chat, activeEmbeddingProfileId: embed });
    await changed(`active chat → ${chat ?? 'none'}, embeddings → ${embed ?? 'none'}`);
    return { ok: true };
  });

  handle(IPC.settingsFetchModels, async (rawDraft: unknown, rawKey: unknown) => {
    try {
      const draft = ProfileDraftSchema.parse(rawDraft);
      const provider = createProvider({ profile: toProfile(draft, draft.id ?? 'draft'), apiKey: keyFor(draft.id, ApiKeyArgSchema.parse(rawKey)), timeoutMs: 15_000 });
      const models = await provider.listModels();
      return { ok: true, models };
    } catch (err) {
      return { ok: false, error: (err as Error).message };
    }
  });

  handle(IPC.settingsTest, async (rawDraft: unknown, rawKey: unknown) => {
    try {
      const draft = ProfileDraftSchema.parse(rawDraft);
      const provider = createProvider({ profile: toProfile(draft, draft.id ?? 'draft'), apiKey: keyFor(draft.id, ApiKeyArgSchema.parse(rawKey)), timeoutMs: 20_000 });
      const res = await provider.testConnection();
      // Also probe embeddings when an embedding model is set.
      if (res.ok && draft.embeddingModel && provider.supportsEmbeddings) {
        try {
          const [v] = await provider.embed(['foundry connection test']);
          return { ...res, embeddingDims: v?.length ?? 0 };
        } catch (err) {
          return { ...res, ok: false, error: `chat OK, embeddings failed: ${(err as Error).message}` };
        }
      }
      return res;
    } catch (err) {
      return { ok: false, latencyMs: 0, error: (err as Error).message };
    }
  });

  handle(IPC.settingsChooseVault, async () => {
    const win = BrowserWindow.getFocusedWindow();
    const opts = {
      title: 'Choose your Foundry vault folder',
      defaultPath: ctx.vault.root,
      properties: ['openDirectory' as const, 'createDirectory' as const]
    };
    const res = win ? await dialog.showOpenDialog(win, opts) : await dialog.showOpenDialog(opts);
    const picked = res.canceled ? undefined : res.filePaths[0];
    if (!picked || path.resolve(picked) === ctx.vault.root) return { changed: false };
    writeUserSettings({ vaultPath: picked });
    // Reopen everything (DB, watcher, MCP poller) on the new vault.
    setTimeout(() => {
      app.relaunch();
      app.exit(0);
    }, 300);
    return { changed: true, path: picked };
  });

  let rebuilding = false;
  handle(IPC.settingsRebuildIndex, async (): Promise<RebuildIndexUiResult> => {
    if (rebuilding) return { ok: false, error: 'a rebuild is already running' };
    rebuilding = true;
    try {
      const { embedder } = resolveAppProviders(ctx.vault.config());
      const res = await rebuildIndex(ctx, { embedder });
      broadcast(IPC.evVaultChanged, { reason: 'edit' });
      return { ok: true, ...res };
    } catch (err) {
      return { ok: false, error: (err as Error).message };
    } finally {
      rebuilding = false;
    }
  });

  handle(IPC.clipboardWrite, (text: unknown) => {
    clipboard.writeText(z.string().max(100_000).parse(text));
  });
}
