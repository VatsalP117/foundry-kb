import { z } from 'zod';

/**
 * Zod schemas for every vault document type.
 *
 * Frontmatter schemas describe the YAML block; document schemas add the parsed
 * Markdown sections. Markdown + Git is the source of truth; SQLite is derived.
 */

// ---------------------------------------------------------------------------
// Primitives
// ---------------------------------------------------------------------------

/** Kebab-case identifier used for file names and cross references. */
export const SlugSchema = z
  .string()
  .min(1)
  .max(120)
  .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/, 'must be lowercase kebab-case (a-z, 0-9, -)');
export type Slug = z.infer<typeof SlugSchema>;

/** ISO-8601 timestamp kept as a string so it round-trips byte-for-byte. */
export const IsoDateTimeSchema = z.iso.datetime({ offset: true });

/** Domain labels are free-form but trimmed, e.g. `DATABASES`, `AI / LLMs`. */
export const DomainSchema = z.string().trim().min(1).max(60);

const slugList = z.array(SlugSchema).default([]);

export const CONCEPT_KINDS = ['mental-model', 'architecture', 'reference'] as const;
export const ConceptKindSchema = z.enum(CONCEPT_KINDS);
export type ConceptKind = z.infer<typeof ConceptKindSchema>;

export const MATURITY_LEVELS = ['captured', 'synthesized', 'retained', 'applied'] as const;
export const MaturitySchema = z.enum(MATURITY_LEVELS);
export type Maturity = z.infer<typeof MaturitySchema>;

export const CONCEPT_LAYERS = ['foundations', 'internals', 'applied'] as const;
export const ConceptLayerSchema = z.enum(CONCEPT_LAYERS);
export type ConceptLayer = z.infer<typeof ConceptLayerSchema>;

export const SOURCE_TYPES = ['html', 'url', 'chat', 'text'] as const;
export const SourceTypeSchema = z.enum(SOURCE_TYPES);
export type SourceType = z.infer<typeof SourceTypeSchema>;

export const CAPTURE_CHANNELS = ['app', 'mcp-claude', 'mcp-antigravity', 'mcp-claude-code'] as const;
export const CaptureChannelSchema = z.enum(CAPTURE_CHANNELS);
export type CaptureChannel = z.infer<typeof CaptureChannelSchema>;

export const QUESTION_STATUSES = ['active', 'answered', 'parked'] as const;
export const QuestionStatusSchema = z.enum(QUESTION_STATUSES);
export type QuestionStatus = z.infer<typeof QuestionStatusSchema>;

/** Only these kinds enter FSRS spaced repetition; `reference` stays search-only. */
export const DRILLABLE_KINDS: readonly ConceptKind[] = ['mental-model', 'architecture'];
export const isDrillableKind = (kind: ConceptKind): boolean => DRILLABLE_KINDS.includes(kind);

// ---------------------------------------------------------------------------
// Drill (lives inside a concept's "## Conceptual Drills" section)
// ---------------------------------------------------------------------------

export const DrillSchema = z.object({
  id: SlugSchema,
  prompt: z.string().trim().min(1),
  rubric: z.array(z.string().trim().min(1)).default([])
});
export type Drill = z.infer<typeof DrillSchema>;

// ---------------------------------------------------------------------------
// Concept (concepts/<slug>.md)
// ---------------------------------------------------------------------------

export const ConceptFrontmatterSchema = z.object({
  id: SlugSchema,
  title: z.string().trim().min(1),
  domain: DomainSchema,
  secondary_domains: z.array(DomainSchema).default([]),
  kind: ConceptKindSchema,
  maturity: MaturitySchema.default('captured'),
  layer: ConceptLayerSchema.default('internals'),
  sources: slugList,
  links: slugList,
  questions: slugList,
  created_at: IsoDateTimeSchema,
  updated_at: IsoDateTimeSchema
});
export type ConceptFrontmatter = z.infer<typeof ConceptFrontmatterSchema>;

/** A Markdown `## Heading` section the parser does not recognise; preserved verbatim. */
export const ExtraSectionSchema = z.object({
  heading: z.string(),
  body: z.string()
});
export type ExtraSection = z.infer<typeof ExtraSectionSchema>;

