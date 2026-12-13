import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import {
  dueDrills,
  resynthesizeLinkedQuestions,
  getConceptDetail,
  getContextBrief,
  hybridSearch,
  ingest,
  IngestPlanSchema,
  listQuestions,
  logActivity,
  MaturitySchema,
  ConceptKindSchema,
  RecallRatingSchema,
  reviewDrill,
  retrievabilityPercent,
  SourceTypeSchema,
  updateConcept,
  type CaptureChannel,
  type FoundryContext,
  type LlmProvider
} from '@foundry/core';
import { z } from 'zod';

/**
 * Foundry KB MCP server: the 8 kb_* tools. Every call is logged to
 * `mcp_activity` so the desktop app's Radar shows live cross-AI activity.
 */

export const SERVER_NAME = 'foundry-kb';
export const SERVER_VERSION = '0.1.0';


// Tool input shapes (Zod raw shapes; the SDK validates and converts them to JSON Schema).
const IngestShape = {
        source_type: SourceTypeSchema.describe('html | url | chat | text'),
        content_or_path: z.string().min(1).describe('Absolute .html/.md path, raw HTML, a URL (for url), or the text / chat excerpt'),
        title: z.string().optional(),
        user_take: z.string().optional().describe("What surprised the user / their personal takeaway (becomes Δ My Take). Use the user's words."),
        domains: z.array(z.string()).optional().describe('Preferred domain labels, e.g. ["DATABASES"]'),
        pre_synthesized: IngestPlanSchema.optional().describe('Optional structured synthesis (IngestPlan) to skip the in-app LLM')
      };
const SearchShape = {
        query: z.string().min(1),
        domain: z.string().optional(),
        kind: ConceptKindSchema.optional(),
        limit: z.number().int().min(1).max(50).optional().describe('default 8')
      };
const ContextShape = { topic: z.string().min(1), max_concepts: z.number().int().min(1).max(20).optional().describe('default 5') };
const ConceptShape = { concept_id: z.string().min(1) };
const DeltaShape = {
        concept_id: z.string().min(1),
        delta: z.string().optional(),
        mode: z.enum(['append', 'replace']).optional(),
        maturity: MaturitySchema.optional()
      };
const QuestionsShape = { status: z.enum(['active', 'all']).optional() };
const DueShape = { limit: z.number().int().min(1).max(20).optional().describe('default 3') };
const RecallShape = { drill_id: z.string().min(1), rating: RecallRatingSchema, notes: z.string().optional() };

type Args<S extends z.ZodRawShape> = z.infer<z.ZodObject<S>>;

export interface FoundryMcpOptions {
  ctx: FoundryContext;
  chat?: LlmProvider | null;
  embedder?: LlmProvider | null;
  /** Override agent detection (normally derived from the MCP client's name). */
  agent?: string;
  now?: () => Date;
}

/** Map an MCP client name to the agent label stored in mcp_activity. */
export function agentFromClientName(name: string | undefined): string {
  const n = (name ?? '').toLowerCase();
  if (!n) return 'unknown';
  if (n.includes('antigravity')) return 'antigravity';
  if (n.includes('claude-code') || n.includes('claude code')) return 'claude-code';
  if (n.includes('claude')) return 'claude-desktop';
  return n.replace(/[^a-z0-9-]+/g, '-').slice(0, 40);
}

function captureChannelFor(agent: string): CaptureChannel {
  if (agent === 'claude-code') return 'mcp-claude-code';
  if (agent === 'antigravity') return 'mcp-antigravity';
  return 'mcp-claude';
}

const json = (value: unknown): CallToolResult => ({ content: [{ type: 'text', text: JSON.stringify(value, null, 2) }] });
const text = (value: string): CallToolResult => ({ content: [{ type: 'text', text: value }] });
const fail = (message: string): CallToolResult => ({ content: [{ type: 'text', text: `Error: ${message}` }], isError: true });
const clip = (s: string, n = 80): string => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

function expandPath(p: string): string {
  return p.startsWith('~/') ? path.join(homedir(), p.slice(2)) : p;
}

