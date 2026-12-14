import { hybridSearch, type SearchOptions } from './db/search.js';
import type { DB } from './db/sqlite.js';
import { freshnessPercent, listDrills, retentionStatus, retrievabilityPercent, previewIntervals, type DrillRow, type RecallRating, type RetentionStatus } from './retention/scheduler.js';
import type { Concept, ConceptKind, ConceptLayer, Maturity, QuestionStatus, SourceType } from './vault/schema.js';
import type { Vault } from './vault/vault.js';

/**
 * Read model shared by the MCP server and the desktop app. All functions are
 * synchronous SQLite reads except where Markdown must be read for full detail.
 */

export interface ConceptSummary {
  id: string;
  title: string;
  domain: string;
  secondaryDomains: string[];
  kind: ConceptKind;
  maturity: Maturity;
  layer: ConceptLayer;
  delta: string;
  sourceCount: number;
  linkCount: number;
  drillCount: number;
  /** 0–100 recall probability (lowest across drills); null for reference / undrilled concepts. */
  retention: number | null;
  /** 0–100 share of the weakest drill's review interval still remaining (0 = due); null when undrilled. */
  freshness: number | null;
  status: RetentionStatus;
  /** Days of FSRS stability of the weakest drill. */
  stabilityDays: number | null;
  nextDue: string | null;
  dueNow: boolean;
  questionIds: string[];
  updatedAt: string;
  createdAt: string;
}

interface ConceptRow {
  id: string;
  title: string;
  domain: string;
  secondary_domains: string;
  kind: ConceptKind;
  maturity: Maturity;
  layer: ConceptLayer;
  delta: string;
  question_ids: string;
  updated_at: string;
  created_at: string;
}

function summarize(db: DB, row: ConceptRow, drills: DrillRow[], now: Date): ConceptSummary {
  const sourceCount = (
    db.prepare('SELECT COUNT(DISTINCT source_id) n FROM concept_sources WHERE concept_id = ?').get(row.id) as { n: number }
  ).n;
  const linkCount = (db.prepare('SELECT COUNT(*) n FROM concept_links WHERE from_concept_id = ?').get(row.id) as { n: number }).n;
  let retention: number | null = null;
  let freshness: number | null = null;
  let stabilityDays: number | null = null;
  let nextDue: string | null = null;
  let allNew = drills.length > 0;
  for (const d of drills) {
    const r = retrievabilityPercent(d.state, now);
    if (d.state.state !== 0) allNew = false;
    const f = freshnessPercent(d.state, now);
    if (retention === null || r < retention) retention = r;
    if (freshness === null || f < freshness) {
      freshness = f;
      stabilityDays = Math.round(d.state.stability * 10) / 10;
    }
    if (nextDue === null || d.state.due < nextDue) nextDue = d.state.due;
  }
  return {
    id: row.id,
    title: row.title,
    domain: row.domain,
    secondaryDomains: JSON.parse(row.secondary_domains) as string[],
    kind: row.kind,
    maturity: row.maturity,
    layer: row.layer,
    delta: row.delta,
    sourceCount,
    linkCount,
    drillCount: drills.length,
    retention,
    freshness,
    status:
      drills.length === 0
        ? 'reference'
        : retentionStatus(freshness, { isNew: allNew, dueNow: nextDue !== null && nextDue <= now.toISOString() }),
    stabilityDays,
    nextDue,
    dueNow: nextDue !== null && nextDue <= now.toISOString(),
    questionIds: JSON.parse(row.question_ids) as string[],
    updatedAt: row.updated_at,
    createdAt: row.created_at
  };
}

export function listConcepts(db: DB, options: { now?: Date; domain?: string } = {}): ConceptSummary[] {
  const now = options.now ?? new Date();
  const rows = db.prepare('SELECT * FROM concepts ORDER BY title COLLATE NOCASE').all() as ConceptRow[];
  const drillsByConcept = new Map<string, DrillRow[]>();
  for (const d of listDrills(db)) drillsByConcept.set(d.concept_id, [...(drillsByConcept.get(d.concept_id) ?? []), d]);
  return rows
    .filter((r) => !options.domain || r.domain === options.domain || (JSON.parse(r.secondary_domains) as string[]).includes(options.domain))
    .map((r) => summarize(db, r, drillsByConcept.get(r.id) ?? [], now));
}

export function getConceptSummary(db: DB, id: string, now: Date = new Date()): ConceptSummary | null {
  const row = db.prepare('SELECT * FROM concepts WHERE id = ?').get(id) as ConceptRow | undefined;
  return row ? summarize(db, row, listDrills(db, id), now) : null;
}

