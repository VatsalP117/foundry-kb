import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  embedStale,
  hybridSearch,
  ingest,
  MockProvider,
  NEW_SOURCE_CITATION,
  openFoundry,
  type FoundryContext,
  type IngestPlanInput,
  type IngestTraceEvent
} from '../src/index.js';
import { FIXED_NOW, tempDir } from './helpers.js';
import { startMockOpenAi } from './mockOpenAiServer.js';
import { createProvider, heuristicIngestResponder, profileFromPreset, type ChatMessage } from '../src/index.js';

const FIXTURE = path.resolve(import.meta.dirname, '../fixtures/sample-article.html');

let ctx: FoundryContext;
let cleanup: () => void;
const now = (): Date => FIXED_NOW;

beforeEach(async () => {
  const t = tempDir();
  cleanup = t.cleanup;
  ctx = await openFoundry({ vaultPath: path.join(t.dir, 'vault'), seed: true, now });
});

afterEach(async () => {
  await ctx.close();
  cleanup();
});

const deps = (extra: Partial<Parameters<typeof ingest>[1]> = {}): Parameters<typeof ingest>[1] => ({
  vault: ctx.vault,
  db: ctx.db,
  indexer: ctx.indexer,
  now,
  ...extra
});

describe('ingest pipeline', () => {
  it('ingests a local .html file and merges it into the matching Living Concept', async () => {
    const llm = new MockProvider();
    const before = ctx.vault.readConcept('lsm-vs-btree');
    const trace: IngestTraceEvent[] = [];

    const res = await ingest(
      { sourceType: 'html', filePath: FIXTURE, userTake: 'Range scans get no help from Bloom filters at all.' },
      deps({ chat: llm, embedder: llm, onTrace: (e) => trace.push(e) })
    );

    expect(res.status).toBe('ingested');
    expect(res.merged).toEqual(['lsm-vs-btree']);
    expect(res.created).toEqual([]);
    expect(res.warnings).toEqual([]);
    expect(res.commit).toMatch(/^[0-9a-f]{7,40}$/);

    // Raw snapshot archived verbatim (scripts and all — it's never rendered unsandboxed).
    expect(res.rawPath).toBe(`raw/${res.sourceId}.html`);
    expect(readFileSync(ctx.vault.absolute(res.rawPath!), 'utf8')).toBe(readFileSync(FIXTURE, 'utf8'));

    // Source file: clean markdown, linked to the concept.
    const source = ctx.vault.readSource(res.sourceId);
    expect(source.source_type).toBe('html');
    expect(source.concepts).toEqual(['lsm-vs-btree']);
    expect(source.clean_text).toContain('false negatives are impossible');
    expect(source.clean_text).not.toContain('Sponsored');
    expect(source.why_saved).toBe('Range scans get no help from Bloom filters at all.');

    // Concept merged: original take preserved, new take appended, new bullets cite [S4].
    const after = ctx.vault.readConcept('lsm-vs-btree');
    expect(after.sources).toEqual([...before.sources, res.sourceId]);
    expect(after.delta.startsWith(before.delta)).toBe(true);
    expect(after.delta).toContain('Range scans get no help');
    expect(after.synthesis.slice(0, before.synthesis.length)).toEqual(before.synthesis);
    const added = after.synthesis.slice(before.synthesis.length);
    expect(added.length).toBeGreaterThan(0);
    expect(added.every((b) => b.endsWith('[S4]'))).toBe(true);
    expect(after.synthesis.join('\n')).not.toContain(NEW_SOURCE_CITATION);
    expect(after.drills.length).toBe(before.drills.length + 1);
    expect(res.drillsAdded).toEqual(['drill-lsm-vs-btree-1']);
    expect(after.updated_at).toBe(FIXED_NOW.toISOString());

    // Index + FSRS + vectors updated, searchable immediately.
    expect(ctx.db.prepare(`SELECT COUNT(*) n FROM drills WHERE id = 'drill-lsm-vs-btree-1'`).get()).toEqual({ n: 1 });
    expect(ctx.db.prepare('SELECT COUNT(*) n FROM embeddings').get()).toMatchObject({ n: expect.any(Number) });
    const hits = await hybridSearch(ctx.db, 'prefix bloom filters range scans', { types: ['source'] });
    expect(hits.hits[0]?.entityId).toBe(res.sourceId);

    // Git: one clean commit containing exactly the written files.
    const status = await ctx.vault.git.status();
    expect(status.clean).toBe(true);
    expect(status.lastCommit?.message).toContain('ingest: Bloom Filters and LSM-Tree Read Amplification');

    // Trace covers every step in order.
    const steps = [...new Set(trace.map((t) => t.step))];
    expect(steps).toEqual(['extract', 'snapshot', 'candidates', 'plan', 'apply', 'write', 'index', 'embed', 'commit']);
  });

  it('creates a new concept from pasted text, linking an open question', async () => {
    const llm = new MockProvider();
    const text = `# Consistent Hashing for Sharded Caches

Consistent hashing maps both keys and nodes onto a ring so that adding or removing a node only remaps the keys between it and its neighbour. Virtual nodes spread each physical node over many ring positions to smooth out load imbalance across the cluster. Rendezvous hashing is an alternative that picks the node with the highest hash score for each key without maintaining a ring.`;
    const res = await ingest({ sourceType: 'text', content: text, capturedVia: 'mcp-claude-code' }, deps({ chat: llm }));
    expect(res.status).toBe('ingested');
    expect(res.created).toEqual(['consistent-hashing-for-sharded-caches']);
    expect(res.rawPath).toBeNull();
    const c = ctx.vault.readConcept('consistent-hashing-for-sharded-caches');
    expect(c.maturity).toBe('captured');
    expect(c.delta).toBe('');
    expect(c.sources).toEqual([res.sourceId]);
    expect(c.synthesis[0]).toMatch(/\[S1\]$/);
    expect(ctx.vault.readSource(res.sourceId).captured_via).toBe('mcp-claude-code');
  });

  it('pre-synthesized plans skip the LLM entirely (MCP zero-duplicate-cost path)', async () => {
    const llm = new MockProvider();
    const plan: IngestPlanInput = {
      source: { title: 'Postgres HOT updates in practice', key_excerpts: ['HOT updates need free space on the same page.'] },
      concepts: [
        {
          action: 'merge',
          concept_id: 'postgres-mvcc',
          title: 'Postgres MVCC, Tuple Visibility & Vacuum',
          domain: 'DATABASES',
          kind: 'mental-model',
          new_synthesis: [`Lowering fillfactor leaves room on each page so updates can stay HOT. ${NEW_SOURCE_CITATION}`],
          nuances: [`**Fillfactor trade-off:** more HOT updates, but a larger table on disk. ${NEW_SOURCE_CITATION}`],
          links: ['wal-durability', 'does-not-exist'],
          drills: [{ prompt: 'Why does lowering fillfactor increase the share of HOT updates?', rubric: ['Free space on page', 'No index entry needed'] }]
        }
      ],
      matched_questions: [{ question_id: 'q-pgvector-vs-dedicated', evidence_note: 'Embedding churn → HOT matters' }]
    };
    const res = await ingest(
      { sourceType: 'chat', content: 'Long chat transcript about fillfactor…', preSynthesized: plan, capturedVia: 'mcp-claude' },
      deps({ chat: llm })
    );
    expect(llm.calls).toHaveLength(0);
    expect(res.merged).toEqual(['postgres-mvcc']);
    expect(res.questionsLinked).toEqual(['q-pgvector-vs-dedicated']);
    const c = ctx.vault.readConcept('postgres-mvcc');
    expect(c.synthesis.at(-1)).toBe('Lowering fillfactor leaves room on each page so updates can stay HOT. [S3]');
    expect(c.links).not.toContain('does-not-exist');
    expect(c.questions).toContain('q-pgvector-vs-dedicated');
    expect(ctx.vault.readSource(res.sourceId).title).toBe('Long chat transcript about fillfactor…');
  });

  it('dry run returns previews and writes nothing', async () => {
    const llm = new MockProvider();
    const filesBefore = ctx.vault.listFiles().length;
    const res = await ingest({ sourceType: 'html', filePath: FIXTURE, dryRun: true }, deps({ chat: llm }));
    expect(res.status).toBe('preview');
    expect(res.commit).toBeNull();
    expect(Object.keys(res.previews ?? {})).toContain('concepts/lsm-vs-btree.md');
    expect(res.previews?.['concepts/lsm-vs-btree.md']).toContain('[S4]');
    expect(ctx.vault.listFiles().length).toBe(filesBefore);
    expect(existsSync(ctx.vault.absolute(res.sourcePath))).toBe(false);
    expect((await ctx.vault.git.status()).clean).toBe(true);
  });

  it('captures the source without synthesis when no LLM is configured', async () => {
    const res = await ingest({ sourceType: 'html', filePath: FIXTURE }, deps());
    expect(res.status).toBe('captured');
    expect(res.plan).toBeNull();
    expect(res.warnings[0]).toMatch(/no chat provider/);
    expect(ctx.vault.readSource(res.sourceId).concepts).toEqual([]);
    expect(res.commit).not.toBeNull();
  });

  it('keeps the source when the model output is unusable after one repair', async () => {
    const llm = new MockProvider({ responder: () => '{"nope": true}' });
    const res = await ingest({ sourceType: 'text', content: 'Some note about queues and retries.' }, deps({ chat: llm }));
    expect(llm.calls).toHaveLength(2); // first attempt + 1 repair
    expect(res.status).toBe('captured');
    expect(res.warnings[0]).toMatch(/synthesis failed/);
  });

  it('treats "create" of an existing id as a merge (never clobbers a concept)', async () => {
    const plan: IngestPlanInput = {
      source: { title: 'WAL note' },
      concepts: [
        { action: 'create', concept_id: 'wal-durability', title: 'WAL', domain: 'DATABASES', kind: 'reference', new_synthesis: ['x [NEW]'] }
      ]
    };
    const before = ctx.vault.readConcept('wal-durability');
    const res = await ingest({ sourceType: 'text', content: 'WAL note', preSynthesized: plan }, deps());
    const after = ctx.vault.readConcept('wal-durability');
    expect(res.merged).toEqual(['wal-durability']);
    expect(after.kind).toBe(before.kind);
    expect(after.delta).toBe(before.delta);
    expect(res.warnings[0]).toMatch(/already exists/);
  });

  it('source ids never collide and raw snapshots are immutable', async () => {
    const a = await ingest({ sourceType: 'html', filePath: FIXTURE }, deps());
    const b = await ingest({ sourceType: 'html', filePath: FIXTURE }, deps());
    expect(b.sourceId).toBe(`${a.sourceId}-2`);
    expect(b.rawPath).not.toBe(a.rawPath);
    expect(() => ctx.vault.writeRawArtifact(path.basename(a.rawPath!), 'x')).toThrow(/immutable/);
  });

  it('rejects empty requests with a Zod error', async () => {
    await expect(ingest({ sourceType: 'text' } as never, deps())).rejects.toThrow(/content, filePath or url/);
  });

  it('fetches URLs through the injected fetch and records origin_url', async () => {
    const html = readFileSync(FIXTURE, 'utf8');
    const fakeFetch = (async (url: string | URL | Request) => {
      const res = new Response(html, { headers: { 'content-type': 'text/html' } });
      Object.defineProperty(res, 'url', { value: String(url) });
      return res;
    }) as typeof fetch;
    const res = await ingest({ sourceType: 'url', url: 'https://storage.example.com/bloom' }, deps({ fetch: fakeFetch, chat: new MockProvider() }));
    const s = ctx.vault.readSource(res.sourceId);
    expect(s.origin_url).toBe('https://storage.example.com/bloom');
    expect(s.raw_file).toBe(`raw/${res.sourceId}.html`);
  });
});

