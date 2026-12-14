import { useMemo, useState } from 'react';
import { ClearSamples } from '../components/ClearSamples';
import { domainMatches, memoryLabel, relativeTime, SOURCE_TYPE_LABEL, statusMeta } from '../lib/format';
import { useApp } from '../store/app';

/**
 * Library — everything you've saved, two ways:
 *  - Topics: the living pages your saves were merged into (what you learned),
 *  - Saved: the original articles / chats / notes, newest first (what you read).
 */
export function LibraryView() {
  const concepts = useApp((s) => s.concepts);
  const sources = useApp((s) => s.sources);
  const radar = useApp((s) => s.radar);
  const tab = useApp((s) => s.libraryTab);
  const setTab = useApp((s) => s.setLibraryTab);
  const domainFilter = useApp((s) => s.domainFilter);
  const setDomainFilter = useApp((s) => s.setDomainFilter);
  const openConcept = useApp((s) => s.openConcept);
  const viewSource = useApp((s) => s.viewSource);
  const openIngest = useApp((s) => s.openIngest);
  const setView = useApp((s) => s.setView);
  const [filter, setFilter] = useState('');

  const q = filter.trim().toLowerCase();
  const topics = useMemo(
    () =>
      concepts
        .filter((c) => domainMatches(c, domainFilter))
        .filter((c) => !q || c.title.toLowerCase().includes(q) || c.delta.toLowerCase().includes(q) || c.domain.toLowerCase().includes(q))
        .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)),
    [concepts, domainFilter, q]
  );
  const saved = useMemo(
    () =>
      sources
        .filter((s) => domainFilter === 'ALL' || s.concepts.some((c) => c.domain === domainFilter))
        .filter((s) => !q || s.title.toLowerCase().includes(q) || s.whySaved.toLowerCase().includes(q) || s.concepts.some((c) => c.title.toLowerCase().includes(q))),
    [sources, domainFilter, q]
  );
  const domains = ['ALL', ...(radar?.domains ?? []).map((d) => d.domain)];

  const tabBtn = (id: 'topics' | 'saved', label: string, count: number) => (
    <button
      type="button"
      data-library-tab={id}
      onClick={() => setTab(id)}
      className="px-3 py-1.5 rounded text-xs"
      style={{
        background: tab === id ? 'var(--kb-surface-2)' : 'transparent',
        color: tab === id ? 'var(--kb-text)' : 'var(--kb-text-3)',
        fontWeight: tab === id ? 600 : 400
      }}
    >
      {label} <span className="kb-mono" style={{ color: 'var(--kb-text-3)' }}>{count}</span>
    </button>
  );

  return (
    <div className="max-w-6xl mx-auto space-y-5" data-testid="library-view">
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-3">
        <div>
          <div className="kb-mono text-xs uppercase tracking-widest" style={{ color: 'var(--kb-accent)' }}>
            LIBRARY
          </div>
          <h1 className="text-xl font-semibold tracking-tight mt-1">Everything you’ve saved</h1>
          <p className="text-sm mt-1" style={{ color: 'var(--kb-text-2)' }}>
            Each thing you save is merged into a <strong>topic</strong> page that grows as you read more about it.
          </p>
        </div>
        <div className="flex items-center gap-2">
          <button
            type="button"
            data-testid="library-map"
            onClick={() => setView('graph')}
            className="kb-mono text-xs px-3 py-1.5 rounded-md border kb-interactive"
            style={{ borderColor: 'var(--kb-border)', color: 'var(--kb-text-2)' }}
          >
            MAP VIEW
          </button>
          <button type="button" onClick={() => openIngest()} className="kb-mono text-xs px-3 py-1.5 rounded-md font-semibold" style={{ background: 'var(--kb-accent)', color: '#09090b' }}>
            + SAVE
          </button>
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-3">
        <div className="inline-flex rounded-md border p-0.5" style={{ background: 'var(--kb-surface)', borderColor: 'var(--kb-border)' }}>
          {tabBtn('topics', 'Topics', concepts.length)}
          {tabBtn('saved', 'Saved', sources.length)}
        </div>
        <input
          data-testid="library-filter"
          value={filter}
          onChange={(e) => setFilter(e.target.value)}
          placeholder="Filter…"
          className="px-3 py-1.5 rounded-md border text-xs outline-none w-48"
          style={{ background: 'var(--kb-surface)', borderColor: 'var(--kb-border)', color: 'var(--kb-text)' }}
        />
        <div className="flex items-center gap-1.5 overflow-x-auto kb-scroll">
          {domains.map((d) => {
            const active = domainFilter === d;
            return (
              <button
                key={d}
                type="button"
                data-library-domain={d}
                onClick={() => setDomainFilter(d)}
                className="kb-mono text-xs px-2.5 py-1 rounded-md border whitespace-nowrap"
                style={{
                  background: active ? 'var(--kb-accent)' : 'transparent',
                  borderColor: active ? 'var(--kb-accent)' : 'var(--kb-border)',
                  color: active ? '#09090b' : 'var(--kb-text-2)'
                }}
              >
                {d}
              </button>
            );
          })}
        </div>
      </div>

      <ClearSamples />

      {tab === 'topics' ? (
        topics.length === 0 ? (
          <Empty onSave={() => openIngest()} filtered={concepts.length > 0} />
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-3">
            {topics.map((c) => {
              const m = statusMeta(c);
              return (
                <article
                  key={c.id}
                  data-library-topic={c.id}
                  onClick={() => openConcept(c.id)}
                  className="kb-card kb-interactive rounded-lg p-4 cursor-pointer flex flex-col justify-between gap-3"
                >
                  <div className="space-y-1.5">
                    <div className="kb-mono text-xs truncate" style={{ color: 'var(--kb-text-3)' }}>
                      {c.domain}
                    </div>
                    <h2 className="text-sm font-semibold leading-snug">{c.title}</h2>
                    {c.delta && (
                      <p className="text-xs leading-relaxed line-clamp-2" style={{ color: 'var(--kb-text-2)' }}>
                        “{c.delta}”
                      </p>
                    )}
                  </div>
                  <div className="flex items-center justify-between gap-2 text-xs pt-2 border-t" style={{ borderColor: 'var(--kb-border)' }}>
                    <span className="kb-mono" style={{ color: 'var(--kb-text-3)' }}>
                      {c.sourceCount} source{c.sourceCount === 1 ? '' : 's'}
                    </span>
                    <span className="flex items-center gap-1.5 truncate" style={{ color: m.color }}>
                      <span className="w-1.5 h-1.5 rounded-full shrink-0" style={{ background: m.color }} />
                      <span className="truncate">{memoryLabel(c)}</span>
                    </span>
                  </div>
                </article>
              );
            })}
          </div>
        )
      ) : saved.length === 0 ? (
        <Empty onSave={() => openIngest()} filtered={sources.length > 0} />
      ) : (
        <div className="kb-card rounded-lg">
          {saved.map((s) => (
            <div key={s.id} data-library-source={s.id} className="px-4 py-3 border-t first:border-t-0 flex items-start justify-between gap-4" style={{ borderColor: 'var(--kb-border)' }}>
              <div className="min-w-0 space-y-1">
                <button type="button" onClick={() => viewSource(s.id)} className="text-sm font-medium text-left hover:underline">
                  {s.title}
                </button>
                {s.whySaved && (
                  <p className="text-xs" style={{ color: 'var(--kb-text-2)' }}>
                    <span style={{ color: 'var(--kb-text-3)' }}>Why: </span>
                    {s.whySaved}
                  </p>
                )}
                {s.concepts.length > 0 && (
                  <div className="flex flex-wrap items-center gap-1 pt-0.5">
                    <span className="text-xs" style={{ color: 'var(--kb-text-3)' }}>
                      In:
                    </span>
                    {s.concepts.map((c) => (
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
              <div className="kb-mono text-xs text-right shrink-0 space-y-0.5" style={{ color: 'var(--kb-text-3)' }}>
                <div>{SOURCE_TYPE_LABEL[s.sourceType]}</div>
                <div>{relativeTime(s.capturedAt)}</div>
                {s.originUrl && (
                  <a href={s.originUrl} target="_blank" rel="noreferrer" className="underline" style={{ color: 'var(--kb-text-2)' }}>
                    original ↗
                  </a>
                )}
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

function Empty({ onSave, filtered }: { onSave: () => void; filtered: boolean }) {
  return (
    <div className="kb-card rounded-lg p-8 text-center space-y-3">
      <p className="text-sm" style={{ color: 'var(--kb-text-2)' }}>
        {filtered ? 'Nothing matches this filter.' : 'Your library is empty. Save the first thing you read and it shows up here.'}
      </p>
      {!filtered && (
        <button type="button" onClick={onSave} className="px-4 py-2 rounded-md kb-mono text-xs font-semibold" style={{ background: 'var(--kb-accent)', color: '#09090b' }}>
          + SAVE SOMETHING
        </button>
      )}
    </div>
  );
}
