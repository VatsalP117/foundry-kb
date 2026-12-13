/**
 * Bundled stdio MCP server for the packaged app. MCP hosts launch it with the
 * app binary acting as Node:
 *   ELECTRON_RUN_AS_NODE=1 "/Applications/Foundry KB.app/Contents/MacOS/Foundry KB" <app>/out/main/mcp.js
 */
import '@foundry/mcp-server/cli';
