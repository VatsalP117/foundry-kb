# Foundry KB — Architecture & Implementation Blueprint

> **Purpose:** Complete technical specification and phased build plan for **Foundry KB**, a local-first macOS personal knowledge base designed for active learning, long-term retention, and seamless cross-AI use (Antigravity, Claude Desktop, Claude Code, and in-app OpenAI-compatible LLMs).
>
> **UI Reference:** Pair this spec with the interactive Factory-inspired mockup at [docs/ui-mockup.html](./ui-mockup.html).

---

## 1. Core Design Philosophy

Foundry KB avoids the **"collector's fallacy"** (saving links into a write-only folder graveyard) through six architectural invariants:

1. **Two-Layer Storage (Immutable Sources → Living Concept Wiki):** Raw articles, saved `.html` snapshots, and AI chat excerpts live immutably in `sources/` + `raw/`. Synthesized understanding lives in `concepts/`, where new readings **merge into** existing concept pages and flag cross-source nuances/contradictions.
2. **Mental Model Delta (`Δ My Take`):** Every concept highlights the learner's personal takeaway—what surprised them or shifted their mental model—above generic AI prose.
3. **Plain Markdown + Git as Source of Truth:** 100% of knowledge lives in human-readable Markdown with YAML frontmatter in a local Git repository (`~/FoundryVault`). SQLite is a purely derived, rebuildable index.
4. **Universal AI Access via Local MCP Server:** Any MCP-compatible AI (Antigravity, Claude Code, Claude Desktop) can ingest new readings, query what the user already knows (`kb_get_context`), and log recall without extra glue.
5. **In-App OpenAI-Compatible LLM Engine:** Standalone intelligence inside the macOS app—ingestion synthesis, Feynman grading, "Ask My Vault" RAG chat, Open Question synthesis, and weekly digests—works with **any OpenAI-compatible API** (OpenAI, OpenRouter, Ollama, LM Studio, LiteLLM, vLLM, or custom base URL) plus an optional local `claude` CLI bridge.
6. **Selective Active Retention (FSRS + Feynman):** Only `Mental Model` and `Architecture` concepts enter FSRS spaced repetition; `Reference` notes stay search-only.

---

## 2. Recommended Tech Stack & Monorepo Layout

### Why This Stack
**Electron + Vite + React 19 + TypeScript + SQLite (`better-sqlite3`)** gives a **100% unified TypeScript codebase** shared across the macOS app, the ingestion/LLM engine, the SQLite + vector search layer, and the standalone MCP server. Zero Rust/IPC serialization overhead, native macOS window chrome (`hiddenInset`), `safeStorage` Keychain encryption for API keys, and fast iteration for Claude Code.

| Layer | Technology | Rationale |
| :--- | :--- | :--- |
| Desktop Shell | **Electron 34+ (`electron-vite`)** | Native macOS `hiddenInset` titlebar, `safeStorage` Keychain encryption, drag-and-drop `.html`/`.md`, local IPC. |
| Frontend UI | **React 19 + TypeScript + Tailwind CSS v4** | Pixel-exact Factory dark/light aesthetic, crisp SVG DAG visualization, fast HMR. |
| State & Routing | **Zustand** (lightweight client state) | Clean view switching, modal state, live IPC sync without Redux boilerplate. |
| Local Index DB | **`better-sqlite3` + SQLite FTS5** | Fast synchronous local index, BM25 full-text search, rebuildable from Markdown. |
| Semantic Search | **Float32Array cosine similarity in SQLite BLOBs** | Sub-5ms brute-force cosine search for <10k chunks; zero native `sqlite-vec` Apple Silicon build issues. |
| Spaced Repetition | **`ts-fsrs`** | Official TypeScript implementation of FSRS-5. |
| HTML/URL Parsing | **`@mozilla/readability` + `linkedom` + `turndown`** | Cleanly strips nav/ads from saved `.html` files and URLs into structured Markdown while preserving raw snapshots. |
| File Sync | **`chokidar` + `gray-matter` + `simple-git`** | Live re-indexing whenever MCP agents or external editors modify Markdown; automatic local Git commits. |
| In-App LLM | **`openai` SDK (v4+) + `zod`** | Universal OpenAI-compatible chat completions & embeddings (`baseURL` configurable) + strict Zod schema validation & retry. |
| MCP Server | **`@modelcontextprotocol/sdk` (stdio)** | Standard MCP server executable that Antigravity, Claude Code, and Claude Desktop connect to directly. |
| Package Manager | **`pnpm` workspaces** | Clean monorepo with shared `@foundry/core`. |

