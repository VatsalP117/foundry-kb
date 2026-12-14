import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';
import { app, BrowserWindow, dialog, ipcMain, shell, type IpcMainInvokeEvent } from 'electron';
import {
  askVault,
  AskTurnSchema,
  generateDigest,
  getDigest,
  listDigests,
  saveTakeaway,
  conceptGraph,
  createQuestion,
  getConceptDetail,
  gradeRecall,
  recallCard,
  recallQueue,
  RecallRatingSchema,
  resynthesizeLinkedQuestions,
  resynthesizeQuestion,
  reviewDrill,
  setQuestionStatus,
  hybridSearch,
  ingest,
  listActivity,
  listConcepts,
  listQuestions,
  listSources,
  clearSamples,
  sampleStatus,
  reviewPulse,
  radarStats,
  updateConcept,
  type FoundryContext,
  type IngestRequest
} from '@foundry/core';
import { z } from 'zod';
import {
  IPC,
  type AppInfo,
  type ClearSamplesUiResult,
  type IngestUiRequest,
  type IngestUiResult,
  type AskRunResult,
  type DigestGenerateResult,
  type QuestionActionResult,
  type SaveTakeawayUiResult,
  type RecallGradeResult,
  type RecallReviewResult,
  type RawSourceResult,
  type UpdateDeltaResult,
  type VaultChangedEvent
} from '../shared/api.js';
import { resolveAppProviders } from './providers.js';
import { registerSettingsIpc } from './settings.js';

/** Register every renderer → main IPC handler. All inputs are validated with Zod. */

const IdSchema = z.string().min(1).max(200);

const IngestUiRequestSchema = z.object({
  runId: z.string().min(1).max(100),
  mode: z.enum(['file', 'url', 'text']),
  filePath: z.string().optional(),
  url: z.url().optional(),
  text: z.string().max(5_000_000).optional(),
  title: z.string().max(300).optional(),
  userTake: z.string().max(5000).optional(),
  textKind: z.enum(['text', 'chat']).optional(),
  dryRun: z.boolean().optional()
});

export interface IpcDeps {
  ctx: FoundryContext;
  broadcast: (channel: string, payload: unknown) => void;
}

