import type { DB } from './db/sqlite.js';
import { listConcepts, type ConceptSummary } from './queries.js';
import { CONCEPT_LAYERS, type ConceptLayer } from './vault/schema.js';

/**
 * 03 / Focused Domain DAG: a deterministic 3-column layered layout
 * (foundations → internals → applied). No force simulation: the same vault
 * always produces the same picture.
 */

export interface GraphNode {
  id: string;
  title: string;
  domain: string;
  secondaryDomains: string[];
  layer: ConceptLayer;
  kind: ConceptSummary['kind'];
  maturity: ConceptSummary['maturity'];
  status: ConceptSummary['status'];
  freshness: number | null;
  retention: number | null;
  delta: string;
  /** In the focused domain (false = neighbour shown for context). */
  focused: boolean;
  x: number;
  y: number;
}

export interface GraphEdge {
  from: string;
  to: string;
  /** The two ends have different primary domains (same rule as the index's is_cross_domain). */
  bridge: boolean;
  /** Both ends are focused. */
  focused: boolean;
}

export interface ConceptGraph {
  domain: string | null;
  domains: string[];
  layers: Array<{ id: ConceptLayer; label: string; x: number; count: number }>;
  nodes: GraphNode[];
  edges: GraphEdge[];
  width: number;
  height: number;
}

export const GRAPH_LAYOUT = {
  width: 800,
  columnX: { foundations: 115, internals: 380, applied: 655 } as Record<ConceptLayer, number>,
  top: 80,
  rowGap: 95,
  bottomPad: 50,
  nodeWidth: 188,
  nodeHeight: 56
} as const;

const LAYER_LABEL: Record<ConceptLayer, string> = {
  foundations: '01 FOUNDATIONS',
  internals: '02 INTERNALS',
  applied: '03 APPLIED PATTERNS'
};

const domainsOf = (c: Pick<ConceptSummary, 'domain' | 'secondaryDomains'>): string[] => [c.domain, ...c.secondaryDomains];
const layerIndex = (l: ConceptLayer): number => CONCEPT_LAYERS.indexOf(l);

/**
 * Build the graph for one domain (or all). With a domain, the graph holds that
 * domain's concepts plus their direct neighbours (dimmed), so cross-domain
 * bridges stay visible without pulling in the whole vault.
 */
export function conceptGraph(db: DB, options: { domain?: string | null; now?: Date } = {}): ConceptGraph {
  const all = listConcepts(db, options.now ? { now: options.now } : {});
  const byId = new Map(all.map((c) => [c.id, c]));
  const domainFilter = options.domain && options.domain !== 'ALL' ? options.domain : null;
  const domains = [...new Set(all.map((c) => c.domain))].sort();

  // Undirected link pairs → oriented lower layer → higher layer (ties: by id).
  const rawLinks = db.prepare('SELECT from_concept_id AS a, to_concept_id AS b FROM concept_links').all() as Array<{ a: string; b: string }>;
  const pairs = new Map<string, { from: string; to: string }>();
  for (const { a, b } of rawLinks) {
    const ca = byId.get(a);
    const cb = byId.get(b);
    if (!ca || !cb || a === b) continue;
    const [from, to] = layerIndex(ca.layer) < layerIndex(cb.layer) || (ca.layer === cb.layer && a < b) ? [ca, cb] : [cb, ca];
    pairs.set(`${from.id}\u0000${to.id}`, { from: from.id, to: to.id });
  }

  const isFocused = (c: ConceptSummary): boolean => !domainFilter || domainsOf(c).includes(domainFilter);
  const included = new Set(all.filter(isFocused).map((c) => c.id));
  if (domainFilter) {
    const focusedIds = new Set(included);
    for (const { from, to } of pairs.values()) {
      if (focusedIds.has(from)) included.add(to);
      if (focusedIds.has(to)) included.add(from);
    }
  }

  const edges: GraphEdge[] = [...pairs.values()]
    .filter((e) => included.has(e.from) && included.has(e.to))
    .map((e) => {
      const a = byId.get(e.from)!;
      const b = byId.get(e.to)!;
      return { from: e.from, to: e.to, bridge: a.domain !== b.domain, focused: isFocused(a) && isFocused(b) };
    })
    .sort((x, y) => (x.from + x.to).localeCompare(y.from + y.to));

  // Column order: stable by (domain, title), then one barycentre pass against
  // the previous column to reduce crossings.
  const columns = new Map<ConceptLayer, ConceptSummary[]>(CONCEPT_LAYERS.map((l) => [l, []]));
  for (const c of all) if (included.has(c.id)) columns.get(c.layer)!.push(c);
  for (const col of columns.values()) col.sort((a, b) => a.domain.localeCompare(b.domain) || a.title.localeCompare(b.title));

  const neighbours = new Map<string, string[]>();
  for (const e of edges) {
    neighbours.set(e.from, [...(neighbours.get(e.from) ?? []), e.to]);
    neighbours.set(e.to, [...(neighbours.get(e.to) ?? []), e.from]);
  }
  const rank = new Map<string, number>();
  for (const layer of CONCEPT_LAYERS) {
    const col = columns.get(layer)!;
    if (layerIndex(layer) > 0) {
      const keyed = col.map((c, i) => {
        const ranks = (neighbours.get(c.id) ?? []).map((n) => rank.get(n)).filter((r): r is number => r !== undefined);
        return { c, key: ranks.length ? ranks.reduce((s, r) => s + r, 0) / ranks.length : i, i };
      });
      keyed.sort((a, b) => a.key - b.key || a.i - b.i);
      col.splice(0, col.length, ...keyed.map((k) => k.c));
    }
    col.forEach((c, i) => rank.set(c.id, i));
  }

  const maxRows = Math.max(1, ...[...columns.values()].map((c) => c.length));
  const L = GRAPH_LAYOUT;
  const nodes: GraphNode[] = [];
  for (const layer of CONCEPT_LAYERS) {
    const col = columns.get(layer)!;
    const offset = ((maxRows - col.length) * L.rowGap) / 2;
    col.forEach((c, i) =>
      nodes.push({
        id: c.id,
        title: c.title,
        domain: c.domain,
        secondaryDomains: c.secondaryDomains,
        layer: c.layer,
        kind: c.kind,
        maturity: c.maturity,
        status: c.status,
        freshness: c.freshness,
        retention: c.retention,
        delta: c.delta,
        focused: isFocused(c),
        x: L.columnX[layer],
        y: L.top + offset + i * L.rowGap
      })
    );
  }

  return {
    domain: domainFilter,
    domains,
    layers: CONCEPT_LAYERS.map((l) => ({ id: l, label: LAYER_LABEL[l], x: L.columnX[l], count: columns.get(l)!.length })),
    nodes,
    edges,
    width: L.width,
    height: L.top + (maxRows - 1) * L.rowGap + L.nodeHeight / 2 + L.bottomPad
  };
}