### Monorepo Directory Tree

```text
foundry-kb/
├── package.json                  # pnpm workspace root
├── pnpm-workspace.yaml
├── packages/
│   ├── core/                     # Shared engine (used by BOTH Electron & MCP server)
│   │   ├── src/
│   │   │   ├── config.ts         # Vault path, config loader
│   │   │   ├── vault/
│   │   │   │   ├── schema.ts     # Zod schemas for Concept, Source, Question, Drill
│   │   │   │   ├── markdown.ts   # Parse/serialize YAML frontmatter + sections
│   │   │   │   ├── git.ts        # Auto-commit helper (simple-git)
│   │   │   │   └── html.ts       # Readability + Turndown + raw snapshot saver
│   │   │   ├── db/
│   │   │   │   ├── sqlite.ts     # SQLite connection, WAL mode, migrations
│   │   │   │   ├── indexer.ts    # Full & incremental Markdown -> SQLite sync
│   │   │   │   ├── watcher.ts    # chokidar watcher -> incremental re-index
│   │   │   │   └── search.ts     # Hybrid BM25 (FTS5) + Cosine Embedding RRF search
│   │   │   ├── llm/
│   │   │   │   ├── provider.ts   # OpenAI-compatible client + Ollama/OpenRouter/Custom presets
│   │   │   │   ├── claudeCli.ts  # Optional local `claude -p` bridge adapter
│   │   │   │   ├── prompts.ts    # Structured prompts (Ingest, Merge, Feynman, Digest, Chat)
│   │   │   │   └── structured.ts # JSON extraction + Zod validation + 1x repair retry
│   │   │   ├── pipelines/
│   │   │   │   ├── ingest.ts     # End-to-end ingest -> match -> merge -> drill -> commit
│   │   │   │   ├── recall.ts     # ts-fsrs scheduler + Feynman grading pipeline
│   │   │   │   ├── questions.ts  # Open question evidence linking & working-answer synthesis
│   │   │   │   ├── chat.ts       # "Ask My Vault" RAG chat pipeline with citations
│   │   │   │   └── digest.ts     # Weekly cross-domain synthesis generator
│   │   │   └── index.ts
│   │   └── package.json
│   └── mcp-server/               # Standalone stdio MCP binary for Antigravity / Claude / Claude Code
│       ├── src/
│       │   ├── index.ts          # MCP server registration & tool handlers
│       │   └── tools.ts          # Tool schemas & responses
│       └── package.json
└── apps/
    └── desktop/                  # Electron + React macOS app
        ├── electron.vite.config.ts
        ├── src/
        │   ├── main/             # Electron main process (window, IPC, safeStorage, file drop)
        │   ├── preload/          # Typed contextBridge API (`window.foundry`)
        │   └── renderer/         # React 19 + Tailwind v4 UI
        │       ├── styles/       # Factory design tokens (dark + warm light)
        │       ├── store/        # Zustand app store
        │       ├── components/   # Titlebar, Sidebar, CommandPalette, IngestModal, AskVaultDrawer
        │       └── views/        # RadarView, WikiView, DagView, RecallView, QuestionsView, SettingsView
        └── package.json
```

---

## 3. Vault On-Disk Layout & Markdown Schemas (Source of Truth)

Default vault location: `~/FoundryVault` (configurable on first launch; initialized automatically as a Git repo).

```text
~/FoundryVault/
├── .git/
├── .gitignore                    # Ignores .foundry/index.sqlite*
├── .foundry/
│   ├── index.sqlite              # Derived SQLite index + FTS5 + embeddings + FSRS state
│   └── config.json               # Non-secret vault preferences (domains, active provider preset)
├── concepts/                     # Living Concept Wiki (1 file per concept)
│   ├── lsm-vs-btree.md
│   └── postgres-mvcc.md
├── sources/                      # Normalized source metadata + clean markdown extracts
│   └── 2026-12-13-routine-vacuuming.md
├── raw/                          # Immutable original artifacts (saved .html, .pdf, raw clips)
│   └── 2026-12-13-routine-vacuuming.html
├── questions/                    # Active Open Questions board
│   └── q-pgvector-vs-dedicated.md
└── digests/                      # Generated weekly synthesis digests
    └── 2026-W50.md
```

### 3.1 Living Concept File Schema (`concepts/<slug>.md`)

