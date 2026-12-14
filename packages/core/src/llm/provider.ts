import { randomUUID } from 'node:crypto';
import OpenAI, { APIError } from 'openai';
import { ProviderProfileSchema, type ProviderPreset, type ProviderProfile } from '../config.js';
import { ClaudeCliProvider } from './claudeCli.js';
import { LlmError, type ChatMessage, type ChatOptions, type ConnectionTestResult, type LlmProvider } from './types.js';

/**
 * OpenAI-compatible provider abstraction. Works with any server that speaks the
 * OpenAI REST dialect (OpenAI, OpenRouter, Ollama, LM Studio, LiteLLM, vLLM,
 * Groq, DeepSeek, Together, Fireworks, ...). Never hardcodes a vendor.
 */

export interface PresetDefaults {
  label: string;
  baseURL: string;
  chatModel: string;
  embeddingModel: string;
  /** Whether an API key is required. */
  requiresKey: boolean;
  /** Placeholder sent when no key is configured (some local servers want any non-empty value). */
  placeholderKey: string;
  defaultHeaders?: Record<string, string>;
  /**
   * Header that must carry a per-client session id (e.g. OpenCode Go's
   * `x-opencode-session`, used for routing / prompt-cache affinity). Filled with a
   * fresh id per provider instance unless the profile's headers set it explicitly.
   */
  sessionHeader?: string;
}

export const PRESET_DEFAULTS: Record<ProviderPreset, PresetDefaults> = {
  openai: {
    label: 'OpenAI',
    baseURL: 'https://api.openai.com/v1',
    chatModel: 'gpt-4.1-mini',
    embeddingModel: 'text-embedding-3-small',
    requiresKey: true,
    placeholderKey: ''
  },
  openrouter: {
    label: 'OpenRouter',
    baseURL: 'https://openrouter.ai/api/v1',
    chatModel: 'anthropic/claude-sonnet-4',
    embeddingModel: 'openai/text-embedding-3-small',
    requiresKey: true,
    placeholderKey: '',
    defaultHeaders: { 'X-Title': 'Foundry KB' }
  },
  'opencode-go': {
    label: 'OpenCode Go',
    baseURL: 'https://opencode.ai/inference/go/openai/v1',
    chatModel: 'deepseek-v4.1-flash',
    embeddingModel: 'qwen3-embedding-8b',
    requiresKey: true,
    placeholderKey: '',
    sessionHeader: 'x-opencode-session'
  },
  ollama: {
    label: 'Ollama (Local)',
    baseURL: 'http://localhost:11434/v1',
    chatModel: 'qwen2.5:14b',
    embeddingModel: 'nomic-embed-text',
    requiresKey: false,
    placeholderKey: 'ollama'
  },
  lmstudio: {
    label: 'LM Studio (Local)',
    baseURL: 'http://localhost:1234/v1',
    chatModel: '',
    embeddingModel: '',
    requiresKey: false,
    placeholderKey: 'lm-studio'
  },
  custom: {
    label: 'Custom OpenAI-Compatible',
    baseURL: '',
    chatModel: '',
    embeddingModel: '',
    requiresKey: false,
    placeholderKey: 'not-needed'
  },
  'claude-cli': {
    label: 'Claude CLI Bridge',
    baseURL: '',
    chatModel: 'claude-cli',
    embeddingModel: '',
    requiresKey: false,
    placeholderKey: ''
  }
};

/** Build a profile pre-filled from a preset. */
export function profileFromPreset(preset: ProviderPreset, overrides: Partial<ProviderProfile> & { id: string }): ProviderProfile {
  const d = PRESET_DEFAULTS[preset];
  return ProviderProfileSchema.parse({
    name: d.label,
    preset,
    baseURL: d.baseURL,
    chatModel: d.chatModel,
    embeddingModel: d.embeddingModel,
    headers: d.defaultHeaders ?? {},
    ...overrides
  });
}

/** A profile plus its secret (resolved at runtime from the OS keychain — never persisted in the vault). */
export interface ResolvedProviderConfig {
  profile: ProviderProfile;
  apiKey?: string | null;
  /** Injectable fetch (tests, proxies). */
  fetch?: typeof fetch;
  timeoutMs?: number;
  maxRetries?: number;
}

export function createProvider(config: ResolvedProviderConfig): LlmProvider {
  if (config.profile.preset === 'claude-cli') {
    return new ClaudeCliProvider({ id: config.profile.id, ...(config.profile.cliPath ? { command: config.profile.cliPath } : {}) });
  }
  return new OpenAICompatibleProvider(config);
}

function normalizeBaseURL(url: string): string {
  return url.trim().replace(/\/+$/, '');
}

export class OpenAICompatibleProvider implements LlmProvider {
  readonly kind = 'openai-compatible' as const;
  readonly id: string;
  readonly chatModel: string;
  readonly embeddingModel: string;
  readonly baseURL: string;
  private readonly client: OpenAI;

  constructor(config: ResolvedProviderConfig) {
    const { profile } = config;
    const preset = PRESET_DEFAULTS[profile.preset];
    this.id = profile.id;
    this.baseURL = normalizeBaseURL(profile.baseURL || preset.baseURL);
    if (!this.baseURL) throw new LlmError(`provider "${profile.name}" has no baseURL`);
    this.chatModel = profile.chatModel;
    this.embeddingModel = profile.embeddingModel;
    const apiKey = config.apiKey?.trim() || preset.placeholderKey || 'not-needed';
    this.client = new OpenAI({
      apiKey,
      baseURL: this.baseURL,
      defaultHeaders: buildHeaders(preset, profile.headers),
      timeout: config.timeoutMs ?? 120_000,
      maxRetries: config.maxRetries ?? 2,
      dangerouslyAllowBrowser: true,
      ...(config.fetch ? { fetch: config.fetch } : {})
    });
  }

