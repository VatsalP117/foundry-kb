import { embeddingTextFor } from '../db/indexer.js';
import { upsertEmbedding } from '../db/search.js';
import type { DB } from '../db/sqlite.js';
import type { LlmProvider } from '../llm/types.js';
import { contentHash } from '../vault/markdown.js';
import type { Vault } from '../vault/vault.js';

/** Compute and store vectors for vault entities (concepts, sources, questions). */

export type EmbeddableType = 'concept' | 'source' | 'question';

export interface EmbedDeps {
  db: DB;
  vault: Vault;
  embedder: LlmProvider;
  now?: Date;
}

function textFor(vault: Vault, type: EmbeddableType, id: string): string | null {
  if (!vault.exists(type, id)) return null;
  switch (type) {
    case 'concept':
      return embeddingTextFor({ type, doc: vault.readConcept(id) });
    case 'source':
      return embeddingTextFor({ type, doc: vault.readSource(id) });
    case 'question':
      return embeddingTextFor({ type, doc: vault.readQuestion(id) });
  }
}

/** Embed the given entities in one batch. Returns the number of vectors stored. */
export async function embedEntities(deps: EmbedDeps, entities: Array<{ type: EmbeddableType; id: string }>): Promise<number> {
  const items = entities.flatMap((e) => {
    const text = textFor(deps.vault, e.type, e.id);
    return text ? [{ ...e, text }] : [];
  });
  if (items.length === 0) return 0;
  const vectors = await deps.embedder.embed(items.map((i) => i.text));
  items.forEach((item, i) => {
    const vector = vectors[i];
    if (!vector) return;
    upsertEmbedding(
      deps.db,
      { entityType: item.type, entityId: item.id, model: deps.embedder.embeddingModel, vector, contentHash: contentHash(item.text) },
      deps.now
    );
  });
  return items.length;
}

/**
 * Backfill: embed every entity whose vector is missing, stale (text changed) or
 * produced by a different model. Use after configuring/changing the embedding model.
 */
export async function embedStale(deps: EmbedDeps, options: { batchSize?: number } = {}): Promise<{ embedded: number; upToDate: number }> {
  const rows = deps.db
    .prepare(
      `SELECT 'concept' AS type, id FROM concepts UNION ALL SELECT 'source', id FROM sources UNION ALL SELECT 'question', id FROM questions`
    )
    .all() as Array<{ type: EmbeddableType; id: string }>;
  const existing = new Map(
    (
      deps.db.prepare('SELECT entity_type, entity_id, model, content_hash FROM embeddings').all() as Array<{
        entity_type: string;
        entity_id: string;
        model: string;
        content_hash: string;
      }>
    ).map((r) => [`${r.entity_type}:${r.entity_id}`, r])
  );
  const stale = rows.filter((r) => {
    const text = textFor(deps.vault, r.type, r.id);
    if (!text) return false;
    const e = existing.get(`${r.type}:${r.id}`);
    return !e || e.model !== deps.embedder.embeddingModel || e.content_hash !== contentHash(text);
  });
  const size = options.batchSize ?? 32;
  let embedded = 0;
  for (let i = 0; i < stale.length; i += size) embedded += await embedEntities(deps, stale.slice(i, i + size));
  return { embedded, upToDate: rows.length - stale.length };
}
