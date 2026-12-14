import { useEffect, useMemo, useRef, useState } from 'react';
import type { SearchHit, SearchResponse } from '../../../shared/api';
import { api } from '../lib/api';
import { renderHighlighted } from '../lib/inline';
import { useApp } from '../store/app';
import { Modal } from './Modal';

const TYPE_LABEL: Record<string, string> = { concept: 'CONCEPT', source: 'SOURCE', question: 'QUESTION' };

/** ⌘K hybrid search (FTS5 BM25 + embeddings fused with RRF in the main process). */
export function SearchPalette() {
  const close = useApp((s) => s.setSearchOpen);
  const openConcept = useApp((s) => s.openConcept);
  const viewSource = useApp((s) => s.viewSource);
  const setView = useApp((s) => s.setView);
  const concepts = useApp((s) => s.concepts);
  const askAbout = useApp((s) => s.askAbout);

  const [query, setQuery] = useState('');
  const [response, setResponse] = useState<SearchResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [cursor, setCursor] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);
  const seq = useRef(0);

  useEffect(() => inputRef.current?.focus(), []);

  useEffect(() => {
    const q = query.trim();
    if (!q) {
      setResponse(null);
      setError(null);
      return;
    }
    const id = ++seq.current;
    const timer = setTimeout(() => {
      api
        .search(q, { limit: 12 })
        .then((r) => {
          if (id === seq.current) {
            setResponse(r);
            setError(null);
            setCursor(0);
          }
        })
        .catch((err: Error) => id === seq.current && setError(err.message));
    }, 120);
    return () => clearTimeout(timer);
  }, [query]);

  // Empty query → most recently updated concepts.
  const hits: SearchHit[] = useMemo(() => {
    if (response) return response.hits;
    return [...concepts]
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
      .slice(0, 8)
      .map((c) => ({
        entityType: 'concept',
        entityId: c.id,
        title: c.title,
        domain: c.domain,
        kind: c.kind,
        filePath: `concepts/${c.id}.md`,
        snippet: c.delta,
        score: 0,
        ftsRank: null,
        vectorRank: null,
        similarity: null
      }));
  }, [response, concepts]);

  const pick = (hit: SearchHit | undefined): void => {
    if (!hit) return;
    if (hit.entityType === 'concept') openConcept(hit.entityId);
    else if (hit.entityType === 'source') viewSource(hit.entityId);
    else {
      setView('questions');
      close(false);
    }
  };

  return (
    <Modal onClose={() => close(false)} top testId="search-palette">
      <div className="flex items-center gap-3 px-4 py-3 border-b" style={{ background: 'var(--kb-surface)', borderColor: 'var(--kb-border)' }}>
        <svg className="w-4 h-4 shrink-0" style={{ color: 'var(--kb-accent)' }} fill="none" stroke="currentColor" viewBox="0 0 24 24">
          <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M21 21l-4.35-4.35M10.5 18a7.5 7.5 0 100-15 7.5 7.5 0 000 15z" />
        </svg>
        <input
          ref={inputRef}
          data-testid="search-input"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'ArrowDown') {
              e.preventDefault();
              setCursor((c) => Math.min(c + 1, hits.length - 1));
            } else if (e.key === 'ArrowUp') {
              e.preventDefault();
              setCursor((c) => Math.max(c - 1, 0));
            } else if (e.key === 'Enter') {
              e.preventDefault();
              // ⌘↵ (or ↵ with nothing found) hands the query to Ask.
              if (query.trim() && (e.metaKey || e.ctrlKey || hits.length === 0)) askAbout(query.trim());
              else pick(hits[cursor]);
            }
          }}
          placeholder="Search concepts, your takes, raw HTML sources, or open questions..."
          className="w-full bg-transparent outline-none text-sm"
          style={{ color: 'var(--kb-text)' }}
        />
        <span
          className="kb-mono text-xs px-2 py-0.5 rounded border shrink-0"
          title={response?.warning}
          style={{ borderColor: 'var(--kb-border)', color: response?.warning ? 'var(--kb-amber)' : 'var(--kb-text-3)' }}
        >
          {!response ? 'BM25 + EMBED' : response.mode === 'hybrid' ? 'BM25 + EMBED' : response.mode === 'bm25' ? 'BM25' : 'EMBED'}
        </span>
        <button
          type="button"
          onClick={() => close(false)}
          className="kb-mono text-xs px-2 py-1 rounded border"
          style={{ borderColor: 'var(--kb-border)', color: 'var(--kb-text-2)' }}
        >
          ESC
        </button>
      </div>
      <div className="overflow-y-auto kb-scroll p-2 space-y-1 max-h-[26rem]" style={{ background: 'var(--kb-bg)' }} data-testid="search-results">
        {error && (
          <div className="p-3 kb-mono text-xs" style={{ color: 'var(--kb-accent)' }}>
            {error}
          </div>
        )}
        {query.trim() && (
          <button
            type="button"
            data-testid="search-ask"
            onClick={() => askAbout(query.trim())}
            className="w-full text-left px-3 py-2.5 rounded-lg border flex items-center justify-between gap-3 kb-interactive"
            style={{ background: 'var(--kb-accent-soft)', borderColor: 'var(--kb-accent-border)' }}
          >
            <span className="text-sm truncate">
              <span className="kb-mono text-xs mr-2" style={{ color: 'var(--kb-accent)' }}>
                ASK
              </span>
              “{query.trim()}”
            </span>
            <span className="kb-mono text-xs shrink-0" style={{ color: 'var(--kb-text-3)' }}>
              {window.foundry.platform === 'darwin' ? '⌘↵' : 'Ctrl ↵'}
            </span>
          </button>
        )}
        {!response && hits.length > 0 && (
          <div className="px-2 pt-1 pb-1 kb-mono text-xs" style={{ color: 'var(--kb-text-3)' }}>
            RECENTLY UPDATED
          </div>
        )}
        {hits.length === 0 && !error ? (
          <div className="p-6 text-center kb-mono text-xs" style={{ color: 'var(--kb-text-3)' }}>
            Nothing matches yet — try asking instead.
          </div>
        ) : (
          hits.map((hit, i) => (
            <button
              key={`${hit.entityType}:${hit.entityId}`}
              type="button"
              data-search-hit={hit.entityId}
              onMouseEnter={() => setCursor(i)}
              onClick={() => pick(hit)}
              className="w-full text-left p-3 rounded-lg border flex items-start justify-between gap-3"
              style={{
                background: i === cursor ? 'var(--kb-surface-hover)' : 'var(--kb-surface)',
                borderColor: i === cursor ? 'var(--kb-border-strong)' : 'var(--kb-border)'
              }}
            >
              <div className="min-w-0">
                <div className="text-sm font-medium truncate" style={{ color: 'var(--kb-text)' }}>
                  {hit.title}
                </div>
                <div className="text-xs line-clamp-2 mt-0.5" style={{ color: 'var(--kb-text-2)' }}>
                  {renderHighlighted(hit.snippet)}
                </div>
              </div>
              <div className="text-right shrink-0 kb-mono text-xs space-y-0.5">
                <div style={{ color: 'var(--kb-accent)' }}>{response ? hit.score.toFixed(3) : TYPE_LABEL[hit.entityType]}</div>
                {response && <div style={{ color: 'var(--kb-text-2)' }}>{TYPE_LABEL[hit.entityType]}</div>}
                <div style={{ color: 'var(--kb-text-3)' }}>{hit.domain}</div>
              </div>
            </button>
          ))
        )}
      </div>
      <div
        className="px-4 py-2 border-t kb-mono text-xs flex items-center justify-between"
        style={{ background: 'var(--kb-surface)', borderColor: 'var(--kb-border)', color: 'var(--kb-text-3)' }}
      >
        <span>↑↓ navigate · ↵ open · ⌘↵ ask · esc close</span>
        <span>{response?.warning ? 'embedder offline → BM25 fallback' : 'RRF k=60'}</span>
      </div>
    </Modal>
  );
}
