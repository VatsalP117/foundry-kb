import type { ReactNode } from 'react';
import { renderInline, type InlineHandlers } from './inline';

/**
 * Block-level Markdown for digests and chat answers: headings, bullet and
 * numbered lists, quotes and paragraphs. Produces React nodes only (no HTML strings).
 */
export function renderMarkdown(text: string, handlers: InlineHandlers = {}): ReactNode {
  const lines = text.replace(/\r\n/g, '\n').split('\n');
  const out: ReactNode[] = [];
  let list: { ordered: boolean; items: string[] } | null = null;
  let para: string[] = [];

  const flushPara = (): void => {
    if (para.length) {
      out.push(
        <p key={out.length} className="text-sm leading-relaxed">
          {renderInline(para.join(' '), handlers)}
        </p>
      );
      para = [];
    }
  };
  const flushList = (): void => {
    if (!list) return;
    const items = list.items.map((item, i) => (
      <li key={i} className="leading-relaxed">
        {renderInline(item, handlers)}
      </li>
    ));
    out.push(
      list.ordered ? (
        <ol key={out.length} className="list-decimal pl-5 space-y-1 text-sm">
          {items}
        </ol>
      ) : (
        <ul key={out.length} className="list-disc pl-5 space-y-1 text-sm">
          {items}
        </ul>
      )
    );
    list = null;
  };

  for (const raw of lines) {
    const line = raw.trimEnd();
    const heading = /^(#{1,4})\s+(.+)$/.exec(line);
    const bullet = /^\s*[-*]\s+(.+)$/.exec(line);
    const numbered = /^\s*\d+[.)]\s+(.+)$/.exec(line);
    const quote = /^>\s?(.*)$/.exec(line);
    if (heading) {
      flushPara();
      flushList();
      out.push(
        <h3 key={out.length} className="kb-mono text-xs uppercase tracking-wider pt-2" style={{ color: 'var(--kb-accent)' }}>
          {heading[2]}
        </h3>
      );
    } else if (bullet || numbered) {
      flushPara();
      const ordered = Boolean(numbered);
      if (list && list.ordered !== ordered) flushList();
      list ??= { ordered, items: [] };
      list.items.push((bullet ?? numbered)![1]!);
    } else if (quote) {
      flushPara();
      flushList();
      out.push(
        <blockquote key={out.length} className="border-l-2 pl-3 text-sm italic" style={{ borderColor: 'var(--kb-border-strong)', color: 'var(--kb-text-2)' }}>
          {renderInline(quote[1] ?? '', handlers)}
        </blockquote>
      );
    } else if (!line.trim()) {
      flushPara();
      flushList();
    } else {
      flushList();
      para.push(line.trim());
    }
  }
  flushPara();
  flushList();
  return out;
}
