/** Provider-agnostic LLM interfaces shared by every in-app AI workflow. */

export type ChatRole = 'system' | 'user' | 'assistant';

export interface ChatMessage {
  role: ChatRole;
  content: string;
}

export interface ChatOptions {
  /** Override the profile's chat model. */
  model?: string;
  temperature?: number;
  maxTokens?: number;
  /** Ask for `response_format: { type: 'json_object' }` where supported. */
  json?: boolean;
  signal?: AbortSignal;
}

export interface ConnectionTestResult {
  ok: boolean;
  latencyMs: number;
  /** Models reported by `/models`, when available. */
  models?: string[];
  /** Short reply from a 1-token chat probe, when a chat model is configured. */
  reply?: string;
  error?: string;
}

export interface LlmProvider {
  /** Profile id (or a synthetic id for ad-hoc providers). */
  readonly id: string;
  readonly kind: 'openai-compatible' | 'claude-cli' | 'mock';
  readonly chatModel: string;
  readonly embeddingModel: string;
  readonly supportsEmbeddings: boolean;

  listModels(signal?: AbortSignal): Promise<string[]>;
  chat(messages: ChatMessage[], options?: ChatOptions): Promise<string>;
  /** Stream text deltas. */
  streamChat(messages: ChatMessage[], options?: ChatOptions): AsyncIterable<string>;
  embed(texts: string[], options?: { model?: string; signal?: AbortSignal }): Promise<Float32Array[]>;
  testConnection(signal?: AbortSignal): Promise<ConnectionTestResult>;
}

export class LlmError extends Error {
  constructor(
    message: string,
    readonly status?: number,
    override readonly cause?: unknown
  ) {
    super(message);
    this.name = 'LlmError';
  }
}