export function registerIpc({ ctx, broadcast }: IpcDeps): void {
  const conceptTitles = (ids: string[]): Record<string, string> => {
    const out: Record<string, string> = {};
    const stmt = ctx.db.prepare('SELECT title FROM concepts WHERE id = ?');
    for (const id of ids) out[id] = (stmt.get(id) as { title: string } | undefined)?.title ?? id;
    return out;
  };
  const firstDue = (drillIds: string[]): string | null => {
    if (drillIds.length === 0) return null;
    const row = ctx.db
      .prepare(`SELECT MIN(due) AS due FROM drills WHERE id IN (${drillIds.map(() => '?').join(',')})`)
      .get(...drillIds) as { due: string | null };
    return row.due;
  };

  const handle = <A extends unknown[], R>(channel: string, fn: (...args: A) => R | Promise<R>): void => {
    ipcMain.handle(channel, (_e: IpcMainInvokeEvent, ...args: unknown[]) => fn(...(args as A)));
  };

  handle(IPC.appInfo, async (): Promise<AppInfo> => {
    const providers = resolveAppProviders(ctx.vault.config());
    const weekAgo = new Date(Date.now() - 7 * 86_400_000).toISOString();
    const agents = ctx.db
      .prepare(
        `SELECT agent, MAX(created_at) AS lastSeen, COUNT(*) AS calls7d FROM mcp_activity
         WHERE created_at >= ? AND agent <> 'app' GROUP BY agent ORDER BY lastSeen DESC`
      )
      .all(weekAgo) as AppInfo['agents'];
    const lastCall = agents[0]?.lastSeen;
    const home = homedir();
    return {
      version: app.getVersion(),
      platform: process.platform,
      vaultPath: ctx.vault.root,
      vaultDisplay: ctx.vault.root.startsWith(home) ? `~${ctx.vault.root.slice(home.length)}` : ctx.vault.root,
      git: await ctx.vault.git.status(),
      samples: sampleStatus(ctx.vault),
      llm: {
        chat: providers.chat ? providers.chat.chatModel || providers.chat.kind : null,
        embedding: providers.embedder?.embeddingModel || null,
        source: providers.source
      },
      agents,
      mcpCalls7d: agents.reduce((s, a) => s + a.calls7d, 0),
      mcpLive: lastCall !== undefined && Date.now() - new Date(lastCall).getTime() < 15 * 60_000,
      indexErrors: ctx.db.prepare('SELECT file_path, message FROM index_errors ORDER BY file_path').all() as AppInfo['indexErrors']
    };
  });

  handle(IPC.conceptsList, () => listConcepts(ctx.db));
  handle(IPC.conceptsGet, (id: unknown) => getConceptDetail(ctx.vault, ctx.db, IdSchema.parse(id)));
  handle(IPC.conceptsUpdateDelta, async (id: unknown, delta: unknown): Promise<UpdateDeltaResult> => {
    const res = await updateConcept(
      ctx,
      { conceptId: IdSchema.parse(id), delta: z.string().max(20_000).parse(delta), deltaMode: 'replace' },
      { via: 'app' }
    );
    broadcast(IPC.evVaultChanged, { path: res.filePath, entityType: 'concept', entityId: res.concept.id, reason: 'edit' } satisfies VaultChangedEvent);
    return { changed: res.changed, commit: res.commit, updatedAt: res.concept.updated_at };
  });

  handle(IPC.sourceRaw, (id: unknown): RawSourceResult | null => {
    const sourceId = IdSchema.parse(id);
    if (!ctx.vault.exists('source', sourceId)) return null;
    const s = ctx.vault.readSource(sourceId);
    let html: string | null = null;
    if (s.raw_file) {
      // Only ever read inside <vault>/raw — never follow a path out of the vault.
      const rawDir = path.resolve(ctx.vault.paths.raw);
      const abs = path.resolve(ctx.vault.root, s.raw_file);
      if (abs.startsWith(rawDir + path.sep) && existsSync(abs) && /\.x?html?$/i.test(abs)) html = readFileSync(abs, 'utf8');
    }
    return {
      sourceId,
      title: s.title,
      sourceType: s.source_type,
      originUrl: s.origin_url ?? null,
      html,
      markdown: s.clean_text,
      capturedAt: s.captured_at
    };
  });

  handle(IPC.search, async (query: unknown, options: unknown) => {
    const opts = z
      .object({ limit: z.number().int().min(1).max(50).optional(), types: z.array(z.enum(['concept', 'source', 'question'])).optional() })
      .optional()
      .parse(options);
    const { embedder } = resolveAppProviders(ctx.vault.config());
    return hybridSearch(ctx.db, z.string().max(500).parse(query), {
      limit: opts?.limit ?? 12,
      highlight: { open: '\u0002', close: '\u0003' },
      ...(opts?.types ? { types: opts.types } : {}),
      ...(embedder
        ? {
            embeddingModel: embedder.embeddingModel,
            embed: async (q: string) => {
              const [v] = await embedder.embed([q]);
              if (!v) throw new Error('empty embedding');
              return v;
            }
          }
        : {})
    });
  });

  handle(IPC.radar, () => radarStats(ctx.db));
  handle(IPC.sourcesList, (limit: unknown) => listSources(ctx.db, { limit: z.number().int().min(1).max(1000).optional().parse(limit) ?? 200 }));
  handle(IPC.reviewPulse, () => reviewPulse(ctx.db));
  let clearing = false;
  handle(IPC.samplesClear, async (): Promise<ClearSamplesUiResult> => {
    if (clearing) return { ok: false, error: 'already clearing' };
    clearing = true;
    try {
      const res = await clearSamples(ctx);
      broadcast(IPC.evVaultChanged, { reason: 'edit' } satisfies VaultChangedEvent);
      return { ok: true, removed: res.removedConcepts.length, kept: res.keptConcepts.length, commit: res.commit };
    } catch (err) {
      return { ok: false, error: (err as Error).message };
    } finally {
      clearing = false;
    }
  });
  handle(IPC.questionsList, () => listQuestions(ctx.db, { status: 'all' }));
  handle(IPC.activityList, (limit: unknown) => listActivity(ctx.db, { limit: z.number().int().min(1).max(200).optional().parse(limit) ?? 20 }));

  handle(IPC.ingestPickFile, async (): Promise<string | null> => {
    const win = BrowserWindow.getFocusedWindow();
    const opts = {
      title: 'Choose an article to ingest',
      properties: ['openFile' as const],
      filters: [
        { name: 'Articles', extensions: ['html', 'htm', 'md', 'markdown', 'txt'] },
        { name: 'All files', extensions: ['*'] }
      ]
    };
    const res = win ? await dialog.showOpenDialog(win, opts) : await dialog.showOpenDialog(opts);
    return res.canceled ? null : (res.filePaths[0] ?? null);
  });

  handle(IPC.ingestRun, async (raw: unknown): Promise<IngestUiResult> => {
    let req: IngestUiRequest;
    try {
      req = IngestUiRequestSchema.parse(raw);
    } catch (err) {
      return { ok: false, error: `invalid request: ${(err as Error).message}` };
    }
    const providers = resolveAppProviders(ctx.vault.config());
    let request: IngestRequest;
    if (req.mode === 'file') {
      if (!req.filePath || !path.isAbsolute(req.filePath) || !existsSync(req.filePath)) return { ok: false, error: 'file not found' };
      request = { sourceType: /\.x?html?$/i.test(req.filePath) ? 'html' : 'text', filePath: req.filePath };
    } else if (req.mode === 'url') {
      if (!req.url) return { ok: false, error: 'URL is required' };
      request = { sourceType: 'url', url: req.url };
    } else {
      if (!req.text?.trim()) return { ok: false, error: 'text is required' };
      request = { sourceType: req.textKind ?? 'text', content: req.text };
    }
    try {
      const result = await ingest(
        {
          ...request,
          ...(req.title?.trim() ? { title: req.title.trim() } : {}),
          ...(req.userTake?.trim() ? { userTake: req.userTake.trim() } : {}),
          ...(req.dryRun ? { dryRun: true } : {}),
          capturedVia: 'app'
        },
        {
          vault: ctx.vault,
          db: ctx.db,
          indexer: ctx.indexer,
          chat: providers.chat,
          embedder: providers.embedder,
          onTrace: (event) => broadcast(IPC.evIngestTrace, { runId: req.runId, event })
        }
      );
      if (!req.dryRun) broadcast(IPC.evVaultChanged, { reason: 'ingest', entityType: 'source', entityId: result.sourceId } satisfies VaultChangedEvent);
      if (!req.dryRun && result.questionsLinked.length) {
        // Workflow 4 auto-trigger: refresh the working answers that just got new evidence (in the background).
        void resynthesizeLinkedQuestions(ctx, result.questionsLinked, { chat: providers.chat, embedder: providers.embedder })
          .then((outcomes) => {
            for (const o of outcomes) if (!o.ok) console.error(`[foundry] auto re-synthesis of ${o.id} failed: ${o.error}`);
            if (outcomes.some((o) => o.ok)) broadcast(IPC.evVaultChanged, { reason: 'edit', entityType: 'question' } satisfies VaultChangedEvent);
          })
          .catch((err: Error) => console.error('[foundry] auto re-synthesis:', err.message));
      }
      return {
        ok: true,
        status: result.status,
        sourceId: result.sourceId,
        title: result.title,
        created: result.created,
        merged: result.merged,
        questionsLinked: result.questionsLinked,
        drillsAdded: result.drillsAdded,
        files: result.files,
        commit: result.commit,
        warnings: result.warnings,
        conceptTitles: conceptTitles([...result.created, ...result.merged]),
        firstReviewAt: firstDue(result.drillsAdded),
        ...(result.previews ? { previews: result.previews } : {})
      };
    } catch (err) {
      return { ok: false, error: (err as Error).message };
    }
  });

  // ---- Phase 5: DAG, Daily Recall, Open Questions ------------------------
  handle(IPC.graph, (domain: unknown) => conceptGraph(ctx.db, { domain: z.string().max(60).nullable().optional().parse(domain) ?? null }));
  handle(IPC.recallQueue, () => recallQueue(ctx.db));
  handle(IPC.recallCard, (id: unknown) => recallCard(ctx.db, IdSchema.parse(id)));

  handle(IPC.recallGrade, async (runId: unknown, drillId: unknown, answer: unknown): Promise<RecallGradeResult> => {
    const rid = z.string().min(1).max(100).parse(runId);
    const { chat } = resolveAppProviders(ctx.vault.config());
    if (!chat) return { ok: false, error: 'No in-app LLM configured — rate yourself with the buttons below.' };
    try {
      const grade = await gradeRecall(
        { drillId: IdSchema.parse(drillId), answer: z.string().max(20_000).parse(answer) },
        { db: ctx.db, vault: ctx.vault, chat, onToken: (text) => broadcast(IPC.evRecallToken, { runId: rid, text }) }
      );
      return { ok: true, grade };
    } catch (err) {
      return { ok: false, error: (err as Error).message };
    }
  });

  handle(IPC.recallReview, async (drillId: unknown, rating: unknown, notes: unknown): Promise<RecallReviewResult> => {
    const n = z.string().max(2000).optional().parse(notes);
    const res = await reviewDrill(ctx, IdSchema.parse(drillId), RecallRatingSchema.parse(rating), n ? { notes: n } : {});
    broadcast(IPC.evVaultChanged, { reason: 'edit', entityType: 'concept', entityId: res.conceptId } satisfies VaultChangedEvent);
    return {
      drillId: res.drillId,
      conceptId: res.conceptId,
      rating: res.rating,
      intervalBefore: res.before.scheduled_days,
      intervalAfter: res.intervalDays,
      stabilityBefore: Math.round(res.before.stability * 10) / 10,
      stabilityAfter: Math.round(res.after.stability * 10) / 10,
      nextDue: res.after.due,
      commit: res.commit
    };
  });

  const questionAction = async (fn: () => Promise<QuestionActionResult>): Promise<QuestionActionResult> => {
    try {
      const r = await fn();
      broadcast(IPC.evVaultChanged, { reason: 'edit', entityType: 'question', ...(r.id ? { entityId: r.id } : {}) } satisfies VaultChangedEvent);
      return r;
    } catch (err) {
      return { ok: false, error: (err as Error).message };
    }
  };
  handle(IPC.questionsCreate, (input: unknown) =>
    questionAction(async () => {
      const req = z.object({ title: z.string(), domain: z.string().optional() }).parse(input);
      const r = await createQuestion(ctx, { title: req.title, ...(req.domain?.trim() ? { domain: req.domain.trim() } : {}) });
      return { ok: true, id: r.question.id, confidence: r.question.confidence };
    })
  );
  handle(IPC.questionsResynthesize, (id: unknown) =>
    questionAction(async () => {
      const { chat, embedder } = resolveAppProviders(ctx.vault.config());
      if (!chat) return { ok: false, error: 'No in-app LLM configured — add a provider in Settings.' };
      const r = await resynthesizeQuestion(ctx, IdSchema.parse(id), { chat, embedder });
      return { ok: true, id: r.question.id, confidence: r.question.confidence, previousConfidence: r.previousConfidence, added: r.added };
    })
  );
  handle(IPC.questionsSetStatus, (id: unknown, status: unknown) =>
    questionAction(async () => {
      const r = await setQuestionStatus(ctx, IdSchema.parse(id), z.enum(['active', 'answered', 'parked']).parse(status));
      return { ok: true, id: r.question.id };
    })
  );

  // ---- Phase 6: Ask My Vault, Weekly Digest, Settings --------------------
  handle(IPC.askRun, async (runId: unknown, question: unknown, history: unknown): Promise<AskRunResult> => {
    const rid = z.string().min(1).max(100).parse(runId);
    const providers = resolveAppProviders(ctx.vault.config());
    if (!providers.chat) return { ok: false, error: 'No in-app LLM configured — add a provider in 06 / Settings.' };
    try {
      const res = await askVault(
        ctx,
        { question: z.string().max(4000).parse(question), history: z.array(AskTurnSchema).max(40).parse(history) },
        { chat: providers.chat, embedder: providers.embedder, onToken: (text) => broadcast(IPC.evAskToken, { runId: rid, text }) }
      );
      return { ok: true, ...res };
    } catch (err) {
      return { ok: false, error: (err as Error).message };
    }
  });

  handle(IPC.askSaveTakeaway, async (raw: unknown): Promise<SaveTakeawayUiResult> => {
    try {
      const { embedder } = resolveAppProviders(ctx.vault.config());
      const res = await saveTakeaway(ctx, raw as Parameters<typeof saveTakeaway>[1], { embedder });
      broadcast(IPC.evVaultChanged, { reason: 'ingest', entityType: 'source', entityId: res.sourceId } satisfies VaultChangedEvent);
      return { ok: true, sourceId: res.sourceId, commit: res.commit };
    } catch (err) {
      return { ok: false, error: (err as Error).message };
    }
  });

  handle(IPC.digestsList, () => listDigests(ctx.db));
  handle(IPC.digestsGet, (id: unknown) => getDigest(ctx.vault, z.string().regex(/^\d{4}-W\d{2}$/).parse(id)));
  handle(IPC.digestsGenerate, async (): Promise<DigestGenerateResult> => {
    const { chat } = resolveAppProviders(ctx.vault.config());
    if (!chat) return { ok: false, error: 'No in-app LLM configured — add a provider in 06 / Settings.' };
    try {
      const res = await generateDigest(ctx, { chat });
      broadcast(IPC.evVaultChanged, { reason: 'edit', entityType: 'digest', entityId: res.digest.id } satisfies VaultChangedEvent);
      return { ok: true, id: res.digest.id, replaced: res.replaced };
    } catch (err) {
      return { ok: false, error: (err as Error).message };
    }
  });

  registerSettingsIpc({ ctx, broadcast });

  handle(IPC.revealInFinder, (rel: unknown) => {
    const abs = path.resolve(ctx.vault.root, z.string().parse(rel));
    if (abs.startsWith(ctx.vault.root)) shell.showItemInFolder(abs);
  });
}
