import { createHash } from 'node:crypto';
import matter from 'gray-matter';
import YAML from 'yaml';
import type { z } from 'zod';
import {
  ConceptFrontmatterSchema,
  ConceptSchema,
  DigestFrontmatterSchema,
  DigestSchema,
  DrillSchema,
  QuestionFrontmatterSchema,
  QuestionSchema,
  SourceFrontmatterSchema,
  SourceSchema,
  type Concept,
  type ConceptInput,
  type Digest,
  type DigestInput,
  type Drill,
  type EntityType,
  type ExtraSection,
  type Question,
  type QuestionInput,
  type Source,
  type SourceInput,
  type VaultDocument
} from './schema.js';

/**
 * Markdown + YAML frontmatter parser / serializer for vault documents.
 *
 * Contract: for any valid document `d`, `parseX(serializeX(d))` deep-equals `d`.
 * Unknown `## Sections` are preserved (appended after the known sections).
 */

export class VaultParseError extends Error {
  constructor(
    message: string,
    readonly filePath: string | undefined,
    readonly issues: string[] = []
  ) {
    super(filePath ? `${filePath}: ${message}` : message);
    this.name = 'VaultParseError';
  }
}

// ---------------------------------------------------------------------------
// Section headings
// ---------------------------------------------------------------------------

export const CONCEPT_HEADINGS = {
  delta: 'My Take (Delta)',
  synthesis: 'Synthesized Model',
  nuances: 'Cross-Source Nuances',
  drills: 'Conceptual Drills'
} as const;

export const SOURCE_HEADINGS = {
  why: 'Why I Saved This',
  excerpts: 'Key Excerpts',
  clean: 'Clean Extracted Text'
} as const;

export const QUESTION_HEADINGS = {
  answer: 'Current Working Answer',
  gaps: 'Open Gaps'
} as const;

/** Accepted aliases (lower-cased, normalised) for each canonical heading. */
const HEADING_ALIASES: Record<string, string> = {
  'my take (delta)': CONCEPT_HEADINGS.delta,
  'δ my take': CONCEPT_HEADINGS.delta,
  'my take': CONCEPT_HEADINGS.delta,
  'delta': CONCEPT_HEADINGS.delta,
  'synthesized model': CONCEPT_HEADINGS.synthesis,
  'synthesis': CONCEPT_HEADINGS.synthesis,
  'cross-source nuances': CONCEPT_HEADINGS.nuances,
  'nuances': CONCEPT_HEADINGS.nuances,
  'conceptual drills': CONCEPT_HEADINGS.drills,
  'drills': CONCEPT_HEADINGS.drills,
  'why i saved this': SOURCE_HEADINGS.why,
  'key excerpts': SOURCE_HEADINGS.excerpts,
  'clean extracted text': SOURCE_HEADINGS.clean,
  'current working answer': QUESTION_HEADINGS.answer,
  'working answer': QUESTION_HEADINGS.answer,
  'open gaps': QUESTION_HEADINGS.gaps
};

function canonicalHeading(raw: string): string {
  const key = raw.trim().toLowerCase().replace(/\s+/g, ' ');
  return HEADING_ALIASES[key] ?? raw.trim();
}

// ---------------------------------------------------------------------------
// Low-level helpers
// ---------------------------------------------------------------------------

export function contentHash(content: string): string {
  return createHash('sha256').update(content).digest('hex');
}

interface RawSection {
  heading: string;
  body: string;
}

interface SplitDocument {
  data: Record<string, unknown>;
  /** Text before the first `## ` heading (trimmed). */
  preamble: string;
  sections: RawSection[];
}

const yamlEngine = {
  parse: (input: string): object => {
    const parsed: unknown = YAML.parse(input);
    return parsed !== null && typeof parsed === 'object' ? (parsed as object) : {};
  },
  stringify: (data: object): string => YAML.stringify(data)
};

/**
 * @param terminalHeading once this (canonical) heading is reached, everything up to EOF
 *   belongs to it — used for "Clean Extracted Text", whose article Markdown has its own `##`s.
 */
