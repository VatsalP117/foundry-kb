import { chmodSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { z } from 'zod';
import {
  ClaudeCliProvider,
  createProvider,
  extractJson,
  flattenMessages,
  generateStructured,
  MockProvider,
  OpenAICompatibleProvider,
  profileFromPreset,
  StructuredOutputError,
  PRESET_DEFAULTS,
  LlmError
} from '../src/index.js';
import { startMockOpenAi } from './mockOpenAiServer.js';
import { tempDir } from './helpers.js';

describe('OpenAI-compatible provider (real openai SDK against a local mock server)', () => {
  let server: Awaited<ReturnType<typeof startMockOpenAi>>;
  beforeAll(async () => {
    server = await startMockOpenAi({ reply: (b) => `echo:${(b.messages as Array<{ content: string }>).at(-1)?.content}` });
  });
  afterAll(() => server.close());

  const provider = (): OpenAICompatibleProvider =>
    new OpenAICompatibleProvider({
      profile: profileFromPreset('custom', {
        id: 'p1',
        baseURL: `${server.baseURL}/`,
        chatModel: 'model-a',
        embeddingModel: 'embed-1',
        headers: { 'X-Custom': 'yes' }
      }),
      apiKey: 'sk-test-123',
      maxRetries: 0
    });

  it('discovers models via GET /models (sorted, de-duplicated)', async () => {
    expect(await provider().listModels()).toEqual(['model-a', 'model-b']);
  });

  it('sends bearer key + custom headers and returns chat content', async () => {
    const reply = await provider().chat([{ role: 'user', content: 'hello' }], { json: true, temperature: 0 });
    expect(reply).toBe('echo:hello');
    const req = server.requests.filter((r) => r.path === '/v1/chat/completions').at(-1)!;
    expect(req.headers.authorization).toBe('Bearer sk-test-123');
    expect(req.headers['x-custom']).toBe('yes');
    expect(req.body).toMatchObject({ model: 'model-a', temperature: 0, response_format: { type: 'json_object' } });
  });

  it('streams token deltas', async () => {
    const parts: string[] = [];
    for await (const p of provider().streamChat([{ role: 'user', content: 'stream me please' }])) parts.push(p);
    expect(parts.length).toBeGreaterThan(1);
    expect(parts.join('')).toBe('echo:stream me please');
  });

  it('embeds in input order as Float32Array', async () => {
    const vecs = await provider().embed(['a', 'bbbb', 'cc']);
    expect(vecs).toHaveLength(3);
    expect(vecs[0]).toBeInstanceOf(Float32Array);
    expect(vecs[0]!.length).toBe(8);
    expect(vecs[1]![0]).toBeCloseTo((4 % 7) / 7, 6);
  });

  it('testConnection reports models + reply', async () => {
    const res = await provider().testConnection();
    expect(res.ok).toBe(true);
    expect(res.models).toContain('model-a');
    expect(res.reply).toMatch(/pong/);
  });

  it('wraps HTTP failures in LlmError with status', async () => {
    const p = new OpenAICompatibleProvider({
      profile: profileFromPreset('custom', { id: 'bad', baseURL: `${server.baseURL}/nope`, chatModel: 'x' }),
      maxRetries: 0
    });
    await expect(p.listModels()).rejects.toMatchObject({ name: 'LlmError', status: 404 });
    const conn = await p.testConnection();
    expect(conn.ok).toBe(false);
  });

  it('fills presets and never needs a vendor-specific code path', () => {
    const ollama = profileFromPreset('ollama', { id: 'o' });
    expect(ollama.baseURL).toBe('http://localhost:11434/v1');
    expect(ollama.embeddingModel).toBe('nomic-embed-text');
    expect(createProvider({ profile: ollama }).kind).toBe('openai-compatible');
    expect(createProvider({ profile: profileFromPreset('claude-cli', { id: 'c' }) }).kind).toBe('claude-cli');
    expect(Object.keys(PRESET_DEFAULTS)).toEqual(['openai', 'openrouter', 'opencode-go', 'ollama', 'lmstudio', 'custom', 'claude-cli']);
  });

  it('opencode-go preset sends a stable per-instance x-opencode-session header', async () => {
    const make = (headers: Record<string, string> = {}): OpenAICompatibleProvider =>
      new OpenAICompatibleProvider({
        profile: profileFromPreset('opencode-go', { id: 'og', baseURL: server.baseURL, headers }),
        apiKey: 'sk-go',
        maxRetries: 0
      });
    const sessionOf = (): string => server.requests.filter((r) => r.path === '/v1/chat/completions').at(-1)!.headers['x-opencode-session'] as string;
    const a = make();
    await a.chat([{ role: 'user', content: 'one' }]);
    const first = sessionOf();
    expect(first).toMatch(/^foundry-kb-[0-9a-f-]{36}$/);
    await a.chat([{ role: 'user', content: 'two' }]);
    expect(sessionOf()).toBe(first);
    await make().chat([{ role: 'user', content: 'three' }]);
    expect(sessionOf()).not.toBe(first);
    await make({ 'X-OpenCode-Session': 'pinned' }).chat([{ role: 'user', content: 'four' }]);
    expect(sessionOf()).toBe('pinned');
    expect(PRESET_DEFAULTS['opencode-go']).toMatchObject({ requiresKey: true, chatModel: 'deepseek-v4.1-flash' });
  });

  it('requires a chat model before chatting', async () => {
    const p = new OpenAICompatibleProvider({ profile: profileFromPreset('lmstudio', { id: 'lm', baseURL: server.baseURL }) });
    await expect(p.chat([{ role: 'user', content: 'x' }])).rejects.toBeInstanceOf(LlmError);
  });
});

describe('structured output', () => {
  const Schema = z.object({ answer: z.string(), score: z.number().int().min(0).max(10) });

  it('extracts JSON from fences and chatter', () => {
    expect(extractJson('```json\n{"a":1}\n```')).toEqual({ a: 1 });
    expect(extractJson('Sure! Here you go: {"a": {"b": [1,2]}} hope that helps')).toEqual({ a: { b: [1, 2] } });
    expect(() => extractJson('no json here')).toThrow();
  });

  it('includes the JSON Schema in the system prompt and uses JSON mode', async () => {
    const mock = new MockProvider({ responder: () => '{"answer":"ok","score":3}' });
    const res = await generateStructured({ provider: mock, schema: Schema, name: 'Grade', system: 'Grade it.', user: 'x' });
    expect(res.data).toEqual({ answer: 'ok', score: 3 });
    expect(res.attempts).toBe(1);
    expect(mock.calls[0]!.options.json).toBe(true);
    expect(mock.calls[0]!.messages[0]!.content).toContain('"score"');
  });

  it('repairs once by feeding the Zod error back', async () => {
    const replies = ['```json\n{"answer":"ok","score":42}\n```', '{"answer":"ok","score":9}'];
    const mock = new MockProvider({ responder: () => replies.shift() ?? '' });
    const res = await generateStructured({ provider: mock, schema: Schema, name: 'Grade', system: 's', user: 'u' });
    expect(res.data.score).toBe(9);
    expect(res.attempts).toBe(2);
    const repairTurn = mock.calls[1]!.messages.at(-1)!.content;
    expect(repairTurn).toContain('score');
    expect(repairTurn).toContain('Grade');
    expect(mock.calls[1]!.messages.at(-2)!.role).toBe('assistant');
  });

  it('gives up after one repair with StructuredOutputError', async () => {
    const mock = new MockProvider({ responder: () => 'not json at all' });
    const err = await generateStructured({ provider: mock, schema: Schema, name: 'Grade', system: 's', user: 'u' }).catch((e) => e);
    expect(err).toBeInstanceOf(StructuredOutputError);
    expect((err as StructuredOutputError).attempts).toHaveLength(2);
    expect(mock.calls).toHaveLength(2);
  });

  it('falls back to plain mode when the server rejects response_format', async () => {
    const server = await startMockOpenAi({ rejectJsonMode: true, reply: () => '{"answer":"plain","score":1}' });
    try {
      const p = new OpenAICompatibleProvider({
        profile: profileFromPreset('custom', { id: 'p', baseURL: server.baseURL, chatModel: 'm' }),
        maxRetries: 0
      });
      const res = await generateStructured({ provider: p, schema: Schema, name: 'Grade', system: 's', user: 'u' });
      expect(res.data.answer).toBe('plain');
      expect(res.usedJsonMode).toBe(false);
    } finally {
      await server.close();
    }
  });
});

describe('claude CLI bridge', () => {
  it('flattens messages and parses `claude -p --output-format json` output', async () => {
    const { dir, cleanup } = tempDir();
    try {
      const fake = path.join(dir, 'fake-claude');
      // Echo argv and stdin length back as the CLI's JSON envelope.
      writeFileSync(
        fake,
        `#!/usr/bin/env node
let input = '';
process.stdin.on('data', (d) => (input += d));
process.stdin.on('end', () => {
  process.stdout.write(JSON.stringify({ type: 'result', subtype: 'success', is_error: false, result: 'args=' + process.argv.slice(2).join(' ') + ' | ' + input.split('\\n')[0] }));
});
`
      );
      chmodSync(fake, 0o755);
      const cli = new ClaudeCliProvider({ command: fake });
      const out = await cli.chat([
        { role: 'system', content: 'Be brief.' },
        { role: 'user', content: 'hi' }
      ]);
      expect(out).toBe('args=-p --output-format json | <instructions>');
      expect(cli.supportsEmbeddings).toBe(false);
      await expect(cli.embed()).rejects.toBeInstanceOf(LlmError);
      expect((await cli.testConnection()).ok).toBe(true);

      const missing = new ClaudeCliProvider({ command: path.join(dir, 'does-not-exist') });
      expect((await missing.testConnection()).ok).toBe(false);
    } finally {
      cleanup();
    }
  });

  it('flattenMessages keeps multi-turn structure', () => {
    const text = flattenMessages([
      { role: 'system', content: 'S' },
      { role: 'user', content: 'U1' },
      { role: 'assistant', content: 'A1' },
      { role: 'user', content: 'U2' }
    ]);
    expect(text).toContain('<instructions>\nS\n</instructions>');
    expect(text).toContain('<assistant>\nA1\n</assistant>');
    expect(text.trim().endsWith('Respond to the final user message.')).toBe(true);
  });
});
