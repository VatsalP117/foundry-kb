import type Database from 'better-sqlite3';
import { existsSync } from 'node:fs';
import { contentHash, VaultParseError, parseDocument } from '../vault/markdown.js';
import { isDrillableKind, type Concept, type Digest, type EntityType, type Question, type Source } from '../vault/schema.js';
import type { Vault } from '../vault/vault.js';
import { loadFsrsStateFile, newCardState, type FsrsCardState } from '../retention/fsrsState.js';
import type { DB } from './sqlite.js';

type Statement = Database.Statement<unknown[]>;

/**
 * Markdown → SQLite indexer. Full rebuild + incremental (content-hash based).
 * Parse failures are recorded in `index_errors` and never abort indexing.
 */

export interface IndexFileResult {
  path: string;
  status: 'indexed' | 'unchanged' | 'removed' | 'error' | 'ignored';
  entityType?: EntityType;
  entityId?: string;
  error?: string;
}

export interface IndexAllResult {
  indexed: number;
  unchanged: number;
  removed: number;
  errors: Array<{ path: string; message: string }>;
  durationMs: number;
}

const ENTITY_TABLES: Record<EntityType, string> = {
  concept: 'concepts',
  source: 'sources',
  question: 'questions',
  digest: 'digests'
};

export class Indexer {
  private fsrsCache: Map<string, FsrsCardState> | null = null;
  /** True while indexAll() runs: per-file cross-domain recompute is deferred to one pass at the end. */
  private batching = false;
  private readonly statements = new Map<string, Statement>();

  /** Prepared-statement cache: re-preparing per file was a large share of indexing time. */
  private stmt(sql: string): Statement {
    let s = this.statements.get(sql);
    if (!s) {
      s = this.db.prepare(sql);
      this.statements.set(sql, s);
    }
    return s;
  }

  constructor(
    readonly db: DB,
    readonly vault: Vault,
    private readonly now: () => Date = () => new Date()
  ) {}

  /** Index every Markdown file in the vault and drop rows for files that no longer exist. */
  indexAll(options: { force?: boolean } = {}): IndexAllResult {
    const started = performance.now();
    this.fsrsCache = loadFsrsStateFile(this.vault.root);
    this.batching = true;
    const result: IndexAllResult = { indexed: 0, unchanged: 0, removed: 0, errors: [], durationMs: 0 };
    try {
      // One write transaction for the whole sync: per-file commits (and their WAL fsyncs)
      // dominated full rebuilds. Per-file transactions below nest as savepoints.
      this.db.transaction(() => this.syncAll(options, result)).immediate();
    } finally {
      this.fsrsCache = null;
      this.batching = false;
    }
    result.durationMs = Math.round(performance.now() - started);
    return result;
  }

  private syncAll(options: { force?: boolean }, result: IndexAllResult): void {
    {
      const files = this.vault.listFiles();
      const onDisk = new Set(files);
      for (const file of files) {
        const r = this.indexFile(file, options);
        if (r.status === 'indexed') result.indexed++;
        else if (r.status === 'unchanged') result.unchanged++;
        else if (r.status === 'error') result.errors.push({ path: file, message: r.error ?? 'unknown error' });
      }
      for (const [type, table] of Object.entries(ENTITY_TABLES) as Array<[EntityType, string]>) {
        const rows = this.stmt(`SELECT file_path FROM ${table}`).all() as Array<{ file_path: string }>;
        for (const { file_path } of rows) {
          if (!onDisk.has(file_path)) {
            this.removeEntityByPath(type, file_path);
            result.removed++;
          }
        }
      }
      const errorRows = this.stmt('SELECT file_path FROM index_errors').all() as Array<{ file_path: string }>;
      for (const { file_path } of errorRows) {
        if (!onDisk.has(file_path)) this.stmt('DELETE FROM index_errors WHERE file_path = ?').run(file_path);
      }
      this.recomputeCrossDomain();
    }
  }

