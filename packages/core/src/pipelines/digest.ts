import { z } from 'zod';
import type { Indexer } from '../db/indexer.js';
import type { DB } from '../db/sqlite.js';
import { generateStructured } from '../llm/structured.js';
import type { LlmProvider } from '../llm/types.js';
import type { Digest } from '../vault/schema.js';
import type { Vault } from '../vault/vault.js';

/** Weekly Synthesis Digest → `digests/YYYY-Www.md`. */

const DAY = 86_400_000;

/** ISO-8601 week id, e.g. 2026-W50, plus the Monday–Sunday range (UTC). */
export function isoWeek(date: Date): { id: string; start: string; end: string } {
  const d = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()));
  const dow = d.getUTCDay() || 7;
  const monday = new Date(d.getTime() - (dow - 1) * DAY);
  const thursday = new Date(monday.getTime() + 3 * DAY);
  const year = thursday.getUTCFullYear();
  const jan1 = Date.UTC(year, 0, 1);
  const week = Math.floor((thursday.getTime() - jan1) / DAY / 7) + 1;
  return {
    id: `${year}-W${String(week).padStart(2, '0')}`,
    start: monday.toISOString().slice(0, 10),
    end: new Date(monday.getTime() + 6 * DAY).toISOString().slice(0, 10)
  };
}

export const DigestPlanSchema = z.object({
  title: z.string().trim().min(3).max(140),
  highlights: z.array(z.string().trim().min(1)).max(6).default([]),
  connections: z
    .array(z.object({ insight: z.string().trim().min(1), concepts: z.array(z.string()).max(6).default([]) }))
    .max(5)
    .default([]),
  blind_spots: z.array(z.string().trim().min(1)).max(5).default([]),
  project_prompt: z.string().trim().min(1)
});
export type DigestPlan = z.infer<typeof DigestPlanSchema>;

export const DIGEST_SYSTEM_PROMPT = `You write the Weekly Synthesis Digest for Foundry KB, a learner's personal knowledge base.
Look across everything they captured and synthesized this week.

Rules:
- title: a short, specific headline for the week's learning.
- highlights: 2-4 bullets on the most important ideas (cite concepts as [[concept-id]]).
- connections: cross-domain links you notice between this week's concepts (and older ones listed), each naming the concept ids it connects.
- blind_spots: 1-3 gaps — prerequisites that are missing, claims resting on a single source, or takes that contradict sources.
- project_prompt: ONE concrete mini-project or essay prompt (2-3 sentences) that would force them to apply what they learned.
- Use only the provided material. Never invent concept ids.`;

export interface WeekActivity {
  week: { id: string; start: string; end: string };
  concepts: Array<{ id: string; title: string; domain: string; created: boolean }>;
  sources: Array<{ id: string; title: string; capturedAt: string }>;
}

/** Sources captured and concepts created/updated in the 7 days up to `now`. */
export function weekActivity(db: DB, now: Date = new Date()): WeekActivity {
  const since = new Date(now.getTime() - 7 * DAY).toISOString();
  const until = now.toISOString();
  const concepts = (
    db
      .prepare('SELECT id, title, domain, created_at FROM concepts WHERE updated_at >= ? AND updated_at <= ? ORDER BY updated_at DESC')
      .all(since, until) as Array<{ id: string; title: string; domain: string; created_at: string }>
  ).map((c) => ({ id: c.id, title: c.title, domain: c.domain, created: c.created_at >= since }));
  const sources = (
    db.prepare('SELECT id, title, captured_at FROM sources WHERE captured_at >= ? AND captured_at <= ? ORDER BY captured_at DESC').all(since, until) as Array<{
      id: string;
      title: string;
      captured_at: string;
    }>
  ).map((s) => ({ id: s.id, title: s.title, capturedAt: s.captured_at }));
  return { week: isoWeek(now), concepts, sources };
}

export function renderDigestBody(plan: DigestPlan, activity: WeekActivity, knownIds: Set<string>): string {
  const link = (id: string): string => (knownIds.has(id) ? `[[${id}]]` : id);
  const parts = [
    '## Highlights',
    plan.highlights.length ? plan.highlights.map((h) => `- ${h}`).join('\n') : '- (none)',
    '## Cross-Domain Connections',
    plan.connections.length
      ? plan.connections
          .map((c) => {
            const ids = c.concepts.filter((id) => knownIds.has(id));
            return `- ${c.insight}${ids.length ? ` (${ids.map(link).join(' ↔ ')})` : ''}`;
          })
          .join('\n')
      : '- (none spotted this week)',
    '## Blind Spots',
    plan.blind_spots.length ? plan.blind_spots.map((b) => `- ${b}`).join('\n') : '- (none)',
    '## Mini-Project',
    plan.project_prompt,
    '## This Week in the Vault',
    [
      ...activity.concepts.map((c) => `- ${c.created ? 'New' : 'Updated'} concept: [[${c.id}]] — ${c.title}`),
      ...activity.sources.map((s) => `- Source: ${s.title} (${s.capturedAt.slice(0, 10)})`)
    ].join('\n')
  ];
  return parts.join('\n\n');
}

