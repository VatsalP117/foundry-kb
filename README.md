# Foundry KB

A local-first macOS personal knowledge base built for active learning, long-term retention, and seamless cross-AI access (Antigravity, Claude Desktop, Claude Code, and any OpenAI-compatible LLM).

## What's in This Repo

- [`CLAUDE.md`](CLAUDE.md) — Automatic instructions and invariants for Claude Code.
- [`docs/ARCHITECTURE_PLAN.md`](docs/ARCHITECTURE_PLAN.md) — Complete system architecture, Markdown/SQLite schemas, OpenAI-compatible LLM design, MCP tool contracts, Factory UI spec, and 6-phase build plan.
- [`docs/ui-mockup.html`](docs/ui-mockup.html) — Interactive Factory-inspired macOS UI prototype (open directly in any browser to preview).

## Using Foundry (the everyday flow)

Open the app → **Today** tells you what to do next: review the cards that are fading, or save what you're reading.
**+ Save something** (⌘N, or ⌘⇧S from any app with the clipboard) takes a link, text, an AI chat or a file. It
shows which topics the save joined and when you'll first review it. **Library** holds everything; **Explore** has
Progress, Map, Questions and the Weekly digest. See [`docs/PRODUCT_FLOW.md`](docs/PRODUCT_FLOW.md) for the
reasoning behind the layout.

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
| `FOUNDRY_LLM_PRESET` | `openai` · `openrouter` · `opencode-go` · `ollama` · `lmstudio` · `custom` · `claude-cli` |
| `FOUNDRY_LLM_BASE_URL` | Override the preset base URL (implies `custom` if no preset) |
| `FOUNDRY_LLM_API_KEY` | API key (never written to the vault) |
| `FOUNDRY_LLM_MODEL` | Chat / synthesis model |
| `FOUNDRY_EMBED_MODEL` | Embedding model (empty → BM25-only search) |
| `FOUNDRY_EMBED_BASE_URL` / `FOUNDRY_EMBED_API_KEY` | Separate embedding endpoint (e.g. local Ollama) |
| `FOUNDRY_LLM_HEADERS` | Extra non-secret HTTP headers as JSON, e.g. `{"X-Title":"Foundry KB"}` |