export interface SourceRef {
  /** Citation label within this concept, e.g. "S1". */
  label: string;
  id: string;
  title: string;
  sourceType: SourceType | null;
  capturedAt: string | null;
  capturedVia: string | null;
  excerpt: string;
  whySaved: string;
  rawFile: string | null;
  originUrl: string | null;
  /** false when the concept cites a source file that doesn't exist. */
  exists: boolean;
}

export interface DrillDetail {
  id: string;
  prompt: string;
  rubric: string[];
  retention: number;
  due: string;
  dueNow: boolean;
  stabilityDays: number;
  reps: number;
  lapses: number;
  state: number;
  lastReview: string | null;
  nextIntervals: Record<RecallRating, { due: string; days: number }>;
}

export interface ConceptDetail {
  concept: Concept;
  summary: ConceptSummary;
  filePath: string;
  sources: SourceRef[];
  drills: DrillDetail[];
  links: Array<{ id: string; title: string; domain: string; crossDomain: boolean; exists: boolean }>;
  backlinks: Array<{ id: string; title: string; domain: string }>;
  questions: Array<{ id: string; title: string; confidence: number; status: QuestionStatus }>;
}

export function getConceptDetail(vault: Vault, db: DB, id: string, now: Date = new Date()): ConceptDetail | null {
  if (!vault.exists('concept', id)) return null;
  const concept = vault.readConcept(id);
  const summary = getConceptSummary(db, id, now);
  if (!summary) return null;
  const srcStmt = db.prepare('SELECT * FROM sources WHERE id = ?');
  const sources: SourceRef[] = concept.sources.map((sid, i) => {
    const s = srcStmt.get(sid) as
      | { title: string; source_type: SourceType; captured_at: string; captured_via: string; excerpt: string; why_saved: string; raw_file: string | null; origin_url: string | null }
      | undefined;
    return {
      label: `S${i + 1}`,
      id: sid,
      title: s?.title ?? sid,
      sourceType: s?.source_type ?? null,
      capturedAt: s?.captured_at ?? null,
      capturedVia: s?.captured_via ?? null,
      excerpt: s?.excerpt ?? '',
      whySaved: s?.why_saved ?? '',
      rawFile: s?.raw_file ?? null,
      originUrl: s?.origin_url ?? null,
      exists: s !== undefined
    };
  });
  const drills: DrillDetail[] = listDrills(db, id).map((d) => ({
    id: d.id,
    prompt: d.prompt,
    rubric: d.rubric,
    retention: retrievabilityPercent(d.state, now),
    due: d.state.due,
    dueNow: d.state.due <= now.toISOString(),
    stabilityDays: Math.round(d.state.stability * 10) / 10,
    reps: d.state.reps,
    lapses: d.state.lapses,
    state: d.state.state,
    lastReview: d.state.last_review,
    nextIntervals: previewIntervals(d.state, now)
  }));
  const conceptStmt = db.prepare('SELECT id, title, domain FROM concepts WHERE id = ?');
  const links = concept.links.map((lid) => {
    const c = conceptStmt.get(lid) as { id: string; title: string; domain: string } | undefined;
    return { id: lid, title: c?.title ?? lid, domain: c?.domain ?? '', crossDomain: c ? c.domain !== concept.domain : false, exists: c !== undefined };
  });
  const backlinks = db
    .prepare(
      `SELECT c.id, c.title, c.domain FROM concept_links l JOIN concepts c ON c.id = l.from_concept_id
       WHERE l.to_concept_id = ? ORDER BY c.title`
    )
    .all(id) as Array<{ id: string; title: string; domain: string }>;
  const qStmt = db.prepare('SELECT id, title, confidence, status FROM questions WHERE id = ?');
  const questionIds = new Set(concept.questions);
  for (const q of db.prepare('SELECT id, evidence_concepts FROM questions').all() as Array<{ id: string; evidence_concepts: string }>) {
    if ((JSON.parse(q.evidence_concepts) as string[]).includes(id)) questionIds.add(q.id);
  }
  const questions = [...questionIds].flatMap((qid) => {
    const q = qStmt.get(qid) as { id: string; title: string; confidence: number; status: QuestionStatus } | undefined;
    return q ? [q] : [];
  });
  return { concept, summary, filePath: vault.relativePathFor('concept', id), sources, drills, links, backlinks, questions };
}

export interface QuestionSummary {
  id: string;
  title: string;
  domain: string;
  status: QuestionStatus;
  confidence: number;
  workingAnswer: string;
  openGaps: string[];
  evidence: Array<{ id: string; title: string; exists: boolean }>;
  updatedAt: string;
}

