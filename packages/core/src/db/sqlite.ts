import { mkdirSync } from 'node:fs';
import path from 'node:path';
import Database from 'better-sqlite3';

export type DB = Database.Database;

/**
 * SQLite connection + forward-only migrations for the derived index.
 *
 * WAL mode + busy_timeout let the Electron app and the standalone MCP server
 * read/write `.foundry/index.sqlite` concurrently.
 */

const MIGRATIONS: readonly string[] = [
  // v1 — core schema (ARCHITECTURE_PLAN §4.1) + bookkeeping tables
  `
  CREATE TABLE concepts (
    id TEXT PRIMARY KEY,
    title TEXT NOT NULL,
    domain TEXT NOT NULL,
    secondary_domains TEXT NOT NULL DEFAULT '[]',
    kind TEXT NOT NULL,
    maturity TEXT NOT NULL,
    layer TEXT NOT NULL DEFAULT 'internals',
    delta TEXT NOT NULL DEFAULT '',
    synthesis_md TEXT NOT NULL DEFAULT '',
    nuances_md TEXT NOT NULL DEFAULT '',
    question_ids TEXT NOT NULL DEFAULT '[]',
    file_path TEXT NOT NULL,
    content_hash TEXT NOT NULL,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );

  CREATE TABLE sources (
    id TEXT PRIMARY KEY,
    title TEXT NOT NULL,
    source_type TEXT NOT NULL,
    origin_url TEXT,
    raw_file TEXT,
    captured_via TEXT NOT NULL,
    why_saved TEXT NOT NULL DEFAULT '',
    excerpt TEXT NOT NULL DEFAULT '',
    file_path TEXT NOT NULL,
    content_hash TEXT NOT NULL,
    captured_at TEXT NOT NULL
  );

  -- origin: which side declared the relation ('concept' frontmatter or 'source' frontmatter)
  CREATE TABLE concept_sources (
    concept_id TEXT NOT NULL,
    source_id TEXT NOT NULL,
    origin TEXT NOT NULL,
    position INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (concept_id, source_id, origin)
  );
  CREATE INDEX idx_concept_sources_source ON concept_sources(source_id);

  CREATE TABLE concept_links (
    from_concept_id TEXT NOT NULL,
    to_concept_id TEXT NOT NULL,
    is_cross_domain INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (from_concept_id, to_concept_id)
  );
  CREATE INDEX idx_concept_links_to ON concept_links(to_concept_id);

  CREATE TABLE questions (
    id TEXT PRIMARY KEY,
    title TEXT NOT NULL,
    domain TEXT NOT NULL,
    status TEXT NOT NULL,
    confidence INTEGER NOT NULL DEFAULT 20,
    working_answer TEXT NOT NULL DEFAULT '',
    open_gaps TEXT NOT NULL DEFAULT '[]',
    evidence_concepts TEXT NOT NULL DEFAULT '[]',
    file_path TEXT NOT NULL,
    content_hash TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );

  CREATE TABLE digests (
    id TEXT PRIMARY KEY,
    title TEXT NOT NULL,
    week_start TEXT NOT NULL,
    week_end TEXT NOT NULL,
    body TEXT NOT NULL DEFAULT '',
    file_path TEXT NOT NULL,
    content_hash TEXT NOT NULL,
    generated_at TEXT NOT NULL
  );

  CREATE TABLE drills (
    id TEXT PRIMARY KEY,
    concept_id TEXT NOT NULL,
    prompt TEXT NOT NULL,
    rubric_json TEXT NOT NULL,
    due TEXT NOT NULL,
    stability REAL NOT NULL DEFAULT 0,
    difficulty REAL NOT NULL DEFAULT 5.0,
    elapsed_days INTEGER NOT NULL DEFAULT 0,
    scheduled_days INTEGER NOT NULL DEFAULT 0,
    learning_steps INTEGER NOT NULL DEFAULT 0,
    reps INTEGER NOT NULL DEFAULT 0,
    lapses INTEGER NOT NULL DEFAULT 0,
    state INTEGER NOT NULL DEFAULT 0,
    last_review TEXT
  );
  CREATE INDEX idx_drills_concept ON drills(concept_id);
  CREATE INDEX idx_drills_due ON drills(due);

  CREATE TABLE embeddings (
    entity_type TEXT NOT NULL,
    entity_id TEXT NOT NULL,
    model TEXT NOT NULL,
    dims INTEGER NOT NULL,
    vector BLOB NOT NULL,
    content_hash TEXT NOT NULL DEFAULT '',
    updated_at TEXT NOT NULL,
    PRIMARY KEY (entity_type, entity_id)
  );

  CREATE TABLE mcp_activity (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    agent TEXT NOT NULL,
    tool_name TEXT NOT NULL,
    summary TEXT NOT NULL,
    created_at TEXT NOT NULL
  );
  CREATE INDEX idx_mcp_activity_created ON mcp_activity(created_at);

  -- Files whose last parse failed (surfaced in the UI instead of crashing the indexer)
  CREATE TABLE index_errors (
    file_path TEXT PRIMARY KEY,
    message TEXT NOT NULL,
    created_at TEXT NOT NULL
  );

  CREATE VIRTUAL TABLE search_fts USING fts5(
    entity_type UNINDEXED,
    entity_id UNINDEXED,
    title,
    domain,
    delta,
    body,
    tokenize = 'porter unicode61'
  );
  `,
  // v2 — performance: file_path lookups ran a full table scan per indexed file, and FTS5 can only
  // delete efficiently by rowid, so (entity_type, entity_id) → FTS rowid lives in an indexed side table.
  // Together these made a full sync O(N²).
  `
  CREATE INDEX idx_concepts_file ON concepts(file_path);
  CREATE INDEX idx_sources_file ON sources(file_path);
  CREATE INDEX idx_questions_file ON questions(file_path);
  CREATE INDEX idx_digests_file ON digests(file_path);

  CREATE TABLE search_docs (
    rowid INTEGER PRIMARY KEY,
    entity_type TEXT NOT NULL,
    entity_id TEXT NOT NULL,
    UNIQUE (entity_type, entity_id)
  );
  INSERT OR IGNORE INTO search_docs (rowid, entity_type, entity_id)
    SELECT rowid, entity_type, entity_id FROM search_fts;

  -- Bumped on every embeddings write (from any process) so search can cache decoded vectors.
  CREATE TABLE embeddings_version (id INTEGER PRIMARY KEY CHECK (id = 1), version INTEGER NOT NULL);
  INSERT INTO embeddings_version (id, version) VALUES (1, 0);
  CREATE TRIGGER embeddings_ai AFTER INSERT ON embeddings BEGIN UPDATE embeddings_version SET version = version + 1; END;
  CREATE TRIGGER embeddings_au AFTER UPDATE ON embeddings BEGIN UPDATE embeddings_version SET version = version + 1; END;
  CREATE TRIGGER embeddings_ad AFTER DELETE ON embeddings BEGIN UPDATE embeddings_version SET version = version + 1; END;
  `
];

export const SCHEMA_VERSION = MIGRATIONS.length;

export interface OpenDbOptions {
  readonly?: boolean;
}

export function openDatabase(file: string, options: OpenDbOptions = {}): DB {
  if (file !== ':memory:') mkdirSync(path.dirname(file), { recursive: true });
  const db = new Database(file, { readonly: options.readonly ?? false });
  db.pragma('busy_timeout = 5000');
  if (!options.readonly) {
    db.pragma('journal_mode = WAL');
    db.pragma('synchronous = NORMAL');
    db.pragma('foreign_keys = ON');
    migrate(db);
  }
  return db;
}

export function migrate(db: DB): void {
  const current = db.pragma('user_version', { simple: true }) as number;
  if (current > SCHEMA_VERSION) {
    throw new Error(`index schema v${current} is newer than this build supports (v${SCHEMA_VERSION})`);
  }
  for (let v = current; v < SCHEMA_VERSION; v++) {
    const sql = MIGRATIONS[v];
    if (sql === undefined) continue;
    db.transaction(() => {
      db.exec(sql);
      db.pragma(`user_version = ${v + 1}`);
    }).immediate();
  }
}
