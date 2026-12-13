import { z } from 'zod';
import type { Indexer } from '../db/indexer.js';
import { MaturitySchema, type Concept } from '../vault/schema.js';
import type { Vault } from '../vault/vault.js';

/** User-owned concept edits: Δ My Take and maturity (captured → applied). */

export const UpdateConceptRequestSchema = z
  .object({
    conceptId: z.string().min(1),
    delta: z.string().optional(),
    /** replace (inline edit in the app) or append (AI adds a dated note). */
    deltaMode: z.enum(['replace', 'append']).default('replace'),
    maturity: MaturitySchema.optional()
  })
  .refine((r) => r.delta !== undefined || r.maturity !== undefined, { message: 'nothing to update: pass delta and/or maturity' });
export type UpdateConceptRequest = z.input<typeof UpdateConceptRequestSchema>;

export interface UpdateConceptResult {
  concept: Concept;
  changed: boolean;
  commit: string | null;
  filePath: string;
}

export async function updateConcept(
  ctx: { vault: Vault; indexer: Indexer },
  input: UpdateConceptRequest,
  options: { now?: Date; commit?: boolean; via?: string } = {}
): Promise<UpdateConceptResult> {
  const req = UpdateConceptRequestSchema.parse(input);
  const { vault, indexer } = ctx;
  if (!vault.exists('concept', req.conceptId)) throw new Error(`unknown concept "${req.conceptId}"`);
  const now = options.now ?? new Date();
  const before = vault.readConcept(req.conceptId);
  const next: Concept = structuredClone(before);

  if (req.delta !== undefined) {
    const text = req.delta.trim();
    if (req.deltaMode === 'append') {
      if (text && !next.delta.includes(text)) next.delta = next.delta ? `${next.delta}\n\n_${now.toISOString().slice(0, 10)}:_ ${text}` : text;
    } else {
      next.delta = text;
    }
  }
  if (req.maturity) next.maturity = req.maturity;

  const filePath = vault.relativePathFor('concept', req.conceptId);
  const changed = next.delta !== before.delta || next.maturity !== before.maturity;
  if (!changed) return { concept: before, changed: false, commit: null, filePath };

  next.updated_at = now.toISOString();
  vault.writeConcept(next);
  indexer.indexFile(filePath);

  let commit: string | null = null;
  if (options.commit !== false && vault.config().git.autoCommit) {
    const what = [next.delta !== before.delta ? 'Δ my take' : '', next.maturity !== before.maturity ? `maturity → ${next.maturity}` : '']
      .filter(Boolean)
      .join(', ');
    const res = await vault.git.commit(`take: ${req.conceptId} (${what})${options.via ? `\n\nvia: ${options.via}` : ''}`, [filePath]);
    commit = res.hash;
  }
  return { concept: next, changed: true, commit, filePath };
}