export function listQuestions(db: DB, options: { status?: QuestionStatus | 'all' } = {}): QuestionSummary[] {
  const status = options.status ?? 'active';
  const rows = (
    status === 'all'
      ? db.prepare('SELECT * FROM questions ORDER BY updated_at DESC').all()
      : db.prepare('SELECT * FROM questions WHERE status = ? ORDER BY updated_at DESC').all(status)
  ) as Array<{
    id: string;
    title: string;
    domain: string;
    status: QuestionStatus;
    confidence: number;
    working_answer: string;
    open_gaps: string;
    evidence_concepts: string;
    updated_at: string;
  }>;
  const titleStmt = db.prepare('SELECT title FROM concepts WHERE id = ?');
  return rows.map((r) => ({
    id: r.id,
    title: r.title,
    domain: r.domain,
    status: r.status,
    confidence: r.confidence,
    workingAnswer: r.working_answer,
    openGaps: JSON.parse(r.open_gaps) as string[],
    evidence: (JSON.parse(r.evidence_concepts) as string[]).map((id) => {
      const t = titleStmt.get(id) as { title: string } | undefined;
      return { id, title: t?.title ?? id, exists: t !== undefined };
    }),
    updatedAt: r.updated_at
  }));
}

export interface RadarStats {
  totalConcepts: number;
  drillableConcepts: number;
  dueNow: number;
  avgRetention: number | null;
  decaying: number;
  sourcesThisWeek: number;
  totalSources: number;
  crossDomainLinks: number;
  activeQuestions: number;
  domains: Array<{ domain: string; count: number }>;
}

export function radarStats(db: DB, now: Date = new Date()): RadarStats {
  const concepts = listConcepts(db, { now });
  const drillable = concepts.filter((c) => c.retention !== null);
  const weekAgo = new Date(now.getTime() - 7 * 86_400_000).toISOString();
  const n = (sql: string, ...p: unknown[]): number => (db.prepare(sql).get(...p) as { n: number }).n;
  const domainCounts = new Map<string, number>();
  for (const c of concepts) domainCounts.set(c.domain, (domainCounts.get(c.domain) ?? 0) + 1);
  return {
    totalConcepts: concepts.length,
    drillableConcepts: drillable.length,
    dueNow: n('SELECT COUNT(*) n FROM drills WHERE due <= ?', now.toISOString()),
    avgRetention: drillable.length ? Math.round(drillable.reduce((s, c) => s + (c.retention ?? 0), 0) / drillable.length) : null,
    decaying: concepts.filter((c) => c.status === 'decaying').length,
    sourcesThisWeek: n('SELECT COUNT(*) n FROM sources WHERE captured_at >= ?', weekAgo),
    totalSources: n('SELECT COUNT(*) n FROM sources'),
    crossDomainLinks: n('SELECT COUNT(*) n FROM concept_links WHERE is_cross_domain = 1'),
    activeQuestions: n(`SELECT COUNT(*) n FROM questions WHERE status = 'active'`),
    domains: [...domainCounts.entries()].map(([domain, count]) => ({ domain, count })).sort((a, b) => b.count - a.count)
  };
}

// ---------------------------------------------------------------------------
// Teaching / coding bridge: what does the learner already know about X?
// ---------------------------------------------------------------------------

export interface ContextBrief {
  topic: string;
  concepts: Array<{
    id: string;
    title: string;
    domain: string;
    kind: ConceptKind;
    maturity: Maturity;
    myTake: string;
    keyPoints: string[];
    retention: number | null;
    status: RetentionStatus;
  }>;
  gaps: string[];
  openQuestions: Array<{ id: string; title: string; confidence: number; workingAnswer: string }>;
  markdown: string;
}

