import { z } from 'zod';
import type { DB } from './sqlite.js';

/** Cross-AI activity feed (`mcp_activity`), shown live in the Mastery Radar. */

export const AGENTS = ['claude-code', 'antigravity', 'claude-desktop', 'app', 'unknown'] as const;
export const AgentSchema = z.enum(AGENTS);
export type Agent = z.infer<typeof AgentSchema>;

export interface ActivityRow {
  id: number;
  agent: string;
  tool_name: string;
  summary: string;
  created_at: string;
}

export function logActivity(
  db: DB,
  entry: { agent: string; toolName: string; summary: string },
  now: Date = new Date()
): number {
  const result = db
    .prepare('INSERT INTO mcp_activity (agent, tool_name, summary, created_at) VALUES (?, ?, ?, ?)')
    .run(entry.agent, entry.toolName, entry.summary.slice(0, 500), now.toISOString());
  return Number(result.lastInsertRowid);
}

export function listActivity(db: DB, options: { limit?: number; sinceId?: number } = {}): ActivityRow[] {
  const limit = Math.max(1, Math.min(options.limit ?? 20, 500));
  return db
    .prepare('SELECT id, agent, tool_name, summary, created_at FROM mcp_activity WHERE id > ? ORDER BY id DESC LIMIT ?')
    .all(options.sinceId ?? 0, limit) as ActivityRow[];
}
