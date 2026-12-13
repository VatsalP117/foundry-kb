import { createServer, type IncomingMessage, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';

export interface RecordedRequest {
  method: string;
  path: string;
  headers: IncomingMessage['headers'];
  body: Record<string, unknown> | null;
}

export interface MockServerOptions {
  models?: string[];
  /** Chat reply (non-streaming and streaming). Can depend on the request body. */
  reply?: (body: Record<string, unknown>) => string;
  rejectJsonMode?: boolean;
  dims?: number;
}

/** Minimal OpenAI-compatible HTTP server for exercising the real `openai` SDK. */
export async function startMockOpenAi(options: MockServerOptions = {}): Promise<{
  baseURL: string;
  requests: RecordedRequest[];
  close: () => Promise<void>;
}> {
  const requests: RecordedRequest[] = [];
  const server: Server = createServer((req, res) => {
    let raw = '';
    req.on('data', (c: Buffer) => (raw += c.toString()));
    req.on('end', () => {
      const body = raw ? (JSON.parse(raw) as Record<string, unknown>) : null;
      const path = (req.url ?? '').replace(/\?.*$/, '');
      requests.push({ method: req.method ?? 'GET', path, headers: req.headers, body });
      const json = (status: number, payload: unknown): void => {
        res.writeHead(status, { 'content-type': 'application/json' });
        res.end(JSON.stringify(payload));
      };

      if (req.method === 'GET' && path === '/v1/models') {
        json(200, {
          object: 'list',
          data: (options.models ?? ['model-b', 'model-a']).map((id) => ({ id, object: 'model', created: 0, owned_by: 'test' }))
        });
        return;
      }
      if (req.method === 'POST' && path === '/v1/chat/completions' && body) {
        if (options.rejectJsonMode && body.response_format) {
          json(400, { error: { message: "Invalid parameter: 'response_format' is not supported by this model", type: 'invalid_request_error' } });
          return;
        }
        const text = options.reply ? options.reply(body) : 'pong';
        if (body.stream) {
          res.writeHead(200, { 'content-type': 'text/event-stream' });
          const pieces = text.match(/.{1,4}/gs) ?? [];
          for (const p of pieces) {
            res.write(`data: ${JSON.stringify({ id: 'c1', object: 'chat.completion.chunk', created: 0, model: body.model, choices: [{ index: 0, delta: { content: p }, finish_reason: null }] })}\n\n`);
          }
          res.write(`data: ${JSON.stringify({ id: 'c1', object: 'chat.completion.chunk', created: 0, model: body.model, choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] })}\n\n`);
          res.end('data: [DONE]\n\n');
          return;
        }
        json(200, {
          id: 'c1',
          object: 'chat.completion',
          created: 0,
          model: body.model,
          choices: [{ index: 0, message: { role: 'assistant', content: text }, finish_reason: 'stop' }],
          usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 }
        });
        return;
      }
      if (req.method === 'POST' && path === '/v1/embeddings' && body) {
        const input = Array.isArray(body.input) ? (body.input as string[]) : [String(body.input)];
        const dims = options.dims ?? 8;
        json(200, {
          object: 'list',
          model: body.model,
          data: input
            .map((t, index) => ({
              object: 'embedding',
              index,
              embedding: Array.from({ length: dims }, (_, i) => ((t.length + i) % 7) / 7)
            }))
            .reverse(), // out of order on purpose: the client must sort by index
          usage: { prompt_tokens: 1, total_tokens: 1 }
        });
        return;
      }
      json(404, { error: { message: `no route ${req.method} ${path}` } });
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  return {
    baseURL: `http://127.0.0.1:${port}/v1`,
    requests,
    close: () => new Promise((resolve) => server.close(() => resolve()))
  };
}
