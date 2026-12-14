import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import type { AppPrefs } from '../../../shared/api';
import { SaveSummary } from '../components/SaveSummary';
import { api } from '../lib/api';
import { greeting, minutesFor, relativeTime, shortcutLabel, SOURCE_TYPE_LABEL, whenLabel } from '../lib/format';
import { detectInput, KIND_LABEL, useIngest } from '../lib/ingest';
import { dismissOnboarding, hasMilestone, onboardingDismissed, subscribeMilestones } from '../lib/milestones';
import { useApp } from '../store/app';

/**
 * Today — the home screen. It answers one question: "what should I do now?"
 * Review if something is fading; otherwise save what you're reading. Everything
 * else (progress, map, questions, digest) is one click away but never in the way.
 */
export function TodayView() {
  const radar = useApp((s) => s.radar);
  const pulse = useApp((s) => s.pulse);
  const concepts = useApp((s) => s.concepts);
  const sources = useApp((s) => s.sources);
  const questions = useApp((s) => s.questions);
  const setView = useApp((s) => s.setView);
  const openConcept = useApp((s) => s.openConcept);
  const viewSource = useApp((s) => s.viewSource);
  const openLibrary = useApp((s) => s.openLibrary);
  const openDigest = useApp((s) => s.openDigest);

  const [prefs, setPrefs] = useState<AppPrefs | null>(null);
  useEffect(() => {
    void api.prefs.get().then(setPrefs).catch(() => undefined);
  }, []);

  const due = pulse?.dueNow ?? radar?.dueNow ?? 0;
  const dueTopics = useMemo(() => concepts.filter((c) => c.dueNow), [concepts]);
  // What's coming back soon (not yet due) — sets expectations without nagging.
  const upcoming = useMemo(
    () => concepts.filter((c) => !c.dueNow && c.nextDue && c.retention !== null).sort((a, b) => (a.nextDue ?? '').localeCompare(b.nextDue ?? '')).slice(0, 4),
    [concepts]
  );
  const activeQuestions = questions.filter((q) => q.status === 'active');
  const now = new Date();

  return (
    <div className="max-w-5xl mx-auto space-y-6" data-testid="today-view">
      <div>
        <div className="kb-mono text-xs uppercase tracking-widest" style={{ color: 'var(--kb-accent)' }}>
          TODAY // {now.toLocaleDateString(undefined, { weekday: 'short', day: 'numeric', month: 'short' }).toUpperCase()}
        </div>
        <h1 className="text-2xl font-semibold tracking-tight mt-1">{greeting(now)}.</h1>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-5 gap-5">
        <div className="lg:col-span-3 space-y-5">
          <NextStep
            due={due}
            topics={dueTopics.map((c) => c.title)}
            reviewedToday={pulse?.reviewedToday ?? 0}
            nextDueAt={pulse?.nextDueAt ?? null}
            onReview={() => setView('recall')}
          />
          <QuickCapture shortcut={prefs?.captureShortcutActive ? prefs.captureShortcut : null} />

          <section className="space-y-2" data-testid="today-recent">
            <div className="flex items-center justify-between">
              <span className="kb-mono text-xs uppercase tracking-wider" style={{ color: 'var(--kb-text-3)' }}>
                RECENTLY SAVED
              </span>
              {sources.length > 0 && (
                <button type="button" onClick={() => openLibrary('saved')} className="kb-mono text-xs" style={{ color: 'var(--kb-accent)' }}>
                  ALL {sources.length} →
                </button>
              )}
            </div>
            {sources.length === 0 ? (
              <div className="kb-card rounded-lg p-4 text-sm" style={{ color: 'var(--kb-text-3)' }}>
                Nothing yet — what you save shows up here.
              </div>
            ) : (
              <div className="kb-card rounded-lg divide-y" style={{ borderColor: 'var(--kb-border)' }}>
                {sources.slice(0, 5).map((s) => (
                  <div key={s.id} className="px-3.5 py-2.5 flex items-start justify-between gap-3" style={{ borderColor: 'var(--kb-border)' }}>
                    <div className="min-w-0 space-y-1">
                      <button type="button" data-recent-source={s.id} onClick={() => viewSource(s.id)} className="text-sm font-medium text-left hover:underline truncate block max-w-full">
                        {s.title}
                      </button>
                      {s.concepts.length > 0 && (
                        <div className="flex flex-wrap gap-1">
                          {s.concepts.slice(0, 3).map((c) => (
                            <button
                              key={c.id}
                              type="button"
                              onClick={() => openConcept(c.id)}
                              className="kb-mono text-xs px-1.5 py-0.5 rounded border kb-interactive"
                              style={{ borderColor: 'var(--kb-border)', color: 'var(--kb-text-2)' }}
                            >
                              {c.title}
                            </button>
                          ))}
                        </div>
                      )}
                    </div>
                    <span className="kb-mono text-xs shrink-0" style={{ color: 'var(--kb-text-3)' }}>
                      {SOURCE_TYPE_LABEL[s.sourceType]} · {relativeTime(s.capturedAt)}
                    </span>
                  </div>
                ))}
              </div>
            )}
          </section>
        </div>

        <div className="lg:col-span-2 space-y-5">
          <GettingStarted shortcut={prefs?.captureShortcut ?? null} />

          {upcoming.length > 0 && (
            <section className="space-y-2" data-testid="today-upcoming">
              <div className="kb-mono text-xs uppercase tracking-wider" style={{ color: 'var(--kb-text-3)' }}>
                COMING UP NEXT
              </div>
              <div className="space-y-1.5">
                {upcoming.map((c) => (
                  <button
                    key={c.id}
                    type="button"
                    onClick={() => openConcept(c.id)}
                    className="w-full kb-card kb-interactive rounded-lg px-3 py-2 text-left flex items-center justify-between gap-3"
                  >
                    <span className="text-sm truncate">{c.title}</span>
                    <span className="kb-mono text-xs shrink-0" style={{ color: c.status === 'cooling' ? 'var(--kb-amber)' : 'var(--kb-text-3)' }}>
                      {whenLabel(c.nextDue).toUpperCase()}
                    </span>
                  </button>
                ))}
              </div>
            </section>
          )}

          <section className="kb-card rounded-lg p-4 space-y-3" data-testid="today-week">
            <div className="kb-mono text-xs uppercase tracking-wider" style={{ color: 'var(--kb-text-3)' }}>
              THIS WEEK
            </div>
            <div className="grid grid-cols-3 gap-2 text-center">
              <Stat value={radar?.sourcesThisWeek ?? 0} label="saved" />
              <Stat value={pulse?.reviewedToday ?? 0} label="reviewed today" />
              <Stat value={radar?.avgRetention == null ? '—' : `${radar.avgRetention}%`} label="remembered" onClick={() => setView('radar')} />
            </div>
            <div className="space-y-1.5 pt-1">
              {activeQuestions.length > 0 && (
                <button type="button" onClick={() => setView('questions')} className="w-full text-left text-xs flex items-center justify-between gap-2 hover:underline" style={{ color: 'var(--kb-text-2)' }}>
                  <span className="truncate">
                    {activeQuestions.length} open question{activeQuestions.length === 1 ? '' : 's'} you’re working on
                  </span>
                  <span style={{ color: 'var(--kb-accent)' }}>→</span>
                </button>
              )}
              <button
                type="button"
                data-testid="today-digest"
                onClick={() => openDigest(null)}
                className="w-full text-left text-xs flex items-center justify-between gap-2 hover:underline"
                style={{ color: 'var(--kb-text-2)' }}
              >
                <span>Read your weekly digest</span>
                <span style={{ color: 'var(--kb-accent)' }}>→</span>
              </button>
              <button type="button" onClick={() => setView('graph')} className="w-full text-left text-xs flex items-center justify-between gap-2 hover:underline" style={{ color: 'var(--kb-text-2)' }}>
                <span>See how your topics connect</span>
                <span style={{ color: 'var(--kb-accent)' }}>→</span>
              </button>
            </div>
          </section>
        </div>
      </div>
    </div>
  );
}

