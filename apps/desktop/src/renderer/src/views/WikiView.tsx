import { useEffect, useRef, useState } from 'react';
import type { ConceptDetail } from '../../../shared/api';
import { RawSourceFrame } from '../components/RawSourceFrame';
import { api } from '../lib/api';
import { capitalize, KIND_LABEL, MATURITY_STAGES, shortDate, SOURCE_TYPE_LABEL, statusMeta } from '../lib/format';
import { renderInline } from '../lib/inline';
import { markMilestone } from '../lib/milestones';
import { useApp } from '../store/app';

export function WikiView() {
  const concepts = useApp((s) => s.concepts);
  const selectedId = useApp((s) => s.selectedConceptId);
  const openConcept = useApp((s) => s.openConcept);
  const wikiTab = useApp((s) => s.wikiTab);
  const setWikiTab = useApp((s) => s.setWikiTab);
  const revision = useApp((s) => s.revision);
  const setView = useApp((s) => s.setView);
  const startDrill = useApp((s) => s.startDrill);
  const openLibrary = useApp((s) => s.openLibrary);

  const [detail, setDetail] = useState<ConceptDetail | null | undefined>(undefined);
  const [openSource, setOpenSource] = useState<string | null>(null);
  const [focusLabel, setFocusLabel] = useState<string | null>(null);

  useEffect(() => {
    if (!selectedId) {
      setDetail(null);
      return;
    }
    let alive = true;
    api.concepts
      .get(selectedId)
      .then((d) => alive && setDetail(d))
      .catch(() => alive && setDetail(null));
    return () => {
      alive = false;
    };
  }, [selectedId, revision]);

  useEffect(() => {
    setOpenSource(null);
    setFocusLabel(null);
  }, [selectedId]);

  // Citation chip → RAW tab, scrolled to and expanded on that source.
  const onCitation = (label: string): void => {
    const src = detail?.sources.find((s) => s.label === label);
    setWikiTab('raw');
    setFocusLabel(label);
    if (src?.exists) setOpenSource(src.id);
  };
  useEffect(() => {
    if (wikiTab === 'raw' && focusLabel) document.getElementById(`src-${focusLabel}`)?.scrollIntoView({ block: 'start', behavior: 'smooth' });
  }, [wikiTab, focusLabel, detail]);

  const c = detail?.concept;
  const summary = detail?.summary;
  const m = summary ? statusMeta(summary) : null;
  const stageIdx = c ? MATURITY_STAGES.indexOf(c.maturity) : -1;
  const handlers = { onCitation, onWikiLink: (slug: string) => openConcept(slug) };

  return (
    <div className="max-w-6xl mx-auto grid grid-cols-1 xl:grid-cols-12 gap-5" data-testid="wiki-view">
      {/* Concept index */}
      <div className="xl:col-span-3 space-y-2">
        <button
          type="button"
          data-testid="wiki-back"
          onClick={() => openLibrary('topics')}
          className="kb-mono text-xs uppercase tracking-widest hover:underline"
          style={{ color: 'var(--kb-accent)' }}
        >
          ← LIBRARY / TOPICS
        </button>
        <div className="kb-card rounded-lg p-2 space-y-1 max-h-[640px] overflow-y-auto kb-scroll">
          {concepts.length === 0 && (
            <div className="kb-mono text-xs p-2" style={{ color: 'var(--kb-text-3)' }}>
              No topics yet.
            </div>
          )}
          {concepts.map((item) => {
            const active = item.id === selectedId;
            const meta = statusMeta(item);
            return (
              <button
                key={item.id}
                type="button"
                data-wiki-item={item.id}
                onClick={() => openConcept(item.id, wikiTab)}
                className="w-full text-left px-2.5 py-2 rounded-md border text-xs transition-colors"
                style={{ background: active ? 'var(--kb-surface-2)' : 'transparent', borderColor: active ? 'var(--kb-accent-border)' : 'transparent' }}
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="font-medium truncate" style={{ color: active ? 'var(--kb-text)' : 'var(--kb-text-2)' }}>
                    {item.title}
                  </span>
                  <span className="w-2 h-2 rounded-full shrink-0" style={{ background: meta.color }} />
                </div>
                <div className="kb-mono mt-0.5 flex items-center justify-between" style={{ color: 'var(--kb-text-3)' }}>
                  <span className="truncate">{item.domain}</span>
                  <span>{item.sourceCount} src</span>
                </div>
              </button>
            );
          })}
        </div>
      </div>

      {/* Living document */}
      <div className="xl:col-span-6 space-y-4 min-w-0">
        {detail === undefined ? (
          <div className="kb-card rounded-lg p-5 kb-mono text-xs" style={{ color: 'var(--kb-text-3)' }}>
            Loading…
          </div>
        ) : !c || !summary || !m ? (
          <div className="kb-card rounded-lg p-5 kb-mono text-xs" style={{ color: 'var(--kb-text-3)' }}>
            Pick a topic.
          </div>
        ) : (
          <div className="kb-card rounded-lg p-5 space-y-5">
            <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-3 pb-4 border-b" style={{ borderColor: 'var(--kb-border)' }}>
              <div className="min-w-0">
                <div className="kb-mono text-xs flex items-center gap-2" style={{ color: 'var(--kb-text-3)' }}>
                  <button type="button" title="Reveal in Finder" onClick={() => void api.revealInFinder(detail.filePath)} className="truncate hover:underline">
                    {detail.filePath}
                  </button>
                  <span>·</span>
                  <span style={{ color: m.color }}>{KIND_LABEL[c.kind].toUpperCase()}</span>
                </div>
                <h1 className="text-lg font-semibold mt-1" data-testid="concept-title">
                  {c.title}
                </h1>
              </div>
              <div className="inline-flex rounded-md border p-0.5 shrink-0" style={{ background: 'var(--kb-bg)', borderColor: 'var(--kb-border)' }}>
                {(['compiled', 'raw'] as const).map((tab) => (
                  <button
                    key={tab}
                    type="button"
                    data-wiki-tab={tab}
                    onClick={() => setWikiTab(tab)}
                    className="kb-mono text-xs px-2.5 py-1 rounded"
                    style={{
                      background: wikiTab === tab ? 'var(--kb-surface-2)' : 'transparent',
                      color: wikiTab === tab ? 'var(--kb-text)' : 'var(--kb-text-3)'
                    }}
                  >
                    {tab === 'compiled' ? 'SUMMARY' : `SOURCES (${detail.sources.length})`}
                  </button>
                ))}
              </div>
            </div>

            {wikiTab === 'compiled' ? (
              <>
                <DeltaEditor conceptId={c.id} delta={c.delta} />

                <div className="space-y-3">
                  <div className="kb-mono text-xs uppercase tracking-wider" style={{ color: 'var(--kb-text-3)' }}>
                    WHAT YOU’VE LEARNED · MERGED FROM {detail.sources.length} SOURCE{detail.sources.length === 1 ? '' : 'S'}
                  </div>
                  {c.synthesis.length === 0 ? (
                    <p className="text-xs" style={{ color: 'var(--kb-text-3)' }}>
                      No summary yet — this was saved without an AI model. Connect one in Settings and the next save on this topic fills it in.
                    </p>
                  ) : (
                    <ul className="space-y-2.5" data-testid="synthesis">
                      {c.synthesis.map((pt, i) => (
                        <li key={i} className="flex items-start gap-2.5 text-sm leading-relaxed" style={{ color: 'var(--kb-text)' }}>
                          <span className="kb-mono text-xs mt-1 shrink-0" style={{ color: 'var(--kb-accent)' }}>
                            {String(i + 1).padStart(2, '0')}
                          </span>
                          <span>{renderInline(pt, handlers)}</span>
                        </li>
                      ))}
                    </ul>
                  )}
                </div>

                {c.nuances.length > 0 && (
                  <div className="rounded-lg p-4 border space-y-1.5" style={{ background: 'var(--kb-amber-soft)', borderColor: 'rgba(251, 191, 36, 0.35)' }}>
                    <div className="kb-mono text-xs font-semibold uppercase" style={{ color: 'var(--kb-amber)' }}>
                      ⚡ YOUR SOURCES DISAGREE OR ADD NUANCE
                    </div>
                    <ul className="space-y-1.5">
                      {c.nuances.map((n, i) => (
                        <li key={i} className="text-xs leading-relaxed" style={{ color: 'var(--kb-text-2)' }}>
                          {renderInline(n, handlers)}
                        </li>
                      ))}
                    </ul>
                  </div>
                )}

                {detail.drills.length > 0 && (
                  <div className="space-y-2">
                    <div className="kb-mono text-xs uppercase tracking-wider" style={{ color: 'var(--kb-text-3)' }}>
                      REVIEW QUESTIONS ({detail.drills.length})
                    </div>
                    {detail.drills.map((d) => (
                      <div key={d.id} className="kb-card-2 rounded-md px-3 py-2 text-xs flex items-start justify-between gap-3">
                        <span style={{ color: 'var(--kb-text)' }}>{d.prompt}</span>
                        <span className="kb-mono shrink-0" style={{ color: d.dueNow ? 'var(--kb-accent)' : 'var(--kb-text-3)' }}>
                          {d.dueNow ? 'DUE' : shortDate(d.due)} · {d.retention}%
                        </span>
                      </div>
                    ))}
                  </div>
                )}
              </>
            ) : (
              <div className="space-y-3" data-testid="raw-sources">
                <div className="kb-mono text-xs uppercase tracking-wider" style={{ color: 'var(--kb-text-3)' }}>
                  THE ORIGINALS YOU SAVED · KEPT EXACTLY AS THEY WERE
                </div>
                {detail.sources.map((src) => (
                  <div
                    key={src.label}
                    id={`src-${src.label}`}
                    className="kb-card-2 rounded-lg p-4 space-y-2"
                    style={focusLabel === src.label ? { borderColor: 'var(--kb-accent-border)' } : undefined}
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex items-center gap-2 min-w-0">
                        <span className="kb-mono text-xs px-1.5 py-0.5 rounded font-semibold shrink-0" style={{ background: 'var(--kb-accent-soft)', color: 'var(--kb-accent)' }}>
                          {src.label}
                        </span>
                        {src.sourceType && (
                          <span className="kb-mono text-xs px-1.5 py-0.5 rounded border shrink-0" style={{ borderColor: 'var(--kb-border-strong)', color: 'var(--kb-text-2)' }}>
                            {SOURCE_TYPE_LABEL[src.sourceType]}
                          </span>
                        )}
                        <span className="text-sm font-medium truncate">{src.title}</span>
                      </div>
                      <span className="kb-mono text-xs" style={{ color: 'var(--kb-text-3)' }}>
                        {shortDate(src.capturedAt)}
                      </span>
                    </div>
                    {src.excerpt && (
                      <blockquote className="text-xs leading-relaxed pl-3 border-l-2" style={{ borderColor: 'var(--kb-accent)', color: 'var(--kb-text-2)' }}>
                        “{src.excerpt}”
                      </blockquote>
                    )}
                    {src.whySaved && (
                      <p className="text-xs" style={{ color: 'var(--kb-text-3)' }}>
                        <span className="kb-mono" style={{ color: 'var(--kb-accent)' }}>
                          WHY SAVED ·
                        </span>{' '}
                        {src.whySaved}
                      </p>
                    )}
                    {src.exists ? (
                      <div className="pt-1">
                        <button
                          type="button"
                          data-open-snapshot={src.id}
                          onClick={() => setOpenSource(openSource === src.id ? null : src.id)}
                          className="kb-mono text-xs px-2 py-1 rounded border kb-interactive"
                          style={{ borderColor: 'var(--kb-border)', color: 'var(--kb-text-2)' }}
                        >
                          {openSource === src.id ? 'HIDE SNAPSHOT' : src.rawFile ? 'OPEN HTML SNAPSHOT' : 'OPEN EXTRACTED TEXT'}
                        </button>
                        {openSource === src.id && (
                          <div className="mt-3">
                            <RawSourceFrame sourceId={src.id} />
                          </div>
                        )}
                      </div>
                    ) : (
                      <p className="kb-mono text-xs" style={{ color: 'var(--kb-accent)' }}>
                        missing source file: sources/{src.id}.md
                      </p>
                    )}
                  </div>
                ))}
              </div>
            )}
          </div>
        )}
      </div>

      {/* Right rail */}
      <div className="xl:col-span-3 space-y-4">
        {c && summary && m && detail && (
          <>
            <div className="kb-card rounded-lg p-4 space-y-3">
              <div className="flex items-center justify-between">
                <span className="kb-mono text-xs uppercase tracking-wider" style={{ color: 'var(--kb-text-3)' }}>
                  STAGE
                </span>
                <span className="kb-mono text-xs px-2 py-0.5 rounded" style={{ background: m.bg, color: m.color }}>
                  {summary.retention === null ? m.label : `${m.label} · ${summary.retention}%`}
                </span>
              </div>
              <div className="space-y-1.5">
                {MATURITY_STAGES.map((st, idx) => (
                  <div
                    key={st}
                    className="flex items-center justify-between text-xs px-2.5 py-1.5 rounded border"
                    style={{
                      background: idx <= stageIdx ? 'var(--kb-surface-2)' : 'transparent',
                      borderColor: idx === stageIdx ? 'var(--kb-accent-border)' : 'var(--kb-border)',
                      color: idx <= stageIdx ? 'var(--kb-text)' : 'var(--kb-text-3)'
                    }}
                  >
                    <span className="kb-mono">
                      {idx + 1}. {capitalize(st)}
                    </span>
                    <span className="kb-mono" style={{ color: idx <= stageIdx ? 'var(--kb-accent)' : 'var(--kb-text-3)' }}>
                      {idx <= stageIdx ? '●' : '○'}
                    </span>
                  </div>
                ))}
              </div>
              {detail.drills.length > 0 ? (
                <button
                  type="button"
                  onClick={() => startDrill(detail.drills.map((d) => d.id))}
                  data-testid="drill-concept"
                  className="w-full py-2 rounded-md kb-mono text-xs font-semibold"
                  style={{ background: 'var(--kb-accent)', color: '#09090b' }}
                >
                  REVIEW THIS TOPIC NOW →
                </button>
              ) : (
                <div className="kb-mono text-xs text-center py-1.5 rounded border" style={{ borderColor: 'var(--kb-border)', color: 'var(--kb-text-3)' }}>
                  {c.kind === 'reference' ? 'Reference note · not reviewed' : 'No review questions yet'}
                </div>
              )}
            </div>

            {(detail.links.length > 0 || detail.backlinks.length > 0) && (
              <div className="kb-card rounded-lg p-4 space-y-2.5">
                <div className="kb-mono text-xs uppercase tracking-wider" style={{ color: 'var(--kb-text-3)' }}>
                  RELATED TOPICS
                </div>
                <div className="flex flex-col gap-1.5">
                  {[...detail.links.map((l) => ({ ...l, back: false })), ...detail.backlinks
                    .filter((b) => !detail.links.some((l) => l.id === b.id))
                    .map((b) => ({ ...b, crossDomain: b.domain !== c.domain, exists: true, back: true }))].map((l) => (
                    <button
                      key={l.id}
                      type="button"
                      disabled={!l.exists}
                      onClick={() => openConcept(l.id)}
                      className="text-left px-2.5 py-2 rounded border text-xs kb-interactive disabled:opacity-50"
                      style={{ borderColor: 'var(--kb-border)' }}
                    >
                      <div className="font-medium truncate">[[{l.title}]]</div>
                      <div className="kb-mono mt-0.5 flex items-center justify-between" style={{ color: 'var(--kb-text-3)' }}>
                        <span>{l.domain || 'missing'}</span>
                        <span style={{ color: l.crossDomain ? 'var(--kb-accent)' : undefined }}>
                          {l.back ? '← backlink' : l.crossDomain ? 'cross-domain' : ''}
                        </span>
                      </div>
                    </button>
                  ))}
                </div>
              </div>
            )}

            {detail.questions.map((q) => (
              <div key={q.id} className="kb-card rounded-lg p-4 space-y-2">
                <div className="kb-mono text-xs uppercase tracking-wider" style={{ color: 'var(--kb-text-3)' }}>
                  SUPPORTS OPEN QUESTION
                </div>
                <p className="text-xs leading-relaxed font-medium">{q.title}</p>
                <div className="flex items-center justify-between">
                  <button type="button" onClick={() => setView('questions')} className="kb-mono text-xs" style={{ color: 'var(--kb-accent)' }}>
                    View evidence board →
                  </button>
                  <span className="kb-mono text-xs" style={{ color: 'var(--kb-text-3)' }}>
                    {q.confidence}% conf
                  </span>
                </div>
              </div>
            ))}
          </>
        )}
      </div>
    </div>
  );
}

