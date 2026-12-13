import { z } from 'zod';
import { LlmError, type ChatMessage, type ChatOptions, type LlmProvider } from './types.js';

/**
 * Resilient structured output for providers that may not support strict
 * `json_schema` response formats:
 *   1. JSON mode (`json_object`) + the JSON Schema spelled out in the system prompt
 *   2. code-fence stripping + JSON.parse + zod.safeParse
 *   3. one automatic repair retry that feeds the validation error back to the model
 * If the server rejects JSON mode (HTTP 400/404/422), we transparently retry without it.
 */

export class StructuredOutputError extends Error {
  constructor(
    message: string,
    readonly attempts: Array<{ raw: string; error: string }>
  ) {
    super(message);
    this.name = 'StructuredOutputError';
  }
}

export interface StructuredRequest<T> {
  provider: LlmProvider;
  schema: z.ZodType<T>;
  /** Short schema name used in the instructions, e.g. "IngestPlan". */
  name: string;
  system: string;
  user: string;
  /** Extra prior turns (e.g. chat history) inserted between system and user. */
  history?: ChatMessage[];
  /** Number of repair retries after the first attempt (default 1). */
  maxRepairs?: number;
  options?: Omit<ChatOptions, 'json'>;
}

export interface StructuredResult<T> {
  data: T;
  attempts: number;
  raw: string;
  usedJsonMode: boolean;
}

/** Extract the first JSON object/array from model output (handles ```json fences and chatter). */
export function extractJson(text: string): unknown {
  const trimmed = text.trim();
  const fence = /```(?:json|JSON)?\s*\n?([\s\S]*?)```/.exec(trimmed);
  const candidates = [fence?.[1], trimmed].filter((c): c is string => typeof c === 'string');
  for (const c of candidates) {
    try {
      return JSON.parse(c.trim());
    } catch {
      // try slicing to the outermost braces
      const start = c.search(/[{[]/);
      const open = start >= 0 ? c[start] : undefined;
      const end = open === '[' ? c.lastIndexOf(']') : c.lastIndexOf('}');
      if (start >= 0 && end > start) {
        try {
          return JSON.parse(c.slice(start, end + 1));
        } catch {
          // fall through
        }
      }
    }
  }
  throw new Error('no valid JSON object found in model output');
}

export function schemaInstructions<T>(schema: z.ZodType<T>, name: string): string {
  let jsonSchema: unknown;
  try {
    jsonSchema = z.toJSONSchema(schema, { io: 'input', unrepresentable: 'any' });
  } catch {
    jsonSchema = { type: 'object' };
  }
  return [
    `You must respond with a single JSON object named ${name} that validates against this JSON Schema:`,
    '```json',
    JSON.stringify(jsonSchema),
    '```',
    'Output ONLY the JSON object. No prose, no Markdown fences, no comments.'
  ].join('\n');
}

function formatZodError(error: z.ZodError): string {
  return error.issues
    .slice(0, 12)
    .map((i) => `- ${i.path.length ? i.path.join('.') : '(root)'}: ${i.message}`)
    .join('\n');
}

function isJsonModeUnsupported(err: unknown): boolean {
  return err instanceof LlmError && (err.status === 400 || err.status === 404 || err.status === 422) && /response_format|json/i.test(err.message);
}

export async function generateStructured<T>(req: StructuredRequest<T>): Promise<StructuredResult<T>> {
  const maxRepairs = req.maxRepairs ?? 1;
  const messages: ChatMessage[] = [
    { role: 'system', content: `${req.system.trim()}\n\n${schemaInstructions(req.schema, req.name)}` },
    ...(req.history ?? []),
    { role: 'user', content: req.user }
  ];
  const attempts: Array<{ raw: string; error: string }> = [];
  let useJsonMode = true;

  for (let attempt = 0; attempt <= maxRepairs; attempt++) {
    let raw: string;
    try {
      raw = await req.provider.chat(messages, { ...req.options, json: useJsonMode });
    } catch (err) {
      if (useJsonMode && isJsonModeUnsupported(err)) {
        useJsonMode = false;
        raw = await req.provider.chat(messages, { ...req.options, json: false });
      } else {
        throw err;
      }
    }

    let error: string;
    try {
      const parsed = req.schema.safeParse(extractJson(raw));
      if (parsed.success) return { data: parsed.data, attempts: attempt + 1, raw, usedJsonMode: useJsonMode };
      error = `The JSON did not match the ${req.name} schema:\n${formatZodError(parsed.error)}`;
    } catch (err) {
      error = `Your reply was not valid JSON (${(err as Error).message}).`;
    }
    attempts.push({ raw, error });
    messages.push(
      { role: 'assistant', content: raw },
      {
        role: 'user',
        content: `${error}\n\nReturn the corrected, complete ${req.name} JSON object only.`
      }
    );
  }

  throw new StructuredOutputError(
    `${req.name}: model output failed validation after ${attempts.length} attempt(s): ${attempts.at(-1)?.error ?? ''}`,
    attempts
  );
}
