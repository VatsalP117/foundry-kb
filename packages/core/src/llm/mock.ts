import { slugify } from '../vault/schema.js';
import { NEW_SOURCE_CITATION, type IngestPlanInput } from './prompts.js';
import type { ChatMessage, ChatOptions, ConnectionTestResult, LlmProvider } from './types.js';

/**
 * Deterministic offline provider for tests, CI and the zero-config smoke test.
 * Not a real model: it produces plausible structured output from simple heuristics.
 */

export type MockResponder = (messages: ChatMessage[], options: ChatOptions) => string | Promise<string>;

export interface MockProviderOptions {
  id?: string;
  chatModel?: string;
  embeddingModel?: string;
  responder?: MockResponder;
  /** Embedding dimension for the built-in hashing embedder (default 128). */
  dims?: number;
  models?: string[];
}

export class MockProvider implements LlmProvider {
  readonly kind = 'mock' as const;
  readonly id: string;
  readonly chatModel: string;
  readonly embeddingModel: string;
  readonly supportsEmbeddings = true;
  readonly calls: Array<{ messages: ChatMessage[]; options: ChatOptions }> = [];
  embedCalls = 0;
  private readonly responder: MockResponder;
  private readonly dims: number;
  private readonly models: string[];

  constructor(options: MockProviderOptions = {}) {
    this.id = options.id ?? 'mock';
    this.chatModel = options.chatModel ?? 'mock-chat';
    this.embeddingModel = options.embeddingModel ?? 'mock-embed';
    this.responder = options.responder ?? heuristicResponder;
    this.dims = options.dims ?? 128;
    this.models = options.models ?? [this.chatModel, this.embeddingModel];
  }

  listModels(): Promise<string[]> {
    return Promise.resolve([...this.models]);
  }

  async chat(messages: ChatMessage[], options: ChatOptions = {}): Promise<string> {
    this.calls.push({ messages: messages.map((m) => ({ ...m })), options });
    return this.responder(messages, options);
  }

  async *streamChat(messages: ChatMessage[], options: ChatOptions = {}): AsyncIterable<string> {
    const text = await this.chat(messages, options);
    for (const piece of text.match(/\S+\s*/g) ?? []) yield piece;
  }

  embed(texts: string[]): Promise<Float32Array[]> {
    this.embedCalls++;
    return Promise.resolve(texts.map((t) => hashEmbedding(t, this.dims)));
  }

  testConnection(): Promise<ConnectionTestResult> {
    return Promise.resolve({ ok: true, latencyMs: 0, models: [...this.models], reply: 'pong' });
  }
}

const STOPWORDS = new Set(
  'a an and are as at be but by for from has have how in is it its of on or that the this to was were what when where which why will with you your'.split(
    ' '
  )
);

export function tokenize(text: string): string[] {
  return (text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []).filter((t) => t.length > 1 && !STOPWORDS.has(t));
}

/** Feature-hashing bag-of-words embedding (L2-normalized). Deterministic, dependency-free. */
export function hashEmbedding(text: string, dims = 128): Float32Array {
  const v = new Float32Array(dims);
  for (const token of tokenize(text)) {
    let h = 2166136261;
    for (let i = 0; i < token.length; i++) h = Math.imul(h ^ token.charCodeAt(i), 16777619);
    const idx = (h >>> 0) % dims;
    v[idx] = (v[idx] ?? 0) + ((h >>> 31) & 1 ? -1 : 1);
  }
  let norm = 0;
  for (const x of v) norm += x * x;
  norm = Math.sqrt(norm) || 1;
  for (let i = 0; i < dims; i++) v[i] = (v[i] ?? 0) / norm;
  return v;
}