  get supportsEmbeddings(): boolean {
    return this.embeddingModel.length > 0;
  }

  private model(options?: ChatOptions): string {
    const model = options?.model ?? this.chatModel;
    if (!model) throw new LlmError(`provider "${this.id}" has no chat model configured — use Fetch Models to pick one`);
    return model;
  }

  async listModels(signal?: AbortSignal): Promise<string[]> {
    try {
      const ids: string[] = [];
      for await (const m of this.client.models.list(signal ? { signal } : undefined)) ids.push(m.id);
      return [...new Set(ids)].sort((a, b) => a.localeCompare(b));
    } catch (err) {
      throw wrapError(err, 'list models');
    }
  }

  async chat(messages: ChatMessage[], options: ChatOptions = {}): Promise<string> {
    try {
      const completion = await this.client.chat.completions.create(
        {
          model: this.model(options),
          messages,
          ...(options.temperature !== undefined ? { temperature: options.temperature } : {}),
          ...(options.maxTokens !== undefined ? { max_tokens: options.maxTokens } : {}),
          ...(options.json ? { response_format: { type: 'json_object' as const } } : {})
        },
        options.signal ? { signal: options.signal } : undefined
      );
      return completion.choices[0]?.message?.content ?? '';
    } catch (err) {
      throw wrapError(err, 'chat completion');
    }
  }

  async *streamChat(messages: ChatMessage[], options: ChatOptions = {}): AsyncIterable<string> {
    let stream;
    try {
      stream = await this.client.chat.completions.create(
        {
          model: this.model(options),
          messages,
          stream: true,
          ...(options.temperature !== undefined ? { temperature: options.temperature } : {}),
          ...(options.maxTokens !== undefined ? { max_tokens: options.maxTokens } : {})
        },
        options.signal ? { signal: options.signal } : undefined
      );
    } catch (err) {
      throw wrapError(err, 'streaming chat');
    }
    try {
      for await (const chunk of stream) {
        const delta = chunk.choices[0]?.delta?.content;
        if (delta) yield delta;
      }
    } catch (err) {
      throw wrapError(err, 'streaming chat');
    }
  }

  async embed(texts: string[], options: { model?: string; signal?: AbortSignal } = {}): Promise<Float32Array[]> {
    const model = options.model ?? this.embeddingModel;
    if (!model) throw new LlmError(`provider "${this.id}" has no embedding model configured`);
    if (texts.length === 0) return [];
    const out: Float32Array[] = [];
    const BATCH = 64;
    try {
      for (let i = 0; i < texts.length; i += BATCH) {
        const batch = texts.slice(i, i + BATCH).map((t) => t.slice(0, 24_000) || ' ');
        const res = await this.client.embeddings.create(
          { model, input: batch, encoding_format: 'float' },
          options.signal ? { signal: options.signal } : undefined
        );
        const sorted = [...res.data].sort((a, b) => a.index - b.index);
        for (const d of sorted) out.push(Float32Array.from(d.embedding as number[]));
      }
      return out;
    } catch (err) {
      throw wrapError(err, 'embeddings');
    }
  }

  async testConnection(signal?: AbortSignal): Promise<ConnectionTestResult> {
    const started = performance.now();
    const elapsed = (): number => Math.round(performance.now() - started);
    let models: string[] | undefined;
    try {
      models = await this.listModels(signal);
    } catch (err) {
      // Some servers (or proxies) don't expose /models — fall through to a chat probe.
      if (!this.chatModel) return { ok: false, latencyMs: elapsed(), error: (err as Error).message };
    }
    if (!this.chatModel) return { ok: true, latencyMs: elapsed(), ...(models ? { models } : {}) };
    try {
      const reply = await this.chat([{ role: 'user', content: 'Reply with the single word: pong' }], {
        // Headroom for reasoning models, which spend tokens before emitting content.
        maxTokens: 64,
        temperature: 0,
        ...(signal ? { signal } : {})
      });
      return { ok: true, latencyMs: elapsed(), reply: reply.trim(), ...(models ? { models } : {}) };
    } catch (err) {
      return { ok: false, latencyMs: elapsed(), error: (err as Error).message, ...(models ? { models } : {}) };
    }
  }
}

/** Merge preset + profile headers, filling a preset's session header with a per-instance id when unset. */
export function buildHeaders(preset: PresetDefaults, profileHeaders: Record<string, string>): Record<string, string> {
  const headers: Record<string, string> = { ...(preset.defaultHeaders ?? {}), ...profileHeaders };
  const name = preset.sessionHeader;
  if (name && !Object.keys(headers).some((k) => k.toLowerCase() === name.toLowerCase())) {
    headers[name] = `foundry-kb-${randomUUID()}`;
  }
  return headers;
}

function wrapError(err: unknown, action: string): LlmError {
  if (err instanceof LlmError) return err;
  if (err instanceof APIError) {
    const status = typeof err.status === 'number' ? err.status : undefined;
    return new LlmError(`${action} failed${status ? ` (HTTP ${status})` : ''}: ${err.message}`, status, err);
  }
  return new LlmError(`${action} failed: ${(err as Error)?.message ?? String(err)}`, undefined, err);
}