function splitDocument(content: string, filePath?: string, terminalHeading?: string): SplitDocument {
  let parsed: matter.GrayMatterFile<string>;
  try {
    parsed = matter(content, { engines: { yaml: yamlEngine }, language: 'yaml' });
  } catch (err) {
    throw new VaultParseError(`invalid YAML frontmatter: ${(err as Error).message}`, filePath);
  }

  const lines = parsed.content.replace(/\r\n/g, '\n').split('\n');
  const sections: RawSection[] = [];
  const preambleLines: string[] = [];
  let current: { heading: string; lines: string[] } | null = null;
  let inFence = false;
  let terminal = false;

  for (const line of lines) {
    if (/^\s*(```|~~~)/.test(line)) inFence = !inFence;
    const match = !inFence && !terminal ? /^##\s+(.+?)\s*#*\s*$/.exec(line) : null;
    if (match && match[1] !== undefined) {
      if (current) sections.push({ heading: current.heading, body: current.lines.join('\n').trim() });
      current = { heading: match[1], lines: [] };
      if (terminalHeading && canonicalHeading(match[1]) === terminalHeading) terminal = true;
    } else if (current) {
      current.lines.push(line);
    } else {
      preambleLines.push(line);
    }
  }
  if (current) sections.push({ heading: current.heading, body: current.lines.join('\n').trim() });

  return { data: parsed.data as Record<string, unknown>, preamble: preambleLines.join('\n').trim(), sections };
}

/** Parse "- item" bullets; indented continuation lines belong to the previous item. */
export function parseBullets(body: string): string[] {
  const text = body.trim();
  if (!text) return [];
  const items: string[] = [];
  let current: string[] | null = null;
  for (const line of text.split('\n')) {
    const bullet = /^[-*+]\s+(.*)$/.exec(line);
    if (bullet) {
      if (current) items.push(current.join('\n').trim());
      current = [bullet[1] ?? ''];
    } else if (current) {
      current.push(line.replace(/^ {2}/, ''));
    } else if (line.trim()) {
      current = [line.trim()];
    }
  }
  if (current) items.push(current.join('\n').trim());
  return items.filter((i) => i.length > 0);
}

export function serializeBullets(items: readonly string[]): string {
  return items
    .map((item) => {
      const [first, ...rest] = item.trim().split('\n');
      return [`- ${first ?? ''}`, ...rest.map((l) => (l ? `  ${l}` : ''))].join('\n');
    })
    .join('\n');
}

/** Parse groups of `> quoted` lines separated by blank lines. */
export function parseBlockquotes(body: string): string[] {
  const text = body.trim();
  if (!text) return [];
  const groups: string[] = [];
  let current: string[] = [];
  const flush = (): void => {
    if (current.length) groups.push(current.join('\n').trim());
    current = [];
  };
  for (const line of text.split('\n')) {
    if (!line.trim()) {
      flush();
      continue;
    }
    current.push(line.replace(/^>\s?/, ''));
  }
  flush();
  return groups.filter((g) => g.length > 0);
}

export function serializeBlockquotes(quotes: readonly string[]): string {
  return quotes
    .map((q) =>
      q
        .trim()
        .split('\n')
        .map((l) => (l ? `> ${l}` : '>'))
        .join('\n')
    )
    .join('\n\n');
}

function parseDrills(body: string, filePath?: string): Drill[] {
  const text = body
    .trim()
    .replace(/^```(?:ya?ml)?\s*\n/, '')
    .replace(/\n```\s*$/, '');
  if (!text.trim()) return [];
  let raw: unknown;
  try {
    raw = YAML.parse(text);
  } catch (err) {
    throw new VaultParseError(`invalid YAML in "${CONCEPT_HEADINGS.drills}": ${(err as Error).message}`, filePath);
  }
  if (raw == null) return [];
  if (!Array.isArray(raw)) {
    throw new VaultParseError(`"${CONCEPT_HEADINGS.drills}" must be a YAML list`, filePath);
  }
  return raw.map((entry, i) => {
    const result = DrillSchema.safeParse(normalizeDrillEntry(entry));
    if (!result.success) {
      throw new VaultParseError(`invalid drill #${i + 1}`, filePath, formatIssues(result.error));
    }
    return result.data;
  });
}

/**
 * Hand-written YAML often contains unquoted "text (note: detail)" rubric items, which
 * YAML parses as a single-key map. Fold those back into the intended string.
 */
function normalizeDrillEntry(entry: unknown): unknown {
  if (entry === null || typeof entry !== 'object' || Array.isArray(entry)) return entry;
  const e = entry as Record<string, unknown>;
  const fold = (v: unknown): unknown => {
    if (v !== null && typeof v === 'object' && !Array.isArray(v)) {
      const pairs = Object.entries(v as Record<string, unknown>);
      if (pairs.length === 1) {
        const [k, val] = pairs[0] as [string, unknown];
        return val === null ? k : `${k}: ${typeof val === 'string' ? val : JSON.stringify(val)}`;
      }
    }
    return typeof v === 'number' || typeof v === 'boolean' ? String(v) : v;
  };
  return {
    ...e,
    prompt: fold(e.prompt),
    rubric: Array.isArray(e.rubric) ? e.rubric.map(fold) : e.rubric
  };
}

