import { fsrs, Rating, State, type Grade } from 'ts-fsrs';
import { z } from 'zod';
import type { DB } from '../db/sqlite.js';
import type { Vault } from '../vault/vault.js';
import { cardToState, exportFsrsState, stateToCard, type FsrsCardState } from './fsrsState.js';

/**
 * FSRS-5 scheduling via ts-fsrs. Every review updates SQLite, mirrors state to
 * `.foundry/fsrs-state.json`, and (optionally) commits that file to Git.
 */

export const RECALL_RATINGS = ['again', 'hard', 'good', 'easy'] as const;
export const RecallRatingSchema = z.enum(RECALL_RATINGS);
export type RecallRating = z.infer<typeof RecallRatingSchema>;

const RATING_MAP: Record<RecallRating, Grade> = {
  again: Rating.Again,
  hard: Rating.Hard,
  good: Rating.Good,
  easy: Rating.Easy
};

const scheduler = fsrs({ enable_fuzz: false });

/**
 * Retention status bands used by the Mastery Radar.
 *
 * FSRS schedules a review when recall probability decays to the target
 * retention (~90%), so raw retrievability barely moves between reviews. The
 * radar therefore bands on the review schedule instead: a due card is
 * `decaying`, a card past half its current interval is `cooling`.
 */
export type RetentionStatus = 'decaying' | 'cooling' | 'fresh' | 'new' | 'reference';

export function retentionStatus(
  freshness: number | null,
  options: { isNew?: boolean; dueNow?: boolean } = {}
): RetentionStatus {
  if (freshness === null) return 'reference';
  if (options.isNew) return 'new';
  if (options.dueNow || freshness <= 0) return 'decaying';
  if (freshness < 50) return 'cooling';
  return 'fresh';
}

/**
 * Share (0–100) of the card's current review interval still remaining:
 * 100 right after a review, 0 when due (or overdue). New cards are 0.
 */
export function freshnessPercent(state: FsrsCardState, now: Date = new Date()): number {
  if (state.state === State.New || !state.last_review) return 0;
  const last = new Date(state.last_review).getTime();
  const due = new Date(state.due).getTime();
  const interval = due - last;
  if (interval <= 0) return 0;
  return Math.round(Math.max(0, Math.min(1, (due - now.getTime()) / interval)) * 100);
}

/** Probability (0–100) the learner can still recall this card right now. */
export function retrievabilityPercent(state: FsrsCardState, now: Date = new Date()): number {
  if (state.state === State.New) return 0;
  const r = scheduler.get_retrievability(stateToCard(state), now, false);
  return Math.round(Math.max(0, Math.min(1, r)) * 100);
}

export interface DrillRow {
  id: string;
  concept_id: string;
  prompt: string;
  rubric: string[];
  state: FsrsCardState;
}

interface RawDrillRow {
  id: string;
  concept_id: string;
  prompt: string;
  rubric_json: string;
  due: string;
  stability: number;
  difficulty: number;
  elapsed_days: number;
  scheduled_days: number;
  learning_steps: number;
  reps: number;
  lapses: number;
  state: number;
  last_review: string | null;
}

function toDrillRow(r: RawDrillRow): DrillRow {
  const { id, concept_id, prompt, rubric_json, ...state } = r;
  return { id, concept_id, prompt, rubric: JSON.parse(rubric_json) as string[], state: { concept_id, ...state } };
}

export function getDrill(db: DB, drillId: string): DrillRow | null {
  const r = db.prepare('SELECT * FROM drills WHERE id = ?').get(drillId) as RawDrillRow | undefined;
  return r ? toDrillRow(r) : null;
}

export function listDrills(db: DB, conceptId?: string): DrillRow[] {
  const rows = (
    conceptId
      ? db.prepare('SELECT * FROM drills WHERE concept_id = ? ORDER BY id').all(conceptId)
      : db.prepare('SELECT * FROM drills ORDER BY due').all()
  ) as RawDrillRow[];
  return rows.map(toDrillRow);
}

/** Drills due at `now`, most overdue first. */
export function dueDrills(db: DB, options: { now?: Date; limit?: number } = {}): DrillRow[] {
  const now = (options.now ?? new Date()).toISOString();
  const rows = db
    .prepare('SELECT * FROM drills WHERE due <= ? ORDER BY due ASC LIMIT ?')
    .all(now, Math.max(1, Math.min(options.limit ?? 50, 500))) as RawDrillRow[];
  return rows.map(toDrillRow);
}

/** What each rating would schedule next (for the UI's "Again / Hard / Good / Easy" buttons). */
export function previewIntervals(state: FsrsCardState, now: Date = new Date()): Record<RecallRating, { due: string; days: number }> {
  const out = {} as Record<RecallRating, { due: string; days: number }>;
  for (const rating of RECALL_RATINGS) {
    const next = scheduler.next(stateToCard(state), now, RATING_MAP[rating]).card;
    out[rating] = { due: next.due.toISOString(), days: Math.round(((next.due.getTime() - now.getTime()) / 86_400_000) * 10) / 10 };
  }
  return out;
}

export interface ReviewResult {
  drillId: string;
  conceptId: string;
  rating: RecallRating;
  before: FsrsCardState;
  after: FsrsCardState;
  /** Days until next review. */
  intervalDays: number;
  retentionBefore: number;
  commit: string | null;
}

/** Apply a review: FSRS update → SQLite → fsrs-state.json → (Git commit). */
export async function reviewDrill(
  ctx: { db: DB; vault: Vault },
  drillId: string,
  rating: RecallRating,
  options: { now?: Date; commit?: boolean; notes?: string } = {}
): Promise<ReviewResult> {
  const now = options.now ?? new Date();
  const drill = getDrill(ctx.db, drillId);
  if (!drill) throw new Error(`unknown drill "${drillId}"`);
  const before = drill.state;
  const retentionBefore = retrievabilityPercent(before, now);
  const next = scheduler.next(stateToCard(before), now, RATING_MAP[rating]).card;
  const after = cardToState(drill.concept_id, next);

  ctx.db
    .prepare(
      `UPDATE drills SET due = @due, stability = @stability, difficulty = @difficulty, elapsed_days = @elapsed_days,
         scheduled_days = @scheduled_days, learning_steps = @learning_steps, reps = @reps, lapses = @lapses,
         state = @state, last_review = @last_review WHERE id = @id`
    )
    .run({ ...after, id: drillId });
  exportFsrsState(ctx.db, ctx.vault.root, now);

  let commit: string | null = null;
  if (options.commit !== false && ctx.vault.config().git.autoCommit) {
    const notes = options.notes?.trim() ? `\n\n${options.notes.trim()}` : '';
    const res = await ctx.vault.git.commit(`recall: ${drillId} → ${rating}${notes}`, ['.foundry/fsrs-state.json']);
    commit = res.hash;
  }
  return {
    drillId,
    conceptId: drill.concept_id,
    rating,
    before,
    after,
    intervalDays: Math.round(((next.due.getTime() - now.getTime()) / 86_400_000) * 10) / 10,
    retentionBefore,
    commit
  };
}
