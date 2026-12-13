import { createProvider, providersFromEnv, type LlmProvider, type VaultConfig } from '@foundry/core';
import { getSecret } from './secrets.js';

/**
 * Resolve the in-app chat + embedding providers:
 * FOUNDRY_LLM_* environment variables (developer override) → the vault's active
 * provider profiles, with API keys decrypted from the Keychain-backed secret store.
 */

export interface AppProviders {
  chat: LlmProvider | null;
  embedder: LlmProvider | null;
  source: 'env' | 'settings' | 'none';
}

export function resolveAppProviders(config: VaultConfig, env: NodeJS.ProcessEnv = process.env): AppProviders {
  if (env.FOUNDRY_LLM_PRESET || env.FOUNDRY_LLM_BASE_URL) {
    const p = providersFromEnv(env, config);
    return { chat: p.chat, embedder: p.embedder, source: 'env' };
  }
  const chatProfile = config.providers.find((p) => p.id === config.activeChatProfileId);
  const embedProfile = config.providers.find((p) => p.id === (config.activeEmbeddingProfileId ?? config.activeChatProfileId));
  const chat = chatProfile ? safeCreate(chatProfile.id, () => createProvider({ profile: chatProfile, apiKey: getSecret(`provider:${chatProfile.id}`) })) : null;
  let embedder: LlmProvider | null = null;
  if (embedProfile?.embeddingModel) {
    embedder =
      embedProfile.id === chatProfile?.id && chat
        ? chat
        : safeCreate(embedProfile.id, () => createProvider({ profile: embedProfile, apiKey: getSecret(`provider:${embedProfile.id}`) }));
  }
  if (embedder && !embedder.supportsEmbeddings) embedder = null;
  return { chat, embedder, source: chat || embedder ? 'settings' : 'none' };
}

function safeCreate(id: string, fn: () => LlmProvider): LlmProvider | null {
  try {
    return fn();
  } catch (err) {
    console.error(`[foundry] provider ${id} unavailable: ${(err as Error).message}`);
    return null;
  }
}
