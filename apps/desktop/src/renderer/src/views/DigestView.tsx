import { useEffect, useState } from 'react';
import type { Digest, DigestSummary } from '../../../shared/api';
import { api } from '../lib/api';
import { renderMarkdown } from '../lib/markdown';
import { useApp } from '../store/app';

/** Weekly Synthesis Digest: generate + reader (digests/YYYY-Www.md). */
export function DigestView() {
  const digestId = useApp((s) => s.digestId);
  const openDigest = useApp((s) => s.openDigest);
  const openConcept = useApp((s) => s.openConcept);
  const revision = useApp((s) => s.revision);
  const llm = useApp((s) => s.info?.llm.chat ?? null);

  const [list, setList] = useState<DigestSummary[] | null>(null);
  const [digest, setDigest] = useState<Digest | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    void api.digests.list().then((l) => alive && setList(l));
    return () => {
      alive = false;
    };
  }, [revision]);

  const currentId = digestId ?? list?.[0]?.id ?? null;
  useEffect(() => {
    let alive = true;
    if (!currentId) {
      setDigest(null);
      return;
    }
    void api.digests.get(currentId).then((d) => alive && setDigest(d));
    return () => {
      alive = false;
    };
  }, [currentId, revision]);

  async function generate(): Promise<void> {
    setBusy(true);
    setError(null);
    const res = await api.digests.generate();
    setBusy(false);
    if (!res.ok) setError(res.error ?? 'failed');
    else {
      openDigest(res.id ?? null);
      setList(await api.digests.list());
    }
  }

  return (
    <div className="max-w-5xl mx-auto space-y-5" data-testid="digest-view">
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-3">
        <div>
          <div className="kb-mono text-xs uppercase tracking-widest" style={{ color: 'var(--kb-accent)' }}>
            EXPLORE // WEEKLY DIGEST
          </div>
          <h1 className="text-xl font-semibold tracking-tight mt-1">What you learned this week</h1>
          <p className="text-sm mt-1" style={{ color: 'var(--kb-text-2)' }}>
            A one-page recap of the week: highlights, links between subjects, blind spots and a small project to try.
          </p>
        </div>
        <div className="flex items-center gap-3">
          {error && (
            <span className="kb-mono text-xs max-w-xs" style={{ color: 'var(--kb-accent)' }}>
              {error}
            </span>
          )}
          <button
            type="button"
            data-testid="digest-generate"
            disabled={!llm || busy}
            title={llm ? `Generate with ${llm}` : 'Configure an in-app LLM in Settings'}
            onClick={() => void generate()}
            className="kb-mono text-xs px-3 py-1.5 rounded font-semibold disabled:opacity-40 flex items-center gap-2"
            style={{ background: 'var(--kb-accent)', color: '#09090b' }}
          >
            {busy && <span className="kb-pulse inline-block w-1.5 h-1.5 rounded-full" style={{ background: '#09090b' }} />}
            {busy ? 'SYNTHESIZING…' : "GENERATE THIS WEEK'S DIGEST"}
          </button>
        </div>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
        <div className="lg:col-span-3 kb-card rounded-lg p-3 space-y-1 self-start">
          <div className="kb-mono text-xs uppercase px-1.5 pb-1" style={{ color: 'var(--kb-text-3)' }}>
            ARCHIVE ({list?.length ?? 0})
          </div>
          {list?.length === 0 && (
            <div className="kb-mono text-xs px-1.5 py-2" style={{ color: 'var(--kb-text-3)' }}>
              No digests yet.
            </div>
          )}
          {list?.map((d) => {
            const active = d.id === currentId;
            return (
              <button
                key={d.id}
                type="button"
                onClick={() => openDigest(d.id)}
                className="w-full text-left px-2 py-1.5 rounded border"
                style={{ background: active ? 'var(--kb-surface-2)' : 'transparent', borderColor: active ? 'var(--kb-border-strong)' : 'transparent' }}
              >
                <div className="kb-mono text-xs" style={{ color: active ? 'var(--kb-accent)' : 'var(--kb-text-3)' }}>
                  {d.id}
                </div>
                <div className="text-xs truncate" style={{ color: 'var(--kb-text-2)' }}>
                  {d.title}
                </div>
              </button>
            );
          })}
        </div>

        <article className="lg:col-span-9 kb-card rounded-lg p-6 space-y-3" data-testid="digest-reader">
          {digest ? (
            <>
              <div className="kb-mono text-xs" style={{ color: 'var(--kb-text-3)' }}>
                {digest.id} · {digest.week_start} → {digest.week_end} · {digest.concepts.length} CONCEPTS · {digest.sources.length} SOURCES
              </div>
              <h2 className="text-lg font-semibold">{digest.title}</h2>
              <div className="space-y-2.5" style={{ color: 'var(--kb-text-2)' }}>
                {renderMarkdown(digest.body, { onWikiLink: openConcept })}
              </div>
            </>
          ) : (
            <div className="kb-mono text-xs py-10 text-center" style={{ color: 'var(--kb-text-3)' }}>
              Generate a digest to see cross-domain connections, blind spots and a mini-project for the week.
            </div>
          )}
        </article>
      </div>
    </div>
  );
}
