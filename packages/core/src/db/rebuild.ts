import { existsSync } from 'node:fs';
import type { LlmProvider } from '../llm/types.js';
import { embedStale } from '../pipelines/embed.js';
import { exportFsrsState } from '../retention/fsrsState.js';
import type { Vault } from '../vault/vault.js';
import type { Indexer } from './indexer.js';
import type { DB } from './sqlite.js';

/**
 * "Rebuild index": throw away every row derived from Markdown and re-index the
 * whole vault from disk. FSRS state is restored from `.foundry/fsrs-state.json`.
 * Kept: the embedding cache (keyed by content hash, so unchanged text is not
 * re-embedded) and `mcp_activity` (history that exists only in SQLite).
 */

const DERIVED_TABLES = ['concept_sources', 'concept_links', 'drills', 'concepts', 'sources', 'questions', 'digests', 'index_errors', 'search_fts', 'search_docs'] as const;

export interface RebuildIndexResult {
  indexed: number;
  errors: Array<{ path: string; message: string }>;
  /** Embeddings whose entity no longer exists. */
  orphanEmbeddingsRemoved: number;
  /** Entities (re-)embedded because they were missing or stale; null without an embedder. */
  embedded: number | null;
  embedError?: string;
  durationMs: number;
}

export async function rebuildIndex(
  ctx: { db: DB; vault: Vault; indexer: Indexer },
  options: { embedder?: LlmProvider | null } = {}
): Promise<RebuildIndexResult> {
  const started = performance.now();
  // Never lose review history: if the JSON mirror is missing, write it from SQLite first.
  if (!existsSync(ctx.vault.paths.fsrsState)) exportFsrsState(ctx.db, ctx.vault.root);

  ctx.db.transaction(() => {
    for (const table of DERIVED_TABLES) ctx.db.prepare(`DELETE FROM ${table}`).run();
  })();

  const res = ctx.indexer.indexAll({ force: true });

  const orphans = ctx.db
    .prepare(
      `DELETE FROM embeddings WHERE
         (entity_type = 'concept' AND entity_id NOT IN (SELECT id FROM concepts)) OR
         (entity_type = 'source' AND entity_id NOT IN (SELECT id FROM sources)) OR
         (entity_type = 'question' AND entity_id NOT IN (SELECT id FROM questions))`
    )
    .run().changes;

  let embedded: number | null = null;
  let embedError: string | undefined;
  if (options.embedder) {
    try {
      embedded = (await embedStale({ db: ctx.db, vault: ctx.vault, embedder: options.embedder })).embedded;
    } catch (err) {
      embedError = (err as Error).message;
    }
  }
  return {
    indexed: res.indexed,
    errors: res.errors,
    orphanEmbeddingsRemoved: orphans,
    embedded,
    ...(embedError ? { embedError } : {}),
    durationMs: Math.round(performance.now() - started)
  };
}
