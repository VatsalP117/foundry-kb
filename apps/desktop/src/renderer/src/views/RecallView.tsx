import { useEffect, useRef, useState } from 'react';
import type { FeynmanGrade, RecallCard, RecallRating, RecallReviewResult } from '../../../shared/api';
import { api } from '../lib/api';
import { useApp } from '../store/app';

const RATINGS: Array<{ id: RecallRating; label: string; color: string }> = [
  { id: 'again', label: 'AGAIN', color: 'var(--kb-accent)' },
  { id: 'hard', label: 'HARD', color: 'var(--kb-amber)' },
  { id: 'good', label: 'GOOD', color: 'var(--kb-green)' },
  { id: 'easy', label: 'EASY', color: 'var(--kb-blue)' }
];

const fmtDays = (d: number): string => (d < 1 ? `${Math.max(1, Math.round(d * 24 * 60))}m` : `${Math.round(d * 10) / 10}d`);

type Phase = 'answer' | 'grading' | 'graded' | 'reviewed';

/** 04 // FSRS + FEYNMAN DAILY RECALL */
export function RecallView() {
  const recallDrillIds = useApp((s) => s.recallDrillIds);
  const setView = useApp((s) => s.setView);
  const openConcept = useApp((s) => s.openConcept);
  const llm = useApp((s) => s.info?.llm.chat ?? null);

  const [queue, setQueue] = useState<RecallCard[] | null>(null);
  const [index, setIndex] = useState(0);
  const [answer, setAnswer] = useState('');
  const [phase, setPhase] = useState<Phase>('answer');
  const [stream, setStream] = useState('');
  const [grade, setGrade] = useState<FeynmanGrade | null>(null);
  const [gradeError, setGradeError] = useState<string | null>(null);
  const [showRubric, setShowRubric] = useState(false);
  const [review, setReview] = useState<RecallReviewResult | null>(null);
  const [results, setResults] = useState<RecallReviewResult[]>([]);
  const [busy, setBusy] = useState(false);
  const runId = useRef('');

  // Snapshot the queue when the session starts; reviewed cards leave the due
  // list, so refetching mid-session would skip cards.
  useEffect(() => {
    let alive = true;
    setQueue(null);
    setIndex(0);
    setResults([]);
    resetCard();
    const load = recallDrillIds
      ? Promise.all(recallDrillIds.map((id) => api.recall.card(id))).then((cards) => cards.filter((c): c is RecallCard => c !== null))
      : api.recall.queue();
    void load.then((cards) => alive && setQueue(cards));
    return () => {
      alive = false;
    };
  }, [recallDrillIds]);

  useEffect(
    () =>
      api.recall.onToken((m) => {
        if (m.runId === runId.current) setStream((s) => (s + m.text).slice(-600));
      }),
    []
  );

  function resetCard(): void {
    setAnswer('');
    setPhase('answer');
    setStream('');
    setGrade(null);
    setGradeError(null);
    setShowRubric(false);
    setReview(null);
  }

  const card = queue?.[index];

  async function evaluate(): Promise<void> {
    if (!card || !answer.trim() || phase === 'grading') return;
    runId.current = `${card.drillId}-${Date.now()}`;
    setPhase('grading');
    setStream('');
    setGradeError(null);
    const res = await api.recall.grade(runId.current, card.drillId, answer);
    if (res.ok && res.grade) {
      setGrade(res.grade);
    } else {
      setGradeError(res.error ?? 'grading failed');
      setShowRubric(true);
    }
    setPhase('graded');
  }

  async function rate(rating: RecallRating): Promise<void> {
    if (!card || busy) return;
    setBusy(true);
    try {
      const r = await api.recall.review(card.drillId, rating, grade?.conciseCorrection || undefined);
      setReview(r);
      setResults((rs) => [...rs, r]);
      setPhase('reviewed');
    } finally {
      setBusy(false);
    }
  }

  function next(): void {
    resetCard();
    setIndex((i) => i + 1);
  }

  const header = (
    <div className="flex items-end justify-between gap-3">
      <div>
        <div className="kb-mono text-xs uppercase tracking-widest" style={{ color: 'var(--kb-accent)' }}>
          04 // FSRS + FEYNMAN DAILY RECALL
        </div>
        <h1 className="text-xl font-semibold tracking-tight mt-1">Explain From Memory — No Trivia</h1>
      </div>
      {queue && card && (
        <span className="kb-mono text-xs px-2.5 py-1 rounded border" style={{ borderColor: 'var(--kb-border)', color: 'var(--kb-text-2)' }} data-testid="recall-counter">
          CARD {index + 1} / {queue.length}
        </span>
      )}
    </div>
  );

  if (!queue) {
    return (
      <div className="max-w-3xl mx-auto space-y-5" data-testid="recall-view">
        {header}
        <div className="kb-mono text-xs" style={{ color: 'var(--kb-text-3)' }}>
          Loading queue…
        </div>
      </div>
    );
  }

  if (!card) {
    const avgBefore = results.length ? results.reduce((s, r) => s + r.stabilityBefore, 0) / results.length : 0;
    const avgAfter = results.length ? results.reduce((s, r) => s + r.stabilityAfter, 0) / results.length : 0;
    return (
      <div className="max-w-2xl mx-auto py-12 text-center space-y-4" data-testid="recall-view">
        <div
          className="inline-flex items-center justify-center w-12 h-12 rounded-xl kb-mono text-lg font-bold"
          style={{ background: 'var(--kb-green-soft)', color: 'var(--kb-green)', border: '1px solid rgba(52,211,153,0.35)' }}
        >
          ✓
        </div>
        <h1 className="text-xl font-semibold" data-testid="recall-done">
          {results.length ? 'Daily Recall Complete' : 'Nothing Due Right Now'}
        </h1>
        <p className="text-sm" style={{ color: 'var(--kb-text-2)' }}>
          {results.length
            ? `${results.length} card${results.length === 1 ? '' : 's'} re-tested and rescheduled with FSRS. Average stability ${avgBefore.toFixed(1)}d → ${avgAfter.toFixed(1)}d.`
            : 'Every drill is inside its review interval. Come back when the Radar shows decaying concepts.'}
        </p>
        <div className="flex justify-center gap-3 pt-2">
          <button
            type="button"
            onClick={() => setView('radar')}
            className="px-4 py-2 rounded-md kb-mono text-xs font-semibold"
            style={{ background: 'var(--kb-accent)', color: '#09090b' }}
          >
            BACK TO RADAR
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="max-w-3xl mx-auto space-y-5" data-testid="recall-view">
      {header}

      <div className="kb-card rounded-xl p-5 sm:p-6 space-y-5">
        <div className="flex flex-wrap items-center justify-between gap-2 pb-3 border-b" style={{ borderColor: 'var(--kb-border)' }}>
          <div className="flex items-center gap-2 min-w-0">
            <span className="kb-mono text-xs px-2 py-0.5 rounded shrink-0" style={{ background: 'var(--kb-accent-soft)', color: 'var(--kb-accent)' }}>
              {card.domain}
            </span>
            <button type="button" onClick={() => openConcept(card.conceptId)} className="text-sm font-semibold truncate hover:underline text-left">
              {card.conceptTitle}
            </button>
          </div>
          <span className="kb-mono text-xs" style={{ color: 'var(--kb-text-3)' }}>
            {card.isNew ? 'NEW CARD' : `Recall: ${card.retention}% · Stability: ${card.stabilityDays}d · Interval: ${card.intervalDays}d`}
          </span>
        </div>

        <div className="space-y-2">
          <div className="kb-mono text-xs uppercase" style={{ color: 'var(--kb-text-3)' }}>
            CONCEPTUAL PROMPT
          </div>
          <p className="text-base font-medium leading-relaxed" data-testid="recall-prompt">
            {card.prompt}
          </p>
        </div>

        <div className="space-y-2.5">
          <div className="flex items-center justify-between">
            <label htmlFor="recallTextarea" className="kb-mono text-xs uppercase" style={{ color: 'var(--kb-text-3)' }}>
              YOUR 2-SENTENCE EXPLANATION
            </label>
            <button type="button" onClick={() => setShowRubric((v) => !v)} className="kb-mono text-xs underline" style={{ color: 'var(--kb-accent)' }}>
              {showRubric ? 'Hide rubric' : 'Show rubric'}
            </button>
          </div>
          <textarea
            id="recallTextarea"
            data-testid="recall-answer"
            rows={4}
            value={answer}
            disabled={phase !== 'answer'}
            onChange={(e) => setAnswer(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
                e.preventDefault();
                void evaluate();
              }
            }}
            placeholder="Type your rough explanation from memory — the in-app LLM grades conceptual understanding, not exact wording..."
            className="w-full rounded-lg border p-3 text-sm outline-none resize-none"
            style={{ background: 'var(--kb-bg)', borderColor: 'var(--kb-border-strong)', color: 'var(--kb-text)' }}
          />
          {showRubric && (
            <ul className="kb-card-2 rounded-lg p-3 space-y-1 text-xs" style={{ color: 'var(--kb-text-2)' }} data-testid="recall-rubric">
              {card.rubric.map((r, i) => (
                <li key={i}>• {r}</li>
              ))}
            </ul>
          )}
        </div>

        {phase === 'answer' && (
          <div className="flex items-center justify-between gap-3">
            <span className="kb-mono text-xs" style={{ color: 'var(--kb-text-3)' }}>
              {llm ? `Graded via in-app LLM · ${llm} · ⌘↵` : 'No in-app LLM · self-grade against the rubric'}
            </span>
            <div className="flex gap-2">
              {!llm && (
                <button
                  type="button"
                  onClick={() => {
                    setShowRubric(true);
                    setPhase('graded');
                  }}
                  className="px-4 py-2 rounded-md border kb-mono text-xs kb-interactive"
                  style={{ borderColor: 'var(--kb-border-strong)' }}
                >
                  SELF-GRADE →
                </button>
              )}
              {llm && (
                <button
                  type="button"
                  data-testid="recall-evaluate"
                  disabled={!answer.trim()}
                  onClick={() => void evaluate()}
                  className="px-4 py-2 rounded-md kb-mono text-xs font-semibold disabled:opacity-40"
                  style={{ background: 'var(--kb-accent)', color: '#09090b' }}
                >
                  EVALUATE EXPLANATION →
                </button>
              )}
            </div>
          </div>
        )}

        {phase === 'grading' && (
          <div className="kb-card-2 rounded-lg p-3 space-y-1.5" data-testid="recall-streaming">
            <div className="kb-mono text-xs flex items-center gap-2" style={{ color: 'var(--kb-accent)' }}>
              <span className="kb-pulse inline-block w-1.5 h-1.5 rounded-full" style={{ background: 'var(--kb-accent)' }} />
              EVALUATING…
            </div>
            <pre className="kb-mono text-[11px] whitespace-pre-wrap break-all max-h-24 overflow-hidden" style={{ color: 'var(--kb-text-3)' }}>
              {stream || ' '}
            </pre>
          </div>
        )}

        {(phase === 'graded' || phase === 'reviewed') && (
          <div className="space-y-3 pt-2 border-t" style={{ borderColor: 'var(--kb-border)' }}>
            {gradeError && (
              <div className="kb-mono text-xs" style={{ color: 'var(--kb-amber)' }}>
                {gradeError}
              </div>
            )}
            {grade && (
              <div className="grid grid-cols-1 md:grid-cols-2 gap-3" data-testid="recall-grade">
                <div className="rounded-lg p-3.5 border space-y-2" style={{ background: 'var(--kb-green-soft)', borderColor: 'rgba(52,211,153,0.3)' }}>
                  <div className="kb-mono text-xs font-semibold" style={{ color: 'var(--kb-green)' }}>
                    ✓ WHAT YOU NAILED
                  </div>
                  <ul className="space-y-1 text-xs">
                    {grade.nailed.length ? grade.nailed.map((n, i) => <li key={i}>• {n}</li>) : <li style={{ color: 'var(--kb-text-3)' }}>—</li>}
                  </ul>
                </div>
                <div className="rounded-lg p-3.5 border space-y-2" style={{ background: 'var(--kb-accent-soft)', borderColor: 'var(--kb-accent-border)' }}>
                  <div className="kb-mono text-xs font-semibold" style={{ color: 'var(--kb-accent)' }}>
                    △ SHARPENER / EDGE CASE
                  </div>
                  <ul className="space-y-1 text-xs">
                    {grade.missed.length ? grade.missed.map((m, i) => <li key={i}>• {m}</li>) : <li style={{ color: 'var(--kb-text-3)' }}>Nothing missed.</li>}
                  </ul>
                </div>
                {grade.conciseCorrection && (
                  <p className="md:col-span-2 text-xs leading-relaxed" style={{ color: 'var(--kb-text-2)' }}>
                    <span className="kb-mono" style={{ color: 'var(--kb-text-3)' }}>
                      REMEMBER:{' '}
                    </span>
                    {grade.conciseCorrection}
                  </p>
                )}
              </div>
            )}

            {phase === 'graded' && (
              <div className="kb-card-2 rounded-lg px-4 py-3 space-y-2.5">
                <div className="kb-mono text-xs" style={{ color: 'var(--kb-text-3)' }}>
                  {grade ? (
                    <>
                      SUGGESTED: <span style={{ color: 'var(--kb-text)' }}>{grade.suggestedRating.toUpperCase()}</span> · OVERRIDE IF YOU DISAGREE
                    </>
                  ) : (
                    'HOW WELL DID YOU RECALL IT?'
                  )}
                </div>
                <div className="grid grid-cols-4 gap-2">
                  {RATINGS.map((r) => {
                    const suggested = grade?.suggestedRating === r.id;
                    return (
                      <button
                        key={r.id}
                        type="button"
                        data-rating={r.id}
                        disabled={busy}
                        onClick={() => void rate(r.id)}
                        className="rounded-md border py-2 kb-mono text-xs kb-interactive flex flex-col items-center gap-0.5"
                        style={{
                          borderColor: suggested ? r.color : 'var(--kb-border-strong)',
                          background: suggested ? 'var(--kb-surface-hover)' : 'transparent',
                          boxShadow: suggested ? `0 0 0 1px ${r.color}` : undefined
                        }}
                      >
                        <span className="font-semibold" style={{ color: r.color }}>
                          {r.label}
                        </span>
                        <span style={{ color: 'var(--kb-text-3)' }}>{fmtDays(card.preview[r.id].days)}</span>
                      </button>
                    );
                  })}
                </div>
              </div>
            )}

            {phase === 'reviewed' && review && (
              <div className="kb-card-2 rounded-lg px-4 py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-3" data-testid="recall-scheduled">
                <div className="kb-mono text-xs">
                  <span style={{ color: 'var(--kb-text-3)' }}>FSRS SCHEDULE UPDATED:</span>
                  <span className="ml-2 font-semibold" style={{ color: 'var(--kb-green)' }}>
                    {review.intervalBefore}d → {fmtDays(review.intervalAfter)}
                  </span>
                  <span className="ml-3" style={{ color: 'var(--kb-text-3)' }}>
                    STABILITY {review.stabilityBefore}d → {review.stabilityAfter}d
                  </span>
                </div>
                <button
                  type="button"
                  data-testid="recall-next"
                  onClick={next}
                  className="px-4 py-1.5 rounded kb-mono text-xs font-semibold"
                  style={{ background: 'var(--kb-accent)', color: '#09090b' }}
                >
                  {index + 1 < queue.length ? 'NEXT DUE CARD →' : 'FINISH SESSION ✓'}
                </button>
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
