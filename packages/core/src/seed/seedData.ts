import type { CaptureChannel, ConceptKind, ConceptLayer, Maturity, SourceType } from '../vault/schema.js';

/**
 * Realistic sample knowledge base (backend / databases / AI / systems) so the
 * app is populated on first launch. Mirrors the data in docs/ui-mockup.html.
 */

export interface SeedSource {
  type: SourceType;
  title: string;
  date: string; // YYYY-MM-DD
  excerpt: string;
  via: CaptureChannel;
  why: string;
}

export interface SeedDrill {
  id: string;
  prompt: string;
  rubric: string[];
}

export interface SeedConcept {
  id: string;
  title: string;
  domain: string;
  secondaryDomains: string[];
  kind: ConceptKind;
  maturity: Maturity;
  layer: ConceptLayer;
  delta: string;
  synthesis: string[];
  nuances: string[];
  sources: SeedSource[];
  links: string[];
  questions: string[];
  drill: SeedDrill | null;
  /** FSRS seed: days until due (negative/zero = due now) and current interval/stability in days. */
  fsrs: { dueInDays: number; stabilityDays: number; reps: number } | null;
}

export interface SeedQuestion {
  id: string;
  title: string;
  domain: string;
  confidence: number;
  workingAnswer: string;
  openGaps: string[];
  evidence: string[];
}

