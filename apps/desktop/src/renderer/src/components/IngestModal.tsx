import { useEffect, useRef, useState } from 'react';
import { api } from '../lib/api';
import { detectInput, KIND_LABEL, useIngest } from '../lib/ingest';
import { useApp } from '../store/app';
import { Modal } from './Modal';
import { SaveSummary } from './SaveSummary';

const ACCEPTED = /\.(x?html?|md|markdown|txt)$/i;

/**
 * "Save something you read." One box takes a link, pasted text, an AI chat or a
 * dropped file; everything else (title, preview mode, the pipeline log) is
 * tucked behind "More options" / "Show details" for the people who want it.
 */
export function IngestModal() {
  const closeIngest = useApp((s) => s.closeIngest);
  const prefillPath = useApp((s) => s.ingestPrefillPath);
  const prefillText = useApp((s) => s.ingestPrefillText);
  const info = useApp((s) => s.info);
  const setView = useApp((s) => s.setView);

  const [filePath, setFilePath] = useState<string | null>(prefillPath);
  const [text, setText] = useState(prefillText ?? '');
  const [chatOverride, setChatOverride] = useState<'text' | 'chat' | null>(null);
  const [why, setWhy] = useState('');
  const [title, setTitle] = useState('');
  const [dryRun, setDryRun] = useState(false);
  const [moreOpen, setMoreOpen] = useState(false);
  const [detailsOpen, setDetailsOpen] = useState(false);
  const [dragOver, setDragOver] = useState(false);
  const [dropError, setDropError] = useState<string | null>(null);
  const { run, running, trace, result, reset, currentStep } = useIngest();
  const inputRef = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    if (prefillPath) setFilePath(prefillPath);
  }, [prefillPath]);
  useEffect(() => {
    if (prefillText) setText(prefillText);
  }, [prefillText]);
  useEffect(() => {
    if (!prefillPath) inputRef.current?.focus();
  }, [prefillPath]);

  const detected = detectInput(text, filePath);
  const kind = (detected === 'chat' || detected === 'text') && chatOverride ? chatOverride : detected;
  const ready = kind !== 'empty' && !running;

  const save = async (): Promise<void> => {
    if (!ready) return;
    await run({ kind, text, filePath, title, why, dryRun, ...(chatOverride ? { textKind: chatOverride } : {}) });
  };

  const another = (): void => {
    reset();
    setText('');
    setFilePath(null);
    setWhy('');
    setTitle('');
    setChatOverride(null);
    setDetailsOpen(false);
    setTimeout(() => inputRef.current?.focus(), 0);
  };

  const onDrop = (e: React.DragEvent): void => {
    e.preventDefault();
    e.stopPropagation();
    setDragOver(false);
    const file = e.dataTransfer.files[0];
    if (file) {
      const p = api.pathForFile(file);
      if (!ACCEPTED.test(p)) {
        setDropError('That file type isn’t supported yet — try .html, .md or .txt.');
        return;
      }
      setDropError(null);
      setFilePath(p);
      return;
    }
    const dropped = e.dataTransfer.getData('text/uri-list') || e.dataTransfer.getData('text/plain');
    if (dropped) setText(dropped.trim());
  };

  const inputStyle = { background: 'var(--kb-bg)', borderColor: 'var(--kb-border)', color: 'var(--kb-text)' };
  const llm = info?.llm.chat;
  const done = result !== null && !running;

  return (
    <Modal onClose={closeIngest} testId="ingest-modal">
      <div className="flex items-center justify-between px-4 py-3 border-b" style={{ background: 'var(--kb-surface)', borderColor: 'var(--kb-border)' }}>
        <div className="flex items-center gap-2">
          <span className={`w-2 h-2 rounded-full ${running ? 'kb-pulse' : ''}`} style={{ background: 'var(--kb-accent)' }} />
          <span className="kb-mono text-xs font-semibold uppercase tracking-wider">SAVE TO YOUR LIBRARY</span>
        </div>
        <button type="button" onClick={closeIngest} className="kb-mono text-xs px-2 py-1 rounded border" style={{ borderColor: 'var(--kb-border)', color: 'var(--kb-text-2)' }}>
          ESC
        </button>
      </div>

      <div className="p-4 sm:p-5 space-y-4 overflow-y-auto kb-scroll" style={{ background: 'var(--kb-bg)' }}>
        {!done && (
          <>
            <div
              data-testid="ingest-dropzone"
              onDragOver={(e) => {
                e.preventDefault();
                setDragOver(true);
              }}
              onDragLeave={() => setDragOver(false)}
              onDrop={onDrop}
              className="rounded-lg border border-dashed p-1"
              style={{ borderColor: dragOver ? 'var(--kb-accent)' : 'var(--kb-border-strong)', background: 'var(--kb-surface)' }}
            >
              {filePath ? (
                <div className="flex items-center justify-between gap-2 px-3 py-3 rounded kb-mono text-xs" style={inputStyle}>
                  <span className="truncate" data-testid="ingest-file">
                    📄 {filePath.split(/[\\/]/).pop()}
                  </span>
                  <button type="button" onClick={() => setFilePath(null)} style={{ color: 'var(--kb-text-3)' }} title="Remove file">
                    ✕
                  </button>
                </div>
              ) : (
                <textarea
                  ref={inputRef}
                  data-testid="ingest-text"
                  value={text}
                  disabled={running}
                  onChange={(e) => setText(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
                      e.preventDefault();
                      void save();
                    }
                  }}
                  rows={text.includes('\n') || text.length > 120 ? 8 : 3}
                  placeholder={'Paste a link, an article, your notes or an AI chat…\nor drop a file here'}
                  className="w-full px-3 py-2.5 rounded text-sm outline-none resize-y kb-scroll"
                  style={{ ...inputStyle, border: 'none' }}
                />
              )}
              <div className="flex items-center justify-between gap-2 px-2 pt-1 pb-0.5">
                <div className="flex items-center gap-2 kb-mono text-xs" style={{ color: 'var(--kb-text-3)' }}>
                  {kind !== 'empty' ? (
                    <span data-testid="ingest-kind" className="px-1.5 py-0.5 rounded" style={{ background: 'var(--kb-accent-soft)', color: 'var(--kb-accent)' }}>
                      {KIND_LABEL[kind]}
                    </span>
                  ) : (
                    <span>Link · text · AI chat · .html / .md file</span>
                  )}
                  {(kind === 'text' || kind === 'chat') && (
                    <button type="button" onClick={() => setChatOverride(kind === 'chat' ? 'text' : 'chat')} className="underline" title="Change how this is read">
                      {kind === 'chat' ? 'not a chat?' : 'is this an AI chat?'}
                    </button>
                  )}
                </div>
                {!filePath && (
                  <button
                    type="button"
                    onClick={() =>
                      void api.ingest.pickFile().then((p) => {
                        if (p) setFilePath(p);
                      })
                    }
                    className="kb-mono text-xs px-2 py-0.5 rounded border kb-interactive"
                    style={{ borderColor: 'var(--kb-border)', color: 'var(--kb-text-2)' }}
                  >
                    CHOOSE FILE…
                  </button>
                )}
              </div>
            </div>
            {dropError && (
              <div className="text-xs" style={{ color: 'var(--kb-accent)' }}>
                {dropError}
              </div>
            )}

            <div className="space-y-1.5">
              <label htmlFor="ingest-why" className="text-xs" style={{ color: 'var(--kb-text-2)' }}>
                Why are you saving this? <span style={{ color: 'var(--kb-text-3)' }}>(optional — one line in your own words helps you remember it)</span>
              </label>
              <input
                id="ingest-why"
                data-testid="ingest-take"
                value={why}
                disabled={running}
                onChange={(e) => setWhy(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    void save();
                  }
                }}
                placeholder="e.g. “Finally explains why my queries got slow”"
                className="w-full px-3 py-2 rounded border text-sm outline-none"
                style={inputStyle}
              />
            </div>

            <div>
              <button type="button" data-testid="ingest-more" onClick={() => setMoreOpen((v) => !v)} className="kb-mono text-xs" style={{ color: 'var(--kb-text-3)' }}>
                {moreOpen ? '▾' : '▸'} MORE OPTIONS
              </button>
              {moreOpen && (
                <div className="mt-2 grid grid-cols-1 sm:grid-cols-2 gap-3 items-end">
                  <div className="space-y-1.5">
                    <label className="kb-mono text-xs" style={{ color: 'var(--kb-text-3)' }}>
                      TITLE
                    </label>
                    <input value={title} onChange={(e) => setTitle(e.target.value)} placeholder="auto-detected" className="w-full px-3 py-2 rounded border text-xs outline-none" style={inputStyle} />
                  </div>
                  <label className="flex items-center gap-2 kb-mono text-xs cursor-pointer pb-2" style={{ color: 'var(--kb-text-2)' }}>
                    <input type="checkbox" checked={dryRun} onChange={(e) => setDryRun(e.target.checked)} />
                    PREVIEW ONLY (DON’T WRITE ANYTHING)
                  </label>
                  <p className="sm:col-span-2 text-xs leading-relaxed" style={{ color: 'var(--kb-text-3)' }}>
                    Tip: from Claude, Claude Code or another MCP client just say “save this to my KB” — it calls <code className="kb-inline-code">kb_ingest</code> for you.
                  </p>
                </div>
              )}
            </div>
          </>
        )}

        {(running || done) && (
          <div className="space-y-2">
            {running && (
              <div className="flex items-center gap-2 text-sm" data-testid="ingest-progress">
                <span className="kb-pulse inline-block w-2 h-2 rounded-full" style={{ background: 'var(--kb-accent)' }} />
                <span>{currentStep ?? 'Starting'}…</span>
              </div>
            )}
            {result && <SaveSummary result={result} onAnother={another} onDone={closeIngest} />}
            {trace.length > 0 && (
              <button type="button" data-testid="ingest-details-toggle" onClick={() => setDetailsOpen((v) => !v)} className="kb-mono text-xs" style={{ color: 'var(--kb-text-3)' }}>
                {detailsOpen ? '▾ HIDE DETAILS' : '▸ SHOW DETAILS'}
              </button>
            )}
            {detailsOpen && (
              <div className="kb-card rounded-lg p-3.5 space-y-1 kb-mono text-xs" data-testid="ingest-trace">
                {trace.map((ev, i) => (
                  <div
                    key={i}
                    style={{
                      color: ev.status === 'done' ? 'var(--kb-green)' : ev.status === 'error' ? 'var(--kb-accent)' : ev.status === 'skip' ? 'var(--kb-text-3)' : 'var(--kb-text-2)'
                    }}
                  >
                    {ev.status === 'done' ? '✓' : ev.status === 'error' ? '✗' : ev.status === 'skip' ? '–' : '›'} [{ev.step}] {ev.message}
                  </div>
                ))}
                {result?.ok && (
                  <div className="pt-1" style={{ color: 'var(--kb-text-3)' }}>
                    sources/{result.sourceId}.md{result.commit ? ` · git ${result.commit.slice(0, 7)}` : ''}
                  </div>
                )}
              </div>
            )}
          </div>
        )}

        {!done && (
          <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
            <span className="text-xs" style={{ color: llm ? 'var(--kb-text-3)' : 'var(--kb-amber)' }} data-testid="ingest-llm">
              {llm ? (
                <>AI summaries on · <span className="kb-mono">{llm}</span></>
              ) : (
                <>
                  No AI model connected — it’ll still be saved.{' '}
                  <button
                    type="button"
                    className="underline"
                    onClick={() => {
                      closeIngest();
                      setView('settings');
                    }}
                  >
                    Connect one
                  </button>{' '}
                  for summaries &amp; review questions.
                </>
              )}
            </span>
            <button
              type="button"
              data-testid="ingest-run"
              disabled={!ready}
              onClick={() => void save()}
              className="px-5 py-2 rounded-md kb-mono text-xs font-semibold disabled:opacity-40"
              style={{ background: 'var(--kb-accent)', color: '#09090b' }}
            >
              {running ? 'SAVING…' : dryRun ? 'PREVIEW →' : 'SAVE →'}
            </button>
          </div>
        )}
      </div>
    </Modal>
  );
}