```markdown
---
id: lsm-vs-btree
title: LSM-Tree vs B-Tree Storage Engines
domain: DATABASES
secondary_domains: [SYSTEMS]
kind: mental-model          # mental-model | architecture | reference
maturity: synthesized       # captured | synthesized | retained | applied
layer: foundations          # foundations | internals | applied
sources: [2026-11-28-ddia-ch3, 2026-12-04-rocksdb-tuning]
links: [wal-durability, postgres-mvcc, hnsw-vector-index]
questions: [q-pgvector-vs-dedicated]
created_at: 2026-11-28T10:00:00Z
updated_at: 2026-12-07T14:22:00Z
---

## My Take (Delta)
I always thought B-trees were just "faster reads". The real trade-off is random in-place writes vs sequential append-only writes + background compaction spikes.

## Synthesized Model
- B-Trees update fixed-size 4–16KB pages in-place; predictable read latency (`O(log N)`) but higher write amplification. `[S1]`
- LSM-Trees buffer writes in an in-memory MemTable (backed by WAL), flush immutable SSTables sequentially, and compact asynchronously. `[S1]`
- Bloom filters sit per SSTable to avoid disk reads for non-existent keys during point lookups. `[S1][S2]`

## Cross-Source Nuances
- **DDIA Ch.3 vs. RocksDB Tuning Guide:** DDIA highlights sequential write throughput, whereas RocksDB notes unthrottled L0→L1 compaction causes severe p99 tail-latency stalls on NVMe.

## Conceptual Drills
- id: drill-lsm-bloom
  prompt: When does an LSM-tree hurt read latency compared to a B-tree, and how do Bloom filters mitigate that specific failure mode?
  rubric:
    - Multi-level SSTable probing on point lookups (worst case: missing keys)
    - Per-SSTable in-memory Bloom filter guarantees zero false negatives
    - Edge case: range scans cannot use Bloom filters
```

### 3.2 Source File Schema (`sources/<date>-<slug>.md`)

```markdown
---
id: 2026-12-04-rocksdb-tuning
title: RocksDB Production Tuning & Compaction Traps
source_type: html           # html | url | chat | text
origin_url: https://example.com/rocksdb-tuning
raw_file: raw/2026-12-04-rocksdb-tuning.html
captured_via: mcp-claude    # app | mcp-claude | mcp-antigravity | mcp-claude-code
concepts: [lsm-vs-btree]
captured_at: 2026-12-04T18:10:00Z
---

## Why I Saved This
Great concrete explanation of L0 write stalls and NVMe compaction throttling.

## Key Excerpts
> When write rates exceed compaction bandwidth, L0 files pile up and trigger write stalls...

## Clean Extracted Text
(Readability-cleaned markdown content stored here for full-text search & RAG)
```

### 3.3 Open Question Schema (`questions/<slug>.md`)

```markdown
---
id: q-pgvector-vs-dedicated
title: When should a Postgres app stick with pgvector vs. add a dedicated vector DB?
domain: DATABASES
status: active              # active | answered | parked
confidence: 78              # 0-100
evidence_concepts: [hnsw-vector-index, postgres-mvcc, lsm-vs-btree]
updated_at: 2026-12-08T09:00:00Z
---

## Current Working Answer
Stay on Postgres + pgvector (HNSW + iterative scans) up to ~5–10M embeddings when transactional joins, tenant RLS, and metadata filtering matter more than cross-shard vector throughput.

## Open Gaps
- Benchmark vacuum/bloat behavior under high embedding update churn.
```

---

## 4. Derived SQLite Index & Hybrid Search Engine

`.foundry/index.sqlite` runs in `PRAGMA journal_mode = WAL` so both the Electron app and the standalone MCP server can safely read/write concurrently.

### 4.1 Core Tables (DDL Summary)

