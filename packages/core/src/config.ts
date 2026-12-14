import { existsSync, mkdirSync, readFileSync, writeFileSync, renameSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';
import { z } from 'zod';

/**
 * Vault location + non-secret vault preferences (`.foundry/config.json`).
 * API keys NEVER live here: the desktop app stores them via Electron safeStorage.
 */

export const DEFAULT_VAULT_DIRNAME = 'FoundryVault';
export const FOUNDRY_DIR = '.foundry';
export const INDEX_DB_FILE = 'index.sqlite';
export const CONFIG_FILE = 'config.json';
export const FSRS_STATE_FILE = 'fsrs-state.json';

/** Resolve the vault root: explicit arg → `FOUNDRY_VAULT_PATH` → `~/FoundryVault`. */
export function resolveVaultPath(explicit?: string, env: NodeJS.ProcessEnv = process.env): string {
  const raw = explicit ?? env.FOUNDRY_VAULT_PATH ?? path.join(homedir(), DEFAULT_VAULT_DIRNAME);
  const expanded = raw.startsWith('~') ? path.join(homedir(), raw.slice(1)) : raw;
  return path.resolve(expanded);
}

export interface VaultPaths {
  root: string;
  foundryDir: string;
  indexDb: string;
  config: string;
  fsrsState: string;
  concepts: string;
  sources: string;
  raw: string;
  questions: string;
  digests: string;
}

export function vaultPaths(root: string): VaultPaths {
  const foundryDir = path.join(root, FOUNDRY_DIR);
  return {
    root,
    foundryDir,
    indexDb: path.join(foundryDir, INDEX_DB_FILE),
    config: path.join(foundryDir, CONFIG_FILE),
    fsrsState: path.join(foundryDir, FSRS_STATE_FILE),
    concepts: path.join(root, 'concepts'),
    sources: path.join(root, 'sources'),
    raw: path.join(root, 'raw'),
    questions: path.join(root, 'questions'),
    digests: path.join(root, 'digests')
  };
}

// ---------------------------------------------------------------------------
// LLM provider profiles (non-secret parts only)
// ---------------------------------------------------------------------------

export const PROVIDER_PRESETS = ['openai', 'openrouter', 'opencode-go', 'ollama', 'lmstudio', 'custom', 'claude-cli'] as const;
export const ProviderPresetSchema = z.enum(PROVIDER_PRESETS);
export type ProviderPreset = z.infer<typeof ProviderPresetSchema>;

export const ProviderProfileSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  preset: ProviderPresetSchema,
  baseURL: z.string().default(''),
  chatModel: z.string().default(''),
  embeddingModel: z.string().default(''),
  /** Extra non-secret HTTP headers (e.g. OpenRouter `HTTP-Referer`). */
  headers: z.record(z.string(), z.string()).default({}),
  /** Whether a secret key is stored for this profile in the OS keychain. */
  hasApiKey: z.boolean().default(false),
  /** Optional override for the `claude` binary used by the CLI bridge. */
  cliPath: z.string().optional()
});
export type ProviderProfile = z.infer<typeof ProviderProfileSchema>;

export const VaultConfigSchema = z.object({
  version: z.literal(1).default(1),
  domains: z.array(z.string().min(1)).default(['DATABASES', 'SYSTEMS', 'BACKEND', 'AI / LLMs']),
  providers: z.array(ProviderProfileSchema).default([]),
  activeChatProfileId: z.string().nullable().default(null),
  activeEmbeddingProfileId: z.string().nullable().default(null),
  git: z
    .object({
      autoCommit: z.boolean().default(true),
      authorName: z.string().default('Foundry KB'),
      authorEmail: z.string().default('foundry-kb@localhost')
    })
    .prefault({}),
  questions: z
    .object({
      /** Re-synthesize an open question's working answer when an ingest links new evidence to it. */
      autoResynthesize: z.boolean().default(true)
    })
    .prefault({}),
  ingest: z
    .object({
      maxDrillsPerConcept: z.number().int().min(0).max(5).default(3),
      candidateConcepts: z.number().int().min(1).max(20).default(5)
    })
    .prefault({})
});
export type VaultConfig = z.infer<typeof VaultConfigSchema>;

export function defaultVaultConfig(): VaultConfig {
  return VaultConfigSchema.parse({});
}

export function loadVaultConfig(root: string): VaultConfig {
  const file = vaultPaths(root).config;
  if (!existsSync(file)) return defaultVaultConfig();
  const raw: unknown = JSON.parse(readFileSync(file, 'utf8'));
  return VaultConfigSchema.parse(raw);
}

export function saveVaultConfig(root: string, config: VaultConfig): void {
  const { config: file, foundryDir } = vaultPaths(root);
  mkdirSync(foundryDir, { recursive: true });
  writeFileAtomic(file, `${JSON.stringify(VaultConfigSchema.parse(config), null, 2)}\n`);
}

/** Write via temp file + rename so readers (watcher, MCP server) never see partial files. */
export function writeFileAtomic(file: string, content: string | Buffer): void {
  mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
  writeFileSync(tmp, content);
  renameSync(tmp, file);
}
