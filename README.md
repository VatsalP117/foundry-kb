# Foundry KB

A local-first macOS personal knowledge base built for active learning, long-term retention, and seamless cross-AI access (Antigravity, Claude Desktop, Claude Code, and any OpenAI-compatible LLM).

## What's in This Repo

- [`CLAUDE.md`](CLAUDE.md) — Automatic instructions and invariants for Claude Code.
- [`docs/ARCHITECTURE_PLAN.md`](docs/ARCHITECTURE_PLAN.md) — Complete system architecture, Markdown/SQLite schemas, OpenAI-compatible LLM design, MCP tool contracts, Factory UI spec, and 6-phase build plan.
- [`docs/ui-mockup.html`](docs/ui-mockup.html) — Interactive Factory-inspired macOS UI prototype (open directly in any browser to preview).

## Handing Off to Claude Code

```bash
cd ~/Desktop/Projects/foundry-kb
claude
```

Then paste:

```text
Read CLAUDE.md, docs/ARCHITECTURE_PLAN.md, and docs/ui-mockup.html carefully.
Work phase by phase (Phases 1 through 6). Run verification checks after each phase,
and pause for my review after Phase 2 and Phase 4. Start with Phase 1 now.
```

## Development

Requirements: Node 22+, pnpm 10, git.

```bash
pnpm install
pnpm test                      # all workspace tests (vitest)
pnpm typecheck                 # build + strict tsc across packages
pnpm seed -- ~/FoundryVault    # create + seed a sample vault (defaults to $FOUNDRY_VAULT_PATH or ~/FoundryVault)
```

### Ingestion smoke test (Phase 2)

Ingests a local `.html` file end-to-end (extract → match → merge/create → drills → Markdown → index → embed → Git commit).
By default it uses a temporary seeded vault and a deterministic mock LLM, so it runs offline:

```bash
pnpm --filter @foundry/core run smoke:ingest
pnpm --filter @foundry/core run smoke:ingest -- --html ~/Downloads/article.html --dry-run
pnpm --filter @foundry/core run smoke:ingest -- --html ~/Downloads/article.html --vault ~/FoundryVault
```

Point it at any OpenAI-compatible endpoint with environment variables:

| Variable | Meaning |
| :--- | :--- |
| `FOUNDRY_LLM_PRESET` | `openai` · `openrouter` · `ollama` · `lmstudio` · `custom` · `claude-cli` |
| `FOUNDRY_LLM_BASE_URL` | Override the preset base URL (implies `custom` if no preset) |
| `FOUNDRY_LLM_API_KEY` | API key (never written to the vault) |
| `FOUNDRY_LLM_MODEL` | Chat / synthesis model |
| `FOUNDRY_EMBED_MODEL` | Embedding model (empty → BM25-only search) |
| `FOUNDRY_EMBED_BASE_URL` / `FOUNDRY_EMBED_API_KEY` | Separate embedding endpoint (e.g. local Ollama) |

```bash
# Local Ollama for both chat and embeddings
FOUNDRY_LLM_PRESET=ollama FOUNDRY_LLM_MODEL=qwen2.5:14b FOUNDRY_EMBED_MODEL=nomic-embed-text \
  pnpm --filter @foundry/core run smoke:ingest

# OpenRouter for chat + local Ollama embeddings
FOUNDRY_LLM_PRESET=openrouter FOUNDRY_LLM_API_KEY=sk-or-... FOUNDRY_LLM_MODEL=anthropic/claude-sonnet-4 \
FOUNDRY_EMBED_BASE_URL=http://localhost:11434/v1 FOUNDRY_EMBED_MODEL=nomic-embed-text \
  pnpm --filter @foundry/core run smoke:ingest

# Local Claude Code CLI bridge (`claude -p`)
FOUNDRY_LLM_PRESET=claude-cli pnpm --filter @foundry/core run smoke:ingest
```

### MCP server (Phase 3)

