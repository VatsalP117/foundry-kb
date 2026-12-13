import { spawn } from 'node:child_process';
import { LlmError, type ChatMessage, type ChatOptions, type ConnectionTestResult, type LlmProvider } from './types.js';

/**
 * Optional bridge to a locally installed, already-authenticated `claude` CLI:
 *   claude -p --output-format json   (prompt on stdin)
 * Chat only — embeddings are not available (search falls back to BM25 or a
 * separately configured embedding profile).
 */

export interface ClaudeCliOptions {
  id?: string;
  /** Binary to run (default `claude`). */
  command?: string;
  /** Extra args appended after the defaults. */
  extraArgs?: string[];
  timeoutMs?: number;
  env?: NodeJS.ProcessEnv;
}

interface ClaudeJsonResult {
  type?: string;
  subtype?: string;
  is_error?: boolean;
  result?: string;
}

/** Flatten a chat transcript into one prompt for `claude -p`. */
export function flattenMessages(messages: ChatMessage[]): string {
  const system = messages.filter((m) => m.role === 'system').map((m) => m.content.trim());
  const turns = messages.filter((m) => m.role !== 'system');
  const parts: string[] = [];
  if (system.length) parts.push(`<instructions>\n${system.join('\n\n')}\n</instructions>`);
  if (turns.length === 1 && turns[0]?.role === 'user') {
    parts.push(turns[0].content.trim());
  } else {
    parts.push(
      turns.map((m) => `<${m.role}>\n${m.content.trim()}\n</${m.role}>`).join('\n\n'),
      'Respond to the final user message.'
    );
  }
  return parts.join('\n\n');
}

export class ClaudeCliProvider implements LlmProvider {
  readonly kind = 'claude-cli' as const;
  readonly id: string;
  readonly chatModel = 'claude-cli';
  readonly embeddingModel = '';
  readonly supportsEmbeddings = false;
  private readonly command: string;
  private readonly extraArgs: string[];
  private readonly timeoutMs: number;
  private readonly env: NodeJS.ProcessEnv | undefined;

  constructor(options: ClaudeCliOptions = {}) {
    this.id = options.id ?? 'claude-cli';
    this.command = options.command ?? 'claude';
    this.extraArgs = options.extraArgs ?? [];
    this.timeoutMs = options.timeoutMs ?? 300_000;
    this.env = options.env;
  }

  listModels(): Promise<string[]> {
    return Promise.resolve(['claude-cli']);
  }

  chat(messages: ChatMessage[], options: ChatOptions = {}): Promise<string> {
    let prompt = flattenMessages(messages);
    if (options.json) prompt += '\n\nReturn ONLY a JSON object, with no prose and no code fences.';
    return new Promise((resolve, reject) => {
      const child = spawn(this.command, ['-p', '--output-format', 'json', ...this.extraArgs], {
        stdio: ['pipe', 'pipe', 'pipe'],
        env: this.env ?? process.env
      });
      let stdout = '';
      let stderr = '';
      const timer = setTimeout(() => {
        child.kill('SIGTERM');
        reject(new LlmError(`claude CLI timed out after ${this.timeoutMs}ms`));
      }, this.timeoutMs);
      const onAbort = (): void => {
        child.kill('SIGTERM');
        reject(new LlmError('claude CLI call aborted'));
      };
      options.signal?.addEventListener('abort', onAbort, { once: true });
      child.stdout.on('data', (d: Buffer) => (stdout += d.toString()));
      child.stderr.on('data', (d: Buffer) => (stderr += d.toString()));
      child.on('error', (err) => {
        clearTimeout(timer);
        reject(new LlmError(`could not run "${this.command}": ${err.message}`, undefined, err));
      });
      child.on('close', (code) => {
        clearTimeout(timer);
        options.signal?.removeEventListener('abort', onAbort);
        if (code !== 0) {
          reject(new LlmError(`claude CLI exited with code ${code}: ${stderr.trim() || stdout.trim()}`));
          return;
        }
        try {
          const parsed = JSON.parse(stdout) as ClaudeJsonResult;
          if (parsed.is_error) reject(new LlmError(`claude CLI error: ${parsed.result ?? 'unknown'}`));
          else resolve(parsed.result ?? '');
        } catch {
          resolve(stdout.trim()); // older CLIs may print plain text
        }
      });
      child.stdin.end(prompt);
    });
  }

  async *streamChat(messages: ChatMessage[], options: ChatOptions = {}): AsyncIterable<string> {
    yield await this.chat(messages, options);
  }

  embed(): Promise<Float32Array[]> {
    return Promise.reject(new LlmError('the claude CLI bridge does not provide embeddings'));
  }

  async testConnection(): Promise<ConnectionTestResult> {
    const started = performance.now();
    try {
      const reply = await this.chat([{ role: 'user', content: 'Reply with the single word: pong' }]);
      return { ok: true, latencyMs: Math.round(performance.now() - started), reply: reply.trim(), models: ['claude-cli'] };
    } catch (err) {
      return { ok: false, latencyMs: Math.round(performance.now() - started), error: (err as Error).message };
    }
  }
}