function serializeDrills(drills: readonly Drill[]): string {
  const plain = drills.map((d) => ({ id: d.id, prompt: d.prompt, rubric: [...d.rubric] }));
  return YAML.stringify(plain, { lineWidth: 0 }).trim();
}

function formatIssues(error: z.ZodError): string[] {
  return error.issues.map((i) => `${i.path.join('.') || '(root)'}: ${i.message}`);
}

function validate<T>(schema: z.ZodType<T>, value: unknown, filePath: string | undefined, label: string): T {
  const result = schema.safeParse(value);
  if (!result.success) {
    const issues = formatIssues(result.error);
    throw new VaultParseError(`invalid ${label}: ${issues.join('; ')}`, filePath, issues);
  }
  return result.data;
}

/** Serialize frontmatter with stable key order and flow-style scalar arrays. */
function serializeFrontmatter(data: Record<string, unknown>): string {
  const clean: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(data)) if (v !== undefined) clean[k] = v;
  const doc = new YAML.Document(clean);
  YAML.visit(doc, {
    Seq(_key, node) {
      if (node.items.every((item) => YAML.isScalar(item))) node.flow = true;
    }
  });
  return `---\n${doc.toString({ lineWidth: 0, flowCollectionPadding: false })}---\n`;
}

function assemble(
  frontmatter: Record<string, unknown>,
  sections: RawSection[],
  extra: ExtraSection[],
  terminal?: RawSection
): string {
  const parts: string[] = [serializeFrontmatter(frontmatter)];
  const preamble = extra.find((s) => s.heading === '');
  if (preamble?.body.trim()) parts.push(`${preamble.body.trim()}\n`);
  for (const s of [...sections, ...extra.filter((e) => e.heading !== ''), ...(terminal ? [terminal] : [])]) {
    parts.push(s.body.trim() ? `## ${s.heading}\n${s.body.trim()}\n` : `## ${s.heading}\n`);
  }
  return parts.join('\n');
}

function collectExtras(split: SplitDocument, known: readonly string[]): ExtraSection[] {
  const extras: ExtraSection[] = [];
  if (split.preamble) extras.push({ heading: '', body: split.preamble });
  for (const s of split.sections) {
    if (!known.includes(canonicalHeading(s.heading))) extras.push({ heading: s.heading.trim(), body: s.body });
  }
  return extras;
}

function sectionBody(split: SplitDocument, heading: string): string {
  return split.sections
    .filter((s) => canonicalHeading(s.heading) === heading)
    .map((s) => s.body)
    .join('\n\n')
    .trim();
}

// ---------------------------------------------------------------------------
// Concept
// ---------------------------------------------------------------------------

export function parseConcept(content: string, filePath?: string): Concept {
  const split = splitDocument(content, filePath);
  const fm = validate(ConceptFrontmatterSchema, split.data, filePath, 'concept frontmatter');
  return validate(
    ConceptSchema,
    {
      ...fm,
      delta: sectionBody(split, CONCEPT_HEADINGS.delta),
      synthesis: parseBullets(sectionBody(split, CONCEPT_HEADINGS.synthesis)),
      nuances: parseBullets(sectionBody(split, CONCEPT_HEADINGS.nuances)),
      drills: parseDrills(sectionBody(split, CONCEPT_HEADINGS.drills), filePath),
      extra_sections: collectExtras(split, Object.values(CONCEPT_HEADINGS))
    },
    filePath,
    'concept'
  );
}

export function serializeConcept(input: ConceptInput): string {
  const c = ConceptSchema.parse(input);
  const fm = {
    id: c.id,
    title: c.title,
    domain: c.domain,
    secondary_domains: c.secondary_domains,
    kind: c.kind,
    maturity: c.maturity,
    layer: c.layer,
    sources: c.sources,
    links: c.links,
    questions: c.questions,
    created_at: c.created_at,
    updated_at: c.updated_at
  };
  const sections: RawSection[] = [
    { heading: CONCEPT_HEADINGS.delta, body: c.delta },
    { heading: CONCEPT_HEADINGS.synthesis, body: serializeBullets(c.synthesis) }
  ];
  if (c.nuances.length) sections.push({ heading: CONCEPT_HEADINGS.nuances, body: serializeBullets(c.nuances) });
  if (c.drills.length) sections.push({ heading: CONCEPT_HEADINGS.drills, body: serializeDrills(c.drills) });
  return assemble(fm, sections, c.extra_sections);
}

