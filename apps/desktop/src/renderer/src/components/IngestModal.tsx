import { useEffect, useRef, useState } from 'react';
import type { IngestMode, IngestTraceEvent, IngestUiResult } from '../../../shared/api';
import { api } from '../lib/api';
import { useApp } from '../store/app';
import { Modal } from './Modal';

type Tab = 'source' | 'text';

const ACCEPTED = /\.(x?html?|md|markdown|txt)$/i;

/** + INGEST: drop / pick an article, paste a URL, or paste an AI chat — runs the real core pipeline. */
export function IngestModal() {
  const closeIngest = useApp((s) => s.closeIngest);
  const prefill = useApp((s) => s.ingestPrefillPath);
  const info = useApp((s) => s.info);
  const openConcept = useApp((s) => s.openConcept);

  const [tab, setTab] = useState<Tab>('source');
  const [filePath, setFilePath] = useState<string | null>(prefill);
  const [url, setUrl] = useState('');
  const [text, setText] = useState('');
  const [textKind, setTextKind] = useState<'text' | 'chat'>('chat');
  const [title, setTitle] = useState('');
  const [take, setTake] = useState('');
  const [dryRun, setDryRun] = useState(false);
  const [dragOver, setDragOver] = useState(false);
  const [running, setRunning] = useState(false);
  const [trace, setTrace] = useState<IngestTraceEvent[]>([]);
  const [result, setResult] = useState<IngestUiResult | null>(null);
  const runId = useRef<string | null>(null);

  useEffect(() => {
    if (prefill) {
      setFilePath(prefill);
      setTab('source');
    }
  }, [prefill]);

  useEffect(
    () =>
      api.ingest.onTrace((msg) => {
        if (msg.runId === runId.current) setTrace((t) => [...t, msg.event]);
      }),
    []
  );

  const onDrop = (e: React.DragEvent): void => {
    e.preventDefault();
    e.stopPropagation();
    setDragOver(false);
    const file = e.dataTransfer.files[0];
    if (!file) return;
    const p = api.pathForFile(file);
    if (!ACCEPTED.test(p)) {
      setResult({ ok: false, error: 'Drop an .html, .md or .txt file.' });
      return;
    }
    setFilePath(p);
    setUrl('');
  };

  const mode: IngestMode = tab === 'text' ? 'text' : filePath ? 'file' : 'url';
  const ready = tab === 'text' ? text.trim().length > 0 : Boolean(filePath) || /^https?:\/\/\S+$/i.test(url.trim());

  const run = async (): Promise<void> => {
    if (!ready || running) return;
    const id = `run-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    runId.current = id;
    setTrace([]);
    setResult(null);
    setRunning(true);
    try {
      const res = await api.ingest.run({
        runId: id,
        mode,
        ...(mode === 'file' && filePath ? { filePath } : {}),
        ...(mode === 'url' ? { url: url.trim() } : {}),
        ...(mode === 'text' ? { text, textKind } : {}),
        ...(title.trim() ? { title: title.trim() } : {}),
        ...(take.trim() ? { userTake: take.trim() } : {}),
        ...(dryRun ? { dryRun: true } : {})
      });
      setResult(res);
    } catch (err) {
      setResult({ ok: false, error: (err as Error).message });
    } finally {
      setRunning(false);
    }
  };

  const tabBtn = (id: Tab, label: string) => (
    <button
      type="button"
      onClick={() => setTab(id)}
      className="kb-mono text-xs px-3 py-1.5 rounded border font-semibold"
      style={{
        background: tab === id ? 'var(--kb-accent)' : 'var(--kb-surface)',
        borderColor: tab === id ? 'var(--kb-accent)' : 'var(--kb-border)',
        color: tab === id ? '#09090b' : 'var(--kb-text-2)'
      }}
    >
      {label}
    </button>
  );

  const inputStyle = { background: 'var(--kb-bg)', borderColor: 'var(--kb-border)', color: 'var(--kb-text)' };

  return (
    <Modal onClose={closeIngest} testId="ingest-modal">
      <div className="flex items-center justify-between px-4 py-3 border-b" style={{ background: 'var(--kb-surface)', borderColor: 'var(--kb-border)' }}>
        <div className="flex items-center gap-2">
          <span className={`w-2 h-2 rounded-full ${running ? 'kb-pulse' : ''}`} style={{ background: 'var(--kb-accent)' }} />
          <span className="kb-mono text-xs font-semibold uppercase tracking-wider">INGESTION PIPELINE</span>
        </div>
        <button
          type="button"
          onClick={closeIngest}
          className="kb-mono text-xs px-2 py-1 rounded border"
          style={{ borderColor: 'var(--kb-border)', color: 'var(--kb-text-2)' }}
        >
          CLOSE
        </button>
      </div>

      <div className="p-4 sm:p-5 space-y-4 overflow-y-auto kb-scroll" style={{ background: 'var(--kb-bg)' }}>
        <div className="flex flex-wrap gap-2">
          {tabBtn('source', 'HTML FILE / URL')}
          {tabBtn('text', 'AI CHAT / TEXT')}
        </div>

        {tab === 'source' ? (
          <div
            data-testid="ingest-dropzone"
            onDragOver={(e) => {
              e.preventDefault();
              setDragOver(true);
            }}
            onDragLeave={() => setDragOver(false)}
            onDrop={onDrop}
            className="kb-card-2 rounded-lg p-3.5 border-dashed border text-xs space-y-2"
            style={{ borderColor: dragOver ? 'var(--kb-accent)' : 'var(--kb-border-strong)' }}
          >
            <div className="kb-mono flex items-center justify-between" style={{ color: 'var(--kb-text-3)' }}>
              <span>SOURCE INPUT · DROP .HTML HERE</span>
              <button
                type="button"
                onClick={() =>
                  void api.ingest.pickFile().then((p) => {
                    if (p) {
                      setFilePath(p);
                      setUrl('');
                    }
                  })
                }
                className="px-2 py-0.5 rounded border kb-interactive"
                style={{ borderColor: 'var(--kb-border)', color: 'var(--kb-text-2)' }}
              >
                CHOOSE FILE…
              </button>
            </div>
            {filePath ? (
              <div className="flex items-center justify-between gap-2 px-3 py-2 rounded border kb-mono" style={inputStyle}>
                <span className="truncate" data-testid="ingest-file">
                  {filePath}
                </span>
                <button type="button" onClick={() => setFilePath(null)} style={{ color: 'var(--kb-text-3)' }}>
                  ✕
                </button>
              </div>
            ) : (
              <input
                data-testid="ingest-url"
                value={url}
                onChange={(e) => setUrl(e.target.value)}
                placeholder="https://… (or drop / choose a saved .html article)"
                className="w-full px-3 py-2 rounded border text-xs kb-mono outline-none"
                style={inputStyle}
              />
            )}
          </div>
        ) : (
          <div className="space-y-2">
            <div className="flex items-center gap-2 kb-mono text-xs" style={{ color: 'var(--kb-text-3)' }}>
              <span>PASTE:</span>
              {(['chat', 'text'] as const).map((k) => (
                <button
                  key={k}
                  type="button"
                  onClick={() => setTextKind(k)}
                  className="px-2 py-0.5 rounded border"
                  style={{
                    borderColor: textKind === k ? 'var(--kb-accent-border)' : 'var(--kb-border)',
                    color: textKind === k ? 'var(--kb-accent)' : 'var(--kb-text-2)'
                  }}
                >
                  {k === 'chat' ? 'AI CHAT TRANSCRIPT' : 'NOTE / ARTICLE TEXT'}
                </button>
              ))}
            </div>
            <textarea
              data-testid="ingest-text"
              value={text}
              onChange={(e) => setText(e.target.value)}
              rows={7}
              placeholder={textKind === 'chat' ? 'User: …\nAssistant: …' : 'Paste Markdown or plain text…'}
              className="w-full px-3 py-2 rounded border text-xs kb-mono outline-none resize-y kb-scroll"
              style={inputStyle}
            />
            <p className="text-xs leading-relaxed" style={{ color: 'var(--kb-text-3)' }}>
              From Claude / Claude Code / Antigravity you can skip this: say “save this to my KB” and the host AI calls{' '}
              <code className="kb-inline-code">kb_ingest</code> over MCP.
            </p>
          </div>
        )}

        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
          <div className="space-y-1.5">
            <label className="kb-mono text-xs" style={{ color: 'var(--kb-text-3)' }}>
              TITLE (OPTIONAL)
            </label>
            <input
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              placeholder="auto-detected"
              className="w-full px-3 py-2 rounded border text-xs outline-none"
              style={inputStyle}
            />
          </div>
          <div className="space-y-1.5 sm:col-span-2">
            <label className="kb-mono text-xs" style={{ color: 'var(--kb-accent)' }}>
              OPTIONAL: WHAT CLICKED OR SURPRISED YOU? (Δ)
            </label>
            <input
              data-testid="ingest-take"
              value={take}
              onChange={(e) => setTake(e.target.value)}
              placeholder="Appended to the concept's Δ My Take, never rewritten"
              className="w-full px-3 py-2 rounded border text-xs outline-none"
              style={{ ...inputStyle, borderColor: 'var(--kb-border-strong)' }}
            />
          </div>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-3">
          <label className="flex items-center gap-2 kb-mono text-xs cursor-pointer" style={{ color: 'var(--kb-text-2)' }}>
            <input type="checkbox" checked={dryRun} onChange={(e) => setDryRun(e.target.checked)} />
            PREVIEW ONLY (NO WRITES)
          </label>
          <div className="flex items-center gap-3">
            <span className="kb-mono text-xs" style={{ color: info?.llm.chat ? 'var(--kb-text-3)' : 'var(--kb-amber)' }}>
              {info?.llm.chat ? `LLM · ${info.llm.chat}` : 'NO LLM · capture only'}
            </span>
            <button
              type="button"
              data-testid="ingest-run"
              disabled={!ready || running}
              onClick={() => void run()}
              className="px-4 py-2 rounded-md kb-mono text-xs font-semibold disabled:opacity-40"
              style={{ background: 'var(--kb-accent)', color: '#09090b' }}
            >
              {running ? 'RUNNING…' : 'RUN IN-APP LLM PIPELINE →'}
            </button>
          </div>
        </div>

        {(trace.length > 0 || result) && (
          <div className="kb-card rounded-lg p-3.5 space-y-1.5 kb-mono text-xs" data-testid="ingest-trace">
            <div style={{ color: 'var(--kb-text-3)' }}>$ foundry-ingest --merge-wiki --fsrs{dryRun ? ' --dry-run' : ''}</div>
            {trace.map((ev, i) => (
              <div
                key={i}
                style={{
                  color:
                    ev.status === 'done'
                      ? 'var(--kb-green)'
                      : ev.status === 'error'
                        ? 'var(--kb-accent)'
                        : ev.status === 'skip'
                          ? 'var(--kb-text-3)'
                          : 'var(--kb-text-2)'
                }}
              >
                {ev.status === 'done' ? '✓' : ev.status === 'error' ? '✗' : ev.status === 'skip' ? '–' : '›'} [{ev.step}] {ev.message}
              </div>
            ))}
            {result && <ResultLines result={result} onOpen={(id) => openConcept(id)} />}
          </div>
        )}
      </div>
    </Modal>
  );
}

function ResultLines({ result, onOpen }: { result: IngestUiResult; onOpen: (id: string) => void }) {
  if (!result.ok)
    return (
      <div data-testid="ingest-error" style={{ color: 'var(--kb-accent)' }}>
        ✗ {result.error}
      </div>
    );
  const chip = (id: string) => (
    <button key={id} type="button" data-result-concept={id} onClick={() => onOpen(id)} className="underline underline-offset-2 mr-2" style={{ color: 'var(--kb-accent)' }}>
      concepts/{id}.md
    </button>
  );
  return (
    <div className="pt-2 mt-1 border-t space-y-1" style={{ borderColor: 'var(--kb-border)' }} data-testid="ingest-result">
      <div style={{ color: 'var(--kb-text)' }}>
        {result.status === 'preview' ? 'PREVIEW' : result.status === 'captured' ? 'CAPTURED (source only)' : 'INGESTED'} · sources/{result.sourceId}.md
      </div>
      {result.merged && result.merged.length > 0 && (
        <div style={{ color: 'var(--kb-accent)' }}>Δ merged into {result.merged.map(chip)}</div>
      )}
      {result.created && result.created.length > 0 && <div style={{ color: 'var(--kb-green)' }}>+ created {result.created.map(chip)}</div>}
      {result.drillsAdded && result.drillsAdded.length > 0 && (
        <div style={{ color: 'var(--kb-green)' }}>✓ {result.drillsAdded.length} FSRS drill(s) added</div>
      )}
      {result.questionsLinked && result.questionsLinked.length > 0 && (
        <div style={{ color: 'var(--kb-green)' }}>✓ linked to open question(s): {result.questionsLinked.join(', ')}</div>
      )}
      {result.commit && <div style={{ color: 'var(--kb-text-2)' }}>✓ git commit {result.commit.slice(0, 7)}</div>}
      {result.warnings?.map((w, i) => (
        <div key={i} style={{ color: 'var(--kb-amber)' }}>
          ! {w}
        </div>
      ))}
    </div>
  );
}
