import { useState } from 'react';
import type { QuestionSummary } from '../../../shared/api';
import { api } from '../lib/api';
import { relativeTime } from '../lib/format';
import { renderInline } from '../lib/inline';
import { useApp } from '../store/app';

type StatusFilter = 'active' | 'answered' | 'parked' | 'all';

/** 05 // OPEN QUESTIONS — active problem-solving board. */
export function QuestionsView() {
  const questions = useApp((s) => s.questions);
  const concepts = useApp((s) => s.concepts);
  const openConcept = useApp((s) => s.openConcept);
  const refresh = useApp((s) => s.refresh);
  const llm = useApp((s) => s.info?.llm.chat ?? null);

  const [filter, setFilter] = useState<StatusFilter>('active');
  const [adding, setAdding] = useState(false);
  const [title, setTitle] = useState('');
  const [domain, setDomain] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<Record<string, boolean>>({});
  const [flash, setFlash] = useState<Record<string, string>>({});

  const domains = [...new Set(concepts.map((c) => c.domain))].sort();
  const counts = {
    active: questions.filter((q) => q.status === 'active').length,
    answered: questions.filter((q) => q.status === 'answered').length,
    parked: questions.filter((q) => q.status === 'parked').length,
    all: questions.length
  };
  const visible = filter === 'all' ? questions : questions.filter((q) => q.status === filter);

  async function add(): Promise<void> {
    if (title.trim().length < 5) {
      setError('Write the question as a full sentence.');
      return;
    }
    const res = await api.questions.create({ title: title.trim(), ...(domain ? { domain } : {}) });
    if (!res.ok) {
      setError(res.error ?? 'could not create question');
      return;
    }
    setTitle('');
    setDomain('');
    setAdding(false);
    setError(null);
    setFilter('active');
    await refresh();
  }

  async function resynthesize(q: QuestionSummary): Promise<void> {
    setBusy((b) => ({ ...b, [q.id]: true }));
    setFlash((f) => ({ ...f, [q.id]: '' }));
    try {
      const res = await api.questions.resynthesize(q.id);
      if (res.ok) {
        const delta = (res.confidence ?? 0) - (res.previousConfidence ?? 0);
        const added = res.added?.length ?? 0;
        setFlash((f) => ({
          ...f,
          [q.id]: `UPDATED · ${delta >= 0 ? '+' : ''}${delta}% CONFIDENCE${added ? ` · ${added} NEW EVIDENCE` : ''}`
        }));
      } else {
        setFlash((f) => ({ ...f, [q.id]: `ERROR · ${res.error ?? 'failed'}` }));
      }
      await refresh();
    } finally {
      setBusy((b) => ({ ...b, [q.id]: false }));
    }
  }

  async function setStatus(q: QuestionSummary, status: 'active' | 'answered' | 'parked'): Promise<void> {
    await api.questions.setStatus(q.id, status);
    await refresh();
  }

  return (
    <div className="max-w-5xl mx-auto space-y-5" data-testid="questions-view">
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-3">
        <div>
          <div className="kb-mono text-xs uppercase tracking-widest" style={{ color: 'var(--kb-accent)' }}>
            EXPLORE // QUESTIONS
          </div>
          <h1 className="text-xl font-semibold tracking-tight mt-1">Questions you’re working on</h1>
          <p className="text-sm mt-1" style={{ color: 'var(--kb-text-2)' }}>
            Write down a question you care about. Everything you save afterwards is checked against it, and the answer gets better as evidence comes in.
          </p>
        </div>
        <button
          type="button"
          data-testid="new-question-toggle"
          onClick={() => setAdding((v) => !v)}
          className="kb-mono text-xs px-3 py-1.5 rounded-md border kb-interactive"
          style={{ borderColor: 'var(--kb-border-strong)', color: 'var(--kb-text)' }}
        >
          + NEW QUESTION
        </button>
      </div>

      {adding && (
        <div className="kb-card rounded-lg p-4 space-y-3">
          <div className="kb-mono text-xs" style={{ color: 'var(--kb-accent)' }}>
            ADD AN ACTIVE LEARNING QUESTION (FUTURE INGESTIONS AUTO-LINK AS EVIDENCE)
          </div>
          <div className="flex flex-col sm:flex-row gap-2">
            <input
              autoFocus
              data-testid="new-question-input"
              type="text"
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              onKeyDown={(e) => e.key === 'Enter' && void add()}
              placeholder="e.g., How do distributed consensus protocols handle network partitions?"
              className="flex-1 px-3 py-2 rounded border text-sm outline-none"
              style={{ background: 'var(--kb-bg)', borderColor: 'var(--kb-border-strong)', color: 'var(--kb-text)' }}
            />
            <select
              value={domain}
              onChange={(e) => setDomain(e.target.value)}
              className="px-2 py-2 rounded border kb-mono text-xs outline-none"
              style={{ background: 'var(--kb-bg)', borderColor: 'var(--kb-border-strong)', color: 'var(--kb-text-2)' }}
            >
              <option value="">ACTIVE INQUIRY</option>
              {domains.map((d) => (
                <option key={d} value={d}>
                  {d}
                </option>
              ))}
            </select>
            <button
              type="button"
              data-testid="new-question-save"
              onClick={() => void add()}
              className="px-4 py-2 rounded kb-mono text-xs font-semibold"
              style={{ background: 'var(--kb-accent)', color: '#09090b' }}
            >
              ADD
            </button>
          </div>
          {error && (
            <div className="kb-mono text-xs" style={{ color: 'var(--kb-accent)' }}>
              {error}
            </div>
          )}
        </div>
      )}

      <div className="flex items-center gap-2">
        {(['active', 'answered', 'parked', 'all'] as const).map((f) => {
          const active = filter === f;
          return (
            <button
              key={f}
              type="button"
              onClick={() => setFilter(f)}
              className="kb-mono text-xs px-2.5 py-1 rounded border"
              style={{
                background: active ? 'var(--kb-surface-2)' : 'transparent',
                borderColor: active ? 'var(--kb-border-strong)' : 'var(--kb-border)',
                color: active ? 'var(--kb-text)' : 'var(--kb-text-3)'
              }}
            >
              {f.toUpperCase()} ({counts[f]})
            </button>
          );
        })}
      </div>

      <div className="space-y-4">
        {visible.length === 0 && (
          <div className="kb-card rounded-lg p-6 kb-mono text-xs text-center" style={{ color: 'var(--kb-text-3)' }}>
            No {filter === 'all' ? '' : filter} questions.
          </div>
        )}
        {visible.map((q, idx) => (
          <article key={q.id} className="kb-card rounded-xl p-5 space-y-4" data-question={q.id}>
            <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-3">
              <div className="space-y-1 min-w-0">
                <div className="kb-mono text-xs" style={{ color: 'var(--kb-text-3)' }}>
                  Q{String(idx + 1).padStart(2, '0')} · {q.domain}
                  {q.status !== 'active' ? ` · ${q.status.toUpperCase()}` : ''} · {relativeTime(q.updatedAt)}
                </div>
                <h2 className="text-base font-semibold">{q.title}</h2>
              </div>
              <div className="shrink-0 text-right">
                <div className="kb-mono text-xs" style={{ color: 'var(--kb-text-3)' }}>
                  CONFIDENCE
                </div>
                <div
                  className="kb-mono text-sm font-semibold"
                  data-testid="question-confidence"
                  style={{ color: q.confidence >= 75 ? 'var(--kb-green)' : 'var(--kb-accent)' }}
                >
                  {q.confidence}%
                </div>
              </div>
            </div>

            <div className="kb-card-2 rounded-lg p-3.5 text-sm leading-relaxed" style={{ color: 'var(--kb-text-2)' }}>
              <span className="kb-mono text-xs uppercase mr-2" style={{ color: 'var(--kb-accent)' }}>
                CURRENT SYNTHESIS:
              </span>
              <span data-testid="question-answer">
                {q.workingAnswer ? renderInline(q.workingAnswer, { onWikiLink: openConcept }) : 'No working answer yet — collect evidence, then re-synthesize.'}
              </span>
            </div>

            {q.openGaps.length > 0 && (
              <div className="space-y-1.5">
                <div className="kb-mono text-xs uppercase" style={{ color: 'var(--kb-text-3)' }}>
                  OPEN GAPS
                </div>
                <ul className="space-y-1 text-xs" style={{ color: 'var(--kb-text-2)' }}>
                  {q.openGaps.map((g, i) => (
                    <li key={i}>△ {g}</li>
                  ))}
                </ul>
              </div>
            )}

            <div className="space-y-2">
              <div className="kb-mono text-xs uppercase" style={{ color: 'var(--kb-text-3)' }}>
                AUTO-LINKED EVIDENCE ({q.evidence.length})
              </div>
              <div className="flex flex-wrap gap-2" data-testid="question-evidence">
                {q.evidence.map((e) => (
                  <button
                    key={e.id}
                    type="button"
                    disabled={!e.exists}
                    onClick={() => openConcept(e.id)}
                    className="kb-mono text-xs px-2.5 py-1 rounded border kb-interactive disabled:opacity-50"
                    style={{ borderColor: 'var(--kb-border-strong)', color: 'var(--kb-text)' }}
                  >
                    [[{e.title}]]
                  </button>
                ))}
                {q.evidence.length === 0 && (
                  <span className="kb-mono text-xs" style={{ color: 'var(--kb-text-3)' }}>
                    Awaiting matching articles or chats...
                  </span>
                )}
              </div>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2 pt-3 border-t" style={{ borderColor: 'var(--kb-border)' }}>
              <div className="flex gap-2">
                {q.status !== 'answered' && (
                  <button type="button" onClick={() => void setStatus(q, 'answered')} className="kb-mono text-xs px-2.5 py-1 rounded border kb-interactive" style={{ borderColor: 'var(--kb-border)', color: 'var(--kb-text-2)' }}>
                    MARK ANSWERED
                  </button>
                )}
                {q.status !== 'parked' && (
                  <button type="button" onClick={() => void setStatus(q, 'parked')} className="kb-mono text-xs px-2.5 py-1 rounded border kb-interactive" style={{ borderColor: 'var(--kb-border)', color: 'var(--kb-text-2)' }}>
                    PARK
                  </button>
                )}
                {q.status !== 'active' && (
                  <button type="button" onClick={() => void setStatus(q, 'active')} className="kb-mono text-xs px-2.5 py-1 rounded border kb-interactive" style={{ borderColor: 'var(--kb-border)', color: 'var(--kb-text-2)' }}>
                    REACTIVATE
                  </button>
                )}
              </div>
              <div className="flex items-center gap-3">
                {flash[q.id] && (
                  <span className="kb-mono text-xs" data-testid="question-flash" style={{ color: flash[q.id]!.startsWith('ERROR') ? 'var(--kb-accent)' : 'var(--kb-green)' }}>
                    {flash[q.id]}
                  </span>
                )}
                <button
                  type="button"
                  data-testid="question-resynthesize"
                  disabled={!llm || busy[q.id]}
                  title={llm ? `Re-synthesize with ${llm}` : 'Configure an in-app LLM in Settings'}
                  onClick={() => void resynthesize(q)}
                  className="kb-mono text-xs px-3 py-1.5 rounded font-semibold disabled:opacity-40 flex items-center gap-2"
                  style={{ background: 'var(--kb-accent)', color: '#09090b' }}
                >
                  {busy[q.id] && <span className="kb-pulse inline-block w-1.5 h-1.5 rounded-full" style={{ background: '#09090b' }} />}
                  {busy[q.id] ? 'SYNTHESIZING…' : 'RE-SYNTHESIZE ANSWER ↻'}
                </button>
              </div>
            </div>
          </article>
        ))}
      </div>
    </div>
  );
}
