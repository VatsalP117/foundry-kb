import { useEffect, useMemo, useState } from 'react';
import type { RawSourceResult } from '../../../shared/api';
import { api } from '../lib/api';
import { sanitizeArticleHtml } from '../lib/sanitize';
import { useApp } from '../store/app';

/**
 * Immutable source reader. Archived raw HTML renders ONLY inside
 * `<iframe sandbox="" srcDoc={sanitizedHtml}>`; otherwise the clean extracted
 * Markdown is shown as plain text.
 */
export function RawSourceFrame({ sourceId, height = 520 }: { sourceId: string; height?: number }) {
  const theme = useApp((s) => s.theme);
  const [raw, setRaw] = useState<RawSourceResult | null | undefined>(undefined);
  const [mode, setMode] = useState<'html' | 'text'>('html');

  useEffect(() => {
    let alive = true;
    setRaw(undefined);
    api.sources
      .raw(sourceId)
      .then((r) => alive && setRaw(r))
      .catch(() => alive && setRaw(null));
    return () => {
      alive = false;
    };
  }, [sourceId]);

  const srcDoc = useMemo(() => (raw?.html ? sanitizeArticleHtml(raw.html, theme) : null), [raw, theme]);

  if (raw === undefined)
    return (
      <div className="kb-mono text-xs p-4" style={{ color: 'var(--kb-text-3)' }}>
        Loading snapshot…
      </div>
    );
  if (raw === null)
    return (
      <div className="kb-mono text-xs p-4" style={{ color: 'var(--kb-accent)' }}>
        Source file not found in vault.
      </div>
    );

  const showHtml = srcDoc !== null && mode === 'html';
  return (
    <div className="space-y-2">
      <div className="flex items-center justify-between gap-2 kb-mono text-xs" style={{ color: 'var(--kb-text-3)' }}>
        <span className="truncate">
          {raw.html ? 'raw/ snapshot · sandboxed · scripts & remote resources stripped' : 'clean extracted text'}
        </span>
        <span className="flex items-center gap-2 shrink-0">
          {raw.originUrl && (
            <a href={raw.originUrl} target="_blank" rel="noreferrer" style={{ color: 'var(--kb-accent)' }}>
              ORIGIN ↗
            </a>
          )}
          {srcDoc !== null && (
            <button
              type="button"
              onClick={() => setMode(mode === 'html' ? 'text' : 'html')}
              className="px-2 py-0.5 rounded border"
              style={{ borderColor: 'var(--kb-border)', color: 'var(--kb-text-2)' }}
            >
              {mode === 'html' ? 'TEXT' : 'HTML'}
            </button>
          )}
        </span>
      </div>
      {showHtml ? (
        <iframe
          title={`Archived snapshot: ${raw.title}`}
          sandbox=""
          srcDoc={srcDoc}
          referrerPolicy="no-referrer"
          className="w-full rounded-md border"
          style={{ height, borderColor: 'var(--kb-border)', background: 'var(--kb-surface)' }}
        />
      ) : (
        <div
          className="rounded-md border p-4 text-xs leading-relaxed whitespace-pre-wrap overflow-y-auto kb-scroll"
          style={{ maxHeight: height, borderColor: 'var(--kb-border)', background: 'var(--kb-bg)', color: 'var(--kb-text-2)' }}
        >
          {raw.markdown || '(empty)'}
        </div>
      )}
    </div>
  );
}
