import { useState } from 'react';
import type { ClearSamplesUiResult } from '../../../shared/api';
import { api } from '../lib/api';
import { useApp } from '../store/app';

/**
 * "These are sample topics → clear them." Asks once inline (no modal), then
 * removes the seed content. Topics the person has added to are always kept,
 * and the removal is a single Git commit, so it can be undone.
 */
export function ClearSamples({ variant = 'banner' }: { variant?: 'banner' | 'inline' }) {
  const samples = useApp((s) => s.info?.samples);
  const [phase, setPhase] = useState<'idle' | 'confirm' | 'running'>('idle');
  const [result, setResult] = useState<ClearSamplesUiResult | null>(null);

  const removable = samples?.removable ?? 0;
  if (!result && removable === 0) return null;

  const run = async (): Promise<void> => {
    setPhase('running');
    try {
      setResult(await api.clearSamples());
    } catch (err) {
      setResult({ ok: false, error: (err as Error).message });
    }
    setPhase('idle');
  };

  const btn = (label: string, onClick: () => void, primary = false, testId?: string) => (
    <button
      type="button"
      data-testid={testId}
      onClick={onClick}
      disabled={phase === 'running'}
      className="px-3 py-1.5 rounded-md kb-mono text-xs font-semibold shrink-0 disabled:opacity-50"
      style={primary ? { background: 'var(--kb-accent)', color: '#09090b' } : { border: '1px solid var(--kb-border-strong)', color: 'var(--kb-text-2)' }}
    >
      {label}
    </button>
  );

  let body: React.ReactNode;
  if (result) {
    body = (
      <>
        <span className="text-xs" style={{ color: result.ok ? 'var(--kb-green)' : 'var(--kb-accent)' }} data-testid="clear-samples-result">
          {result.ok
            ? `✓ Removed ${result.removed} sample topic${result.removed === 1 ? '' : 's'}.${result.kept ? ` Kept ${result.kept} you’d added your own saves or notes to.` : ''} It’s all yours now.`
            : `Couldn’t remove the samples: ${result.error}`}
        </span>
        {btn('OK', () => setResult(null))}
      </>
    );
  } else if (phase === 'confirm' || phase === 'running') {
    body = (
      <>
        <span className="text-xs" style={{ color: 'var(--kb-text-2)' }}>
          Remove {removable} sample topic{removable === 1 ? '' : 's'} with their sources and review cards? Your own saves stay, and so does any sample topic
          you’ve added to or written notes on. It’s one Git commit, so it can be undone.
        </span>
        <span className="flex gap-2 shrink-0">
          {btn(phase === 'running' ? 'REMOVING…' : 'REMOVE SAMPLES', () => void run(), true, 'clear-samples-confirm')}
          {btn('CANCEL', () => setPhase('idle'))}
        </span>
      </>
    );
  } else {
    body = (
      <>
        <span className="text-xs" style={{ color: 'var(--kb-text-2)' }}>
          {removable} of these topic{removable === 1 ? ' is a sample' : 's are samples'} so you can try the app — e.g. a review — right away.
        </span>
        {btn('CLEAR SAMPLE TOPICS', () => setPhase('confirm'), false, 'clear-samples')}
      </>
    );
  }

  return (
    <div
      data-testid={`samples-${variant}`}
      className={`flex flex-wrap items-center justify-between gap-3 ${variant === 'banner' ? 'rounded-lg border px-4 py-2.5' : 'pt-2 border-t'}`}
      style={variant === 'banner' ? { borderColor: 'var(--kb-border-strong)', background: 'var(--kb-surface)' } : { borderColor: 'var(--kb-border)' }}
    >
      {body}
    </div>
  );
}
