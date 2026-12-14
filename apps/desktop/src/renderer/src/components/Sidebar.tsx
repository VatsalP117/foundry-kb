import { agentLabel } from '../lib/format';
import { useApp, type ViewId } from '../store/app';

interface NavItem {
  id: ViewId;
  label: string;
  hint: string;
  key?: string;
}

/** The habit loop: what you do every day. */
const CORE: NavItem[] = [
  { id: 'today', label: 'Today', hint: 'What to do next', key: '1' },
  { id: 'recall', label: 'Review', hint: 'Keep it from fading', key: '2' },
  { id: 'library', label: 'Library', hint: 'Everything you saved', key: '3' }
];

/** Views that get more useful as the library grows. */
const EXPLORE: NavItem[] = [
  { id: 'radar', label: 'Progress', hint: 'How well you remember each topic' },
  { id: 'graph', label: 'Map', hint: 'How your topics connect' },
  { id: 'questions', label: 'Questions', hint: 'Big questions you’re working on' },
  { id: 'digests', label: 'Weekly digest', hint: 'What you learned this week' }
];

export function Sidebar() {
  const view = useApp((s) => s.view);
  const setView = useApp((s) => s.setView);
  const openIngest = useApp((s) => s.openIngest);
  const radar = useApp((s) => s.radar);
  const info = useApp((s) => s.info);
  const questions = useApp((s) => s.questions);
  const update = useApp((s) => s.update);
  const isMac = window.foundry.platform === 'darwin';
  const mod = isMac ? '⌘' : 'Ctrl ';

  const due = radar?.dueNow ?? 0;
  const topics = radar?.totalConcepts ?? 0;
  const activeQuestions = questions.filter((q) => q.status === 'active').length;
  // Wiki pages live under Library; keep it highlighted while reading one.
  const current: ViewId = view === 'wiki' ? 'library' : view;

  const badge = (id: ViewId): { text: string; accent: boolean } | null => {
    if (id === 'recall' && due > 0) return { text: String(due), accent: true };
    if (id === 'library' && topics > 0) return { text: String(topics), accent: false };
    if (id === 'questions' && activeQuestions > 0) return { text: String(activeQuestions), accent: false };
    return null;
  };

  const item = (it: NavItem, size: 'lg' | 'sm') => {
    const active = current === it.id;
    const b = badge(it.id);
    return (
      <button
        key={it.id}
        type="button"
        role="tab"
        aria-selected={active}
        data-nav={it.id}
        title={`${it.hint}${it.key ? ` · ${mod}${it.key}` : ''}`}
        onClick={() => setView(it.id)}
        className={`w-full flex items-center justify-between px-2.5 ${size === 'lg' ? 'py-2 text-sm' : 'py-1.5 text-xs'} rounded-md transition-colors border`}
        style={{
          background: active ? 'var(--kb-surface-2)' : 'transparent',
          borderColor: active ? 'var(--kb-border-strong)' : 'transparent',
          color: active ? 'var(--kb-text)' : 'var(--kb-text-2)'
        }}
      >
        <span className="flex items-center gap-2.5">
          <span className="w-1.5 h-1.5 rounded-full" style={{ background: active ? 'var(--kb-accent)' : 'transparent' }} />
          <span className={active ? 'font-semibold' : ''}>{it.label}</span>
        </span>
        {b && (
          <span
            data-nav-badge={it.id}
            className="kb-mono text-xs px-1.5 py-0.5 rounded font-semibold"
            style={b.accent ? { background: 'var(--kb-accent)', color: '#09090b' } : { color: 'var(--kb-text-3)' }}
          >
            {b.text}
          </span>
        )}
      </button>
    );
  };

  const agents = info?.agents ?? [];

  return (
    <aside
      className="flex w-56 shrink-0 flex-col justify-between border-r p-3 select-none overflow-y-auto kb-scroll"
      style={{ background: 'var(--kb-surface)', borderColor: 'var(--kb-border)' }}
    >
      <div className="space-y-5">
        <button
          type="button"
          data-testid="open-ingest"
          onClick={() => openIngest()}
          title={`Save a link, article, notes or AI chat · ${mod}N`}
          className="w-full flex items-center justify-between px-3 py-2 rounded-md kb-mono text-xs font-semibold"
          style={{ background: 'var(--kb-accent)', color: '#09090b' }}
        >
          <span>+ SAVE SOMETHING</span>
          <span style={{ opacity: 0.6 }}>{mod}N</span>
        </button>

        <nav role="tablist" aria-label="Main" className="space-y-0.5">
          {CORE.map((it) => item(it, 'lg'))}
        </nav>

        <div>
          <div className="kb-mono text-xs uppercase tracking-widest px-2.5 mb-1.5" style={{ color: 'var(--kb-text-3)' }}>
            EXPLORE
          </div>
          <nav role="tablist" aria-label="Explore" className="space-y-0.5">
            {EXPLORE.map((it) => item(it, 'sm'))}
          </nav>
        </div>
      </div>

      <div className="space-y-2 mt-4">
        {item({ id: 'settings', label: 'Settings', hint: 'AI model, reminders, vault' }, 'sm')}
        <div className="px-2.5 pt-2 border-t space-y-1 kb-mono text-xs" style={{ borderColor: 'var(--kb-border)', color: 'var(--kb-text-3)' }} data-testid="ai-connections">
          <div className="flex items-center justify-between gap-2" title={info?.llm.chat ?? 'No AI model connected'}>
            <span>AI model</span>
            <span className="truncate max-w-[110px]" style={{ color: info?.llm.chat ? 'var(--kb-text-2)' : 'var(--kb-amber)' }}>
              {info ? (info.llm.chat ?? 'not connected') : '…'}
            </span>
          </div>
          {agents.slice(0, 3).map((a) => (
            <div key={a.agent} className="flex items-center justify-between gap-2">
              <span className="truncate">{agentLabel(a.agent)}</span>
              <span style={{ color: 'var(--kb-green)' }}>● MCP</span>
            </div>
          ))}
          <div className="truncate" title={info?.vaultPath}>
            {info ? info.vaultDisplay : 'opening vault…'}
          </div>
          {info && (
            <button type="button" data-testid="app-version" onClick={() => setView('settings')} className="hover:underline" title="Updates">
              v{info.version}
              {update?.status === 'ready' || update?.status === 'available' ? <span style={{ color: 'var(--kb-accent)' }}> · update {update.latestVersion}</span> : null}
            </button>
          )}
        </div>
      </div>
    </aside>
  );
}