function Stat({ value, label, onClick }: { value: number | string; label: string; onClick?: () => void }) {
  return (
    <div onClick={onClick} className={`rounded-md py-2 ${onClick ? 'cursor-pointer kb-interactive' : ''}`} style={{ background: 'var(--kb-surface-2)' }}>
      <div className="kb-mono text-lg font-semibold">{value}</div>
      <div className="text-xs" style={{ color: 'var(--kb-text-3)' }}>
        {label}
      </div>
    </div>
  );
}

/** The single most useful thing to do right now. */
function NextStep(props: { due: number; topics: string[]; reviewedToday: number; nextDueAt: string | null; onReview: () => void }) {
  const { due, topics, reviewedToday, nextDueAt, onReview } = props;
  if (due > 0) {
    const named = topics.slice(0, 2).join(', ') + (topics.length > 2 ? ` and ${topics.length - 2} more` : '');
    return (
      <section className="kb-accent-card rounded-xl p-5 space-y-3" data-testid="today-next" data-state="review">
        <div className="kb-mono text-xs uppercase tracking-wider" style={{ color: 'var(--kb-accent)' }}>
          NEXT STEP
        </div>
        <div>
          <h2 className="text-lg font-semibold">
            {due} card{due === 1 ? '' : 's'} ready to review
          </h2>
          <p className="text-sm mt-1" style={{ color: 'var(--kb-text-2)' }}>
            About {minutesFor(due)} min{named ? ` · ${named}` : ''}. Explaining it from memory now is what makes it stick.
          </p>
        </div>
        <button
          type="button"
          data-testid="today-start-review"
          onClick={onReview}
          className="px-4 py-2 rounded-md kb-mono text-xs font-semibold"
          style={{ background: 'var(--kb-accent)', color: '#09090b' }}
        >
          START REVIEW →
        </button>
      </section>
    );
  }
  return (
    <section className="kb-card rounded-xl p-5 flex items-start gap-3" data-testid="today-next" data-state="clear">
      <span className="kb-mono text-base font-bold" style={{ color: 'var(--kb-green)' }}>
        ✓
      </span>
      <div>
        <h2 className="text-lg font-semibold">{reviewedToday > 0 ? 'Done for today' : 'Nothing to review right now'}</h2>
        <p className="text-sm mt-1" style={{ color: 'var(--kb-text-2)' }}>
          {reviewedToday > 0 ? `You reviewed ${reviewedToday} card${reviewedToday === 1 ? '' : 's'} today. ` : ''}
          {nextDueAt ? `Next review ${whenLabel(nextDueAt)}.` : 'Save something you’re reading and review questions will appear here.'}
        </p>
      </div>
    </section>
  );
}