  /** Incrementally (re)index one vault-relative Markdown file. Handles deletions too. */
  indexFile(relativePath: string, options: { force?: boolean } = {}): IndexFileResult {
    const type = this.vault.entityTypeForPath(relativePath);
    if (!type) return { path: relativePath, status: 'ignored' };
    const abs = this.vault.absolute(relativePath);
    if (!existsSync(abs)) return this.removeFile(relativePath);

    const content = this.vault.readText(relativePath);
    const hash = contentHash(content);
    const table = ENTITY_TABLES[type];
    const existing = this.stmt(`SELECT id, content_hash FROM ${table} WHERE file_path = ?`).get(relativePath) as
      | { id: string; content_hash: string }
      | undefined;
    if (!options.force && existing?.content_hash === hash) {
      return { path: relativePath, status: 'unchanged', entityType: type, entityId: existing.id };
    }

    let parsed;
    try {
      parsed = parseDocument(type, content, relativePath);
    } catch (err) {
      const message = err instanceof VaultParseError ? err.message : `${relativePath}: ${(err as Error).message}`;
      this.db
        .prepare('INSERT OR REPLACE INTO index_errors (file_path, message, created_at) VALUES (?, ?, ?)')
        .run(relativePath, message, this.now().toISOString());
      return { path: relativePath, status: 'error', entityType: type, error: message };
    }

    this.db.transaction(() => {
      if (existing && existing.id !== parsed.doc.id) this.removeEntity(type, existing.id);
      switch (parsed.type) {
        case 'concept':
          this.upsertConcept(parsed.doc, relativePath, hash);
          break;
        case 'source':
          this.upsertSource(parsed.doc, relativePath, hash);
          break;
        case 'question':
          this.upsertQuestion(parsed.doc, relativePath, hash);
          break;
        case 'digest':
          this.upsertDigest(parsed.doc, relativePath, hash);
          break;
      }
      this.stmt('DELETE FROM index_errors WHERE file_path = ?').run(relativePath);
    }).immediate();
    if (parsed.type === 'concept' && !this.batching) this.recomputeCrossDomain();

    return { path: relativePath, status: 'indexed', entityType: type, entityId: parsed.doc.id };
  }

  removeFile(relativePath: string): IndexFileResult {
    const type = this.vault.entityTypeForPath(relativePath);
    if (!type) return { path: relativePath, status: 'ignored' };
    const row = this.stmt(`SELECT id FROM ${ENTITY_TABLES[type]} WHERE file_path = ?`).get(relativePath) as
      | { id: string }
      | undefined;
    this.removeEntityByPath(type, relativePath);
    this.stmt('DELETE FROM index_errors WHERE file_path = ?').run(relativePath);
    return { path: relativePath, status: 'removed', entityType: type, ...(row ? { entityId: row.id } : {}) };
  }

  // -------------------------------------------------------------------------
  // Upserts
  // -------------------------------------------------------------------------

  private upsertConcept(c: Concept, filePath: string, hash: string): void {
    this.stmt('DELETE FROM concepts WHERE id = ? OR file_path = ?').run(c.id, filePath);
    this.stmt(
      `INSERT INTO concepts (id, title, domain, secondary_domains, kind, maturity, layer, delta, synthesis_md,
         nuances_md, question_ids, file_path, content_hash, created_at, updated_at)
       VALUES (@id, @title, @domain, @secondary_domains, @kind, @maturity, @layer, @delta, @synthesis_md,
         @nuances_md, @question_ids, @file_path, @content_hash, @created_at, @updated_at)`
    ).run({
      id: c.id,
      title: c.title,
      domain: c.domain,
      secondary_domains: JSON.stringify(c.secondary_domains),
      kind: c.kind,
      maturity: c.maturity,
      layer: c.layer,
      delta: c.delta,
      synthesis_md: c.synthesis.map((s) => `- ${s}`).join('\n'),
      nuances_md: c.nuances.map((s) => `- ${s}`).join('\n'),
      question_ids: JSON.stringify(c.questions),
      file_path: filePath,
      content_hash: hash,
      created_at: c.created_at,
      updated_at: c.updated_at
    });

    this.stmt(`DELETE FROM concept_sources WHERE concept_id = ? AND origin = 'concept'`).run(c.id);
    const insertSource = this.stmt(
      `INSERT OR IGNORE INTO concept_sources (concept_id, source_id, origin, position) VALUES (?, ?, 'concept', ?)`
    );
    c.sources.forEach((sourceId, i) => insertSource.run(c.id, sourceId, i));

    this.stmt('DELETE FROM concept_links WHERE from_concept_id = ?').run(c.id);
    const insertLink = this.stmt('INSERT OR IGNORE INTO concept_links (from_concept_id, to_concept_id) VALUES (?, ?)');
    for (const to of c.links) if (to !== c.id) insertLink.run(c.id, to);

    this.syncDrills(c);

    this.replaceFts('concept', c.id, {
      title: c.title,
      domain: [c.domain, ...c.secondary_domains].join(' '),
      delta: c.delta,
      body: [...c.synthesis, ...c.nuances, ...c.drills.map((d) => d.prompt), ...c.extra_sections.map((s) => s.body)].join('\n')
    });
  }