```bash
# Local Ollama for both chat and embeddings
FOUNDRY_LLM_PRESET=ollama FOUNDRY_LLM_MODEL=qwen2.5:14b FOUNDRY_EMBED_MODEL=nomic-embed-text \
  pnpm --filter @foundry/core run smoke:ingest

# OpenRouter for chat + local Ollama embeddings
FOUNDRY_LLM_PRESET=openrouter FOUNDRY_LLM_API_KEY=sk-or-... FOUNDRY_LLM_MODEL=anthropic/claude-sonnet-4 \
FOUNDRY_EMBED_BASE_URL=http://localhost:11434/v1 FOUNDRY_EMBED_MODEL=nomic-embed-text \
  pnpm --filter @foundry/core run smoke:ingest

# OpenCode Go subscription (chat + embeddings; the preset sends the required
# per-session `x-opencode-session` header automatically)
FOUNDRY_LLM_PRESET=opencode-go FOUNDRY_LLM_API_KEY=... pnpm --filter @foundry/core run smoke:ingest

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
  **Clear sample topics** (Library, Today or Settings) removes the samples later. Sample topics you've added your
  own saves or notes to are kept, and the removal is a single Git commit.
- **In-app LLM:** configure it in **Settings › AI model** (see Phase 6 below). `FOUNDRY_LLM_*` environment variables still
  work as a developer override and take precedence (Settings shows an "ENV OVERRIDE" banner). Without any provider,
  ingest captures sources only, search is BM25-only, and recall is self-graded.
- **Naming:** the UI now uses plain names. Mastery Radar → *Progress*, Living Wiki → *Library › Topics*, Domain DAG
  → *Map*, Daily Recall → *Review*, Open Questions → *Questions*, + INGEST → *+ Save*, Δ My Take → *My notes*. The
  home screen is **Today**. The descriptions below use the original phase names.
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
    It also runs automatically: when an ingest (in the app or via MCP `kb_ingest`) links new evidence to an active
    question and an in-app LLM is configured, that question is re-synthesized in the background. Turn it off with
    `"questions": { "autoResynthesize": false }` in `.foundry/config.json`.
- **Radar status bands:** FSRS schedules a review when recall probability falls to ~90%, so the tiles band on the
  schedule: **decaying** = due now, **cooling** = past half its review interval, **fresh** otherwise. The bar shows
  how much of the interval is left; the number is the FSRS recall probability.

### Phase 6: Ask My Vault, Weekly Digest, Settings & packaging

- **⌘J Ask My Vault:** a slide-over chat. Each question hybrid-retrieves the top 6 concepts (plus concepts whose
  sources matched), renumbers their `[S#]` citations into one list, and streams an answer grounded only in your
  vault with clickable `[[concept]]` and `[S#]` citations (invented citations are stripped). **Save takeaway to
  concept** archives the exchange as an immutable chat source and merges the takeaway into the concept as a new
  cited synthesis bullet (the same two-layer path as any ingest; Δ My Take is never touched).
- **Weekly Synthesis Digest:** *Explore › Weekly digest* (or *Read your weekly digest* on Today). Generates `digests/YYYY-Www.md` (ISO week) from the
  last 7 days of sources and concept changes: highlights, cross-domain connections, blind spots, one mini-project.
  Regenerating the same week replaces it. Archive + reader view.
- **06 / Settings:**
  - Vault folder (shown with Git status; *Change folder…* restarts the app on the new vault).
  - **Rebuild index:** drops every derived row in `.foundry/index.sqlite` and re-indexes it from the Markdown files and
    `.foundry/fsrs-state.json` (re-embedding stale chunks when an embedding provider is set). The embedding cache and
    MCP activity log are kept. Use it if the index looks out of sync with the vault.
  - Provider profiles from presets (OpenAI, OpenRouter, Ollama, LM Studio, custom OpenAI-compatible, Claude CLI):
    base URL, extra headers, **Fetch Models** (`GET {baseURL}/models`), **Test Connection** (chat probe + embedding
    probe), separate active **chat** and **embedding** profiles. Profiles are committed in `.foundry/config.json`;
    API keys are encrypted with `safeStorage` (macOS Keychain) in the app's userData and never enter the vault.
  - MCP connections: copy-ready `claude mcp add …` command and `mcpServers` JSON for Claude Desktop / Antigravity.
    In a packaged app they launch the bundled server with the app binary as Node (`ELECTRON_RUN_AS_NODE=1`), so no
    separate Node.js install is needed.
- **Install / update:** download `Foundry-KB-<version>-mac-arm64.dmg` (Apple Silicon) or `…-x64.dmg` (Intel) from
  [Releases](https://github.com/VatsalP117/foundry-kb/releases/latest) and drag the app to Applications. It is
  ad-hoc signed (no Apple Developer ID), so the first launch needs **System Settings → Privacy & Security → Open
  Anyway** (or `xattr -dr com.apple.quarantine "/Applications/Foundry KB.app"`). After that, the app updates itself:
  it checks GitHub Releases a few times a day, downloads the new `.zip` in the background (size + sha256
  verified), and **Restart to update** swaps the app in place (Settings › Updates, or the titlebar pill). Your vault
  is never touched.
- **Cutting a release:** `pnpm release patch` (or `minor` / `major` / `x.y.z`) bumps `apps/desktop/package.json`,
  commits and pushes to main. When that version has no `vX.Y.Z` tag yet, `.github/workflows/release.yml` builds
  arm64 + x64 on macOS runners, runs the tests, verifies the signature, creates the tag and publishes the Release
  with the `.dmg` + `.zip` the updater uses.
- **Packaging (on a Mac):**

  ```bash
  pnpm install && pnpm build
  pnpm --filter desktop build:mac      # → apps/desktop/release/Foundry-KB-<version>-mac-<arch>.dmg/.zip + mac*/Foundry KB.app
  ```

  The build is ad-hoc signed (`identity: '-'`); macOS will ask you to allow it (Open Anyway) the first time. To sign
  properly, set a Developer ID identity / `CSC_LINK` and remove `identity: '-'` from `electron-builder.yml`. The workspace packages
  are bundled into the main process; only `better-sqlite3` ships in `node_modules`, and its prebuilt N-API binaries
  cover darwin-arm64 and darwin-x64.
- **App icon:** `apps/desktop/resources/icon.svg` is the source; `pnpm --filter desktop icon` re-renders the 1024×1024
  `icon.png` that electron-builder turns into the `.icns`. In dev on macOS the Dock icon is set at runtime.
