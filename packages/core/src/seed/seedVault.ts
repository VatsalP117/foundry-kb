import { slugify, type Concept, type Question, type Source } from '../vault/schema.js';
import type { Vault } from '../vault/vault.js';
import { loadFsrsStateFile, writeFsrsStateFile, type FsrsCardState } from '../retention/fsrsState.js';
import { SEED_CONCEPTS, SEED_QUESTIONS, type SeedSource } from './seedData.js';

const DAY_MS = 86_400_000;

export interface SeedResult {
  seeded: boolean;
  concepts: number;
  sources: number;
  questions: number;
  drills: number;
  commit: string | null;
}

export function seedSourceId(source: SeedSource): string {
  return `${source.date}-${slugify(source.title, 48)}`;
}

function rawSnapshotHtml(title: string, excerpt: string, why: string): string {
  const esc = (s: string): string => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  return `<!DOCTYPE html>
<html lang="en">
<head><meta charset="utf-8"><title>${esc(title)}</title></head>
<body>
  <nav><a href="/">Home</a> · <a href="/archive">Archive</a></nav>
  <article>
    <h1>${esc(title)}</h1>
    <p>${esc(excerpt)}</p>
    <p>${esc(why)}</p>
  </article>
  <footer>Saved snapshot (sample seed data)</footer>
</body>
</html>
`;
}

/**
 * Populate an initialized vault with the sample knowledge base.
 * Does nothing if the vault already contains concepts (unless `force`).
 */
export async function seedVault(
  vault: Vault,
  options: { now?: Date; commit?: boolean; force?: boolean } = {}
): Promise<SeedResult> {
  const now = options.now ?? new Date();
  if (!options.force && vault.listFiles('concept').length > 0) {
    return { seeded: false, concepts: 0, sources: 0, questions: 0, drills: 0, commit: null };
  }

  const fsrs = loadFsrsStateFile(vault.root);
  let sourceCount = 0;
  let drillCount = 0;

  for (const seed of SEED_CONCEPTS) {
    const sourceIds = seed.sources.map(seedSourceId);
    seed.sources.forEach((src, i) => {
      const id = sourceIds[i] as string;
      let rawFile: string | undefined;
      if (src.type === 'html') {
        rawFile = `raw/${id}.html`;
        if (!vault.exists('source', id)) {
          try {
            vault.writeRawArtifact(`${id}.html`, rawSnapshotHtml(src.title, src.excerpt, src.why));
          } catch {
            // raw artifacts are immutable; keep the existing one
          }
        }
      }
      const source: Source = {
        id,
        title: src.title,
        source_type: src.type,
        ...(src.type === 'url' ? { origin_url: `https://example.com/${slugify(src.title, 48)}` } : {}),
        ...(rawFile ? { raw_file: rawFile } : {}),
        captured_via: src.via,
        concepts: [seed.id],
        captured_at: `${src.date}T09:00:00Z`,
        why_saved: src.why,
        excerpts: [src.excerpt],
        clean_text: src.excerpt,
        extra_sections: []
      };
      vault.writeSource(source);
      sourceCount++;
    });

    const dates = seed.sources.map((s) => s.date).sort();
    const concept: Concept = {
      id: seed.id,
      title: seed.title,
      domain: seed.domain,
      secondary_domains: seed.secondaryDomains,
      kind: seed.kind,
      maturity: seed.maturity,
      layer: seed.layer,
      sources: sourceIds,
      links: seed.links,
      questions: seed.questions,
      created_at: `${dates[0] ?? '2026-11-01'}T10:00:00Z`,
      updated_at: `${dates[dates.length - 1] ?? '2026-11-01'}T14:00:00Z`,
      delta: seed.delta,
      synthesis: seed.synthesis,
      nuances: seed.nuances,
      drills: seed.drill ? [seed.drill] : [],
      extra_sections: []
    };
    vault.writeConcept(concept);

    if (seed.drill && seed.fsrs) {
      drillCount++;
      const scheduled = Math.max(1, Math.round(seed.fsrs.stabilityDays));
      const due = seed.fsrs.dueInDays <= 0 ? new Date(now.getTime() - 3_600_000) : new Date(now.getTime() + seed.fsrs.dueInDays * DAY_MS);
      const lastReview = new Date(due.getTime() - scheduled * DAY_MS);
      const state: FsrsCardState = {
        concept_id: seed.id,
        due: due.toISOString(),
        stability: seed.fsrs.stabilityDays,
        difficulty: 5,
        elapsed_days: scheduled,
        scheduled_days: scheduled,
        learning_steps: 0,
        reps: seed.fsrs.reps,
        lapses: 0,
        state: 2,
        last_review: lastReview.toISOString()
      };
      if (!fsrs.has(seed.drill.id)) fsrs.set(seed.drill.id, state);
    }
  }

  for (const q of SEED_QUESTIONS) {
    const question: Question = {
      id: q.id,
      title: q.title,
      domain: q.domain,
      status: 'active',
      confidence: q.confidence,
      evidence_concepts: q.evidence,
      updated_at: '2026-12-08T09:00:00Z',
      working_answer: q.workingAnswer,
      open_gaps: q.openGaps,
      extra_sections: []
    };
    vault.writeQuestion(question);
  }

  writeFsrsStateFile(vault.root, fsrs, now);

  let commit: string | null = null;
  if (options.commit !== false) {
    const res = await vault.git.commit('feat(vault): seed sample knowledge base');
    commit = res.hash;
  }
  return {
    seeded: true,
    concepts: SEED_CONCEPTS.length,
    sources: sourceCount,
    questions: SEED_QUESTIONS.length,
    drills: drillCount,
    commit
  };
}