export interface GenerateDigestResult {
  digest: Digest;
  filePath: string;
  commit: string | null;
  replaced: boolean;
}

export async function generateDigest(
  ctx: { vault: Vault; db: DB; indexer: Indexer },
  deps: { chat: LlmProvider; signal?: AbortSignal },
  options: { now?: Date; commit?: boolean } = {}
): Promise<GenerateDigestResult> {
  const now = options.now ?? new Date();
  const activity = weekActivity(ctx.db, now);
  if (activity.concepts.length === 0 && activity.sources.length === 0) {
    throw new Error('Nothing was captured or updated in the last 7 days — ingest something first.');
  }
  const known = new Set((ctx.db.prepare('SELECT id FROM concepts').all() as Array<{ id: string }>).map((r) => r.id));
  const detail = activity.concepts
    .slice(0, 15)
    .map((c) => {
      const doc = ctx.vault.readConcept(c.id);
      return [
        `### ${c.id} — ${c.title} (${c.domain}${c.created ? ', new' : ', updated'})`,
        doc.delta ? `Δ My Take: ${doc.delta}` : '',
        doc.synthesis.slice(0, 5).map((s) => `- ${s}`).join('\n'),
        doc.links.length ? `links: ${doc.links.join(', ')}` : ''
      ]
        .filter(Boolean)
        .join('\n');
    })
    .join('\n\n');
  const others = (ctx.db.prepare('SELECT id, title, domain FROM concepts ORDER BY id').all() as Array<{ id: string; title: string; domain: string }>)
    .filter((c) => !activity.concepts.some((a) => a.id === c.id))
    .slice(0, 40)
    .map((c) => `- ${c.id}: ${c.title} (${c.domain})`)
    .join('\n');
  const user = [
    `## Week ${activity.week.id} (${activity.week.start} → ${activity.week.end})`,
    `## Sources captured\n${activity.sources.map((s) => `- ${s.title}`).join('\n') || '(none)'}`,
    `## Concepts touched this week\n${detail || '(none)'}`,
    `## Older concepts (for connections)\n${others || '(none)'}`
  ].join('\n\n');

  const res = await generateStructured({
    provider: deps.chat,
    schema: DigestPlanSchema,
    name: 'DigestPlan',
    system: DIGEST_SYSTEM_PROMPT,
    user,
    options: { temperature: 0.4, ...(deps.signal ? { signal: deps.signal } : {}) }
  });

  const digest: Digest = {
    id: activity.week.id,
    title: res.data.title,
    week_start: activity.week.start,
    week_end: activity.week.end,
    concepts: activity.concepts.map((c) => c.id),
    sources: activity.sources.map((s) => s.id),
    generated_at: now.toISOString(),
    body: renderDigestBody(res.data, activity, known)
  };
  const replaced = ctx.vault.exists('digest', digest.id);
  const filePath = ctx.vault.writeDigest(digest);
  ctx.indexer.indexFile(filePath);
  let commit: string | null = null;
  if (options.commit !== false && ctx.vault.config().git.autoCommit) {
    commit = (await ctx.vault.git.commit(`digest: ${digest.id}${replaced ? ' (regenerated)' : ''}`, [filePath])).hash;
  }
  return { digest, filePath, commit, replaced };
}

export interface DigestSummary {
  id: string;
  title: string;
  weekStart: string;
  weekEnd: string;
  generatedAt: string;
  filePath: string;
}

export function listDigests(db: DB): DigestSummary[] {
  return (
    db.prepare('SELECT id, title, week_start, week_end, generated_at, file_path FROM digests ORDER BY id DESC').all() as Array<{
      id: string;
      title: string;
      week_start: string;
      week_end: string;
      generated_at: string;
      file_path: string;
    }>
  ).map((d) => ({ id: d.id, title: d.title, weekStart: d.week_start, weekEnd: d.week_end, generatedAt: d.generated_at, filePath: d.file_path }));
}

export function getDigest(vault: Vault, id: string): Digest | null {
  return vault.exists('digest', id) ? vault.readDigest(id) : null;
}