// ---------------------------------------------------------------------------
// Source
// ---------------------------------------------------------------------------

export function parseSource(content: string, filePath?: string): Source {
  const split = splitDocument(content, filePath, SOURCE_HEADINGS.clean);
  const fm = validate(SourceFrontmatterSchema, split.data, filePath, 'source frontmatter');
  return validate(
    SourceSchema,
    {
      ...fm,
      why_saved: sectionBody(split, SOURCE_HEADINGS.why),
      excerpts: parseBlockquotes(sectionBody(split, SOURCE_HEADINGS.excerpts)),
      clean_text: sectionBody(split, SOURCE_HEADINGS.clean),
      extra_sections: collectExtras(split, Object.values(SOURCE_HEADINGS))
    },
    filePath,
    'source'
  );
}

export function serializeSource(input: SourceInput): string {
  const s = SourceSchema.parse(input);
  const fm = {
    id: s.id,
    title: s.title,
    source_type: s.source_type,
    origin_url: s.origin_url,
    raw_file: s.raw_file,
    captured_via: s.captured_via,
    concepts: s.concepts,
    captured_at: s.captured_at
  };
  return assemble(
    fm,
    [
      { heading: SOURCE_HEADINGS.why, body: s.why_saved },
      { heading: SOURCE_HEADINGS.excerpts, body: serializeBlockquotes(s.excerpts) }
    ],
    s.extra_sections,
    // Always last: it runs to EOF so article headings inside it survive round-trips.
    { heading: SOURCE_HEADINGS.clean, body: s.clean_text }
  );
}

// ---------------------------------------------------------------------------
// Question
// ---------------------------------------------------------------------------

export function parseQuestion(content: string, filePath?: string): Question {
  const split = splitDocument(content, filePath);
  const fm = validate(QuestionFrontmatterSchema, split.data, filePath, 'question frontmatter');
  return validate(
    QuestionSchema,
    {
      ...fm,
      working_answer: sectionBody(split, QUESTION_HEADINGS.answer),
      open_gaps: parseBullets(sectionBody(split, QUESTION_HEADINGS.gaps)),
      extra_sections: collectExtras(split, Object.values(QUESTION_HEADINGS))
    },
    filePath,
    'question'
  );
}

export function serializeQuestion(input: QuestionInput): string {
  const q = QuestionSchema.parse(input);
  const fm = {
    id: q.id,
    title: q.title,
    domain: q.domain,
    status: q.status,
    confidence: q.confidence,
    evidence_concepts: q.evidence_concepts,
    updated_at: q.updated_at
  };
  const sections: RawSection[] = [{ heading: QUESTION_HEADINGS.answer, body: q.working_answer }];
  if (q.open_gaps.length) sections.push({ heading: QUESTION_HEADINGS.gaps, body: serializeBullets(q.open_gaps) });
  return assemble(fm, sections, q.extra_sections);
}

// ---------------------------------------------------------------------------
// Digest
// ---------------------------------------------------------------------------

export function parseDigest(content: string, filePath?: string): Digest {
  const parsed = matter(content, { engines: { yaml: yamlEngine }, language: 'yaml' });
  const fm = validate(DigestFrontmatterSchema, parsed.data, filePath, 'digest frontmatter');
  return validate(DigestSchema, { ...fm, body: parsed.content.trim() }, filePath, 'digest');
}

export function serializeDigest(input: DigestInput): string {
  const d = DigestSchema.parse(input);
  const fm = {
    id: d.id,
    title: d.title,
    week_start: d.week_start,
    week_end: d.week_end,
    concepts: d.concepts,
    sources: d.sources,
    generated_at: d.generated_at
  };
  return `${serializeFrontmatter(fm)}\n${d.body.trim()}\n`;
}

// ---------------------------------------------------------------------------
// Generic dispatch
// ---------------------------------------------------------------------------

export function parseDocument(type: EntityType, content: string, filePath?: string): VaultDocument {
  switch (type) {
    case 'concept':
      return { type, doc: parseConcept(content, filePath) };
    case 'source':
      return { type, doc: parseSource(content, filePath) };
    case 'question':
      return { type, doc: parseQuestion(content, filePath) };
    case 'digest':
      return { type, doc: parseDigest(content, filePath) };
  }
}

export function serializeDocument(doc: VaultDocument): string {
  switch (doc.type) {
    case 'concept':
      return serializeConcept(doc.doc);
    case 'source':
      return serializeSource(doc.doc);
    case 'question':
      return serializeQuestion(doc.doc);
    case 'digest':
      return serializeDigest(doc.doc);
  }
}
