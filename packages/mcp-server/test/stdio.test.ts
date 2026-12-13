import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { openDatabase, Vault, NEW_SOURCE_CITATION, type DB } from '@foundry/core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { agentFromClientName } from '../src/server.js';

const SERVER = path.resolve(import.meta.dirname, '../dist/index.js');
const FIXTURE = path.resolve(import.meta.dirname, '../../core/fixtures/sample-article.html');

let dir: string;
let vaultPath: string;
let client: Client;
let transport: StdioClientTransport;
const stderr: string[] = [];

type TextResult = { content: Array<{ type: string; text: string }>; isError?: boolean };
async function call(name: string, args: Record<string, unknown> = {}): Promise<TextResult> {
  return (await client.callTool({ name, arguments: args })) as TextResult;
}
const jsonOf = <T>(r: TextResult): T => JSON.parse(r.content[0]!.text) as T;

function withDb<T>(fn: (db: DB) => T): T {
  const db = openDatabase(path.join(vaultPath, '.foundry', 'index.sqlite'));
  try {
    return fn(db);
  } finally {
    db.close();
  }
}

beforeAll(async () => {
  dir = mkdtempSync(path.join(tmpdir(), 'foundry-mcp-'));
  vaultPath = path.join(dir, 'vault');
  const env: Record<string, string> = {};
  for (const [k, v] of Object.entries(process.env)) if (v !== undefined && !k.startsWith('FOUNDRY_')) env[k] = v;
  transport = new StdioClientTransport({
    command: process.execPath,
    args: [SERVER],
    env: { ...env, FOUNDRY_VAULT_PATH: vaultPath, FOUNDRY_SEED: '1' },
    stderr: 'pipe'
  });
  transport.stderr?.on('data', (d: Buffer) => stderr.push(d.toString()));
  client = new Client({ name: 'claude-code', version: '1.0.0' });
  await client.connect(transport);
});

afterAll(async () => {
  await client?.close();
  rmSync(dir, { recursive: true, force: true });
});