export const SEED_CONCEPTS: SeedConcept[] = [
  {
    id: 'lsm-vs-btree',
    title: 'LSM-Tree vs B-Tree Storage Engines',
    domain: 'DATABASES',
    secondaryDomains: ['SYSTEMS'],
    kind: 'mental-model',
    maturity: 'synthesized',
    layer: 'foundations',
    delta:
      'I always thought B-trees were just "faster reads". The real trade-off is random in-place writes vs sequential append-only writes + background compaction spikes.',
    synthesis: [
      'B-Trees update fixed-size 4–16KB pages in-place; predictable read latency (`O(log N)`) but suffers write amplification and random disk I/O. [S1]',
      'LSM-Trees buffer writes in an in-memory MemTable (backed by WAL), flush immutable SSTables sequentially, and merge them asynchronously via compaction. [S1]',
      'Point lookups on LSM-Trees may check multiple SSTable levels — Bloom filters eliminate ~99% of unnecessary disk reads for non-existent keys. [S1][S2]'
    ],
    nuances: [
      '**DDIA Ch.3 vs. RocksDB Tuning Guide:** DDIA frames LSM compaction as purely throughput-friendly, whereas the RocksDB guide warns that unthrottled L0→L1 compaction causes severe p99 tail-latency stalls on NVMe SSDs. [S1][S2]'
    ],
    sources: [
      {
        type: 'html',
        title: 'DDIA Ch.3 — Storage & Retrieval Notes',
        date: '2026-11-28',
        excerpt:
          'Log-structured storage engines turn random writes into sequential writes on disk, enabling much higher write throughput at the cost of compaction overhead and read amplification.',
        via: 'app',
        why: 'The clearest framing of why log-structured engines exist at all.'
      },
      {
        type: 'url',
        title: 'RocksDB Production Tuning & Compaction Traps',
        date: '2026-12-04',
        excerpt:
          'When write rates exceed compaction bandwidth, L0 files pile up and trigger write stalls. Rate-limiting compaction I/O stabilizes p99 latency.',
        via: 'mcp-claude',
        why: 'Great concrete explanation of L0 write stalls and NVMe compaction throttling.'
      },
      {
        type: 'chat',
        title: 'Claude session: Why Cassandra uses LSM-trees',
        date: '2026-12-07',
        excerpt:
          'Explored why time-series and write-heavy distributed stores default to LSM while OLTP Postgres stays on B-tree + WAL.',
        via: 'mcp-claude',
        why: 'Connected the storage-engine choice to real database products.'
      }
    ],
    links: ['wal-durability', 'postgres-mvcc', 'hnsw-vector-index'],
    questions: ['q-pgvector-vs-dedicated'],
    drill: {
      id: 'drill-lsm-bloom',
      prompt:
        'When does an LSM-tree hurt read latency compared to a B-tree, and how do Bloom filters mitigate that specific failure mode?',
      rubric: [
        'Multi-level SSTable probing on point lookups (worst case: missing keys)',
        'Per-SSTable in-memory Bloom filter guarantees zero false negatives',
        'Edge case: range scans cannot use Bloom filters'
      ]
    },
    fsrs: { dueInDays: 0, stabilityDays: 3.2, reps: 3 }
  },
  {
    id: 'postgres-mvcc',
    title: 'Postgres MVCC, Tuple Visibility & Vacuum',
    domain: 'DATABASES',
    secondaryDomains: ['BACKEND'],
    kind: 'mental-model',
    maturity: 'synthesized',
    layer: 'internals',
    delta:
      'Postgres does NOT update rows in place — every UPDATE is actually an INSERT + mark-old-dead. That explains why high-churn tables bloat even when row count stays flat.',
    synthesis: [
      'Readers never block writers and writers never block readers because each row version stores xmin/xmax transaction IDs. [S1]',
      'Dead tuples remain on heap pages until AUTOVACUUM marks space reusable (and updates the visibility map for index-only scans). [S1]',
      'Long-running idle transactions pin the oldest snapshot horizon, preventing vacuum from reclaiming dead tuples across the whole DB. [S1]'
    ],
    nuances: [
      '**Postgres Internals vs. Uber Postgres→MySQL post:** HOT (Heap-Only Tuple) updates avoid index write amplification ONLY when the updated column is not indexed and free space exists on the same 8KB page. [S1][S2]'
    ],
    sources: [
      {
        type: 'html',
        title: 'Postgres MVCC Deep Dive',
        date: '2026-11-30',
        excerpt:
          'Every UPDATE creates a new tuple version on the heap. Without HOT updates, every secondary index on the table must also receive a new entry pointing to the new CTID.',
        via: 'app',
        why: 'Finally explained where table bloat comes from.'
      },
      {
        type: 'url',
        title: 'Why Uber Switched from Postgres to MySQL (Revisited)',
        date: '2026-12-03',
        excerpt:
          'Secondary indexes in Postgres point directly to physical tuple locations (ctid), unlike InnoDB where secondary indexes point to the primary key.',
        via: 'app',
        why: 'A real-world cost of the MVCC design choice.'
      }
    ],
    links: ['wal-durability', 'lsm-vs-btree', 'pgbouncer-pooling'],
    questions: ['q-pgvector-vs-dedicated'],
    drill: {
      id: 'drill-mvcc-idle-tx',
      prompt: 'Why can a single forgotten "idle in transaction" session cause table bloat across a busy PostgreSQL database?',
      rubric: [
        'Active transaction snapshots pin the autovacuum reclamation horizon',
        'Un-reclaimed dead tuples cause heap and index bloat',
        'Production lever: idle_in_transaction_session_timeout'
      ]
    },
    fsrs: { dueInDays: 0, stabilityDays: 4.5, reps: 3 }
  },
  {
    id: 'wal-durability',
    title: 'Write-Ahead Logging (WAL) & Crash Recovery',
    domain: 'DATABASES',
    secondaryDomains: ['SYSTEMS'],
    kind: 'mental-model',
    maturity: 'retained',
    layer: 'foundations',
    delta:
      'WAL is not just a Postgres feature — it is the universal primitive behind crash recovery, replication streams, and CDC pipelines.',
    synthesis: [
      'Before modifying any in-memory buffer page, the mutation record is appended sequentially to the WAL and fsynced on commit. [S1]',
      'Checkpoints flush dirty pages to disk periodically so crash recovery only replays WAL segments since the last checkpoint. [S1]',
      'Streaming replication and Debezium CDC simply tail the same WAL stream. [S2]'
    ],
    nuances: [],
    sources: [
      {
        type: 'html',
        title: 'ARIES Recovery Simplified',
        date: '2026-11-18',
        excerpt: 'Write-ahead logging decouples durability (fast sequential append) from random data-page flushes.',
        via: 'app',
        why: 'Short, readable take on the ARIES paper.'
      },
      {
        type: 'chat',
        title: 'Antigravity walkthrough: Postgres WAL & Checkpoints',
        date: '2026-11-24',
        excerpt: 'Walked through full_page_writes to prevent torn 8KB pages during power loss.',
        via: 'mcp-antigravity',
        why: 'Torn pages were the missing piece in my mental model.'
      }
    ],
    links: ['postgres-mvcc', 'lsm-vs-btree', 'idempotent-queues'],
    questions: ['q-idempotent-jobs'],
    drill: {
      id: 'drill-wal-full-page-writes',
      prompt: 'Why does Postgres enable full_page_writes after a checkpoint even though WAL already logs row deltas?',
      rubric: ['Page size mismatch (8KB pages vs 4KB FS blocks) creates a torn-page hazard', 'Full page image is written on the first change after each checkpoint']
    },
    fsrs: { dueInDays: 14, stabilityDays: 19, reps: 5 }
  },
  {
    id: 'kv-cache-paged',
    title: 'KV Cache & PagedAttention Memory Layout',
    domain: 'AI / LLMs',
    secondaryDomains: ['SYSTEMS'],
    kind: 'mental-model',
    maturity: 'retained',
    layer: 'internals',
    delta:
      'vLLM literally borrowed virtual memory paging from OS kernels to fix GPU VRAM fragmentation during LLM decoding. Classic systems thinking applied to AI.',
    synthesis: [
      'During autoregressive decode, caching past Key/Value tensors avoids O(N²) recomputation per token, shifting inference from compute-bound to memory-bandwidth-bound. [S2]',
      'Contiguous pre-allocation wastes 60–80% of VRAM on internal fragmentation because output length is unknown upfront. [S1]',
      'PagedAttention splits KV cache into fixed-size non-contiguous blocks mapped by a block table, enabling near-zero waste and copy-on-write prefix sharing. [S1]'
    ],
    nuances: [
      '**vLLM paper vs. FlashAttention line of work:** PagedAttention solves VRAM capacity fragmentation, while FlashAttention optimizes SRAM-to-HBM tiling bandwidth — production engines combine both.'
    ],
    sources: [
      {
        type: 'html',
        title: 'vLLM PagedAttention (annotated)',
        date: '2026-11-21',
        excerpt:
          'By partitioning each sequence KV cache into fixed token blocks, physical GPU memory blocks no longer need to be contiguous.',
        via: 'app',
        why: 'The OS-paging analogy made it click.'
      },
      {
        type: 'url',
        title: 'Transformer Inference Arithmetic',
        date: '2026-11-25',
        excerpt: 'Decode step arithmetic intensity is tiny; GPU FLOPS sit idle waiting for weights and KV cache to stream from HBM.',
        via: 'app',
        why: 'Back-of-envelope numbers for inference cost.'
      }
    ],
    links: ['speculative-decoding', 'hnsw-vector-index'],
    questions: ['q-production-evals'],
    drill: {
      id: 'drill-kv-bandwidth',
      prompt: 'Why is LLM decoding memory-bandwidth bound instead of compute-bound, and how does batching change that?',
      rubric: ['Each decode step streams all weights from HBM for a single vector-matrix op', 'Batching reuses loaded weights across many tokens, raising arithmetic intensity']
    },
    fsrs: { dueInDays: 19, stabilityDays: 24, reps: 5 }
  },
  {
    id: 'hnsw-vector-index',
    title: 'HNSW Vector Indexes & Recall/Latency Trade-offs',
    domain: 'DATABASES',
    secondaryDomains: ['AI / LLMs'],
    kind: 'architecture',
    maturity: 'retained',
    layer: 'applied',
    delta:
      'HNSW is basically a multi-layer Skip List over a proximity graph. Pre-filtering SQL WHERE clauses breaks graph connectivity unless the engine supports iterative scans.',
    synthesis: [
      'Upper layers contain sparse long-range links for fast coarse navigation; layer 0 is dense for fine local neighbor search. [S2]',
      'Key tuning knobs: M (edges per node, controls memory & recall), efConstruction (build quality), efSearch (query-time recall vs latency). [S2]',
      'Filtered vector search (e.g. WHERE tenant_id = X) degrades recall if filters are applied post-HNSW; pgvector 0.8 iterative index scans mitigate this. [S1]'
    ],
    nuances: [],
    sources: [
      {
        type: 'url',
        title: 'pgvector 0.8 Iterative Scans Explained',
        date: '2026-12-01',
        excerpt:
          'When strict WHERE filters eliminate most top-k graph neighbors, iterative scanning keeps traversing the HNSW graph until enough matching tuples are found.',
        via: 'mcp-claude-code',
        why: 'Directly relevant to the multi-tenant search feature at work.'
      },
      {
        type: 'html',
        title: 'Pinecone HNSW Visual Guide',
        date: '2026-11-29',
        excerpt: 'Like a probability skip list, entry starts at the top sparse layer and greedily descends to local minima.',
        via: 'app',
        why: 'Best diagrams of the layered graph.'
      }
    ],
    links: ['lsm-vs-btree', 'kv-cache-paged', 'llm-evals'],
    questions: ['q-pgvector-vs-dedicated'],
    drill: {
      id: 'drill-hnsw-filtering',
      prompt: 'Why does combining a selective SQL WHERE filter with an HNSW index often return fewer than K results or poor recall?',
      rubric: ['Post-filtering attrition of the global top-K', 'Need for iterative scans or pre-filtering-aware traversal']
    },
    fsrs: { dueInDays: 9, stabilityDays: 14, reps: 4 }
  },
  {
    id: 'llm-evals',
    title: 'LLM Eval Harnesses & Error Analysis',
    domain: 'AI / LLMs',
    secondaryDomains: ['BACKEND'],
    kind: 'architecture',
    maturity: 'applied',
    layer: 'applied',
    delta:
      'Stop writing generic 1–5 Likert LLM-as-a-judge scores. Start by reading 50 real failure traces, label binary pass/fail failure modes, and build deterministic checks first.',
    synthesis: [
      'Level 1: Deterministic unit checks (JSON validity, tool call schema, latency, forbidden tokens) run on every commit. [S1]',
      'Level 2: Domain-specific binary LLM judges calibrated against human-labeled golden traces (measure TPR/TNR, not vibes). [S1][S2]',
      'Error analysis precedes eval design — a taxonomy of real user failure modes beats generic benchmark suites. [S1]'
    ],
    nuances: [],
    sources: [
      {
        type: 'url',
        title: 'Your AI Product Needs Evals',
        date: '2026-12-02',
        excerpt: 'Critique-shadowing and looking at your data is the highest-leverage activity in AI engineering.',
        via: 'app',
        why: 'Changed how I think about evals entirely.'
      },
      {
        type: 'chat',
        title: 'Claude Code review: Eval rubric for RAG citations',
        date: '2026-12-08',
        excerpt: 'Split faithfulness check into atomic claim extraction + binary entailment against retrieved chunks.',
        via: 'mcp-claude-code',
        why: 'Concrete recipe for citation faithfulness evals.'
      }
    ],
    links: ['hnsw-vector-index', 'speculative-decoding'],
    questions: ['q-production-evals'],
    drill: {
      id: 'drill-evals-binary-judges',
      prompt: 'Why are binary pass/fail LLM judges usually better than 1–5 scoring rubrics in production evals?',
      rubric: ['Binary decisions force crisp failure-mode definitions', 'Higher agreement with human labels; unambiguous regression thresholds']
    },
    fsrs: { dueInDays: 4, stabilityDays: 10, reps: 4 }
  },
  {
    id: 'speculative-decoding',
    title: 'Speculative Decoding & Verification Guarantees',
    domain: 'AI / LLMs',
    secondaryDomains: [],
    kind: 'mental-model',
    maturity: 'captured',
    layer: 'applied',
    delta:
      'A tiny draft model guesses 5 tokens cheaply, and the big model verifies all 5 in ONE parallel forward pass — mathematically preserving the exact output distribution!',
    synthesis: [
      'Exploits the fact that verifying K tokens in parallel costs nearly the same latency as generating 1 token (memory-bandwidth bound). [S1]',
      'Rejection sampling accepts tokens where draft probability matches the target model, guaranteeing zero quality degradation. [S1]',
      'Works best on predictable/structured domains like code completion and summarization (high acceptance rate). [S1]'
    ],
    nuances: [],
    sources: [
      {
        type: 'html',
        title: 'Speculative Decoding Explained',
        date: '2026-12-11',
        excerpt:
          'Because decoding is bottlenecked by moving model weights from HBM, passing 5 draft tokens at once utilizes otherwise idle GPU compute.',
        via: 'mcp-antigravity',
        why: 'Ties directly into the KV-cache bandwidth story.'
      }
    ],
    links: ['kv-cache-paged', 'llm-evals'],
    questions: ['q-production-evals'],
    drill: {
      id: 'drill-speculative-speedup',
      prompt: 'How can speculative decoding speed up a large LLM by 2–3× without degrading its output distribution?',
      rubric: [
        'Draft sequentially, verify K tokens in one parallel forward pass',
        'Speedup comes from memory-bandwidth headroom during decode',
        'Modified rejection sampling preserves the exact distribution',
        'Fails on high-entropy tasks with low acceptance rates'
      ]
    },
    fsrs: { dueInDays: 0, stabilityDays: 1.5, reps: 1 }
  },
  {
    id: 'idempotent-queues',
    title: 'Idempotent Background Jobs & Outbox Pattern',
    domain: 'BACKEND',
    secondaryDomains: ['DATABASES'],
    kind: 'architecture',
    maturity: 'applied',
    layer: 'applied',
    delta:
      'Dual-writing to Postgres + Redis/SQS will eventually diverge on crash. Transactional Outbox keeps state and event atomic inside one DB commit.',
    synthesis: [
      'Write the business state change and an outbox_events row in the exact same ACID database transaction. [S2]',
      'A relay worker polls (or tails WAL) to publish outbox rows to the queue, delivering at-least-once. [S2]',
      'Consumers enforce idempotency via unique idempotency keys or natural state-machine guards. [S1]'
    ],
    nuances: [],
    sources: [
      {
        type: 'url',
        title: 'Designing Robust and Predictable APIs with Idempotency',
        date: '2026-11-26',
        excerpt:
          'Networks fail after the server commits but before the response reaches the client; idempotency keys turn retries from hazards into safe operations.',
        via: 'app',
        why: 'The canonical idempotency-key write-up.'
      },
      {
        type: 'chat',
        title: 'Antigravity: Postgres SKIP LOCKED vs dedicated queue',
        date: '2026-12-05',
        excerpt:
          'For <1k jobs/sec, a Postgres job table with SELECT FOR UPDATE SKIP LOCKED avoids extra infra while giving transactional outbox for free.',
        via: 'mcp-antigravity',
        why: 'Decision record for our job system.'
      }
    ],
    links: ['wal-durability', 'backpressure-shedding', 'pgbouncer-pooling'],
    questions: ['q-idempotent-jobs'],
    drill: null,
    fsrs: null
  },
  {
    id: 'backpressure-shedding',
    title: 'Backpressure, Bounded Queues & Load Shedding',
    domain: 'SYSTEMS',
    secondaryDomains: ['BACKEND'],
    kind: 'mental-model',
    maturity: 'synthesized',
    layer: 'internals',
    delta:
      'Unbounded queues do not absorb traffic spikes — they turn brief spikes into cascading OOM crashes and retry storms where every request times out after doing wasted work.',
    synthesis: [
      'Prefer bounded queues with fast 429/503 rejection (shed load early) over unbounded buffers that hide latency buildup. [S1]',
      'LIFO queue shedding during overload maximizes goodput because the newest request still has caller budget left. [S1]',
      'Pair retries with exponential backoff + jitter + retry budgets to prevent synchronized retry storms. [S1]'
    ],
    nuances: [],
    sources: [
      {
        type: 'html',
        title: 'Using Load Shedding to Avoid Overload',
        date: '2026-12-01',
        excerpt:
          'When a service queue grows beyond the client timeout, every request served from the head of the queue is already abandoned by the caller.',
        via: 'app',
        why: 'Explains goodput collapse better than anything else I have read.'
      }
    ],
    links: ['idempotent-queues', 'pgbouncer-pooling'],
    questions: ['q-idempotent-jobs'],
    drill: {
      id: 'drill-backpressure-lifo',
      prompt: 'Why can switching an overloaded request queue from FIFO to LIFO increase goodput?',
      rubric: [
        'Requests at the head of a long FIFO queue have already exceeded the caller timeout',
        'LIFO serves requests whose callers are still waiting',
        'Must be paired with bounded queues / shedding of the stale tail'
      ]
    },
    fsrs: { dueInDays: 2, stabilityDays: 6, reps: 3 }
  },
  {
    id: 'pgbouncer-pooling',
    title: 'PgBouncer Transaction vs Session Pooling',
    domain: 'BACKEND',
    secondaryDomains: ['DATABASES'],
    kind: 'reference',
    maturity: 'applied',
    layer: 'applied',
    delta:
      'Transaction pooling multiplexes 1000 app connections onto 30 Postgres backends, but silently breaks session-level prepared statements and LISTEN/NOTIFY unless configured carefully.',
    synthesis: [
      'Session pooling: 1:1 until client disconnects — safe for all Postgres features, low multiplexing. [S1]',
      'Transaction pooling: connection returns to pool after each transaction — massive scale boost; PgBouncer 1.21+ adds protocol-level prepared statement support. [S1]',
      'Watch out for SET LOCAL vs SET (session) parameters leaking across transactions. [S1]'
    ],
    nuances: [],
    sources: [
      {
        type: 'url',
        title: 'PgBouncer 1.21 Prepared Statements in Transaction Mode',
        date: '2026-12-06',
        excerpt: 'Set max_prepared_statements > 0 to track client prepared statements safely across pooled server connections.',
        via: 'mcp-claude-code',
        why: 'Needed this for the connection-pool migration.'
      }
    ],
    links: ['postgres-mvcc', 'idempotent-queues', 'backpressure-shedding'],
    questions: ['q-idempotent-jobs'],
    drill: null,
    fsrs: null
  }
];

