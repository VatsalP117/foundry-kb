import { useApp } from '../store/app';
import { renderInline } from '../lib/inline';

/** 03 / 04 / 05 ship in Phase 5. Until then show the real data they will be built on. */
export function PhaseFiveView({ view }: { view: 'graph' | 'recall' | 'questions' }) {
  const concepts = useApp((s) => s.concepts);
  const questions = useApp((s) => s.questions);
  const openConcept = useApp((s) => s.openConcept);
  const header = { graph: '03 // DOMAIN DAG', recall: '04 // DAILY RECALL', questions: '05 // OPEN QUESTIONS' }[view];
  const title = {
    graph: 'Prerequisite graph across domains',
    recall: 'Feynman recall with FSRS-5 scheduling',
    questions: 'Open questions & evidence boards'
  }[view];

  const due = concepts.filter((c) => c.dueNow);

  return (
    <div className="space-y-5 max-w-5xl mx-auto" data-testid={`${view}-view`}>
      <div>
        <div className="kb-mono text-xs uppercase tracking-widest" style={{ color: 'var(--kb-accent)' }}>
          {header}
        </div>
        <h1 className="text-xl font-semibold tracking-tight mt-1">{title}</h1>
      </div>
      <div className="kb-card-2 rounded-lg p-3 kb-mono text-xs" style={{ color: 'var(--kb-text-3)' }}>
        This view ships in Phase 5. Below is the live data it will use.
      </div>

      {view === 'recall' && (
        <div className="space-y-2">
          {due.length === 0 && (
            <div className="kb-card rounded-lg p-4 kb-mono text-xs" style={{ color: 'var(--kb-text-3)' }}>
              Nothing due.
            </div>
          )}
          {due.map((c) => (
            <button
              key={c.id}
              type="button"
              onClick={() => openConcept(c.id)}
              className="w-full kb-card kb-interactive rounded-lg p-3 flex items-center justify-between text-left"
            >
              <span className="text-sm">{c.title}</span>
              <span className="kb-mono text-xs" style={{ color: 'var(--kb-accent)' }}>
                {c.retention}% · DUE
              </span>
            </button>
          ))}
        </div>
      )}

      {view === 'questions' && (
        <div className="space-y-3">
          {questions.map((q) => (
            <div key={q.id} className="kb-card rounded-lg p-4 space-y-2">
              <div className="flex items-center justify-between gap-2">
                <span className="text-sm font-semibold">{q.title}</span>
                <span className="kb-mono text-xs shrink-0" style={{ color: 'var(--kb-text-3)' }}>
                  {q.status.toUpperCase()} · {q.confidence}%
                </span>
              </div>
              {q.workingAnswer && (
                <p className="text-xs leading-relaxed" style={{ color: 'var(--kb-text-2)' }}>
                  {renderInline(q.workingAnswer)}
                </p>
              )}
              <div className="flex flex-wrap gap-1.5">
                {q.evidence.map((e) => (
                  <button
                    key={e.id}
                    type="button"
                    disabled={!e.exists}
                    onClick={() => openConcept(e.id)}
                    className="kb-mono text-xs px-2 py-0.5 rounded border kb-interactive"
                    style={{ borderColor: 'var(--kb-border)' }}
                  >
                    [[{e.title}]]
                  </button>
                ))}
              </div>
            </div>
          ))}
        </div>
      )}

      {view === 'graph' && (
        <div className="kb-card rounded-lg p-4 grid grid-cols-1 md:grid-cols-3 gap-3">
          {(['foundations', 'internals', 'applied'] as const).map((layer) => (
            <div key={layer} className="space-y-1.5">
              <div className="kb-mono text-xs uppercase" style={{ color: 'var(--kb-text-3)' }}>
                {layer}
              </div>
              {concepts
                .filter((c) => c.layer === layer)
                .map((c) => (
                  <button
                    key={c.id}
                    type="button"
                    onClick={() => openConcept(c.id)}
                    className="w-full text-left kb-card-2 kb-interactive rounded px-2.5 py-1.5 text-xs"
                  >
                    {c.title}
                  </button>
                ))}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
