import { useApp, type ViewId } from '../store/app';
import { agentLabel, relativeTime } from '../lib/format';

const NAV_ITEMS: Array<{ id: ViewId; code: string; label: string }> = [
  { id: 'radar', code: '01', label: 'Mastery Radar' },
  { id: 'wiki', code: '02', label: 'Living Wiki' },
  { id: 'graph', code: '03', label: 'Domain DAG' },
  { id: 'recall', code: '04', label: 'Daily Recall' },
  { id: 'questions', code: '05', label: 'Open Questions' },
  { id: 'settings', code: '06', label: 'Settings' }
];

export function Sidebar() {
  const view = useApp((s) => s.view);
  const setView = useApp((s) => s.setView);
  const radar = useApp((s) => s.radar);
  const info = useApp((s) => s.info);
  const domainFilter = useApp((s) => s.domainFilter);
  const setDomainFilter = useApp((s) => s.setDomainFilter);

  const due = radar?.dueNow ?? 0;
  const decaying = radar?.decaying ?? 0;
  const domains = radar?.domains ?? [];

  return (
    <aside
      className="flex w-60 shrink-0 flex-col justify-between border-r p-3 select-none overflow-y-auto kb-scroll"
      style={{ background: 'var(--kb-surface)', borderColor: 'var(--kb-border)' }}
    >
      <div className="space-y-5">
        <div>
          <div className="kb-mono text-xs uppercase tracking-widest px-2.5 mb-2" style={{ color: 'var(--kb-text-3)' }}>
            WORKSPACE
          </div>
          <nav role="tablist" aria-label="Knowledge Base Sections" className="space-y-1">
            {NAV_ITEMS.map((item) => {
              const active = view === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  role="tab"
                  aria-selected={active}
                  data-nav={item.id}
                  onClick={() => setView(item.id)}
                  className="w-full flex items-center justify-between px-2.5 py-2 rounded-md text-xs transition-colors border"
                  style={{
                    background: active ? 'var(--kb-surface-2)' : 'transparent',
                    borderColor: active ? 'var(--kb-border-strong)' : 'transparent',
                    color: active ? 'var(--kb-text)' : 'var(--kb-text-2)'
                  }}
                >
                  <span className="flex items-center gap-2.5">
                    <span className="kb-mono" style={{ color: active ? 'var(--kb-accent)' : 'var(--kb-text-3)' }}>
                      {item.code}
                    </span>
                    <span className={active ? 'font-semibold' : ''}>{item.label}</span>
                  </span>
                  {item.id === 'recall' && due > 0 && (
                    <span className="kb-mono text-xs px-1.5 py-0.5 rounded font-semibold" style={{ background: 'var(--kb-accent)', color: '#09090b' }}>
                      {due}
                    </span>
                  )}
                </button>
              );
            })}
          </nav>
        </div>

        <div>
          <div className="kb-mono text-xs uppercase tracking-widest px-2.5 mb-2 flex items-center justify-between" style={{ color: 'var(--kb-text-3)' }}>
            <span>DOMAINS</span>
            <span>{domains.length}</span>
          </div>
          <div className="space-y-1">
            {domains.map((d) => {
              const active = view === 'radar' && domainFilter === d.domain;
              return (
                <button
                  key={d.domain}
                  type="button"
                  onClick={() => setDomainFilter(active ? 'ALL' : d.domain)}
                  className="w-full flex items-center justify-between px-2.5 py-1.5 rounded text-xs transition-colors"
                  style={{ background: active ? 'var(--kb-surface-2)' : 'transparent', color: active ? 'var(--kb-text)' : 'var(--kb-text-2)' }}
                >
                  <span className="kb-mono truncate">{d.domain}</span>
                  <span className="kb-mono" style={{ color: 'var(--kb-text-3)' }}>
                    {d.count}
                  </span>
                </button>
              );
            })}
          </div>
        </div>

        <div>
          <div className="kb-mono text-xs uppercase tracking-widest px-2.5 mb-2" style={{ color: 'var(--kb-text-3)' }}>
            AI CONNECTIONS
          </div>
          <div className="kb-card-2 rounded-lg p-2.5 space-y-2 text-xs" data-testid="ai-connections">
            {(info?.agents ?? []).length === 0 && (
              <div className="kb-mono leading-relaxed" style={{ color: 'var(--kb-text-3)' }}>
                No MCP clients yet · see README
              </div>
            )}
            {(info?.agents ?? []).map((a) => (
              <div key={a.agent} className="flex items-center justify-between gap-2" title={`last call ${relativeTime(a.lastSeen)}`}>
                <span className="kb-mono truncate" style={{ color: 'var(--kb-text)' }}>
                  {agentLabel(a.agent)}
                </span>
                <span className="kb-mono shrink-0" style={{ color: 'var(--kb-green)' }}>
                  MCP ●
                </span>
              </div>
            ))}
            <div className="flex items-center justify-between gap-2">
              <span className="kb-mono" style={{ color: 'var(--kb-text)' }}>
                In-App LLM
              </span>
              <span
                className="kb-mono truncate max-w-[110px] uppercase"
                title={info?.llm.chat ?? 'Not configured'}
                style={{ color: info?.llm.chat ? 'var(--kb-accent)' : 'var(--kb-text-3)' }}
              >
                {info?.llm.chat ?? 'NOT SET'}
              </span>
            </div>
          </div>
        </div>
      </div>

      <div className="kb-accent-card rounded-lg p-3 space-y-2 mt-4">
        <div className="flex items-center justify-between">
          <span className="kb-mono text-xs uppercase tracking-wider font-semibold" style={{ color: 'var(--kb-accent)' }}>
            DAILY RECALL
          </span>
          <span className="kb-mono text-xs font-semibold" style={{ color: 'var(--kb-text)' }}>
            {due > 0 ? `${due} DUE` : 'ALL CLEAR'}
          </span>
        </div>
        <p className="text-xs leading-relaxed" style={{ color: 'var(--kb-text-2)' }}>
          {decaying > 0
            ? `${decaying} concept${decaying === 1 ? ' has' : 's have'} reached ${decaying === 1 ? 'its' : 'their'} FSRS review point — recall is slipping.`
            : 'Nothing is decaying. Nice.'}
        </p>
        <button
          type="button"
          onClick={() => setView('recall')}
          className="w-full py-1.5 rounded kb-mono text-xs font-semibold transition-opacity hover:opacity-90"
          style={{ background: 'var(--kb-accent)', color: '#09090b' }}
        >
          {due > 0 ? `START ${Math.min(due, 5)}-MIN DRILL →` : 'OPEN RECALL →'}
        </button>
      </div>
    </aside>
  );
}
