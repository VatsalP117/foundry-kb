import { useApp } from '../store/app';
import { agentLabel } from '../lib/format';

export function Titlebar() {
  const info = useApp((s) => s.info);
  const theme = useApp((s) => s.theme);
  const setTheme = useApp((s) => s.setTheme);
  const askOpen = useApp((s) => s.askOpen);
  const setAskOpen = useApp((s) => s.setAskOpen);
  const setSearchOpen = useApp((s) => s.setSearchOpen);
  const openIngest = useApp((s) => s.openIngest);
  const isMac = window.foundry.platform === 'darwin';

  const git = info?.git;
  const gitLabel = !git ? '…' : !git.isRepo ? 'no git' : git.clean ? 'git clean' : `${git.modified.length} uncommitted`;
  const liveAgents = (info?.agents ?? []).slice(0, 2).map((a) => agentLabel(a.agent).toUpperCase());

  return (
    <header
      data-testid="titlebar"
      className={`kb-drag h-11 px-3 sm:px-4 ${isMac ? 'pl-20' : ''} flex items-center justify-between gap-3 border-b select-none shrink-0`}
      style={{ background: 'var(--kb-surface)', borderColor: 'var(--kb-border)' }}
    >
      <div className="flex items-center gap-2 min-w-0">
        <span
          className="inline-flex items-center justify-center w-5 h-5 rounded text-xs font-bold kb-mono shrink-0"
          style={{ background: 'var(--kb-accent)', color: '#09090b' }}
        >
          F
        </span>
        <span className="kb-mono text-xs font-semibold tracking-wider uppercase truncate">FOUNDRY // KB</span>
        <span
          className="hidden md:inline-block kb-mono text-xs px-2 py-0.5 rounded border truncate"
          title={info?.vaultPath}
          style={{ borderColor: 'var(--kb-border)', color: 'var(--kb-text-3)' }}
        >
          {info ? `${info.vaultDisplay} · ${gitLabel}` : 'opening vault…'}
        </span>
      </div>

      <button
        type="button"
        data-testid="open-search"
        onClick={() => setSearchOpen(true)}
        className="kb-no-drag hidden sm:flex items-center justify-between gap-6 px-3 py-1.5 rounded-md border text-xs w-72 lg:w-96 kb-interactive"
        style={{ background: 'var(--kb-bg)', borderColor: 'var(--kb-border)', color: 'var(--kb-text-3)' }}
      >
        <span className="flex items-center gap-2 truncate">
          <svg className="w-3.5 h-3.5 shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M21 21l-4.35-4.35M10.5 18a7.5 7.5 0 100-15 7.5 7.5 0 000 15z" />
          </svg>
          <span>Search concepts, sources, mental models...</span>
        </span>
        <kbd className="kb-mono text-xs px-1.5 py-0.5 rounded border" style={{ borderColor: 'var(--kb-border-strong)', color: 'var(--kb-text-2)' }}>
          {isMac ? '⌘K' : 'Ctrl K'}
        </kbd>
      </button>

      <div className="kb-no-drag flex items-center gap-2 shrink-0">
        {info?.mcpLive ? (
          <div
            data-testid="mcp-badge"
            className="hidden xl:flex items-center gap-1.5 px-2.5 py-1 rounded-md border kb-mono text-xs"
            style={{ background: 'var(--kb-green-soft)', borderColor: 'rgba(52,211,153,0.28)', color: 'var(--kb-green)' }}
          >
            <span className="w-1.5 h-1.5 rounded-full kb-pulse" style={{ background: 'var(--kb-green)' }} />
            MCP LIVE{liveAgents.length ? ` · ${liveAgents.join(' + ')}` : ''}
          </div>
        ) : (
          <div
            data-testid="mcp-badge"
            className="hidden xl:flex items-center gap-1.5 px-2.5 py-1 rounded-md border kb-mono text-xs"
            style={{ borderColor: 'var(--kb-border)', color: 'var(--kb-text-3)' }}
          >
            <span className="w-1.5 h-1.5 rounded-full" style={{ background: 'var(--kb-text-3)' }} />
            MCP IDLE
          </div>
        )}
        <button
          type="button"
          data-testid="open-ask"
          title="Ask My Vault"
          onClick={() => setAskOpen(!askOpen)}
          className="px-2.5 py-1 rounded-md border kb-mono text-xs kb-interactive"
          style={{
            borderColor: askOpen ? 'var(--kb-accent-border)' : 'var(--kb-border)',
            color: askOpen ? 'var(--kb-accent)' : 'var(--kb-text-2)'
          }}
        >
          ASK {isMac ? '⌘J' : 'Ctrl J'}
        </button>
        <button
          type="button"
          data-testid="theme-toggle"
          title="Toggle Dark / Warm Light"
          onClick={() => setTheme(theme === 'dark' ? 'light' : 'dark')}
          className="px-2.5 py-1 rounded-md border kb-mono text-xs kb-interactive"
          style={{ borderColor: 'var(--kb-border)', color: 'var(--kb-text-2)' }}
        >
          {theme === 'dark' ? 'DARK' : 'LIGHT'}
        </button>
        <button
          type="button"
          data-testid="open-ingest"
          onClick={() => openIngest()}
          className="px-3 py-1.5 rounded-md kb-mono text-xs font-semibold tracking-wide transition-colors"
          style={{ background: 'var(--kb-accent)', color: '#09090b' }}
        >
          + INGEST
        </button>
      </div>
    </header>
  );
}