/** Save without opening anything: paste, (optionally) say why, press enter. */
function QuickCapture({ shortcut }: { shortcut: string | null }) {
  const openIngest = useApp((s) => s.openIngest);
  const [text, setText] = useState('');
  const [why, setWhy] = useState('');
  const { run, running, result, reset, currentStep } = useIngest();
  const ref = useRef<HTMLTextAreaElement>(null);
  const kind = detectInput(text, null);

  const save = async (): Promise<void> => {
    if (kind === 'empty' || running) return;
    const res = await run({ kind, text, filePath: null, why });
    if (res.ok) {
      setText('');
      setWhy('');
    }
  };

  if (result && !running) {
    return (
      <section data-testid="quick-capture">
        <SaveSummary
          result={result}
          onAnother={() => {
            reset();
            setTimeout(() => ref.current?.focus(), 0);
          }}
        />
      </section>
    );
  }

  return (
    <section className="kb-card rounded-xl p-4 space-y-2.5" data-testid="quick-capture">
      <div className="flex items-center justify-between">
        <span className="kb-mono text-xs uppercase tracking-wider" style={{ color: 'var(--kb-text-3)' }}>
          SAVE WHAT YOU’RE READING
        </span>
        {kind !== 'empty' && (
          <span className="kb-mono text-xs px-1.5 py-0.5 rounded" style={{ background: 'var(--kb-accent-soft)', color: 'var(--kb-accent)' }}>
            {KIND_LABEL[kind]}
          </span>
        )}
      </div>
      <textarea
        ref={ref}
        data-testid="quick-capture-input"
        value={text}
        disabled={running}
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => {
          // A link saves on ↵; longer text needs ⌘↵ so new lines still work.
          if (e.key === 'Enter' && (e.metaKey || e.ctrlKey || (kind === 'link' && !e.shiftKey))) {
            e.preventDefault();
            void save();
          }
        }}
        rows={text.includes('\n') ? 5 : 1}
        placeholder="Paste a link or any text you’ve read…"
        className="w-full px-3 py-2.5 rounded-md border text-sm outline-none resize-none kb-scroll"
        style={{ background: 'var(--kb-bg)', borderColor: 'var(--kb-border-strong)', color: 'var(--kb-text)' }}
      />
      {kind !== 'empty' && (
        <input
          data-testid="quick-capture-why"
          value={why}
          disabled={running}
          onChange={(e) => setWhy(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              e.preventDefault();
              void save();
            }
          }}
          placeholder="Why does this matter to you? (optional)"
          className="w-full px-3 py-2 rounded-md border text-sm outline-none"
          style={{ background: 'var(--kb-bg)', borderColor: 'var(--kb-border)', color: 'var(--kb-text)' }}
        />
      )}
      <div className="flex items-center justify-between gap-3">
        <span className="text-xs" style={{ color: 'var(--kb-text-3)' }}>
          {running ? (
            <span className="flex items-center gap-2" style={{ color: 'var(--kb-text-2)' }}>
              <span className="kb-pulse inline-block w-1.5 h-1.5 rounded-full" style={{ background: 'var(--kb-accent)' }} />
              {currentStep ?? 'Starting'}…
            </span>
          ) : (
            <>
              Or drop a file anywhere ·{' '}
              <button type="button" className="underline" onClick={() => openIngest()}>
                more options
              </button>
              {shortcut ? <> · <span className="kb-mono">{shortcutLabel(shortcut)}</span> saves your clipboard from any app</> : null}
            </>
          )}
        </span>
        <button
          type="button"
          data-testid="quick-capture-save"
          disabled={kind === 'empty' || running}
          onClick={() => void save()}
          className="px-4 py-1.5 rounded-md kb-mono text-xs font-semibold disabled:opacity-40 shrink-0"
          style={{ background: 'var(--kb-accent)', color: '#09090b' }}
        >
          {running ? 'SAVING…' : 'SAVE'}
        </button>
      </div>
    </section>
  );
}

