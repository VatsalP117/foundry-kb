import { useEffect, useMemo, useState } from 'react';
import type { ConceptGraph, GraphNode } from '../../../shared/api';
import { api } from '../lib/api';
import { statusMeta } from '../lib/format';
import { renderInline } from '../lib/inline';
import { useApp } from '../store/app';

const NODE_W = 188;
const NODE_H = 56;
const HALF_W = NODE_W / 2;

/** 03 // FOCUSED DOMAIN DAG — deterministic layered SVG (foundations → internals → applied). */
export function GraphView() {
  const domain = useApp((s) => s.graphDomain);
  const setDomain = useApp((s) => s.setGraphDomain);
  const selectedId = useApp((s) => s.graphSelectedId);
  const setSelected = useApp((s) => s.setGraphSelected);
  const openConcept = useApp((s) => s.openConcept);
  const revision = useApp((s) => s.revision);
  const concepts = useApp((s) => s.concepts);
  const [graph, setGraph] = useState<ConceptGraph | null>(null);

  useEffect(() => {
    let alive = true;
    void api.graph(domain).then((g) => alive && setGraph(g));
    return () => {
      alive = false;
    };
  }, [domain, revision]);

  const byId = useMemo(() => new Map((graph?.nodes ?? []).map((n) => [n.id, n])), [graph]);
  const selected: GraphNode | undefined =
    (selectedId ? byId.get(selectedId) : undefined) ?? graph?.nodes.find((n) => n.focused) ?? graph?.nodes[0];
  const selectedSummary = concepts.find((c) => c.id === selected?.id);
  const [synthesis, setSynthesis] = useState<string[]>([]);

  useEffect(() => {
    if (!selected) return;
    let alive = true;
    void api.concepts.get(selected.id).then((d) => alive && setSynthesis(d?.concept.synthesis.slice(0, 2) ?? []));
    return () => {
      alive = false;
    };
  }, [selected?.id, revision]);

  const domains = ['ALL', ...(graph?.domains ?? [])];

  return (
    <div className="max-w-6xl mx-auto space-y-4" data-testid="graph-view">
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-3">
        <div>
          <div className="kb-mono text-xs uppercase tracking-widest" style={{ color: 'var(--kb-accent)' }}>
            EXPLORE // MAP
          </div>
          <h1 className="text-xl font-semibold tracking-tight mt-1">How your topics connect</h1>
          <p className="text-sm mt-1" style={{ color: 'var(--kb-text-2)' }}>
            Basics on the left, the things built on them to the right. Orange lines cross between subjects.
          </p>
        </div>
        <div className="flex items-center gap-2 overflow-x-auto pb-1">
          {domains.map((d) => {
            const active = domain === d;
            return (
              <button
                key={d}
                type="button"
                data-graph-domain={d}
                onClick={() => setDomain(d)}
                className="kb-mono text-xs px-2.5 py-1 rounded border whitespace-nowrap"
                style={{
                  background: active ? 'var(--kb-accent)' : 'var(--kb-surface)',
                  borderColor: active ? 'var(--kb-accent)' : 'var(--kb-border)',
                  color: active ? '#09090b' : 'var(--kb-text-2)',
                  fontWeight: active ? 600 : 400
                }}
              >
                {d}
              </button>
            );
          })}
        </div>
      </div>

      <div className="grid grid-cols-1 xl:grid-cols-12 gap-4">
        <div className="xl:col-span-8 kb-card rounded-lg p-4 overflow-x-auto">
          <div className="flex items-center justify-between text-xs kb-mono mb-3" style={{ color: 'var(--kb-text-3)' }}>
            <span>CLICK ANY NODE TO INSPECT</span>
            <span className="flex items-center gap-3">
              <span>── dependency</span>
              <span style={{ color: 'var(--kb-accent)' }}>- - cross-domain bridge</span>
            </span>
          </div>
          {graph && graph.nodes.length === 0 && (
            <div className="kb-mono text-xs py-10 text-center" style={{ color: 'var(--kb-text-3)' }}>
              No concepts yet — ingest a source to start the map.
            </div>
          )}
          {graph && graph.nodes.length > 0 && (
            <svg viewBox={`0 0 ${graph.width} ${graph.height}`} className="w-full min-w-[640px] h-auto select-none" data-testid="dag-svg">
              {graph.layers.map((l) => (
                <text key={l.id} x={l.x} y={28} textAnchor="middle" fill="var(--kb-text-3)" fontFamily="var(--kb-font-mono)" fontSize={12}>
                  {l.label}
                </text>
              ))}
              {[248, 518].map((x) => (
                <line key={x} x1={x} y1={42} x2={x} y2={graph.height - 20} stroke="var(--kb-border)" strokeDasharray="3 4" />
              ))}

              {graph.edges.map((e) => {
                const p1 = byId.get(e.from)!;
                const p2 = byId.get(e.to)!;
                const highlight = e.from === selected?.id || e.to === selected?.id;
                const stroke = e.bridge ? 'var(--kb-accent)' : highlight ? 'var(--kb-text)' : 'var(--kb-border-strong)';
                const opacity = !e.focused ? 0.2 : highlight ? 1 : 0.72;
                let d: string;
                if (p1.layer === p2.layer) {
                  // Same column: arc out to the right.
                  const x = p1.x + HALF_W;
                  const bulge = x + 40;
                  d = `M ${x} ${p1.y} C ${bulge} ${p1.y}, ${bulge} ${p2.y}, ${x} ${p2.y}`;
                } else {
                  const midX = (p1.x + p2.x) / 2;
                  d = `M ${p1.x + HALF_W - 2} ${p1.y} C ${midX} ${p1.y}, ${midX} ${p2.y}, ${p2.x - HALF_W + 2} ${p2.y}`;
                }
                return (
                  <path
                    key={`${e.from}-${e.to}`}
                    data-edge={`${e.from}->${e.to}`}
                    data-bridge={e.bridge ? '1' : '0'}
                    d={d}
                    fill="none"
                    stroke={stroke}
                    strokeWidth={highlight ? 2.2 : 1.3}
                    strokeDasharray={e.bridge ? '5 4' : undefined}
                    opacity={opacity}
                  />
                );
              })}

              {graph.nodes.map((n) => {
                const m = statusMeta(n);
                const active = n.id === selected?.id;
                const short = n.title.length > 24 ? `${n.title.slice(0, 23)}…` : n.title;
                return (
                  <g
                    key={n.id}
                    data-graph-node={n.id}
                    className="cursor-pointer"
                    opacity={n.focused ? 1 : 0.32}
                    onClick={() => setSelected(n.id)}
                    onDoubleClick={() => openConcept(n.id)}
                  >
                    <title>{n.title}</title>
                    <rect
                      x={n.x - HALF_W}
                      y={n.y - NODE_H / 2}
                      width={NODE_W}
                      height={NODE_H}
                      rx={8}
                      fill={active ? 'var(--kb-surface-hover)' : 'var(--kb-surface-2)'}
                      stroke={active ? 'var(--kb-accent)' : 'var(--kb-border-strong)'}
                      strokeWidth={active ? 2 : 1}
                    />
                    <circle cx={n.x - 78} cy={n.y - 9} r={4.5} fill={m.color} />
                    <text x={n.x - 66} y={n.y - 5} fill="var(--kb-text-3)" fontFamily="var(--kb-font-mono)" fontSize={11}>
                      {n.domain}
                    </text>
                    <text x={n.x - 82} y={n.y + 15} fill="var(--kb-text)" fontSize={12} fontWeight={600}>
                      {short}
                    </text>
                  </g>
                );
              })}
            </svg>
          )}
        </div>

        {selected && (
          <div className="xl:col-span-4 kb-card rounded-lg p-5 flex flex-col justify-between gap-4" data-testid="graph-inspector">
            <div className="space-y-3.5">
              <div className="flex items-center justify-between gap-2">
                <span className="kb-mono text-xs" style={{ color: 'var(--kb-accent)' }}>
                  {selected.domain}
                  {selected.secondaryDomains.length ? ` ↔ ${selected.secondaryDomains.join(' · ')}` : ''}
                </span>
                <span className="kb-mono text-xs px-2 py-0.5 rounded" style={{ background: statusMeta(selected).bg, color: statusMeta(selected).color }}>
                  {statusMeta(selected).label}
                </span>
              </div>
              <h2 className="text-base font-semibold">{selected.title}</h2>
              <div className="kb-mono text-xs" style={{ color: 'var(--kb-text-3)' }}>
                {selected.layer.toUpperCase()} · {selected.maturity.toUpperCase()}
                {selected.retention !== null ? ` · ${selected.retention}% RECALL` : ''}
              </div>
              {selected.delta && (
                <div className="kb-accent-card rounded-lg p-3 text-xs leading-relaxed">
                  <span className="kb-mono font-semibold" style={{ color: 'var(--kb-accent)' }}>
                    Δ MY TAKE:{' '}
                  </span>
                  <span>{selected.delta}</span>
                </div>
              )}
              {synthesis.length > 0 && (
                <div className="space-y-1.5">
                  <div className="kb-mono text-xs uppercase" style={{ color: 'var(--kb-text-3)' }}>
                    KEY POINTS
                  </div>
                  {synthesis.map((s, i) => (
                    <p key={i} className="text-xs leading-relaxed" style={{ color: 'var(--kb-text-2)' }}>
                      • {renderInline(s, { onWikiLink: openConcept })}
                    </p>
                  ))}
                </div>
              )}
              {graph && (
                <div className="kb-mono text-xs" style={{ color: 'var(--kb-text-3)' }}>
                  {graph.edges.filter((e) => e.from === selected.id || e.to === selected.id).length} LINKS ·{' '}
                  {graph.edges.filter((e) => (e.from === selected.id || e.to === selected.id) && e.bridge).length} BRIDGES ·{' '}
                  {selectedSummary?.sourceCount ?? 0} SOURCES
                </div>
              )}
            </div>
            <button
              type="button"
              onClick={() => openConcept(selected.id)}
              className="w-full py-2 rounded-md kb-mono text-xs font-semibold"
              style={{ background: 'var(--kb-accent)', color: '#09090b' }}
            >
              OPEN IN LIVING WIKI →
            </button>
          </div>
        )}
      </div>
    </div>
  );
}
