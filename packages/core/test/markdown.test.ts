import { describe, expect, it } from 'vitest';
import {
  parseConcept,
  parseDigest,
  parseQuestion,
  parseSource,
  serializeConcept,
  serializeDigest,
  serializeQuestion,
  serializeSource,
  VaultParseError,
  type Concept
} from '../src/index.js';

const SPEC_CONCEPT = `---
id: lsm-vs-btree
title: LSM-Tree vs B-Tree Storage Engines
domain: DATABASES
secondary_domains: [SYSTEMS]
kind: mental-model          # mental-model | architecture | reference
maturity: synthesized       # captured | synthesized | retained | applied
layer: foundations          # foundations | internals | applied
sources: [2026-11-28-ddia-ch3, 2026-12-04-rocksdb-tuning]
links: [wal-durability, postgres-mvcc, hnsw-vector-index]
questions: [q-pgvector-vs-dedicated]
created_at: 2026-11-28T10:00:00Z
updated_at: 2026-12-07T14:22:00Z
---

## My Take (Delta)
I always thought B-trees were just "faster reads". The real trade-off is random in-place writes vs sequential append-only writes + background compaction spikes.

## Synthesized Model
- B-Trees update fixed-size 4–16KB pages in-place; predictable read latency (\`O(log N)\`) but higher write amplification. \`[S1]\`
- LSM-Trees buffer writes in an in-memory MemTable (backed by WAL), flush immutable SSTables sequentially, and compact asynchronously. \`[S1]\`
- Bloom filters sit per SSTable to avoid disk reads for non-existent keys during point lookups. \`[S1][S2]\`

## Cross-Source Nuances
- **DDIA Ch.3 vs. RocksDB Tuning Guide:** DDIA highlights sequential write throughput, whereas RocksDB notes unthrottled L0→L1 compaction causes severe p99 tail-latency stalls on NVMe.

## Conceptual Drills
- id: drill-lsm-bloom
  prompt: When does an LSM-tree hurt read latency compared to a B-tree, and how do Bloom filters mitigate that specific failure mode?
  rubric:
    - Multi-level SSTable probing on point lookups (worst case: missing keys)
    - Per-SSTable in-memory Bloom filter guarantees zero false negatives
    - "Edge case: range scans cannot use Bloom filters"
`;

describe('concept markdown', () => {
  it('parses the ARCHITECTURE_PLAN §3.1 example', () => {
    const c = parseConcept(SPEC_CONCEPT, 'concepts/lsm-vs-btree.md');
    expect(c.id).toBe('lsm-vs-btree');
    expect(c.kind).toBe('mental-model');
    expect(c.layer).toBe('foundations');
    expect(c.secondary_domains).toEqual(['SYSTEMS']);
    expect(c.created_at).toBe('2026-11-28T10:00:00Z');
    expect(c.delta).toMatch(/^I always thought B-trees/);
    expect(c.synthesis).toHaveLength(3);
    expect(c.synthesis[2]).toContain('`[S1][S2]`');
    expect(c.nuances).toHaveLength(1);
    expect(c.drills).toEqual([
      {
        id: 'drill-lsm-bloom',
        prompt: expect.stringContaining('Bloom filters mitigate'),
        rubric: [
          'Multi-level SSTable probing on point lookups (worst case: missing keys)',
          'Per-SSTable in-memory Bloom filter guarantees zero false negatives',
          'Edge case: range scans cannot use Bloom filters'
        ]
      }
    ]);
  });

  it('round-trips parse → serialize → parse losslessly and serialize is a fixed point', () => {
    const once = parseConcept(SPEC_CONCEPT);
    const text = serializeConcept(once);
    const twice = parseConcept(text);
    expect(twice).toEqual(once);
    expect(serializeConcept(twice)).toBe(text);
    expect(text).toContain('secondary_domains: [SYSTEMS]');
    expect(text).toContain('## My Take (Delta)');
  });

  it('preserves unknown sections, preamble text and multi-line bullets', () => {
    const c: Concept = {
      ...parseConcept(SPEC_CONCEPT),
      synthesis: ['first line\ncontinued here', 'second: with colon [S1]'],
      extra_sections: [
        { heading: '', body: 'Intro paragraph before any heading.' },
        { heading: 'Personal Notes', body: '```ts\n## not a heading inside a fence\n```\nMore notes.' }
      ]
    };
    const parsed = parseConcept(serializeConcept(c));
    expect(parsed).toEqual(c);
  });

  it('accepts heading aliases such as "Δ My Take"', () => {
    const alt = SPEC_CONCEPT.replace('## My Take (Delta)', '## Δ My Take');
    expect(parseConcept(alt).delta).toMatch(/^I always thought/);
  });

  it('rejects invalid frontmatter with a VaultParseError listing issues', () => {
    const bad = SPEC_CONCEPT.replace('kind: mental-model', 'kind: vibes').replace('id: lsm-vs-btree', 'id: Not A Slug');
    try {
      parseConcept(bad, 'concepts/bad.md');
      expect.fail('should throw');
    } catch (err) {
      expect(err).toBeInstanceOf(VaultParseError);
      const e = err as VaultParseError;
      expect(e.filePath).toBe('concepts/bad.md');
      expect(e.issues.some((i) => i.startsWith('kind'))).toBe(true);
      expect(e.issues.some((i) => i.startsWith('id'))).toBe(true);
    }
  });

  it('rejects malformed drill YAML', () => {
    const bad = SPEC_CONCEPT.replace('  prompt: When', '  promptx: When');
    expect(() => parseConcept(bad)).toThrow(VaultParseError);
  });
});

