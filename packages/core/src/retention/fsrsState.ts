import { existsSync, readFileSync } from 'node:fs';
import { createEmptyCard, type Card } from 'ts-fsrs';
import { z } from 'zod';
import { vaultPaths, writeFileAtomic } from '../config.js';
import type { DB } from '../db/sqlite.js';

/**
 * FSRS scheduling state, persisted in SQLite (`drills`) and mirrored to
 * `.foundry/fsrs-state.json` so spaced-repetition progress is versioned in Git
 * and survives a full SQLite rebuild.
 */

export const FsrsCardStateSchema = z.object({
  concept_id: z.string(),
  due: z.string(),
  stability: z.number().nonnegative(),
  difficulty: z.number(),
  elapsed_days: z.number().int().nonnegative(),
  scheduled_days: z.number().int().nonnegative(),
  learning_steps: z.number().int().nonnegative().default(0),
  reps: z.number().int().nonnegative(),
  lapses: z.number().int().nonnegative(),
  /** 0=New, 1=Learning, 2=Review, 3=Relearning */
  state: z.number().int().min(0).max(3),
  last_review: z.string().nullable().default(null)
});
export type FsrsCardState = z.infer<typeof FsrsCardStateSchema>;

export const FsrsStateFileSchema = z.object({
  version: z.literal(1),
  updated_at: z.string(),
  drills: z.record(z.string(), FsrsCardStateSchema)
});
export type FsrsStateFile = z.infer<typeof FsrsStateFileSchema>;

export function newCardState(conceptId: string, now: Date = new Date()): FsrsCardState {
  return cardToState(conceptId, createEmptyCard(now));
}

export function cardToState(conceptId: string, card: Card): FsrsCardState {
  return {
    concept_id: conceptId,
    due: card.due.toISOString(),
    stability: card.stability,
    difficulty: card.difficulty,
    elapsed_days: card.elapsed_days,
    scheduled_days: card.scheduled_days,
    learning_steps: card.learning_steps,
    reps: card.reps,
    lapses: card.lapses,
    state: card.state,
    last_review: card.last_review ? card.last_review.toISOString() : null
  };
}

export function stateToCard(state: FsrsCardState): Card {
  return {
    due: new Date(state.due),
    stability: state.stability,
    difficulty: state.difficulty,
    elapsed_days: state.elapsed_days,
    scheduled_days: state.scheduled_days,
    learning_steps: state.learning_steps,
    reps: state.reps,
    lapses: state.lapses,
    state: state.state,
    ...(state.last_review ? { last_review: new Date(state.last_review) } : {})
  } as Card;
}

/** Read `.foundry/fsrs-state.json`; returns an empty map if missing or unreadable. */
export function loadFsrsStateFile(vaultRoot: string): Map<string, FsrsCardState> {
  const file = vaultPaths(vaultRoot).fsrsState;
  if (!existsSync(file)) return new Map();
  try {
    const parsed = FsrsStateFileSchema.parse(JSON.parse(readFileSync(file, 'utf8')));
    return new Map(Object.entries(parsed.drills));
  } catch {
    return new Map();
  }
}

export function writeFsrsStateFile(vaultRoot: string, states: Map<string, FsrsCardState>, now: Date = new Date()): void {
  const sorted = Object.fromEntries([...states.entries()].sort(([a], [b]) => a.localeCompare(b)));
  const payload: FsrsStateFile = { version: 1, updated_at: now.toISOString(), drills: sorted };
  writeFileAtomic(vaultPaths(vaultRoot).fsrsState, `${JSON.stringify(payload, null, 2)}\n`);
}

interface DrillStateRow {
  id: string;
  concept_id: string;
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

/** Read all drill FSRS states from SQLite. */
export function readDrillStates(db: DB): Map<string, FsrsCardState> {
  const rows = db
    .prepare(
      `SELECT id, concept_id, due, stability, difficulty, elapsed_days, scheduled_days, learning_steps,
              reps, lapses, state, last_review FROM drills ORDER BY id`
    )
    .all() as DrillStateRow[];
  return new Map(rows.map(({ id, ...rest }) => [id, rest]));
}

/** Export SQLite drill state to `.foundry/fsrs-state.json` (call after every review). */
export function exportFsrsState(db: DB, vaultRoot: string, now: Date = new Date()): void {
  writeFsrsStateFile(vaultRoot, readDrillStates(db), now);
}
