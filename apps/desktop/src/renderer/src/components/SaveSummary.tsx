import type { IngestUiResult } from '../../../shared/api';
import { whenLabel } from '../lib/format';
import { useApp } from '../store/app';

/**
 * What just happened after a save, in plain language. This card is the main
 * teaching moment of the app: source → topics → review questions → a date.
 */
export function SaveSummary({ result, onAnother, onDone }: { result: IngestUiResult; onAnother?: () => void; onDone?: () => void }) {
  const openConcept = useApp((s) => s.openConcept);
  const setView = useApp((s) => s.setView);

  if (!result.ok)
    return (
      <div className="rounded-lg p-3.5 border text-sm space-y-1" style={{ borderColor: 'var(--kb-accent-border)', background: 'var(--kb-accent-soft)' }} data-testid="ingest-error">
        <div className="font-semibold" style={{ color: 'var(--kb-accent)' }}>
          Couldn’t save that
        </div>
        <div className="text-xs" style={{ color: 'var(--kb-text-2)' }}>
          {result.error}
        </div>
      </div>
    );

  const titles = result.conceptTitles ?? {};
  const merged = result.merged ?? [];
  const created = result.created ?? [];
  const drills = result.drillsAdded?.length ?? 0;
  const preview = result.status === 'preview';
  const captured = result.status === 'captured';
  const first = [...merged, ...created][0];

  const chip = (id: string, tag: 'new' | 'updated') => (
    <button
      key={id}
      type="button"
      data-result-concept={id}
      onClick={() => openConcept(id)}
      className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md border text-xs kb-interactive"
      style={{ borderColor: 'var(--kb-border-strong)', color: 'var(--kb-text)' }}
    >
      <span className="font-medium">{titles[id] ?? id}</span>
      <span className="kb-mono" style={{ color: tag === 'new' ? 'var(--kb-green)' : 'var(--kb-accent)' }}>
        {tag === 'new' ? 'NEW' : 'UPDATED'}
      </span>
    </button>
  );

  return (
    <div className="rounded-lg p-4 border space-y-3" style={{ borderColor: 'rgba(52,211,153,0.35)', background: 'var(--kb-green-soft)' }} data-testid="ingest-result">
      <div className="flex items-start gap-2.5">
        <span className="kb-mono text-sm font-bold mt-px" style={{ color: 'var(--kb-green)' }}>
          ✓
        </span>
        <div className="min-w-0">
          <div className="text-sm font-semibold" style={{ color: 'var(--kb-text)' }}>
            {preview ? 'Preview ready (nothing was written)' : 'Saved'}
            {result.title ? <span style={{ color: 'var(--kb-text-2)' }}> · “{result.title}”</span> : null}
          </div>
          {captured && (
            <div className="text-xs mt-0.5" style={{ color: 'var(--kb-text-2)' }}>
              Kept the full text. Connect an AI model in Settings and future saves will also be summarised into topics with review questions.
            </div>
          )}
        </div>
      </div>

      {(merged.length > 0 || created.length > 0) && (
        <div className="space-y-1.5 pl-6">
          <div className="text-xs" style={{ color: 'var(--kb-text-2)' }}>
            {preview ? 'Would add it to' : 'Added to'} {merged.length + created.length === 1 ? 'this topic' : 'these topics'}:
          </div>
          <div className="flex flex-wrap gap-1.5">
            {merged.map((id) => chip(id, 'updated'))}
            {created.map((id) => chip(id, 'new'))}
          </div>
        </div>
      )}

      {drills > 0 && !preview && (
        <div className="pl-6 text-xs" style={{ color: 'var(--kb-text-2)' }} data-testid="ingest-drills">
          <span className="font-semibold" style={{ color: 'var(--kb-text)' }}>
            {drills} review question{drills === 1 ? '' : 's'}
          </span>{' '}
          created so you don’t forget it ·{' '}
          {whenLabel(result.firstReviewAt) === 'now' ? (
            <>
              <span style={{ color: 'var(--kb-accent)' }}>first review: today</span>
            </>
          ) : (
            <>
              first review <span style={{ color: 'var(--kb-accent)' }}>{whenLabel(result.firstReviewAt)}</span>
            </>
          )}
        </div>
      )}

      {result.questionsLinked && result.questionsLinked.length > 0 && (
        <div className="pl-6 text-xs" style={{ color: 'var(--kb-text-2)' }}>
          Also new evidence for {result.questionsLinked.length} of your open question{result.questionsLinked.length === 1 ? '' : 's'} —{' '}
          <button type="button" className="underline" style={{ color: 'var(--kb-accent)' }} onClick={() => setView('questions')}>
            see what changed
          </button>
        </div>
      )}

      {result.warnings?.map((w, i) => (
        <div key={i} className="pl-6 text-xs" style={{ color: 'var(--kb-amber)' }}>
          ! {w}
        </div>
      ))}

      <div className="pl-6 flex flex-wrap gap-2 pt-1">
        {first && (
          <button
            type="button"
            data-testid="save-open-topic"
            onClick={() => openConcept(first)}
            className="px-3 py-1.5 rounded-md kb-mono text-xs font-semibold"
            style={{ background: 'var(--kb-accent)', color: '#09090b' }}
          >
            OPEN TOPIC →
          </button>
        )}
        {onAnother && (
          <button type="button" data-testid="save-another" onClick={onAnother} className="px-3 py-1.5 rounded-md border kb-mono text-xs kb-interactive" style={{ borderColor: 'var(--kb-border-strong)' }}>
            SAVE ANOTHER
          </button>
        )}
        {onDone && (
          <button type="button" onClick={onDone} className="px-3 py-1.5 rounded-md border kb-mono text-xs kb-interactive" style={{ borderColor: 'var(--kb-border)', color: 'var(--kb-text-2)' }}>
            DONE
          </button>
        )}
      </div>
    </div>
  );
}