```sql
CREATE TABLE concepts (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  domain TEXT NOT NULL,
  secondary_domains TEXT NOT NULL DEFAULT '[]', -- JSON array
  kind TEXT NOT NULL,                           -- mental-model | architecture | reference
  maturity TEXT NOT NULL,                       -- captured | synthesized | retained | applied
  layer TEXT NOT NULL DEFAULT 'internals',      -- foundations | internals | applied
  delta TEXT NOT NULL DEFAULT '',
  synthesis_md TEXT NOT NULL DEFAULT '',
  nuances_md TEXT NOT NULL DEFAULT '',
  file_path TEXT NOT NULL,
  content_hash TEXT NOT NULL,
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
  captured_at TEXT NOT NULL
);

CREATE TABLE concept_sources (
  concept_id TEXT NOT NULL,
  source_id TEXT NOT NULL,
  PRIMARY KEY (concept_id, source_id)
);

CREATE TABLE concept_links (
  from_concept_id TEXT NOT NULL,
  to_concept_id TEXT NOT NULL,
  is_cross_domain INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (from_concept_id, to_concept_id)
);

CREATE TABLE questions (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  domain TEXT NOT NULL,
  status TEXT NOT NULL,
  confidence INTEGER NOT NULL DEFAULT 20,
  working_answer TEXT NOT NULL DEFAULT '',
  evidence_concepts TEXT NOT NULL DEFAULT '[]',
  file_path TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE drills (
  id TEXT PRIMARY KEY,
  concept_id TEXT NOT NULL,
  prompt TEXT NOT NULL,
  rubric_json TEXT NOT NULL,
  -- FSRS-5 state fields (persisted in SQLite + exported to .foundry/fsrs-backup.json for Git!)
  due TEXT NOT NULL,
  stability REAL NOT NULL DEFAULT 0,
  difficulty REAL NOT NULL DEFAULT 5.0,
  elapsed_days INTEGER NOT NULL DEFAULT 0,
  scheduled_days INTEGER NOT NULL DEFAULT 0,
  reps INTEGER NOT NULL DEFAULT 0,
  lapses INTEGER NOT NULL DEFAULT 0,
  state INTEGER NOT NULL DEFAULT 0,             -- 0=New, 1=Learning, 2=Review, 3=Relearning
  last_review TEXT
);

CREATE TABLE embeddings (
  entity_type TEXT NOT NULL,                    -- concept | source | question
  entity_id TEXT NOT NULL,
  model TEXT NOT NULL,
  dims INTEGER NOT NULL,
  vector BLOB NOT NULL,                         -- Float32Array buffer
  updated_at TEXT NOT NULL,
  PRIMARY KEY (entity_type, entity_id)
);

CREATE TABLE mcp_activity (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  agent TEXT NOT NULL,                          -- claude-code | antigravity | claude-desktop | app
  tool_name TEXT NOT NULL,
  summary TEXT NOT NULL,
  created_at TEXT NOT NULL
);

-- Full-Text Search (BM25)
CREATE VIRTUAL TABLE search_fts USING fts5(
  entity_type UNINDEXED,
  entity_id UNINDEXED,
  title,
  domain,
  delta,
  body,
  tokenize = 'porter unicode61'
);
```

> [!TIP]
> **FSRS Git Backup:** Export the `drills` FSRS state to `.foundry/fsrs-state.json` on every review completion so your spaced-repetition progress is also backed up in Git and survives a full SQLite rebuild.

### 4.2 Hybrid Search Algorithm (BM25 + Semantic RRF)
1. Run `search_fts` with BM25 weighting (`title: 4.0`, `delta: 3.0`, `domain: 2.0`, `body: 1.0`) → top 30 results.
2. If an embedding model is configured: embed the query once, compute cosine similarity against all vectors in `embeddings` (in-memory Float32Array dot product) → top 30 results.
3. Combine via **Reciprocal Rank Fusion (RRF)**: `score(d) = Σ 1 / (60 + rank_i(d))`.
4. If no embedding endpoint is configured (offline / zero-config mode), gracefully return pure FTS5 BM25 results with zero errors.

---

## 5. In-App OpenAI-Compatible LLM Architecture

All in-app AI features run through a single provider abstraction in `packages/core/src/llm/provider.ts`.

### 5.1 Provider Profiles & Presets

Users can configure multiple saved **Provider Profiles** in Settings and pick one active profile for **Chat / Synthesis** and optionally a separate profile for **Embeddings** (e.g., OpenRouter for chat + local Ollama `nomic-embed-text` for free embeddings!).

| Preset | Default `baseURL` | Default Chat Model | Default Embedding Model | Auth |
| :--- | :--- | :--- | :--- | :--- |
| **OpenAI** | `https://api.openai.com/v1` | `gpt-4.1` / `gpt-4.1-mini` | `text-embedding-3-small` | API Key |
| **OpenRouter** | `https://openrouter.ai/api/v1` | `anthropic/claude-sonnet-4` | `openai/text-embedding-3-small` | API Key |
| **Ollama (Local)** | `http://localhost:11434/v1` | `qwen2.5:14b` / `llama3.3` | `nomic-embed-text` | Optional (`ollama`) |
| **LM Studio (Local)** | `http://localhost:1234/v1` | *(auto-fetched via `/v1/models`)* | *(optional)* | Optional (`lm-studio`) |
| **Custom OpenAI-Compatible** | *(user-entered URL)* | *(user-entered or `/v1/models`)* | *(optional)* | Bearer key + custom headers |
| **Claude CLI Bridge (Optional)** | Local `claude -p --output-format json` | Uses local Claude Code session | Falls back to BM25 or local embed | Local CLI auth |

