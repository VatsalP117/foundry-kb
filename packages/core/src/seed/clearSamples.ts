import { existsSync, rmSync } from 'node:fs';
import type { Indexer } from '../db/indexer.js';
import { rebuildIndex } from '../db/rebuild.js';
import type { DB } from '../db/sqlite.js';
import { loadFsrsStateFile, writeFsrsStateFile } from '../retention/fsrsState.js';
import type { Vault } from '../vault/vault.js';
import { SEED_CONCEPTS, SEED_QUESTIONS } from './seedData.js';
import { seedSourceId } from './seedVault.js';

/**
 * "Clear sample topics": remove the sample knowledge base a fresh vault starts
 * with, without touching anything the person made. A sample topic is kept when
 * it has picked up one of their own sources or their own notes; everything
 * else from the seed (concepts, sources + raw snapshots, review cards,
 * questions) is deleted, dangling links are pruned, the index is rebuilt and
 * the change is one Git commit (so it can be undone with `git revert`).
 */

export interface SampleStatus {
  /** Sample topics still in the vault. */
  concepts: number;
  /** Of those, how many can be removed (the rest have the person's own content). */
  removable: number;
}

export interface ClearSamplesResult {
  removedConcepts: string[];
  /** Sample topics kept because they hold the person's own sources or notes. */
  keptConcepts: string[];
  removedSources: string[];
  removedQuestions: string[];
  removedDrills: number;
  commit: string | null;
}

const SEED_SOURCE_IDS = new Set(SEED_CONCEPTS.flatMap((c) => c.sources.map(seedSourceId)));
const SEED_DELTA = new Map(SEED_CONCEPTS.map((c) => [c.id, c.delta.trim()]));
const SEED_QUESTION_IDS = new Set(SEED_QUESTIONS.map((q) => q.id));

function isRemovable(vault: Vault, id: string): boolean {
  const c = vault.readConcept(id);
  const ownSources = c.sources.some((s) => !SEED_SOURCE_IDS.has(s));
  const ownNotes = c.delta.trim() !== SEED_DELTA.get(id);
  return !ownSources && !ownNotes;
}

export function sampleStatus(vault: Vault): SampleStatus {
  let concepts = 0;
  let removable = 0;
  for (const seed of SEED_CONCEPTS) {
    if (!vault.exists('concept', seed.id)) continue;
    concepts++;
    try {
      if (isRemovable(vault, seed.id)) removable++;
    } catch {
      // unreadable file: leave it alone
    }
  }
  return { concepts, removable };
}

const idOf = (rel: string): string => rel.slice(rel.lastIndexOf('/') + 1, -'.md'.length);

export async function clearSamples(
  ctx: { vault: Vault; db: DB; indexer: Indexer },
  options: { commit?: boolean; now?: Date } = {}
): Promise<ClearSamplesResult> {
  const { vault } = ctx;
  const remove = (rel: string): void => {
    const abs = vault.absolute(rel);
    if (existsSync(abs)) rmSync(abs);
  };

  // 1. Which sample topics go.
  const removed = new Set<string>();
  const kept: string[] = [];
  const drillIds = new Set<string>();
  for (const seed of SEED_CONCEPTS) {
    if (!vault.exists('concept', seed.id)) continue;
    if (isRemovable(vault, seed.id)) {
      removed.add(seed.id);
      for (const d of vault.readConcept(seed.id).drills) drillIds.add(d.id);
    } else {
      kept.push(seed.id);
    }
  }
  for (const id of removed) remove(vault.relativePathFor('concept', id));

  // 2. Prune links / question refs to removed topics from everything left.
  const remainingConcepts = vault.listFiles('concept').map(idOf);
  const stillCited = new Set<string>();
  const removedQuestions: string[] = [];
  for (const qid of vault.listFiles('question').map(idOf)) {
    const q = vault.readQuestion(qid);
    const evidence = q.evidence_concepts.filter((c) => !removed.has(c));
    if (SEED_QUESTION_IDS.has(qid) && evidence.length === 0) {
      remove(vault.relativePathFor('question', qid));
      removedQuestions.push(qid);
    } else if (evidence.length !== q.evidence_concepts.length) {
      vault.writeQuestion({ ...q, evidence_concepts: evidence });
    }
  }
  const goneQuestions = new Set(removedQuestions);
  for (const id of remainingConcepts) {
    const c = vault.readConcept(id);
    for (const s of c.sources) stillCited.add(s);
    const links = c.links.filter((l) => !removed.has(l));
    const questions = c.questions.filter((q) => !goneQuestions.has(q));
    if (links.length !== c.links.length || questions.length !== c.questions.length) vault.writeConcept({ ...c, links, questions });
  }

  // 3. Sample sources nobody cites any more (+ their raw snapshots).
  const removedSources: string[] = [];
  for (const sid of SEED_SOURCE_IDS) {
    if (stillCited.has(sid) || !vault.exists('source', sid)) continue;
    const src = vault.readSource(sid);
    if (src.raw_file && /^raw\/[^/]+$/.test(src.raw_file)) remove(src.raw_file);
    remove(vault.relativePathFor('source', sid));
    removedSources.push(sid);
  }

  // 4. Review history for the removed cards.
  const fsrs = loadFsrsStateFile(vault.root);
  let removedDrills = 0;
  for (const [id, state] of [...fsrs.entries()]) {
    if (drillIds.has(id) || removed.has(state.concept_id)) {
      fsrs.delete(id);
      removedDrills++;
    }
  }
  writeFsrsStateFile(vault.root, fsrs, options.now);

  // 5. Derived index + one commit.
  await rebuildIndex(ctx);
  let commit: string | null = null;
  if (options.commit !== false && (removed.size > 0 || removedSources.length > 0 || removedQuestions.length > 0)) {
    commit = (await vault.git.commit('chore(vault): remove sample topics')).hash;
  }
  return { removedConcepts: [...removed], keptConcepts: kept, removedSources, removedQuestions, removedDrills, commit };
}
