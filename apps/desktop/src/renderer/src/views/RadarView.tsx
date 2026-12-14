import { useMemo } from 'react';
import { agentLabel, domainMatches, KIND_LABEL, nextReviewLabel, relativeTime, statusMeta } from '../lib/format';
import { useApp } from '../store/app';

export function RadarView() {
  const concepts = useApp((s) => s.concepts);
  const radar = useApp((s) => s.radar);
  const info = useApp((s) => s.info);
  const activity = useApp((s) => s.activity);
  const domainFilter = useApp((s) => s.domainFilter);
  const setDomainFilter = useApp((s) => s.setDomainFilter);
  const sortMode = useApp((s) => s.sortMode);
  const setSortMode = useApp((s) => s.setSortMode);
  const openConcept = useApp((s) => s.openConcept);
  const setView = useApp((s) => s.setView);
  const openDigest = useApp((s) => s.openDigest);

  const list = useMemo(() => {
    const filtered = concepts.filter((c) => domainMatches(c, domainFilter));
    return sortMode === 'decay'
      ? [...filtered].sort((a, b) => (a.freshness ?? 101) - (b.freshness ?? 101) || (a.retention ?? 101) - (b.retention ?? 101) || a.title.localeCompare(b.title))
      : [...filtered].sort((a, b) => b.sourceCount - a.sourceCount || a.title.localeCompare(b.title));
  }, [concepts, domainFilter, sortMode]);

  const domains = ['ALL', ...(radar?.domains ?? []).map((d) => d.domain)];
  const sortBtn = (mode: 'decay' | 'sources', label: string) => {
    const active = sortMode === mode;
    return (
      <button
        type="button"
        onClick={() => setSortMode(mode)}
        className="kb-mono text-xs px-2.5 py-1 rounded border"
        style={{
          background: active ? 'var(--kb-surface-2)' : 'transparent',
          borderColor: active ? 'var(--kb-accent-border)' : 'var(--kb-border)',
          color: active ? 'var(--kb-accent)' : 'var(--kb-text-2)'
        }}
      >
        {label}
      </button>
    );
  };

  return (
    <div className="space-y-6 max-w-6xl mx-auto" data-testid="radar-view">
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-3">
        <div>
          <div className="kb-mono text-xs uppercase tracking-widest" style={{ color: 'var(--kb-accent)' }}>
            EXPLORE // PROGRESS
          </div>
          <h1 className="text-xl font-semibold tracking-tight mt-1">How well you remember each topic</h1>
          <p className="text-sm mt-1" style={{ color: 'var(--kb-text-2)' }}>
            Fading topics come first. A short review brings them back to fresh.
          </p>
        </div>
        <div className="flex items-center gap-2">
          <button
            type="button"
            data-testid="open-digest"
            onClick={() => openDigest(null)}
            className="kb-mono text-xs px-2.5 py-1 rounded border kb-interactive mr-2"
            style={{ borderColor: 'var(--kb-accent-border)', color: 'var(--kb-accent)' }}
          >
            WEEKLY DIGEST →
          </button>
          <span className="kb-mono text-xs" style={{ color: 'var(--kb-text-3)' }}>
            SORT:
          </span>
          {sortBtn('decay', 'DECAY FIRST')}
          {sortBtn('sources', 'MOST SOURCED')}
        </div>
      </div>

      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
        <Kpi label="TOPICS" value={String(radar?.totalConcepts ?? '—')} note={`from ${radar?.totalSources ?? 0} saves`} testId="kpi-concepts" />
        <Kpi
          label="TO REVIEW"
          value={String(radar?.dueNow ?? 0)}
          note={radar?.dueNow ? `~${Math.max(1, radar.dueNow)} min →` : 'all clear'}
          accent
          onClick={() => setView('recall')}
        />
        <Kpi
          label="REMEMBERED (AVG)"
          value={radar?.avgRetention == null ? '—' : `${radar.avgRetention}%`}
          note="estimated now"
          color="var(--kb-green)"
        />
        <Kpi label="USED BY YOUR AI" value={String(info?.mcpCalls7d ?? 0)} note="lookups / 7d" />
      </div>

      <div className="flex items-center gap-2 overflow-x-auto pb-1 kb-scroll">
        {domains.map((d) => {
          const active = domainFilter === d;
          return (
            <button
              key={d}
              type="button"
              onClick={() => setDomainFilter(d)}
              className="kb-mono text-xs px-3 py-1.5 rounded-md border whitespace-nowrap transition-colors"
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

      {list.length === 0 ? (
        <div className="kb-card rounded-lg p-8 text-center kb-mono text-xs" style={{ color: 'var(--kb-text-3)' }}>
          No topics yet. Press + SAVE or drop an article anywhere on the window.
        </div>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-3.5">
          {list.map((c) => {
            const m = statusMeta(c);
            return (
              <article
                key={c.id}
                data-concept-tile={c.id}
                onClick={() => openConcept(c.id)}
                className="kb-card kb-interactive rounded-lg p-4 cursor-pointer flex flex-col justify-between gap-3 relative overflow-hidden"
              >
                <div className="absolute top-0 left-0 right-0 h-[2px]" style={{ background: m.color, opacity: 0.75 }} />
                <div className="space-y-2.5">
                  <div className="flex items-center justify-between gap-2">
                    <span className="kb-mono text-xs truncate" style={{ color: 'var(--kb-text-3)' }}>
                      {c.domain}
                      {c.secondaryDomains[0] ? ` ↔ ${c.secondaryDomains[0]}` : ''}
                    </span>
                    <span className="kb-mono text-xs px-2 py-0.5 rounded shrink-0" style={{ background: m.bg, color: m.color }}>
                      {m.label}
                    </span>
                  </div>
                  <h2 className="text-sm font-semibold leading-snug" style={{ color: 'var(--kb-text)' }}>
                    {c.title}
                  </h2>
                  <p className="text-xs leading-relaxed line-clamp-3" style={{ color: 'var(--kb-text-2)' }}>
                    <span className="kb-mono" style={{ color: 'var(--kb-accent)' }}>
                      Δ
                    </span>{' '}
                    {c.delta || <em style={{ color: 'var(--kb-text-3)' }}>No take yet — what clicked for you?</em>}
                  </p>
                </div>
                <div className="space-y-2 pt-2 border-t" style={{ borderColor: 'var(--kb-border)' }}>
                  <div className="flex items-center justify-between text-xs kb-mono gap-2">
                    <span className="truncate" style={{ color: 'var(--kb-text-3)' }}>
                      {KIND_LABEL[c.kind]} · {c.sourceCount} src
                    </span>
                    <span className="shrink-0" style={{ color: m.color }}>
                      {c.retention === null
                        ? 'Search-only'
                        : c.status === 'new'
                          ? `New · ${nextReviewLabel(c)}`
                          : `${c.retention}% recall · ${nextReviewLabel(c)}`}
                    </span>
                  </div>
                  <div className="w-full h-1.5 rounded-full overflow-hidden" style={{ background: 'var(--kb-surface-2)' }}>
                    <div
                      className="h-full rounded-full"
                      title={c.retention === null ? undefined : `${m.pct}% of the review interval left`}
                      style={{ width: `${c.status === 'decaying' ? Math.max(m.pct, 4) : m.pct}%`, background: m.color }}
                    />
                  </div>
                </div>
              </article>
            );
          })}
        </div>
      )}

      <section className="kb-card rounded-lg p-4 space-y-3" data-testid="mcp-activity">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2">
            <span
              className={`w-2 h-2 rounded-full ${info?.mcpLive ? 'kb-pulse' : ''}`}
              style={{ background: info?.mcpLive ? 'var(--kb-green)' : 'var(--kb-text-3)' }}
            />
            <span className="kb-mono text-xs uppercase tracking-wider font-semibold">WHEN YOUR AI ASSISTANTS USED YOUR LIBRARY (MCP)</span>
          </div>
          <span className="kb-mono text-xs" style={{ color: 'var(--kb-text-3)' }}>
            stdio MCP bridge
          </span>
        </div>
        {activity.length === 0 ? (
          <div className="kb-mono text-xs py-2" style={{ color: 'var(--kb-text-3)' }}>
            Nothing yet. Connect Claude, Claude Code or another MCP client in Settings and it can look things up in your library.
          </div>
        ) : (
          <div>
            {activity.map((ev) => (
              <div
                key={ev.id}
                className="py-2.5 flex flex-col sm:flex-row sm:items-center justify-between gap-1 text-xs border-t first:border-t-0"
                style={{ borderColor: 'var(--kb-border)' }}
              >
                <div className="flex flex-wrap items-center gap-2 min-w-0">
                  <span className="kb-mono px-1.5 py-0.5 rounded border shrink-0" style={{ borderColor: 'var(--kb-border-strong)', color: 'var(--kb-text)' }}>
                    {agentLabel(ev.agent).toUpperCase()}
                  </span>
                  <code className="kb-mono truncate" style={{ color: 'var(--kb-accent)' }}>
                    {ev.tool_name}
                  </code>
                  <span className="truncate" style={{ color: 'var(--kb-text-2)' }}>
                    — {ev.summary}
                  </span>
                </div>
                <span className="kb-mono shrink-0" style={{ color: 'var(--kb-text-3)' }}>
                  {relativeTime(ev.created_at)}
                </span>
              </div>
            ))}
          </div>
        )}
      </section>
    </div>
  );
}

function Kpi(props: { label: string; value: string; note: string; accent?: boolean; color?: string; onClick?: () => void; testId?: string }) {
  const color = props.accent ? 'var(--kb-accent)' : props.color;
  return (
    <div
      data-testid={props.testId}
      onClick={props.onClick}
      className={`kb-card rounded-lg p-3.5 ${props.onClick ? 'cursor-pointer kb-interactive' : ''}`}
    >
      <div className="kb-mono text-xs uppercase" style={{ color: 'var(--kb-text-3)' }}>
        {props.label}
      </div>
      <div className="mt-1.5 flex items-baseline justify-between gap-2">
        <span className="kb-mono text-2xl font-semibold" style={color ? { color } : undefined}>
          {props.value}
        </span>
        <span className="kb-mono text-xs truncate" style={{ color: props.accent ? 'var(--kb-accent)' : 'var(--kb-text-2)' }}>
          {props.note}
        </span>
      </div>
    </div>
  );
}