export const ConceptSchema = ConceptFrontmatterSchema.extend({
  /** "Δ My Take": the learner's personal mental-model delta. */
  delta: z.string().default(''),
  /** Synthesized bullet points (without the leading "- "). May contain `[S#]` citations. */
  synthesis: z.array(z.string()).default([]),
  /** Cross-source nuance bullets (without the leading "- "). */
  nuances: z.array(z.string()).default([]),
  drills: z.array(DrillSchema).default([]),
  extra_sections: z.array(ExtraSectionSchema).default([])
});
export type Concept = z.infer<typeof ConceptSchema>;
export type ConceptInput = z.input<typeof ConceptSchema>;

// ---------------------------------------------------------------------------
// Source (sources/<date>-<slug>.md)
// ---------------------------------------------------------------------------

export const SourceFrontmatterSchema = z.object({
  id: SlugSchema,
  title: z.string().trim().min(1),
  source_type: SourceTypeSchema,
  origin_url: z.url().optional(),
  raw_file: z.string().min(1).optional(),
  captured_via: CaptureChannelSchema.default('app'),
  concepts: slugList,
  captured_at: IsoDateTimeSchema
});
export type SourceFrontmatter = z.infer<typeof SourceFrontmatterSchema>;

export const SourceSchema = SourceFrontmatterSchema.extend({
  why_saved: z.string().default(''),
  /** Key excerpts without the leading "> " quote marker; one entry per quote block. */
  excerpts: z.array(z.string()).default([]),
  clean_text: z.string().default(''),
  extra_sections: z.array(ExtraSectionSchema).default([])
});
export type Source = z.infer<typeof SourceSchema>;
export type SourceInput = z.input<typeof SourceSchema>;

// ---------------------------------------------------------------------------
// Open Question (questions/<slug>.md)
// ---------------------------------------------------------------------------

export const QuestionFrontmatterSchema = z.object({
  id: SlugSchema,
  title: z.string().trim().min(1),
  domain: DomainSchema,
  status: QuestionStatusSchema.default('active'),
  confidence: z.number().int().min(0).max(100).default(20),
  evidence_concepts: slugList,
  updated_at: IsoDateTimeSchema
});
export type QuestionFrontmatter = z.infer<typeof QuestionFrontmatterSchema>;

export const QuestionSchema = QuestionFrontmatterSchema.extend({
  working_answer: z.string().default(''),
  open_gaps: z.array(z.string()).default([]),
  extra_sections: z.array(ExtraSectionSchema).default([])
});
export type Question = z.infer<typeof QuestionSchema>;
export type QuestionInput = z.input<typeof QuestionSchema>;

// ---------------------------------------------------------------------------
// Weekly Digest (digests/YYYY-Www.md)
// ---------------------------------------------------------------------------

export const DigestIdSchema = z.string().regex(/^\d{4}-W\d{2}$/, 'must look like 2026-W50');

export const DigestFrontmatterSchema = z.object({
  id: DigestIdSchema,
  title: z.string().trim().min(1),
  week_start: z.iso.date(),
  week_end: z.iso.date(),
  concepts: slugList,
  sources: slugList,
  generated_at: IsoDateTimeSchema
});
export type DigestFrontmatter = z.infer<typeof DigestFrontmatterSchema>;

export const DigestSchema = DigestFrontmatterSchema.extend({
  body: z.string().default('')
});
export type Digest = z.infer<typeof DigestSchema>;
export type DigestInput = z.input<typeof DigestSchema>;

// ---------------------------------------------------------------------------
// Vault entity discriminator
// ---------------------------------------------------------------------------

export const ENTITY_TYPES = ['concept', 'source', 'question', 'digest'] as const;
export type EntityType = (typeof ENTITY_TYPES)[number];

/** Vault sub-directory for each entity type. */
export const ENTITY_DIRS: Record<EntityType, string> = {
  concept: 'concepts',
  source: 'sources',
  question: 'questions',
  digest: 'digests'
};

export type VaultDocument =
  | { type: 'concept'; doc: Concept }
  | { type: 'source'; doc: Source }
  | { type: 'question'; doc: Question }
  | { type: 'digest'; doc: Digest };

/** Convert arbitrary text into a kebab-case slug. */
export function slugify(text: string, maxLength = 80): string {
  const slug = text
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, maxLength)
    .replace(/-+$/g, '');
  return slug.length > 0 ? slug : 'untitled';
}