**Key Engineering Details:**
- **Keychain Security:** API keys are stored via Electron `safeStorage.encryptString()` (macOS Keychain)—never written in plaintext to `~/FoundryVault`.
- **Model Discovery:** Clicking **"Fetch Models"** calls `GET {baseURL}/models` so any OpenAI-compatible server (Ollama, LM Studio, LiteLLM, Groq, DeepSeek, Together, Fireworks, etc.) populates its model picker automatically.
- **Resilient Structured Output:** Not every OpenAI-compatible provider supports strict `json_schema` response_format. `structured.ts` uses:
  1. JSON mode (`response_format: { type: 'json_object' }`) with explicit schema instructions in the system prompt.
  2. Markdown fence stripping + `JSON.parse` + `zod.safeParse()`.
  3. Automatic **1× repair retry** feeding the Zod error back to the model if parsing fails (essential for local Ollama models).
- **Streaming:** Chat completions stream token-by-token via Electron IPC (`ipcRenderer.on('llm:chunk')`) for snappy UI feedback in the **Ask My Vault** drawer and **Ingestion Trace**.

### 5.2 The 5 In-App LLM Workflows

| Feature | Trigger | Input Context | Structured Output |
| :--- | :--- | :--- | :--- |
| **1. Smart Ingest & Concept Merge** | `+ Ingest` modal (paste URL, drop `.html`/`.md`, paste text) or `kb_ingest` | Extracted text + user's `Δ My Take` + top-5 similar existing concepts + active Open Questions | `IngestPlan`: create/merge concept diffs, domain & kind classification, detected cross-source nuances, concept links, 1–3 FSRS drill Qs (only for mental models/architecture), matched Open Questions. |
| **2. Feynman Recall Grader** | `04 / Daily Recall` | Concept synthesis + drill prompt + rubric + user's free-text answer | `{ nailed: string[], missed: string[], suggestedRating: 'again'|'hard'|'good'|'easy', conciseCorrection: string }` → updates FSRS interval. |
| **3. "Ask My Vault" AI Chat Drawer** | `⌘J` or side-drawer button anywhere in app | User query + hybrid-retrieved top-6 concepts & source excerpts + conversation history | Streamed answer grounded in your KB with clickable `[[concept-id]]` and `[S#]` citations, plus one-click **"Save insight to KB"**. |
| **4. Open Question Synthesizer** | Auto-triggered on new linked evidence or manual refresh | Question title + all linked concept syntheses & deltas | Updated `working_answer`, `confidence` (0–100), and `open_gaps`. |
| **5. Weekly Synthesis Digest** | Button in Radar view | All sources & concepts created/updated in the past 7 days | Saved to `digests/YYYY-Www.md`: cross-domain connections spotted this week, blind spots, and 1 suggested mini-project or essay prompt to apply what you learned. |

---

## 6. Local MCP Server Specification (`packages/mcp-server`)

A lightweight stdio MCP server importing `@foundry/core` directly, pointing at the exact same `~/FoundryVault` and `.foundry/index.sqlite`. Every tool call logs a clean row to `mcp_activity` so the macOS app shows live cross-AI activity.

### 6.1 MCP Tool Contracts

| Tool | Purpose | Key Parameters |
| :--- | :--- | :--- |
| `kb_ingest` | Save an article, HTML file, URL, or chat insight into the vault and merge into Living Concepts. | `source_type` (`html`\|`url`\|`chat`\|`text`), `content_or_path`, `title?`, `user_take?`, `domains?`, `pre_synthesized?` *(optional: lets Antigravity/Claude pass structured synthesis directly to avoid double LLM cost!)* |
| `kb_search` | Hybrid BM25 + semantic search across concepts, sources, and questions. | `query`, `domain?`, `kind?`, `limit?` (default 8) |
| `kb_get_context` | **Teaching / Coding bridge:** returns a compact brief of what the user already knows on a topic, their `Δ My Take` mental models, and decaying gaps. | `topic`, `max_concepts?` (default 5) |
| `kb_get_concept` | Read full Living Concept Markdown + linked source excerpts. | `concept_id` |
| `kb_update_delta` | Update or append the user's personal `Δ My Take` or bump maturity (`captured` → `applied`). | `concept_id`, `delta?`, `maturity?` |
| `kb_list_questions` | Return active Open Questions so an AI knows what the user is currently investigating. | `status?` (`active`\|`all`) |
| `kb_get_due_drills` | Fetch due FSRS concepts so the user can even do a quick recall drill inside Claude/Antigravity chat! | `limit?` (default 3) |
| `kb_log_recall` | Record a recall outcome and update FSRS scheduling. | `drill_id`, `rating` (`again`\|`hard`\|`good`\|`easy`), `notes?` |

