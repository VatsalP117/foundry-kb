#!/usr/bin/env node
/**
 * Foundry KB stdio MCP server.
 *
 *   FOUNDRY_VAULT_PATH=~/FoundryVault node packages/mcp-server/dist/index.js
 *
 * Optional: FOUNDRY_LLM_* (see README) enables in-app synthesis for kb_ingest and
 * semantic search; FOUNDRY_MCP_AGENT overrides the agent label; FOUNDRY_MCP_WATCH=0
 * disables the file watcher. All logging goes to stderr (stdout is the MCP channel).
 */
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { openFoundry, providersFromEnv } from '@foundry/core';
import { createFoundryMcpServer } from './server.js';

const log = (msg: string): void => {
  process.stderr.write(`[foundry-mcp] ${msg}\n`);
};

async function main(): Promise<void> {
  const ctx = await openFoundry({ seed: process.env.FOUNDRY_SEED === '1' });
  log(`vault ${ctx.vault.root} — indexed ${ctx.initialIndex.indexed}, unchanged ${ctx.initialIndex.unchanged}`);
  for (const e of ctx.initialIndex.errors) log(`index error: ${e.message}`);

  const providers = providersFromEnv(process.env, ctx.vault.config());
  log(`LLM: ${providers.label}`);

  if (process.env.FOUNDRY_MCP_WATCH !== '0') {
    const watcher = await ctx.watch();
    watcher.on('error', (err) => log(`watcher error: ${err.message}`));
  }

  const server = createFoundryMcpServer({
    ctx,
    chat: providers.chat,
    embedder: providers.embedder,
    ...(process.env.FOUNDRY_MCP_AGENT ? { agent: process.env.FOUNDRY_MCP_AGENT } : {})
  });

  let closing = false;
  const shutdown = async (): Promise<void> => {
    if (closing) return;
    closing = true;
    await server.close().catch(() => undefined);
    await ctx.close().catch(() => undefined);
    process.exit(0);
  };
  process.on('SIGINT', () => void shutdown());
  process.on('SIGTERM', () => void shutdown());
  process.stdin.on('close', () => void shutdown());

  await server.connect(new StdioServerTransport());
  log('ready on stdio');
}

main().catch((err: unknown) => {
  log(`fatal: ${err instanceof Error ? (err.stack ?? err.message) : String(err)}`);
  process.exit(1);
});