describe('source / question / digest markdown', () => {
  it('round-trips a source with multiple excerpts', () => {
    const src = parseSource(`---
id: 2026-12-04-rocksdb-tuning
title: RocksDB Production Tuning & Compaction Traps
source_type: html
origin_url: https://example.com/rocksdb-tuning
raw_file: raw/2026-12-04-rocksdb-tuning.html
captured_via: mcp-claude
concepts: [lsm-vs-btree]
captured_at: 2026-12-04T18:10:00Z
---

## Why I Saved This
Great concrete explanation of L0 write stalls and NVMe compaction throttling.

## Key Excerpts
> When write rates exceed compaction bandwidth, L0 files pile up
> and trigger write stalls...

> Second quote.

## Clean Extracted Text
Paragraph one.

Paragraph two with **markdown**.
`);
    expect(src.excerpts).toEqual(['When write rates exceed compaction bandwidth, L0 files pile up\nand trigger write stalls...', 'Second quote.']);
    expect(src.clean_text).toBe('Paragraph one.\n\nParagraph two with **markdown**.');
    expect(parseSource(serializeSource(src))).toEqual(src);
  });

  it('keeps article headings inside Clean Extracted Text (runs to EOF)', () => {
    const src = {
      id: '2026-12-13-article',
      title: 'Article',
      source_type: 'html' as const,
      captured_at: '2026-12-13T00:00:00Z',
      why_saved: 'why',
      extra_sections: [{ heading: 'My Notes', body: 'note' }],
      clean_text: 'Intro.\n\n## How it works\n\nDetails.\n\n## Why I Saved This\nnot a real section'
    };
    const parsed = parseSource(serializeSource(src));
    expect(parsed.clean_text).toBe(src.clean_text);
    expect(parsed.why_saved).toBe('why');
    expect(parsed.extra_sections).toEqual(src.extra_sections);
  });

  it('round-trips a question', () => {
    const q = parseQuestion(`---
id: q-pgvector-vs-dedicated
title: "When should a Postgres app stick with pgvector vs. add a dedicated vector DB?"
domain: DATABASES
status: active
confidence: 78
evidence_concepts: [hnsw-vector-index, postgres-mvcc]
updated_at: 2026-12-08T09:00:00Z
---

## Current Working Answer
Stay on Postgres + pgvector.

## Open Gaps
- Benchmark vacuum/bloat behavior under high embedding update churn.
`);
    expect(q.confidence).toBe(78);
    expect(q.open_gaps).toHaveLength(1);
    expect(parseQuestion(serializeQuestion(q))).toEqual(q);
  });

  it('round-trips a digest', () => {
    const d = {
      id: '2026-W50',
      title: 'Week 50 synthesis',
      week_start: '2026-12-07',
      week_end: '2026-12-13',
      concepts: ['lsm-vs-btree'],
      sources: [],
      generated_at: '2026-12-13T10:00:00Z',
      body: '## Connections\n- A links to B'
    };
    expect(parseDigest(serializeDigest(d))).toEqual(d);
  });
});