describe('ingest over HTTP with the real openai SDK', () => {
  it('runs the full pipeline against an OpenAI-compatible server (chat JSON mode + embeddings)', async () => {
    const server = await startMockOpenAi({
      reply: (body) => heuristicIngestResponder(body.messages as ChatMessage[]),
      dims: 16
    });
    try {
      const provider = createProvider({
        profile: profileFromPreset('custom', { id: 'http', baseURL: server.baseURL, chatModel: 'test-chat', embeddingModel: 'test-embed' }),
        apiKey: 'sk-x',
        maxRetries: 0
      });
      const res = await ingest({ sourceType: 'html', filePath: FIXTURE }, deps({ chat: provider, embedder: provider }));
      expect(res.status).toBe('ingested');
      expect(res.merged).toEqual(['lsm-vs-btree']);
      const chatReq = server.requests.find((r) => r.path === '/v1/chat/completions')!;
      expect(chatReq.body).toMatchObject({ model: 'test-chat', response_format: { type: 'json_object' } });
      const sys = (chatReq.body!.messages as ChatMessage[])[0]!.content;
      expect(sys).toContain('IngestPlan');
      expect(server.requests.some((r) => r.path === '/v1/embeddings')).toBe(true);
      const stored = ctx.db.prepare(`SELECT model, dims FROM embeddings WHERE entity_id = 'lsm-vs-btree'`).get();
      expect(stored).toEqual({ model: 'test-embed', dims: 16 });
    } finally {
      await server.close();
    }
  });
});

describe('embedding backfill', () => {
  it('embeds all entities once, then only stale ones', async () => {
    const llm = new MockProvider();
    const first = await embedStale({ db: ctx.db, vault: ctx.vault, embedder: llm });
    expect(first.embedded).toBe(10 + 18 + 3);
    const second = await embedStale({ db: ctx.db, vault: ctx.vault, embedder: llm });
    expect(second.embedded).toBe(0);
    // Semantic search now works through the hybrid path.
    const res = await hybridSearch(ctx.db, 'kv cache paged attention', {
      types: ['concept'],
      embeddingModel: llm.embeddingModel,
      embed: async (q) => (await llm.embed([q]))[0]!
    });
    expect(res.mode).toBe('hybrid');
    expect(res.hits[0]?.entityId).toBe('kv-cache-paged');
  });
});