  /** Keep drill text in sync with Markdown while preserving FSRS scheduling state. */
  private syncDrills(c: Concept): void {
    const drills = isDrillableKind(c.kind) ? c.drills : [];
    const keep = new Set(drills.map((d) => d.id));
    const current = this.stmt('SELECT id FROM drills WHERE concept_id = ?').all(c.id) as Array<{ id: string }>;
    const del = this.stmt('DELETE FROM drills WHERE id = ?');
    for (const { id } of current) if (!keep.has(id)) del.run(id);

    const fsrsFile = this.fsrsCache ?? loadFsrsStateFile(this.vault.root);
    const select = this.stmt('SELECT id FROM drills WHERE id = ?');
    const update = this.stmt('UPDATE drills SET concept_id = ?, prompt = ?, rubric_json = ? WHERE id = ?');
    const insert = this.stmt(
      `INSERT INTO drills (id, concept_id, prompt, rubric_json, due, stability, difficulty, elapsed_days,
         scheduled_days, learning_steps, reps, lapses, state, last_review)
       VALUES (@id, @concept_id, @prompt, @rubric_json, @due, @stability, @difficulty, @elapsed_days,
         @scheduled_days, @learning_steps, @reps, @lapses, @state, @last_review)`
    );
    for (const d of drills) {
      if (select.get(d.id)) {
        update.run(c.id, d.prompt, JSON.stringify(d.rubric), d.id);
        continue;
      }
      const state = fsrsFile.get(d.id) ?? newCardState(c.id, this.now());
      insert.run({ ...state, id: d.id, concept_id: c.id, prompt: d.prompt, rubric_json: JSON.stringify(d.rubric) });
    }
  }

  private upsertSource(s: Source, filePath: string, hash: string): void {
    this.stmt('DELETE FROM sources WHERE id = ? OR file_path = ?').run(s.id, filePath);
    this.stmt(
      `INSERT INTO sources (id, title, source_type, origin_url, raw_file, captured_via, why_saved, excerpt,
         file_path, content_hash, captured_at)
       VALUES (@id, @title, @source_type, @origin_url, @raw_file, @captured_via, @why_saved, @excerpt,
         @file_path, @content_hash, @captured_at)`
    ).run({
      id: s.id,
      title: s.title,
      source_type: s.source_type,
      origin_url: s.origin_url ?? null,
      raw_file: s.raw_file ?? null,
      captured_via: s.captured_via,
      why_saved: s.why_saved,
      excerpt: s.excerpts.join('\n\n'),
      file_path: filePath,
      content_hash: hash,
      captured_at: s.captured_at
    });
    this.stmt(`DELETE FROM concept_sources WHERE source_id = ? AND origin = 'source'`).run(s.id);
    const insert = this.stmt(
      `INSERT OR IGNORE INTO concept_sources (concept_id, source_id, origin, position) VALUES (?, ?, 'source', 0)`
    );
    for (const conceptId of s.concepts) insert.run(conceptId, s.id);
    this.replaceFts('source', s.id, {
      title: s.title,
      domain: s.source_type,
      delta: s.why_saved,
      body: [...s.excerpts, s.clean_text].join('\n\n')
    });
  }

  private upsertQuestion(q: Question, filePath: string, hash: string): void {
    this.stmt('DELETE FROM questions WHERE id = ? OR file_path = ?').run(q.id, filePath);
    this.stmt(
      `INSERT INTO questions (id, title, domain, status, confidence, working_answer, open_gaps, evidence_concepts,
         file_path, content_hash, updated_at)
       VALUES (@id, @title, @domain, @status, @confidence, @working_answer, @open_gaps, @evidence_concepts,
         @file_path, @content_hash, @updated_at)`
    ).run({
      id: q.id,
      title: q.title,
      domain: q.domain,
      status: q.status,
      confidence: q.confidence,
      working_answer: q.working_answer,
      open_gaps: JSON.stringify(q.open_gaps),
      evidence_concepts: JSON.stringify(q.evidence_concepts),
      file_path: filePath,
      content_hash: hash,
      updated_at: q.updated_at
    });
    this.replaceFts('question', q.id, {
      title: q.title,
      domain: q.domain,
      delta: '',
      body: [q.working_answer, ...q.open_gaps].join('\n')
    });
  }

