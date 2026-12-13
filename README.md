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