`pnpm build` produces `packages/mcp-server/dist/index.js`, a stdio MCP server exposing
`kb_ingest`, `kb_search`, `kb_get_context`, `kb_get_concept`, `kb_update_delta`,
`kb_list_questions`, `kb_get_due_drills` and `kb_log_recall`. Every call is logged to `mcp_activity`.

```json
{
  "mcpServers": {
    "foundry-kb": {
      "command": "node",
      "args": ["/ABSOLUTE/PATH/foundry-kb/packages/mcp-server/dist/index.js"],
      "env": { "FOUNDRY_VAULT_PATH": "/Users/you/FoundryVault" }
    }
  }
}
```

Claude Code: `claude mcp add foundry-kb -e FOUNDRY_VAULT_PATH=$HOME/FoundryVault -- node $PWD/packages/mcp-server/dist/index.js`

`kb_ingest` works without any LLM when the host AI passes `pre_synthesized`; otherwise it uses the
`FOUNDRY_LLM_*` variables above (add them to the `env` block), or captures the source only.
API keys stored in the desktop app's macOS Keychain are not readable by the MCP server.

### Desktop app (Phase 4)

Electron + React 19 + Tailwind v4 + Zustand. Run on your Mac:

```bash
pnpm install && pnpm build                 # builds @foundry/core + MCP server
pnpm --filter desktop dev                  # hot-reloading app (opens ~/FoundryVault, seeded on first launch)
FOUNDRY_VAULT_PATH=/tmp/try-vault pnpm --filter desktop dev   # use a throwaway vault instead
pnpm --filter desktop e2e                  # build + Playwright end-to-end check (offline mock LLM)
```

- **Vault location:** `FOUNDRY_VAULT_PATH` → `vaultPath` in the app's `settings.json` (userData) → `~/FoundryVault`.
  A brand-new vault is seeded with the sample knowledge base; an existing one is never touched.
- **In-app LLM:** until the Settings screen lands (Phase 6), set the same `FOUNDRY_LLM_*` variables as the smoke
  test before `pnpm --filter desktop dev`. Without them, ingest captures sources only and search is BM25-only.
  Keys entered later through Settings are encrypted with macOS Keychain (`safeStorage`) in the app's userData,
  never in the vault.
- **What works:** 01 Mastery Radar (KPIs, domain filter, decay-first / most-sourced sort, freshness tiles, live MCP
  activity), 02 Living Wiki (editable Δ My Take → Markdown + Git commit, synthesis with `[S#]` chips, nuances,
  drills, linked concepts/questions, RAW SOURCES in a sandboxed iframe), ⌘K hybrid search, + INGEST (drop / choose
  an `.html`, URL, or pasted AI chat, with a live pipeline trace), dark / warm light theme.
- **Phase 5 views:**
  - **03 Domain DAG:** deterministic 3-column layout (foundations → internals → applied, barycentre-ordered to cut
    crossings), dashed orange bridges between concepts with different primary domains, domain focus (that domain's
    concepts plus their direct neighbours, dimmed), click to inspect, double-click to open in the wiki.
  - **04 Daily Recall:** today's FSRS due queue (or one concept's drills via *Drill This Concept*). Write an
    explanation, press **Evaluate** (⌘↵): the in-app LLM streams a Feynman grade (✓ nailed / △ sharpener / suggested
    rating). Accept or override Again / Hard / Good / Easy (each button shows the interval it would schedule). The
    review updates SQLite, `.foundry/fsrs-state.json` and Git, and the Radar refreshes at once. Without an LLM you
    self-grade against the rubric.
  - **05 Open Questions:** add questions, filter by status, mark answered / park, and **Re-synthesize Answer**: the LLM
    rewrites the working answer, confidence and open gaps from linked evidence plus the best hybrid-search matches,
    adding (never removing) evidence links. Everything is written to `questions/<id>.md` and committed.
- **Radar status bands:** FSRS schedules a review when recall probability falls to ~90%, so the tiles band on the
  schedule: **decaying** = due now, **cooling** = past half its review interval, **fresh** otherwise. The bar shows
  how much of the interval is left; the number is the FSRS recall probability.