> [!IMPORTANT]
> **Zero-Duplicate-Cost Ingestion from Chat:** When you tell Antigravity or Claude *"I liked this article, save it to my KB"*, the host AI can either pass `pre_synthesized` directly (zero extra LLM cost!) OR pass raw `content_or_path` and let Foundry's configured OpenAI-compatible LLM run the merge pipeline.

### 6.2 One-Click MCP Config Snippets (Generated in App Settings)

The macOS app's **Settings → MCP Connections** tab includes copy buttons for Claude Code, Claude Desktop, and Antigravity:

```json
{
  "mcpServers": {
    "foundry-kb": {
      "command": "node",
      "args": ["/path/to/foundry-kb/packages/mcp-server/dist/index.js"],
      "env": {
        "FOUNDRY_VAULT_PATH": "/Users/vatsalpatel/FoundryVault"
      }
    }
  }
}
```

---

## 7. Factory-Inspired Design System & UI Specification

Exact visual language derived from Factory's industrial-precision dark aesthetic (plus a warm-stone light mode toggle).

### 7.1 Design Tokens

| Token | Factory Dark | Warm Light | Usage |
| :--- | :--- | :--- | :--- |
| `--kb-bg` | `#08080a` | `#f6f5f2` | App canvas (with subtle 18px radial dot-grid) |
| `--kb-surface` | `#0f0f12` | `#ffffff` | Sidebar, titlebar, primary cards |
| `--kb-surface-2` | `#15151a` | `#f1efe9` | Secondary wells, active nav pill, code blocks |
| `--kb-border` | `#232329` | `#e2dfd7` | Crisp 1px structural hairlines (no heavy shadows) |
| `--kb-border-strong` | `#32323b` | `#ccc8bd` | Hover borders, inputs, active panel borders |
| `--kb-text` | `#f4f4f6` | `#141416` | Primary headings & body |
| `--kb-text-2` | `#a1a1aa` | `#52525b` | Secondary copy & excerpts |
| `--kb-text-3` | `#71717a` | `#71717a` | Monospace metadata & column headers |
| `--kb-accent` | `#ef6f2e` | `#d95a1b` | **Signature Factory Orange** — CTAs, `Δ My Take`, decaying alerts, cross-domain bridges |
| `--kb-green` | `#34d399` | `#059669` | Fresh retention, MCP live status, nailed rubric points |
| `--kb-amber` | `#fbbf24` | `#b45309` | Cooling retention, cross-source nuance callouts |
| `--kb-blue` | `#60a5fa` | `#2563eb` | Reference / search-only notes |

### 7.2 Typography & Chrome Rules
- **UI & Prose:** `Geist, "Geist Fallback", sans-serif` (bundled via `@fontsource-variable/geist`; `--kb-font-sans`)
- **Telemetry / Section Codes / Badges / Paths:** `"Geist Mono", "Geist Mono Fallback", ui-monospace, monospace` (bundled via `@fontsource-variable/geist-mono`; `--kb-font-mono`)
- **Section Headers:** Numbered industrial convention (`01 // MASTERY RADAR`, `02 // LIVING WIKI`, `03 // FOCUSED DOMAIN DAG`, `04 // DAILY RECALL`, `05 // OPEN QUESTIONS`, `06 // SETTINGS`).
- **macOS Window:** `titleBarStyle: 'hiddenInset'`, left padding reserved for native traffic lights (`pl-20` on titlebar drag region `-webkit-app-region: drag`, interactive controls marked `-webkit-app-region: no-drag`).