describe('foundry-kb MCP server over stdio', () => {
  it('registers exactly the 8 kb_* tools with input schemas', async () => {
    const { tools } = await client.listTools();
    expect(tools.map((t) => t.name).sort()).toEqual([
      'kb_get_concept',
      'kb_get_context',
      'kb_get_due_drills',
      'kb_ingest',
      'kb_list_questions',
      'kb_log_recall',
      'kb_search',
      'kb_update_delta'
    ]);
    const ingest = tools.find((t) => t.name === 'kb_ingest')!;
    expect(Object.keys(ingest.inputSchema.properties ?? {})).toEqual(
      expect.arrayContaining(['source_type', 'content_or_path', 'user_take', 'pre_synthesized'])
    );
    expect(client.getInstructions()).toContain('kb_get_context');
  });

  it('kb_ingest (file path, no LLM configured) captures the source and commits it', async () => {
    const r = await call('kb_ingest', { source_type: 'html', content_or_path: FIXTURE, user_take: 'Range scans get no Bloom help.' });
    expect(r.isError).toBeFalsy();
    const out = jsonOf<{ status: string; source_id: string; warnings: string[]; commit: string }>(r);
    expect(out.status).toBe('captured');
    expect(out.warnings[0]).toMatch(/no chat provider/);
    const md = readFileSync(path.join(vaultPath, 'sources', `${out.source_id}.md`), 'utf8');
    expect(md).toContain('captured_via: mcp-claude-code');
    expect(md).toContain('Range scans get no Bloom help.');
    withDb((db) => expect(db.prepare('SELECT COUNT(*) n FROM sources WHERE id = ?').get(out.source_id)).toEqual({ n: 1 }));
  });

  it('kb_ingest with pre_synthesized merges into a Living Concept without any LLM', async () => {
    const r = await call('kb_ingest', {
      source_type: 'chat',
      content_or_path: 'User and Claude discussed why fillfactor matters for HOT updates in Postgres.',
      title: 'Claude chat: fillfactor & HOT updates',
      user_take: 'Fillfactor is a knob for HOT, not just for bloat.',
      pre_synthesized: {
        source: { title: 'Claude chat: fillfactor & HOT updates', key_excerpts: ['Lower fillfactor keeps updates on-page.'] },
        concepts: [
          {
            action: 'merge',
            concept_id: 'postgres-mvcc',
            title: 'Postgres MVCC, Tuple Visibility & Vacuum',
            domain: 'DATABASES',
            kind: 'mental-model',
            new_synthesis: [`Lowering fillfactor reserves page space so more updates qualify as HOT. ${NEW_SOURCE_CITATION}`],
            drills: [{ prompt: 'Why does a lower fillfactor increase the HOT update ratio?', rubric: ['Free space on the same page', 'No new index entries'] }]
          }
        ],
        matched_questions: [{ question_id: 'q-pgvector-vs-dedicated', evidence_note: 'embedding churn' }]
      }
    });
    expect(r.isError).toBeFalsy();
    const out = jsonOf<{ status: string; merged: string[]; drills_added: string[]; questions_linked: string[]; questions_resynthesized: unknown[] }>(r);
    expect(out).toMatchObject({ status: 'ingested', merged: ['postgres-mvcc'], questions_linked: ['q-pgvector-vs-dedicated'] });
    // No LLM configured for this server → linked questions are not auto re-synthesized.
    expect(out.questions_resynthesized).toEqual([]);
    const concept = new Vault(vaultPath).readConcept('postgres-mvcc');
    expect(concept.synthesis.at(-1)).toBe('Lowering fillfactor reserves page space so more updates qualify as HOT. [S3]');
    expect(concept.delta).toContain('Fillfactor is a knob for HOT');
    withDb((db) => expect(db.prepare('SELECT COUNT(*) n FROM drills WHERE id = ?').get(out.drills_added[0])).toEqual({ n: 1 }));
  });

  it('kb_search finds the newly ingested content', async () => {
    const out = jsonOf<{ mode: string; results: Array<{ type: string; id: string }> }>(
      await call('kb_search', { query: 'fillfactor HOT updates', limit: 5 })
    );
    expect(out.mode).toBe('bm25');
    const top = out.results.slice(0, 3).map((x) => `${x.type}:${x.id}`);
    expect(top).toContain('concept:postgres-mvcc');
    expect(top).toContain('source:2026-12-13-claude-chat-fillfactor-hot-updates'.replace('2026-12-13', new Date().toISOString().slice(0, 10)));
    const refs = jsonOf<{ results: Array<{ kind: string }> }>(await call('kb_search', { query: 'postgres', kind: 'reference' }));
    expect(refs.results.every((x) => x.kind === 'reference')).toBe(true);
  });

  it('kb_get_context returns a brief with the user’s own takes', async () => {
    const r = await call('kb_get_context', { topic: 'LSM trees and bloom filters', max_concepts: 3 });
    const md = r.content[0]!.text;
    expect(md).toContain('# What the learner already knows about: LSM trees and bloom filters');
    expect(md).toContain('LSM-Tree vs B-Tree Storage Engines');
    expect(md).toContain('Δ Their own take');
  });

  it('kb_get_concept returns full Markdown with labelled sources', async () => {
    const md = (await call('kb_get_concept', { concept_id: 'lsm-vs-btree' })).content[0]!.text;
    expect(md).toContain('## My Take (Delta)');
    expect(md).toMatch(/- \[S1\] \*\*DDIA Ch\.3/);
    const missing = await call('kb_get_concept', { concept_id: 'nope' });
    expect(missing.isError).toBe(true);
  });

  it('kb_get_due_drills + kb_log_recall reschedule with FSRS and persist state', async () => {
    const due = jsonOf<Array<{ drill_id: string; recall_probability: number }>>(await call('kb_get_due_drills', { limit: 10 }));
    expect(due.length).toBeGreaterThanOrEqual(3);
    expect(due.map((d) => d.drill_id)).toContain('drill-lsm-bloom');

    const logged = jsonOf<{ next_due: string; interval_days: number; stability_after: number; stability_before: number }>(
      await call('kb_log_recall', { drill_id: 'drill-lsm-bloom', rating: 'good', notes: 'forgot range scans' })
    );
    expect(logged.interval_days).toBeGreaterThan(1);
    expect(logged.stability_after).toBeGreaterThan(logged.stability_before);
    withDb((db) => {
      const row = db.prepare(`SELECT due FROM drills WHERE id = 'drill-lsm-bloom'`).get() as { due: string };
      expect(row.due).toBe(logged.next_due);
    });
    const state = JSON.parse(readFileSync(path.join(vaultPath, '.foundry', 'fsrs-state.json'), 'utf8')) as {
      drills: Record<string, { due: string }>;
    };
    expect(state.drills['drill-lsm-bloom']!.due).toBe(logged.next_due);
    const after = jsonOf<Array<{ drill_id: string }>>(await call('kb_get_due_drills', { limit: 10 }));
    expect(after.map((d) => d.drill_id)).not.toContain('drill-lsm-bloom');

    const bad = await call('kb_log_recall', { drill_id: 'drill-lsm-bloom', rating: 'perfect' });
    expect(bad.isError).toBe(true);
  });

  it('kb_update_delta appends a dated take and bumps maturity', async () => {
    const out = jsonOf<{ changed: boolean; maturity: string; delta: string }>(
      await call('kb_update_delta', { concept_id: 'speculative-decoding', delta: 'Acceptance rate is everything.', maturity: 'synthesized' })
    );
    expect(out.changed).toBe(true);
    expect(out.maturity).toBe('synthesized');
    expect(out.delta).toMatch(/_\d{4}-\d{2}-\d{2}:_ Acceptance rate is everything\.$/);
  });

  it('kb_list_questions returns active questions with evidence', async () => {
    const qs = jsonOf<Array<{ id: string; evidence_concepts: string[] }>>(await call('kb_list_questions', {}));
    expect(qs).toHaveLength(3);
    expect(qs.find((q) => q.id === 'q-pgvector-vs-dedicated')?.evidence_concepts).toContain('postgres-mvcc');
  });

  it('logs every invocation to mcp_activity as agent claude-code', () => {
    const rows = withDb((db) => db.prepare('SELECT agent, tool_name, summary FROM mcp_activity ORDER BY id').all()) as Array<{
      agent: string;
      tool_name: string;
      summary: string;
    }>;
    expect(new Set(rows.map((r) => r.agent))).toEqual(new Set(['claude-code']));
    expect(new Set(rows.map((r) => r.tool_name))).toEqual(
      new Set(['kb_ingest', 'kb_search', 'kb_get_context', 'kb_get_concept', 'kb_get_due_drills', 'kb_log_recall', 'kb_update_delta', 'kb_list_questions'])
    );
    expect(rows.find((r) => r.tool_name === 'kb_ingest' && r.summary.includes('merged into postgres-mvcc'))).toBeDefined();
    expect(rows.some((r) => r.summary.startsWith('failed:'))).toBe(true);
    expect(stderr.join('')).toContain('ready on stdio');
  });
});

describe('agent detection', () => {
  it('maps MCP client names to agents', () => {
    expect(agentFromClientName('claude-code')).toBe('claude-code');
    expect(agentFromClientName('claude-ai')).toBe('claude-desktop');
    expect(agentFromClientName('Antigravity')).toBe('antigravity');
    expect(agentFromClientName(undefined)).toBe('unknown');
  });
});