export function createFoundryMcpServer(options: FoundryMcpOptions): McpServer {
  const { ctx } = options;
  const now = (): Date => options.now?.() ?? new Date();
  const server = new McpServer(
    { name: SERVER_NAME, version: SERVER_VERSION },
    {
      instructions:
        "Foundry KB is the user's personal knowledge base for active learning. Call kb_get_context before teaching or explaining a topic, or before coding in an area, so you can build on what the user already knows (their Δ takes) and fill their gaps. When the user says they liked an article/insight and wants it saved, call kb_ingest — pass pre_synthesized when you can, to avoid a second LLM call."
    }
  );

  const agent = (): string => options.agent ?? agentFromClientName(server.server.getClientVersion()?.name);
  const embedOptions = (): { embed?: (q: string) => Promise<Float32Array>; embeddingModel?: string } => {
    const e = options.embedder;
    if (!e?.supportsEmbeddings) return {};
    return {
      embeddingModel: e.embeddingModel,
      embed: async (q: string) => {
        const [v] = await e.embed([q]);
        if (!v) throw new Error('empty embedding');
        return v;
      }
    };
  };

  /** Wrap a handler: log to mcp_activity, convert thrown errors into MCP tool errors. */
  function tool<A>(name: string, summarize: (args: A) => string, handler: (args: A) => Promise<{ result: CallToolResult; summary?: string }>) {
    return async (args: A): Promise<CallToolResult> => {
      try {
        const { result, summary } = await handler(args);
        logActivity(ctx.db, { agent: agent(), toolName: name, summary: summary ?? summarize(args) }, now());
        return result;
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        try {
          logActivity(ctx.db, { agent: agent(), toolName: name, summary: `failed: ${clip(message, 160)}` }, now());
        } catch {
          // logging must never mask the real error
        }
        return fail(message);
      }
    };
  }

  // -------------------------------------------------------------------------
  server.registerTool(
    'kb_ingest',
    {
      title: 'Save to knowledge base',
      description:
        "Save an article (.html file path or raw HTML), URL, chat insight, or text into the user's vault and merge it into their Living Concept Wiki. Pass pre_synthesized (an IngestPlan) to write your own synthesis directly with no extra LLM cost; otherwise Foundry's configured LLM synthesizes it (or it is captured as a source only if none is configured). In synthesis bullets, cite the new source as [NEW].",
      inputSchema: IngestShape,
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true }
    },
    tool<Args<typeof IngestShape>>(
      'kb_ingest',
      (a) => `kb_ingest(${a.source_type})`,
      async (a) => {
        const value = a.content_or_path.trim();
        const asPath = expandPath(value);
        const isFile = !value.includes('\n') && value.length < 1024 && path.isAbsolute(asPath) && existsSync(asPath);
        const result = await ingest(
          {
            sourceType: a.source_type,
            ...(isFile ? { filePath: asPath } : a.source_type === 'url' && /^https?:\/\//.test(value) ? { url: value } : { content: value }),
            ...(a.title ? { title: a.title } : {}),
            ...(a.user_take ? { userTake: a.user_take } : {}),
            ...(a.domains ? { domains: a.domains } : {}),
            ...(a.pre_synthesized ? { preSynthesized: a.pre_synthesized } : {}),
            capturedVia: captureChannelFor(agent())
          },
          { vault: ctx.vault, db: ctx.db, indexer: ctx.indexer, chat: options.chat ?? null, embedder: options.embedder ?? null, now }
        );
        const resynthesized = result.status === 'ingested'
          ? await resynthesizeLinkedQuestions(ctx, result.questionsLinked, { chat: options.chat ?? null, embedder: options.embedder ?? null }, { now: now() })
          : [];
        const parts = [
          result.created.length ? `created ${result.created.join(', ')}` : '',
          result.merged.length ? `merged into ${result.merged.join(', ')}` : '',
          result.drillsAdded.length ? `${result.drillsAdded.length} FSRS drill(s)` : ''
        ].filter(Boolean);
        return {
          result: json({
            status: result.status,
            source_id: result.sourceId,
            questions_resynthesized: resynthesized.filter((o) => o.ok).map((o) => ({ id: o.id, confidence: o.confidence })),
            title: result.title,
            created: result.created,
            merged: result.merged,
            questions_linked: result.questionsLinked,
            drills_added: result.drillsAdded,
            files: result.files,
            commit: result.commit,
            warnings: result.warnings
          }),
          summary: `kb_ingest("${clip(result.title, 60)}") → ${parts.join(' · ') || result.status}`
        };
      }
    )
  );

  // -------------------------------------------------------------------------
  server.registerTool(
    'kb_search',
    {
      title: 'Search knowledge base',
      description: 'Hybrid BM25 + semantic search across concepts, sources and open questions.',
      inputSchema: SearchShape,
      annotations: { readOnlyHint: true }
    },
    tool<Args<typeof SearchShape>>(
      'kb_search',
      (a) => `kb_search("${clip(a.query, 60)}")`,
      async (a) => {
        const res = await hybridSearch(ctx.db, a.query, {
          limit: a.limit ?? 8,
          ...(a.domain ? { domain: a.domain } : {}),
          ...(a.kind ? { kind: a.kind } : {}),
          ...embedOptions()
        });
        return {
          result: json({
            mode: res.mode,
            ...(res.warning ? { warning: res.warning } : {}),
            results: res.hits.map((h) => ({
              type: h.entityType,
              id: h.entityId,
              title: h.title,
              domain: h.domain,
              kind: h.kind,
              snippet: h.snippet,
              score: Number(h.score.toFixed(5))
            }))
          }),
          summary: `kb_search("${clip(a.query, 60)}") → ${res.hits.length} result(s)`
        };
      }
    )
  );

  // -------------------------------------------------------------------------
  server.registerTool(
    'kb_get_context',
    {
      title: 'What does the user already know?',
      description:
        "Teaching / coding bridge: a compact brief of what the user already knows about a topic — their mental models, their own Δ takes, retention state, decaying gaps and related open questions. Call before explaining or building something so you can connect to their existing understanding.",
      inputSchema: ContextShape,
      annotations: { readOnlyHint: true }
    },
    tool<Args<typeof ContextShape>>(
      'kb_get_context',
      (a) => `kb_get_context("${clip(a.topic, 60)}")`,
      async (a) => {
        const brief = await getContextBrief(ctx.vault, ctx.db, a.topic, {
          maxConcepts: a.max_concepts ?? 5,
          now: now(),
          search: embedOptions()
        });
        return {
          result: text(brief.markdown),
          summary: `kb_get_context("${clip(a.topic, 60)}") → ${brief.concepts.length} concept(s), ${brief.gaps.length} gap(s)`
        };
      }
    )
  );

  // -------------------------------------------------------------------------
  server.registerTool(
    'kb_get_concept',
    {
      title: 'Read a Living Concept',
      description: 'Full Living Concept Markdown plus its linked source excerpts, drills, links and open questions.',
      inputSchema: ConceptShape,
      annotations: { readOnlyHint: true }
    },
    tool<Args<typeof ConceptShape>>(
      'kb_get_concept',
      (a) => `kb_get_concept("${a.concept_id}")`,
      async (a) => {
        const detail = getConceptDetail(ctx.vault, ctx.db, a.concept_id, now());
        if (!detail) throw new Error(`unknown concept "${a.concept_id}" — use kb_search to find ids`);
        const md = [
          ctx.vault.readText(detail.filePath).trim(),
          '',
          '---',
          '## Sources',
          ...detail.sources.map(
            (s) =>
              `- [${s.label}] **${s.title}** (${s.sourceType ?? '?'}, ${s.capturedAt?.slice(0, 10) ?? '?'})${s.originUrl ? ` <${s.originUrl}>` : ''}${s.excerpt ? `\n  > ${s.excerpt.replace(/\n/g, ' ')}` : ''}`
          ),
          detail.questions.length ? '\n## Open questions' : '',
          ...detail.questions.map((q) => `- ${q.title} (${q.id}, confidence ${q.confidence}%)`),
          detail.drills.length ? '\n## Retention' : '',
          ...detail.drills.map((d) => `- ${d.id}: recall ${d.retention}% · due ${d.due.slice(0, 10)} · stability ${d.stabilityDays}d`)
        ]
          .filter((l) => l !== '')
          .join('\n');
        return { result: text(md) };
      }
    )
  );

  // -------------------------------------------------------------------------
  server.registerTool(
    'kb_update_delta',
    {
      title: "Update the user's Δ My Take",
      description:
        "Record the user's personal takeaway (Δ My Take) on a concept, or bump its maturity (captured → synthesized → retained → applied). Only write what the user actually said or confirmed. mode=append adds a dated note (default); mode=replace overwrites.",
      inputSchema: DeltaShape,
      annotations: { readOnlyHint: false, destructiveHint: false }
    },
    tool<Args<typeof DeltaShape>>(
      'kb_update_delta',
      (a) => `kb_update_delta("${a.concept_id}")`,
      async (a) => {
        const res = await updateConcept(
          ctx,
          {
            conceptId: a.concept_id,
            ...(a.delta !== undefined ? { delta: a.delta, deltaMode: a.mode ?? 'append' } : {}),
            ...(a.maturity ? { maturity: a.maturity } : {})
          },
          { now: now(), via: agent() }
        );
        return {
          result: json({ changed: res.changed, concept_id: res.concept.id, maturity: res.concept.maturity, delta: res.concept.delta, commit: res.commit }),
          summary: `kb_update_delta("${a.concept_id}")${a.maturity ? ` maturity → ${a.maturity}` : ''}${res.changed ? '' : ' (no change)'}`
        };
      }
    )
  );

  // -------------------------------------------------------------------------
  server.registerTool(
    'kb_list_questions',
    {
      title: 'Open questions',
      description: "The user's open questions — what they are actively investigating — with current working answers and confidence.",
      inputSchema: QuestionsShape,
      annotations: { readOnlyHint: true }
    },
    tool<Args<typeof QuestionsShape>>(
      'kb_list_questions',
      (a) => `kb_list_questions(${a.status ?? 'active'})`,
      async (a) => {
        const qs = listQuestions(ctx.db, { status: a.status ?? 'active' });
        return {
          result: json(
            qs.map((q) => ({
              id: q.id,
              title: q.title,
              domain: q.domain,
              status: q.status,
              confidence: q.confidence,
              working_answer: q.workingAnswer,
              open_gaps: q.openGaps,
              evidence_concepts: q.evidence.map((e) => e.id)
            }))
          ),
          summary: `kb_list_questions → ${qs.length} question(s)`
        };
      }
    )
  );

  // -------------------------------------------------------------------------
  server.registerTool(
    'kb_get_due_drills',
    {
      title: 'Due recall drills',
      description:
        'FSRS drills due for review. Run a quick Feynman-style recall in chat: ask the prompt, let the user answer, compare against the rubric, then call kb_log_recall.',
      inputSchema: DueShape,
      annotations: { readOnlyHint: true }
    },
    tool<Args<typeof DueShape>>(
      'kb_get_due_drills',
      () => 'kb_get_due_drills',
      async (a) => {
        const t = now();
        const drills = dueDrills(ctx.db, { now: t, limit: a.limit ?? 3 });
        const titles = ctx.db.prepare('SELECT title FROM concepts WHERE id = ?');
        return {
          result: json(
            drills.map((d) => ({
              drill_id: d.id,
              concept_id: d.concept_id,
              concept_title: (titles.get(d.concept_id) as { title: string } | undefined)?.title ?? d.concept_id,
              prompt: d.prompt,
              rubric: d.rubric,
              recall_probability: retrievabilityPercent(d.state, t),
              due: d.state.due
            }))
          ),
          summary: `kb_get_due_drills → ${drills.length} due`
        };
      }
    )
  );

  // -------------------------------------------------------------------------
  server.registerTool(
    'kb_log_recall',
    {
      title: 'Log a recall result',
      description: 'Record how well the user recalled a drill (again | hard | good | easy) and reschedule it with FSRS.',
      inputSchema: RecallShape,
      annotations: { readOnlyHint: false, destructiveHint: false }
    },
    tool<Args<typeof RecallShape>>(
      'kb_log_recall',
      (a) => `kb_log_recall("${a.drill_id}", ${a.rating})`,
      async (a) => {
        const res = await reviewDrill(ctx, a.drill_id, a.rating, { now: now(), ...(a.notes ? { notes: a.notes } : {}) });
        return {
          result: json({
            drill_id: res.drillId,
            concept_id: res.conceptId,
            rating: res.rating,
            next_due: res.after.due,
            interval_days: res.intervalDays,
            stability_before: Number(res.before.stability.toFixed(2)),
            stability_after: Number(res.after.stability.toFixed(2)),
            commit: res.commit
          }),
          summary: `kb_log_recall("${a.drill_id}", ${a.rating}) → next in ${res.intervalDays}d`
        };
      }
    )
  );

  return server;
}