/** A short first-week checklist that teaches the loop by doing it. Hides itself when done. */
function GettingStarted({ shortcut }: { shortcut: string | null }) {
  const info = useApp((s) => s.info);
  const pulse = useApp((s) => s.pulse);
  const concepts = useApp((s) => s.concepts);
  const setView = useApp((s) => s.setView);
  const openIngest = useApp((s) => s.openIngest);
  const openConcept = useApp((s) => s.openConcept);
  // Re-render when a milestone is reached anywhere in the app.
  const version = useSyncExternalStore(subscribeMilestones, () => [hasMilestone('saved'), hasMilestone('noted'), hasMilestone('reviewed'), hasMilestone('captured'), onboardingDismissed()].join());

  const steps = useMemo(
    () => [
      {
        id: 'saved',
        label: 'Save something you’ve read',
        hint: 'A link, an article, notes or an AI chat.',
        done: hasMilestone('saved'),
        action: () => openIngest()
      },
      {
        id: 'reviewed',
        label: 'Do your first review',
        hint: 'Explain a topic from memory — takes a couple of minutes.',
        done: hasMilestone('reviewed') || (pulse?.reviewedToday ?? 0) > 0,
        action: () => setView('recall')
      },
      {
        id: 'noted',
        label: 'Add a note in your own words',
        hint: 'Open a topic and write what clicked. The AI never rewrites it.',
        done: hasMilestone('noted'),
        action: () => concepts[0] && openConcept(concepts[0].id)
      },
      {
        id: 'llm',
        label: 'Connect an AI model',
        hint: 'Turns saves into topic summaries, review questions and answers.',
        done: Boolean(info?.llm.chat),
        action: () => setView('settings')
      },
      {
        id: 'captured',
        label: shortcut ? `Save from any app with ${shortcutLabel(shortcut)}` : 'Save from any app',
        hint: 'Copy a link or text anywhere, press the shortcut — done.',
        done: hasMilestone('captured'),
        action: () => setView('settings')
      }
    ],
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [version, info, pulse, concepts, shortcut]
  );
  const doneCount = steps.filter((s) => s.done).length;
  if (onboardingDismissed() || doneCount === steps.length) return null;

  return (
    <section className="kb-card rounded-xl p-4 space-y-3" data-testid="getting-started">
      <div className="flex items-center justify-between">
        <span className="kb-mono text-xs uppercase tracking-wider" style={{ color: 'var(--kb-text-3)' }}>
          GETTING STARTED · {doneCount}/{steps.length}
        </span>
        <button type="button" data-testid="getting-started-hide" onClick={dismissOnboarding} className="kb-mono text-xs" style={{ color: 'var(--kb-text-3)' }}>
          HIDE
        </button>
      </div>
      <div className="flex items-center gap-1.5 text-xs" style={{ color: 'var(--kb-text-2)' }} data-testid="how-it-works">
        <span className="px-2 py-1 rounded" style={{ background: 'var(--kb-surface-2)' }}>
          Save
        </span>
        <span style={{ color: 'var(--kb-text-3)' }}>→</span>
        <span className="px-2 py-1 rounded" style={{ background: 'var(--kb-surface-2)' }}>
          it’s merged into topics
        </span>
        <span style={{ color: 'var(--kb-text-3)' }}>→</span>
        <span className="px-2 py-1 rounded" style={{ background: 'var(--kb-surface-2)' }}>
          short reviews keep it
        </span>
      </div>
      <div className="h-1 rounded-full overflow-hidden" style={{ background: 'var(--kb-surface-2)' }}>
        <div className="h-full rounded-full" style={{ width: `${(doneCount / steps.length) * 100}%`, background: 'var(--kb-accent)' }} />
      </div>
      <ul className="space-y-1">
        {steps.map((s) => (
          <li key={s.id}>
            <button
              type="button"
              data-step={s.id}
              data-done={s.done ? '1' : '0'}
              disabled={s.done}
              onClick={s.action}
              className="w-full text-left px-2 py-1.5 rounded-md flex items-start gap-2.5 kb-interactive disabled:cursor-default"
            >
              <span
                className="mt-0.5 w-4 h-4 shrink-0 rounded-full border flex items-center justify-center kb-mono"
                style={{
                  borderColor: s.done ? 'var(--kb-green)' : 'var(--kb-border-strong)',
                  background: s.done ? 'var(--kb-green-soft)' : 'transparent',
                  color: 'var(--kb-green)',
                  fontSize: 10
                }}
              >
                {s.done ? '✓' : ''}
              </span>
              <span className="min-w-0">
                <span className="text-sm block" style={{ color: s.done ? 'var(--kb-text-3)' : 'var(--kb-text)', textDecoration: s.done ? 'line-through' : undefined }}>
                  {s.label}
                </span>
                {!s.done && (
                  <span className="text-xs block" style={{ color: 'var(--kb-text-3)' }}>
                    {s.hint}
                  </span>
                )}
              </span>
            </button>
          </li>
        ))}
      </ul>
      {!hasMilestone('saved') && concepts.length > 0 && (
        <p className="text-xs pt-1 border-t" style={{ color: 'var(--kb-text-3)', borderColor: 'var(--kb-border)' }}>
          New vaults start with a few sample topics so you can try a review right away. Your own saves join them.
        </p>
      )}
    </section>
  );
}