### 7.3 Views & Security Boundaries
1. **`01 / Mastery Radar`** — 4 telemetry KPI tiles, domain filter strip, Decay-First / Most-Sourced sort, Mastery Heatmap cards with top-edge stability hairline, Weekly Digest trigger, and live **Cross-AI MCP Activity** feed.
2. **`02 / Living Wiki`** — 3-pane layout: concept index, compiled Living Document (inline-editable `Δ My Take`, synthesized bullets with `[S#]` citations, Cross-Source Nuances box), and right metadata rail (Bloom maturity progression, `[[Linked Concepts]]`, linked Open Question, "Drill This Concept").
   - **`RAW SOURCES` Tab & HTML Sandbox:** Saved `.html` snapshots render inside a strictly sandboxed `<iframe sandbox="" srcDoc={sanitizedHtml}>` (scripts disabled via `sandbox=""` + DOMPurify stripping `<script>`/`<iframe>`/inline handlers) so archived web pages can never run untrusted JS in Electron.
3. **`03 / Focused Domain DAG`** — Deterministic 3-column layered SVG (`01 FOUNDATIONS` → `02 INTERNALS` → `03 APPLIED PATTERNS`) computed per domain filter (no messy force-directed hairball), dashed orange cross-domain bridges, click-to-inspect side panel.
4. **`04 / Daily Recall`** — FSRS-5 due queue, conceptual Feynman prompt, free-text answer box, streaming in-app LLM evaluation (`✓ What you nailed` / `△ Sharpener`), manual override of FSRS rating (`Again / Hard / Good / Easy`), stability delta readout.
5. **`05 / Open Questions`** — Active problem-solving board showing confidence %, synthesized working answer, auto-linked evidence pills, and one-click **"Re-synthesize Answer"** via in-app LLM.
6. **Global Overlays:**
   - **`⌘K` Hybrid Search Palette** — Instant BM25 + semantic results across concepts, takes, sources, and questions.
   - **`+ Ingest` Modal** — Drag-and-drop `.html`/`.md` dropzone, URL paste, or raw text + optional *"What surprised you?"* prompt + live streaming step-by-step pipeline trace (with preview & confirm before writing if desired).
   - **`⌘J` "Ask My Vault" Slide-Over Drawer** — Streaming RAG chat powered by the active OpenAI-compatible LLM with clickable `[[concept]]` citations and *"Save takeaway to concept"* action.
   - **`06 / Settings`** — Vault folder picker + Git status, OpenAI-compatible LLM Provider Manager (presets, `baseURL`, Keychain-encrypted API key, `/v1/models` fetcher, separate Embedding provider, **Test Connection**), and MCP setup snippets.

---

## 8. Phased Build Plan for Claude Code

Each phase is a self-contained vertical slice with explicit verification gates. Instruct Claude Code to finish and verify each phase before advancing.

### Phase 1 — Monorepo, Vault Format, SQLite Indexer & Watcher
- **Build:**
  - Initialize `pnpm` monorepo (`packages/core`, `packages/mcp-server`, `apps/desktop`).
  - Implement Zod schemas (`schema.ts`), Markdown + YAML parser/serializer (`markdown.ts`), Git auto-committer (`git.ts`), and sample seed vault generator (5–6 realistic Backend/DB/AI concepts so the app is immediately populated on first launch).
  - Build SQLite schema + migrations (`sqlite.ts`), full/incremental indexer (`indexer.ts`), `chokidar` file watcher (`watcher.ts`), and Hybrid BM25 + Float32Array cosine RRF search (`search.ts`).
- **Verify:**
  - `pnpm --filter @foundry/core test`: Unit tests pass for round-trip Markdown serialization, SQLite indexing, FTS5 BM25 search, RRF vector fusion, and file-watcher re-indexing when a `.md` file is modified externally.

### Phase 2 — OpenAI-Compatible LLM Engine & Ingestion Pipeline
- **Build:**
  - Implement `LlmProvider` (`provider.ts`) using the `openai` SDK with configurable `baseURL`, headers, `/v1/models` discovery, streaming chat, embeddings, and `structured.ts` (Zod validation + 1× repair retry). Include optional `claudeCli.ts` adapter.
  - Build HTML/URL extractor (`html.ts` with Readability + Turndown + raw snapshot archiving).
  - Build `pipelines/ingest.ts`: extract → embed & find top-5 candidate concepts → LLM decides **merge vs. create** → detect nuances → generate FSRS drills (only for `mental-model`/`architecture`) → link Open Questions → write Markdown → Git commit → re-index.
- **Verify:**
  - CLI smoke test script (`pnpm --filter @foundry/core run smoke:ingest`) ingests a sample local `.html` file against any configured OpenAI-compatible endpoint (or mocked provider in CI tests), updates/creates Markdown cleanly, and passes Zod validation.

