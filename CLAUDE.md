# CLAUDE.md — Foundry KB

You are building **Foundry KB**, a local-first macOS personal knowledge base designed for active learning, long-term retention (FSRS-5 + Feynman recall), Living Concept Wiki synthesis, cross-AI MCP integration, and in-app OpenAI-compatible LLM features.

## Source of Truth Docs
1. **Full Architecture, Schemas, MCP Contracts & 6-Phase Plan:** [`docs/ARCHITECTURE_PLAN.md`](docs/ARCHITECTURE_PLAN.md)
2. **Interactive Factory-Inspired UI Reference Mockup:** [`docs/ui-mockup.html`](docs/ui-mockup.html)

Read both files thoroughly before writing code.

## Non-Negotiable Architectural Invariants
- **Unified TypeScript Monorepo (`pnpm` workspaces):**
  - `packages/core` — Vault Markdown/YAML I/O, Git auto-commit, SQLite (`better-sqlite3`) + FTS5 + Float32Array cosine RRF hybrid search, `chokidar` watcher, OpenAI-compatible LLM provider (`openai` SDK + Zod structured output + 1× repair retry), `ts-fsrs` retention engine, and ingestion/chat/digest pipelines.
  - `packages/mcp-server` — Standalone stdio MCP server (`@modelcontextprotocol/sdk`) exposing the 8 `kb_*` tools and logging to `mcp_activity`.
  - `apps/desktop` — Electron (`electron-vite`) + React 19 + Tailwind CSS v4 + Zustand macOS desktop app.
- **Plain Markdown + Git is the source of truth** (`~/FoundryVault`). SQLite (`.foundry/index.sqlite`) is strictly derived and rebuildable from Markdown + `.foundry/fsrs-state.json`.
- **Two-Layer Knowledge Model:** Immutable `sources/` + `raw/` snapshots feed into Living `concepts/` pages (merge new insights, preserve `Δ My Take`, surface cross-source nuances).
- **OpenAI-Compatible In-App LLM Engine:** Never hardcode a single vendor. Support any OpenAI-compatible `baseURL`, `/v1/models` discovery, macOS Keychain secret storage (`safeStorage`), separate chat vs. embedding provider profiles, and optional local `claude` CLI bridge.
- **Security:** Render archived raw `.html` articles strictly inside a sandboxed `<iframe sandbox="" srcDoc={sanitizedHtml}>` with DOMPurify stripping scripts/handlers. Never store API keys in plaintext inside the Git vault.
- **Factory Design System:** Match `docs/ui-mockup.html` strictly — obsidian `#08080a` dark / warm `#f6f5f2` light, 1px hairline borders, subtle dot-grid canvas, Factory orange `#ef6f2e` accent, Geist UI text + Geist Mono technical headers (`01 // MASTERY RADAR`), both bundled locally, native macOS `hiddenInset` titlebar.

## Phased Execution Workflow
Follow Phases 1 → 6 in `docs/ARCHITECTURE_PLAN.md` sequentially:
1. Complete all deliverables for the current phase with strict TypeScript types and Zod validation.
2. Run the phase's verification tests/checks and confirm they pass before advancing.
3. Commit clean checkpoints after each phase.
4. Pause and summarize progress after **Phase 2** (core + ingestion + LLM engine) and **Phase 4** (Electron macOS UI + Radar + Living Wiki) so the user can test early.