export const SEED_QUESTIONS: SeedQuestion[] = [
  {
    id: 'q-pgvector-vs-dedicated',
    title: 'When should a Postgres app stick with pgvector vs. add a dedicated vector DB?',
    domain: 'DATABASES',
    confidence: 78,
    workingAnswer:
      'Stay on Postgres + pgvector (HNSW + iterative scans) up to ~5–10M embeddings when transactional joins, tenant RLS, and metadata filtering matter more than raw cross-shard vector throughput. Watch heap bloat / vacuum overhead if embeddings update frequently.',
    openGaps: ['Benchmark vacuum/bloat behavior under high embedding update churn.', 'Measure filtered-recall with iterative scans at 10M+ rows.'],
    evidence: ['hnsw-vector-index', 'postgres-mvcc', 'lsm-vs-btree']
  },
  {
    id: 'q-idempotent-jobs',
    title: 'How do I design reliable, idempotent background jobs without losing tasks on crash?',
    domain: 'BACKEND',
    confidence: 86,
    workingAnswer:
      'Use the Transactional Outbox pattern inside Postgres (or a SKIP LOCKED job table for moderate scale), enforce consumer idempotency keys, bound queue depth with explicit backpressure, and pool worker DB connections via PgBouncer.',
    openGaps: ['Poison-message handling and dead-letter retention policy.'],
    evidence: ['idempotent-queues', 'wal-durability', 'backpressure-shedding', 'pgbouncer-pooling']
  },
  {
    id: 'q-production-evals',
    title: 'How do production AI teams run evals that catch silent regressions without slowing shipping?',
    domain: 'AI / LLMs',
    confidence: 58,
    workingAnswer:
      'Split into fast deterministic checks on every PR + calibrated binary LLM judges mined from real failure traces. Still collecting notes on online production sampling & latency/cost regression gates.',
    openGaps: ['Online production sampling strategy.', 'Latency / cost regression gates in CI.'],
    evidence: ['llm-evals', 'kv-cache-paged', 'speculative-decoding']
  }
];