  private upsertDigest(d: Digest, filePath: string, hash: string): void {
    this.stmt('DELETE FROM digests WHERE id = ? OR file_path = ?').run(d.id, filePath);
    this.stmt(
      `INSERT INTO digests (id, title, week_start, week_end, body, file_path, content_hash, generated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(d.id, d.title, d.week_start, d.week_end, d.body, filePath, hash, d.generated_at);
    this.replaceFts('digest', d.id, { title: d.title, domain: '', delta: '', body: d.body });
  }

  // -------------------------------------------------------------------------
  // Removal & derived columns
  // -------------------------------------------------------------------------

  private removeEntityByPath(type: EntityType, filePath: string): void {
    const row = this.stmt(`SELECT id FROM ${ENTITY_TABLES[type]} WHERE file_path = ?`).get(filePath) as
      | { id: string }
      | undefined;
    if (row) this.removeEntity(type, row.id);
  }

  private removeEntity(type: EntityType, id: string): void {
    this.db.transaction(() => {
      this.stmt(`DELETE FROM ${ENTITY_TABLES[type]} WHERE id = ?`).run(id);
      this.deleteFts(type, id);
      this.stmt('DELETE FROM embeddings WHERE entity_type = ? AND entity_id = ?').run(type, id);
      if (type === 'concept') {
        this.stmt(`DELETE FROM concept_sources WHERE concept_id = ? AND origin = 'concept'`).run(id);
        this.stmt('DELETE FROM concept_links WHERE from_concept_id = ?').run(id);
        // FSRS state survives in .foundry/fsrs-state.json if the concept file comes back.
        this.stmt('DELETE FROM drills WHERE concept_id = ?').run(id);
      } else if (type === 'source') {
        this.stmt(`DELETE FROM concept_sources WHERE source_id = ? AND origin = 'source'`).run(id);
      }
    })();
  }

  private deleteFts(type: EntityType, id: string): void {
    const row = this.stmt('SELECT rowid FROM search_docs WHERE entity_type = ? AND entity_id = ?').get(type, id) as
      | { rowid: number }
      | undefined;
    if (!row) return;
    this.stmt('DELETE FROM search_fts WHERE rowid = ?').run(row.rowid);
    this.stmt('DELETE FROM search_docs WHERE rowid = ?').run(row.rowid);
  }

  private replaceFts(type: EntityType, id: string, cols: { title: string; domain: string; delta: string; body: string }): void {
    this.deleteFts(type, id);
    const { lastInsertRowid } = this.stmt(
      'INSERT INTO search_fts (entity_type, entity_id, title, domain, delta, body) VALUES (?, ?, ?, ?, ?, ?)'
    ).run(type, id, cols.title, cols.domain, cols.delta, cols.body);
    this.stmt('INSERT INTO search_docs (rowid, entity_type, entity_id) VALUES (?, ?, ?)').run(lastInsertRowid, type, id);
  }

  /** A link is cross-domain when the two concepts' primary domains differ. */
  recomputeCrossDomain(): void {
    this.db.exec(`
      UPDATE concept_links SET is_cross_domain = COALESCE((
        SELECT CASE WHEN a.domain <> b.domain THEN 1 ELSE 0 END
        FROM concepts a JOIN concepts b ON b.id = concept_links.to_concept_id
        WHERE a.id = concept_links.from_concept_id
      ), 0)
    `);
  }
}

/** Text used to embed an entity for semantic search. */
export function embeddingTextFor(
  doc: { type: 'concept'; doc: Concept } | { type: 'source'; doc: Source } | { type: 'question'; doc: Question }
): string {
  switch (doc.type) {
    case 'concept':
      return [doc.doc.title, doc.doc.delta, ...doc.doc.synthesis, ...doc.doc.nuances].join('\n');
    case 'source':
      return [doc.doc.title, doc.doc.why_saved, ...doc.doc.excerpts, doc.doc.clean_text.slice(0, 4000)].join('\n');
    case 'question':
      return [doc.doc.title, doc.doc.working_answer, ...doc.doc.open_gaps].join('\n');
  }
}
