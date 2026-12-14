import { PROVIDER_PRESETS, type ProviderPreset, type VaultConfig } from '../config.js';
import { createProvider, PRESET_DEFAULTS, profileFromPreset } from './provider.js';
import type { LlmProvider } from './types.js';

/**
 * Resolve chat + embedding providers outside the desktop app (MCP server, CLI scripts).
 *
 * Priority: FOUNDRY_LLM_* environment variables → the vault's active profiles in
 * `.foundry/config.json` (keys come from FOUNDRY_LLM_API_KEY / FOUNDRY_EMBED_API_KEY,
 * because keychain secrets are only readable by the desktop app).
 */

export interface ResolvedProviders {
  chat: LlmProvider | null;
  embedder: LlmProvider | null;
  /** Human-readable description for logs. */
  label: string;
}

/** Parse FOUNDRY_LLM_HEADERS (a JSON object of non-secret extra headers). */
function headersFromEnv(raw: string | undefined): Record<string, string> {
  if (!raw) return {};
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new Error('FOUNDRY_LLM_HEADERS must be a JSON object of header → value');
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed) || Object.values(parsed).some((v) => typeof v !== 'string')) {
    throw new Error('FOUNDRY_LLM_HEADERS must be a JSON object of header → value');
  }
  return parsed as Record<string, string>;
}

export function providersFromEnv(env: NodeJS.ProcessEnv = process.env, config?: VaultConfig): ResolvedProviders {
  const presetRaw = env.FOUNDRY_LLM_PRESET ?? (env.FOUNDRY_LLM_BASE_URL ? 'custom' : '');
  let chat: LlmProvider | null = null;

  if (presetRaw) {
    if (!(PROVIDER_PRESETS as readonly string[]).includes(presetRaw)) throw new Error(`unknown FOUNDRY_LLM_PRESET "${presetRaw}"`);
    const profile = profileFromPreset(presetRaw as ProviderPreset, {
      id: 'env',
      ...(env.FOUNDRY_LLM_BASE_URL ? { baseURL: env.FOUNDRY_LLM_BASE_URL } : {}),
      ...(env.FOUNDRY_LLM_MODEL ? { chatModel: env.FOUNDRY_LLM_MODEL } : {}),
      ...(env.FOUNDRY_EMBED_MODEL !== undefined ? { embeddingModel: env.FOUNDRY_EMBED_MODEL } : {}),
      ...(env.FOUNDRY_CLAUDE_CLI ? { cliPath: env.FOUNDRY_CLAUDE_CLI } : {}),
      ...(env.FOUNDRY_LLM_HEADERS ? { headers: { ...PRESET_DEFAULTS[presetRaw as ProviderPreset].defaultHeaders, ...headersFromEnv(env.FOUNDRY_LLM_HEADERS) } } : {})
    });
    chat = createProvider({ profile, apiKey: env.FOUNDRY_LLM_API_KEY ?? null });
  } else if (config?.activeChatProfileId) {
    const profile = config.providers.find((p) => p.id === config.activeChatProfileId);
    if (profile && (profile.preset === 'claude-cli' || !PRESET_DEFAULTS[profile.preset].requiresKey || env.FOUNDRY_LLM_API_KEY)) {
      chat = createProvider({ profile, apiKey: env.FOUNDRY_LLM_API_KEY ?? null });
    }
  }

  let embedder: LlmProvider | null = chat?.supportsEmbeddings ? chat : null;
  if (env.FOUNDRY_EMBED_BASE_URL) {
    embedder = createProvider({
      profile: profileFromPreset('custom', { id: 'env-embed', baseURL: env.FOUNDRY_EMBED_BASE_URL, embeddingModel: env.FOUNDRY_EMBED_MODEL ?? '' }),
      apiKey: env.FOUNDRY_EMBED_API_KEY ?? env.FOUNDRY_LLM_API_KEY ?? null
    });
  } else if (!presetRaw && config?.activeEmbeddingProfileId) {
    const profile = config.providers.find((p) => p.id === config.activeEmbeddingProfileId);
    if (profile && profile.embeddingModel && (!PRESET_DEFAULTS[profile.preset].requiresKey || env.FOUNDRY_EMBED_API_KEY)) {
      embedder = createProvider({ profile, apiKey: env.FOUNDRY_EMBED_API_KEY ?? null });
    }
  }
  if (embedder && !embedder.supportsEmbeddings) embedder = null;

  const label = chat
    ? `${chat.kind} · chat=${chat.chatModel || '(none)'} · embed=${embedder?.embeddingModel || '(none: BM25 only)'}`
    : 'none (capture-only ingest, BM25 search)';
  return { chat, embedder, label };
}
