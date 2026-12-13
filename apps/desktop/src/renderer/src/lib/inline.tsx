import { Fragment, type ReactNode } from 'react';

/**
 * Minimal, safe inline Markdown for synthesis bullets: **bold**, *em*, `code`,
 * [[concept-links]] and [S#] citation chips. Produces React nodes (never HTML strings).
 */

export interface InlineHandlers {
  onCitation?: (label: string) => void;
  onWikiLink?: (slug: string) => void;
}

const TOKEN = /(\*\*[^*]+\*\*|`[^`]+`|\[\[[^\]]+\]\]|\[S\d+\](?:\s*\[S\d+\])*|\*[^*\s][^*]*\*)/g;

export function renderInline(text: string, handlers: InlineHandlers = {}): ReactNode {
  const parts = text.split(TOKEN);
  return parts.map((part, i) => {
    if (!part) return null;
    if (part.startsWith('**') && part.endsWith('**')) return <strong key={i}>{part.slice(2, -2)}</strong>;
    if (part.startsWith('`') && part.endsWith('`')) return <code key={i} className="kb-inline-code">{part.slice(1, -1)}</code>;
    if (part.startsWith('[[')) {
      const inner = part.slice(2, -2);
      const [slug, label] = inner.split('|');
      return (
        <button
          key={i}
          type="button"
          onClick={() => handlers.onWikiLink?.(slug!.trim())}
          className="underline decoration-dotted underline-offset-2"
          style={{ color: 'var(--kb-accent)' }}
        >
          {label ?? slug}
        </button>
      );
    }
    if (part.startsWith('[S')) {
      const labels = part.match(/S\d+/g) ?? [];
      return (
        <Fragment key={i}>
          {labels.map((label) => (
            <button
              key={label}
              type="button"
              data-citation={label}
              onClick={() => handlers.onCitation?.(label)}
              className="kb-mono text-xs px-1.5 py-0.5 rounded ml-1"
              style={{ background: 'var(--kb-surface-2)', color: 'var(--kb-text-2)' }}
            >
              [{label}]
            </button>
          ))}
        </Fragment>
      );
    }
    if (part.startsWith('*') && part.endsWith('*') && part.length > 2) return <em key={i}>{part.slice(1, -1)}</em>;
    return <Fragment key={i}>{part}</Fragment>;
  });
}

/** Render search snippets whose matches are wrapped in \u0002 … \u0003 by the main process. */
export function renderHighlighted(snippet: string): ReactNode {
  return snippet.split(/(\u0002[^\u0003]*\u0003)/g).map((part, i) =>
    part.startsWith('\u0002') ? (
      <mark key={i} className="kb-mark">
        {part.slice(1, -1)}
      </mark>
    ) : (
      <Fragment key={i}>{part}</Fragment>
    )
  );
}