export async function getContextBrief(
  vault: Vault,
  db: DB,
  topic: string,
  options: { maxConcepts?: number; now?: Date; search?: Pick<SearchOptions, 'embed' | 'embeddingModel'> } = {}
): Promise<ContextBrief> {
  const now = options.now ?? new Date();
  const max = Math.max(1, Math.min(options.maxConcepts ?? 5, 20));
  const res = await hybridSearch(db, topic, { types: ['concept'], limit: max, ...(options.search ?? {}) });
  const concepts = res.hits.flatMap((h) => {
    const s = getConceptSummary(db, h.entityId, now);
    if (!s || !vault.exists('concept', h.entityId)) return [];
    const c = vault.readConcept(h.entityId);
    return [
      {
        id: s.id,
        title: s.title,
        domain: s.domain,
        kind: s.kind,
        maturity: s.maturity,
        myTake: c.delta,
        keyPoints: c.synthesis.slice(0, 4),
        retention: s.retention,
        status: s.status
      }
    ];
  });

  const gaps: string[] = [];
  for (const c of concepts) {
    if (c.status === 'decaying') gaps.push(`"${c.title}" is due for review (${c.retention}% recall) — worth a quick refresher.`);
    if (c.maturity === 'captured') gaps.push(`"${c.title}" was only captured, not yet synthesized from multiple sources.`);
    if (!c.myTake) gaps.push(`No personal take recorded yet for "${c.title}".`);
  }
  const ids = new Set(concepts.map((c) => c.id));
  const openQuestions = listQuestions(db, { status: 'active' })
    .filter((q) => q.evidence.some((e) => ids.has(e.id)))
    .map((q) => ({ id: q.id, title: q.title, confidence: q.confidence, workingAnswer: q.workingAnswer }));
  for (const q of openQuestions) if (q.confidence < 70) gaps.push(`Open question still uncertain (${q.confidence}%): ${q.title}`);

  const md: string[] = [`# What the learner already knows about: ${topic}`];
  if (concepts.length === 0) md.push('', '_Nothing in the knowledge base matches this topic yet — treat the learner as new to it._');
  for (const c of concepts) {
    md.push(
      '',
      `## ${c.title} \`${c.id}\``,
      `${c.domain} · ${c.kind} · ${c.maturity}${c.retention !== null ? ` · recall ${c.retention}% (${c.status})` : ''}`
    );
    if (c.myTake) md.push(`**Δ Their own take:** ${c.myTake}`);
    for (const p of c.keyPoints) md.push(`- ${p}`);
  }
  if (gaps.length) md.push('', '## Gaps to address', ...gaps.map((g) => `- ${g}`));
  if (openQuestions.length) {
    md.push('', '## Related open questions they are investigating');
    for (const q of openQuestions) md.push(`- **${q.title}** (confidence ${q.confidence}%): ${q.workingAnswer}`);
  }
  md.push('', '_Build on their existing mental models and Δ takes; explain new material relative to what they know._');
  return { topic, concepts, gaps, openQuestions, markdown: md.join('\n') };
}

export interface SavedSource {
  id: string;
  title: string;
  sourceType: SourceType;
  originUrl: string | null;
  capturedAt: string;
  whySaved: string;
  excerpt: string;
  /** Concepts (topics) this source feeds, most-linked first. */
  concepts: Array<{ id: string; title: string; domain: string }>;
}

/** Everything the learner has saved, newest first — the "reading log" behind Library and Today. */
export function listSources(db: DB, options: { limit?: number } = {}): SavedSource[] {
  const limit = Math.max(1, Math.min(options.limit ?? 200, 1000));
  const rows = db
    .prepare(
      `SELECT id, title, source_type, origin_url, captured_at, why_saved, excerpt
         FROM sources ORDER BY captured_at DESC, id DESC LIMIT ?`
    )
    .all(limit) as Array<{
    id: string;
    title: string;
    source_type: SourceType;
    origin_url: string | null;
    captured_at: string;
    why_saved: string;
    excerpt: string;
  }>;
  const linked = db.prepare(
    `SELECT DISTINCT c.id, c.title, c.domain FROM concept_sources cs
       JOIN concepts c ON c.id = cs.concept_id
      WHERE cs.source_id = ? ORDER BY c.title`
  );
  return rows.map((r) => ({
    id: r.id,
    title: r.title,
    sourceType: r.source_type,
    originUrl: r.origin_url,
    capturedAt: r.captured_at,
    whySaved: r.why_saved,
    excerpt: r.excerpt,
    concepts: linked.all(r.id) as Array<{ id: string; title: string; domain: string }>
  }));
}

export interface ReviewPulse {
  /** Cards due right now. */
  dueNow: number;
  /** Cards reviewed since local midnight (approximated as the last 24h boundary passed in). */
  reviewedToday: number;
  /** Soonest future due date when nothing is due now. */
  nextDueAt: string | null;
  /** Cards that will come due in the next 24 hours (excluding those due now). */
  dueNext24h: number;
}

/** Small "how is my habit doing" read for the Today screen and reminders. */
export function reviewPulse(db: DB, now: Date = new Date(), dayStart: Date = startOfLocalDay(now)): ReviewPulse {
  const iso = now.toISOString();
  const n = (sql: string, ...p: unknown[]): number => (db.prepare(sql).get(...p) as { n: number }).n;
  const next = db.prepare('SELECT MIN(due) AS due FROM drills WHERE due > ?').get(iso) as { due: string | null };
  return {
    dueNow: n('SELECT COUNT(*) n FROM drills WHERE due <= ?', iso),
    reviewedToday: n('SELECT COUNT(*) n FROM drills WHERE last_review IS NOT NULL AND last_review >= ?', dayStart.toISOString()),
    nextDueAt: next.due,
    dueNext24h: n('SELECT COUNT(*) n FROM drills WHERE due > ? AND due <= ?', iso, new Date(now.getTime() + 86_400_000).toISOString())
  };
}

function startOfLocalDay(d: Date): Date {
  const s = new Date(d);
  s.setHours(0, 0, 0, 0);
  return s;
}