function sentences(text: string): string[] {
  return text
    .replace(/[#>*_`]/g, ' ')
    .split(/(?<=[.!?])\s+/)
    .map((s) => s.replace(/\s+/g, ' ').trim())
    .filter((s) => s.length > 40 && s.length < 400);
}

/**
 * Heuristic stand-in for the IngestPlan LLM call: merge into the top candidate
 * when the source shares vocabulary with it, otherwise create a new concept.
 */
export function heuristicIngestResponder(messages: ChatMessage[]): string {
  const user = [...messages].reverse().find((m) => m.role === 'user')?.content ?? '';
  // Repair turns re-send the original prompt as an earlier user message.
  const prompt = messages.find((m) => m.role === 'user' && m.content.includes('## New source'))?.content ?? user;
  const title = /^title: (.+)$/m.exec(prompt)?.[1]?.trim() ?? 'Untitled';
  const body = /```text\n([\s\S]*?)\n```/.exec(prompt)?.[1] ?? '';
  const domains = (/## Learner's domains\n(.+)/.exec(prompt)?.[1] ?? '').split(',').map((d) => d.trim()).filter(Boolean);
  const candidates = [...prompt.matchAll(/^### ([a-z0-9-]+) — (.+)\ndomain: ([^;]+); kind: ([a-z-]+); layer: ([a-z]+)/gm)].map((m) => ({
    id: m[1] as string,
    title: m[2] as string,
    domain: (m[3] as string).trim(),
    kind: m[4] as string,
    layer: m[5] as string
  }));
  const questionIds = [...prompt.matchAll(/^- (q-[a-z0-9-]+): (.+)$/gm)].map((m) => ({ id: m[1] as string, title: m[2] as string }));

  const sourceTokens = new Set(tokenize(`${title} ${body}`));
  const overlap = (text: string): number => tokenize(text).filter((t) => sourceTokens.has(t)).length;
  const top = candidates[0];
  const merge = top !== undefined && overlap(top.title) >= 2;
  const facts = sentences(body);
  const synthesis = (facts.length ? facts.slice(0, 2) : [`${title}.`]).map((s) => `${s} ${NEW_SOURCE_CITATION}`);
  const drill = {
    prompt: `In your own words: what problem does "${merge && top ? top.title : title}" solve, and what trade-off does it introduce?`,
    rubric: [facts[0] ?? title, 'Names the core trade-off explicitly']
  };

  const plan: IngestPlanInput = {
    source: {
      title,
      why_saved: facts[0] ? `Explains: ${facts[0].slice(0, 160)}` : '',
      key_excerpts: facts.slice(0, 2)
    },
    concepts: [
      merge && top
        ? {
            action: 'merge',
            concept_id: top.id,
            title: top.title,
            domain: top.domain,
            secondary_domains: [],
            kind: top.kind as 'mental-model',
            layer: top.layer as 'internals',
            new_synthesis: synthesis,
            nuances: facts[2] ? [`**New source adds:** ${facts[2]} ${NEW_SOURCE_CITATION}`] : [],
            links: candidates.slice(1, 3).map((c) => c.id),
            drills: [drill]
          }
        : {
            action: 'create',
            concept_id: slugify(title, 60),
            title,
            domain: domains[0] ?? 'GENERAL',
            secondary_domains: [],
            kind: 'mental-model',
            layer: 'internals',
            new_synthesis: synthesis,
            nuances: [],
            links: candidates.slice(0, 2).map((c) => c.id),
            drills: [drill]
          }
    ],
    matched_questions: questionIds
      .filter((q) => overlap(q.title) >= 2)
      .slice(0, 2)
      .map((q) => ({ question_id: q.id, evidence_note: `Related to "${title}"` }))
  };
  return JSON.stringify(plan);
}

/**
 * Offline Feynman grader: a rubric point counts as "nailed" when the answer
 * shares at least half of its key terms.
 */
export function heuristicFeynmanResponder(messages: ChatMessage[]): string {
  const prompt = messages.find((m) => m.role === 'user' && m.content.includes("## Learner's explanation"))?.content ?? '';
  const rubric = [...(/## Rubric\n([\s\S]*?)\n\n## /.exec(prompt)?.[1] ?? '').matchAll(/^- (.+)$/gm)].map((m) => m[1] as string);
  const answer = /## Learner's explanation\n```text\n([\s\S]*?)\n```/.exec(prompt)?.[1] ?? '';
  const answerTokens = new Set(tokenize(answer));
  const nailed: string[] = [];
  const missed: string[] = [];
  for (const point of rubric) {
    const terms = tokenize(point);
    const hit = terms.filter((t) => answerTokens.has(t)).length;
    (terms.length && hit / terms.length >= 0.5 ? nailed : missed).push(point);
  }
  const ratio = rubric.length ? nailed.length / rubric.length : 0;
  const suggestedRating = ratio >= 0.99 ? 'easy' : ratio >= 0.5 ? 'good' : ratio > 0 ? 'hard' : 'again';
  return JSON.stringify({
    nailed,
    missed,
    suggestedRating,
    conciseCorrection: missed.length ? `Remember: ${missed[0]}` : ''
  });
}

/** Offline Open Question synthesizer: stitches the first synthesis bullet of each candidate concept. */
export function heuristicQuestionResponder(messages: ChatMessage[]): string {
  const prompt = messages.find((m) => m.role === 'user' && m.content.includes('## Question\n'))?.content ?? '';
  const question = /## Question\n(.+)/.exec(prompt)?.[1] ?? '';
  const qTokens = new Set(tokenize(question));
  const blocks = [...prompt.matchAll(/^### ([a-z0-9-]+) — (.+)\n[\s\S]*?(?=^### |$(?![\s\S]))/gm)].map((m) => ({
    id: m[1] as string,
    title: m[2] as string,
    bullet: /^- (?!.*Nuances)(.+)$/m.exec(m[0])?.[1] ?? ''
  }));
  const relevant = blocks.filter((b) => tokenize(`${b.title} ${b.bullet}`).some((t) => qTokens.has(t)));
  const used = (relevant.length ? relevant : blocks).slice(0, 3);
  const answer = used.length
    ? used.map((b) => `[[${b.id}]]: ${b.bullet.replace(/\s*\[S\d+\]/g, '')}`).join(' ')
    : 'Not enough evidence in the vault yet.';
  return JSON.stringify({
    working_answer: answer,
    confidence: Math.min(90, 20 + used.length * 20),
    open_gaps: ['Validate this against a primary source or a small experiment.'],
    evidence_concepts: used.map((b) => b.id)
  });
}

/** Dispatch to the right offline heuristic based on the system prompt. */
export function heuristicResponder(messages: ChatMessage[], options: ChatOptions = {}): string {
  const system = messages.find((m) => m.role === 'system')?.content ?? '';
  if (system.includes('Feynman recall grader')) return heuristicFeynmanResponder(messages);
  if (system.includes('Open Question synthesizer')) return heuristicQuestionResponder(messages);
  if (system.includes('"Ask My Vault"')) return heuristicAskResponder(messages);
  if (system.includes('Weekly Synthesis Digest')) return heuristicDigestResponder(messages);
  void options;
  return heuristicIngestResponder(messages);
}

/** Offline "Ask My Vault": answers from the first retrieved concept with its citations. */
export function heuristicAskResponder(messages: ChatMessage[]): string {
  const system = messages.find((m) => m.role === 'system')?.content ?? '';
  const block = /^### \[\[([a-z0-9-]+)\]\] — (.+?) \(/m.exec(system);
  if (!block) return "Your vault doesn't cover this yet — try ingesting a source about it.";
  const bullets = [...system.slice(block.index).matchAll(/^- (.+)$/gm)].slice(0, 2).map((m) => m[1] as string);
  return [`From your vault, [[${block[1]}]] (${block[2]}) is the closest match.`, '', ...bullets.map((b) => `- ${b}`)].join('\n');
}

/** Offline digest writer. */
export function heuristicDigestResponder(messages: ChatMessage[]): string {
  const prompt = messages.find((m) => m.role === 'user' && m.content.includes('## Concepts touched this week'))?.content ?? '';
  const week = /## Week (\S+)/.exec(prompt)?.[1] ?? 'this week';
  const touched = [...prompt.matchAll(/^### ([a-z0-9-]+) — (.+?) \(/gm)].map((m) => ({ id: m[1] as string, title: m[2] as string }));
  const older = [...prompt.matchAll(/^- ([a-z0-9-]+): /gm)].map((m) => m[1] as string);
  const first = touched[0];
  return JSON.stringify({
    title: first ? `Week ${week}: ${first.title}` : `Week ${week}`,
    highlights: touched.slice(0, 3).map((t) => `Deepened [[${t.id}]] — ${t.title}.`),
    connections: first && older[0] ? [{ insight: `${first.title} shares failure modes with ${older[0]}.`, concepts: [first.id, older[0]] }] : [],
    blind_spots: ['Most new claims rest on a single source.'],
    project_prompt: first ? `Build a tiny benchmark that demonstrates the core trade-off in "${first.title}" and write up what surprised you.` : 'Write a one-page essay on what you learned.'
  });
}