/**
 * "Δ My Take" — the learner's own words. contentEditable is driven through a ref
 * (not React children) so typing never fights reconciliation; saved on blur
 * through the main process, which writes the Markdown and auto-commits to Git.
 */
function DeltaEditor({ conceptId, delta }: { conceptId: string; delta: string }) {
  const ref = useRef<HTMLDivElement>(null);
  const lastSaved = useRef(delta);
  const [status, setStatus] = useState<{ kind: 'idle' | 'saving' | 'saved' | 'error'; text?: string }>({ kind: 'idle' });

  useEffect(() => {
    // Don't clobber in-progress edits when a background refresh arrives.
    if (ref.current && document.activeElement !== ref.current) ref.current.innerText = delta;
    lastSaved.current = delta;
  }, [conceptId, delta]);

  useEffect(() => setStatus({ kind: 'idle' }), [conceptId]);

  const save = async (): Promise<void> => {
    const el = ref.current;
    if (!el) return;
    const text = el.innerText.replace(/ /g, ' ').trim();
    if (text === lastSaved.current.trim()) return;
    setStatus({ kind: 'saving' });
    try {
      const res = await api.concepts.updateDelta(conceptId, text);
      lastSaved.current = text;
      setStatus({ kind: 'saved', text: res.commit ? `committed ${res.commit.slice(0, 7)}` : 'saved' });
      if (text) markMilestone('noted');
    } catch (err) {
      setStatus({ kind: 'error', text: (err as Error).message.replace(/^Error invoking remote method '[^']+': /, '') });
    }
  };

  const statusText =
    status.kind === 'saving' ? 'SAVING…' : status.kind === 'saved' ? `SAVED · ${status.text}` : status.kind === 'error' ? `ERROR · ${status.text}` : 'Click to edit';

  return (
    <div className="kb-accent-card rounded-lg p-4 space-y-2">
      <div className="flex items-center justify-between gap-2">
        <span className="kb-mono text-xs font-semibold uppercase tracking-wider" style={{ color: 'var(--kb-accent)' }}>
          Δ MY NOTES · IN MY OWN WORDS
        </span>
        <span
          className="kb-mono text-xs truncate"
          data-testid="delta-status"
          style={{ color: status.kind === 'error' ? 'var(--kb-accent)' : status.kind === 'saved' ? 'var(--kb-green)' : 'var(--kb-text-3)' }}
        >
          {statusText}
        </span>
      </div>
      <div
        ref={ref}
        data-testid="delta-editor"
        contentEditable="plaintext-only"
        suppressContentEditableWarning
        role="textbox"
        aria-multiline="true"
        aria-label="My notes"
        spellCheck
        onBlur={() => void save()}
        onKeyDown={(e) => {
          if (e.key === 'Escape') {
            if (ref.current) ref.current.innerText = lastSaved.current;
            ref.current?.blur();
          } else if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
            e.preventDefault();
            ref.current?.blur();
          }
        }}
        className="text-sm leading-relaxed outline-none rounded px-1 -mx-1 whitespace-pre-wrap min-h-[1.5em]"
        style={{ color: 'var(--kb-text)' }}
      />
      {!delta && status.kind === 'idle' && (
        <p className="text-xs" style={{ color: 'var(--kb-text-3)' }}>
          What clicked or surprised you? Writing it in your own words is the fastest way to remember it — the AI never rewrites this.
        </p>
      )}
    </div>
  );
}