### Phase 3 — Local MCP Server (`packages/mcp-server`)
- **Build:**
  - Implement stdio MCP server registering all 8 tools (`kb_ingest`, `kb_search`, `kb_get_context`, `kb_get_concept`, `kb_update_delta`, `kb_list_questions`, `kb_get_due_drills`, `kb_log_recall`).
  - Support `pre_synthesized` fast path in `kb_ingest` so host AIs (Claude/Antigravity) can write directly without double LLM calls.
  - Record every invocation to `mcp_activity`.
- **Verify:**
  - Automated MCP client integration test invoking `kb_ingest`, `kb_search`, `kb_get_context`, and `kb_get_due_drills` over stdio and verifying SQLite + Markdown state updates.

### Phase 4 — Electron macOS Shell, Factory UI, Radar & Living Wiki
- **Build:**
  - Scaffold `apps/desktop` (`electron-vite`, React 19, Tailwind v4, `hiddenInset` macOS titlebar, `safeStorage` Keychain secret store, typed IPC preload bridge).
  - Implement Factory Dark & Warm Light design tokens, Sidebar, Topbar (`⌘K`, `+ INGEST`, `⌘J`, Theme Toggle, MCP live status indicator).
  - Build `01 / Mastery Radar`, `02 / Living Wiki` (inline editable `Δ My Take`, compiled view, and strictly sandboxed `<iframe sandbox="">` Raw HTML Reader), `⌘K` Hybrid Search modal, and `+ Ingest` modal with drag-and-drop `.html` support + live pipeline trace.
- **Verify:**
  - `pnpm --filter desktop dev` launches cleanly on macOS; user can drop a `.html` file, see it ingested live, edit `Δ My Take` (persists to disk + Git commit), and search it via `⌘K`.

### Phase 5 — Focused Domain DAG, Open Questions & FSRS + Feynman Recall
- **Build:**
  - Build `03 / Focused Domain DAG` with deterministic layered layout (`foundations` → `internals` → `applied`), domain filtering, dashed orange cross-domain bridges, and side inspector.
  - Build `04 / Daily Recall` backed by `ts-fsrs` + `.foundry/fsrs-state.json` sync + streaming in-app LLM Feynman grading.
  - Build `05 / Open Questions` board with auto-linked evidence and one-click LLM working-answer re-synthesis.
- **Verify:**
  - Complete a full recall drill end-to-end; verify FSRS `due` and `stability` update in SQLite + `.foundry/fsrs-state.json` + Radar freshness bar updates immediately.

### Phase 6 — "Ask My Vault" AI Chat Drawer, Weekly Digest, Settings & Packaging
- **Build:**
  - Build `⌘J` **Ask My Vault** streaming RAG chat drawer with clickable `[[concept]]` and `[S#]` citations + *"Save takeaway to concept"* button.
  - Build **Weekly Synthesis Digest** generator (`digests/YYYY-Www.md`) + reader view.
  - Build `06 / Settings` (OpenAI-compatible provider presets, `baseURL`, Keychain API key, `/v1/models` fetch, **Test Connection**, separate Embedding provider, Vault path, and 1-click MCP JSON config copy).
  - Configure `electron-builder` for signed/unsigned local macOS `.app` / `.dmg` build (`pnpm --filter desktop build:mac`).
- **Verify:**
  - Test Settings with at least one OpenAI-compatible provider (e.g. OpenAI / OpenRouter / local Ollama); verify **Ask My Vault**, **Test Connection**, and `pnpm --filter desktop build:mac` produce a working local `.app` bundle.

---

## 9. Copy-Paste Kickoff Prompt for Claude Code

When you're ready to start building from this repository (`cd ~/Desktop/Projects/foundry-kb && claude`), use:

```text
Read CLAUDE.md, docs/ARCHITECTURE_PLAN.md, and docs/ui-mockup.html carefully.
We are building Foundry KB — a local-first macOS personal knowledge base
using Electron + Vite + React 19 + TypeScript + better-sqlite3 + MCP +
OpenAI-compatible in-app LLMs, styled strictly in the Factory dark/warm-light
aesthetic shown in docs/ui-mockup.html.

Work phase by phase (Phases 1 through 6). For each phase:
1. Implement all modules cleanly with strict TypeScript and Zod validation.
2. Run and verify the phase's tests/checks before moving to the next phase.
3. Pause and give me a concise status summary after Phase 2 and Phase 4 so I can test the ingestion pipeline and macOS UI early.

Start with Phase 1 now.
```
