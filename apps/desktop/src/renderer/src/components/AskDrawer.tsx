import { useEffect, useRef, useState } from 'react';
import type { AskCitation, AskContextConcept, AskTurn } from '../../../shared/api';
import { api } from '../lib/api';
import { renderMarkdown } from '../lib/markdown';
import { useApp } from '../store/app';

interface Message {
  role: 'user' | 'assistant';
  content: string;
  streaming?: boolean;
  error?: boolean;
  concepts?: AskContextConcept[];
  citations?: AskCitation[];
  saved?: string;
}

const firstSentence = (text: string): string => {
  const clean = text.replace(/\[\[([^\]|]+)(?:\|[^\]]+)?\]\]/g, '$1').replace(/\s*\[S\d+\]/g, '').replace(/^[-*#>\s]+/gm, '');
  return (/^(.{20,280}?[.!?])(\s|$)/s.exec(clean.trim())?.[1] ?? clean.trim().slice(0, 280)).replace(/\s+/g, ' ');
};

/** ⌘J "Ask My Vault" slide-over: streaming RAG chat grounded in the vault. */
export function AskDrawer() {
  const theme = useApp((s) => s.theme);
  const setAskOpen = useApp((s) => s.setAskOpen);
  const openConcept = useApp((s) => s.openConcept);
  const viewSource = useApp((s) => s.viewSource);
  const llm = useApp((s) => s.info?.llm.chat ?? null);
  const askPrefill = useApp((s) => s.askPrefill);

  const [messages, setMessages] = useState<Message[]>([]);
  const [input, setInput] = useState('');
  const [busy, setBusy] = useState(false);
  const [saving, setSaving] = useState<{ index: number; conceptId: string; text: string } | null>(null);
  const runId = useRef('');
  const scroller = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);

  useEffect(() => inputRef.current?.focus(), []);
  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') setAskOpen(false);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [setAskOpen]);
  useEffect(
    () =>
      api.ask.onToken((m) => {
        if (m.runId !== runId.current) return;
        setMessages((ms) => {
          const last = ms[ms.length - 1];
          if (!last?.streaming) return ms;
          return [...ms.slice(0, -1), { ...last, content: last.content + m.text }];
        });
      }),
    []
  );
  useEffect(() => {
    scroller.current?.scrollTo({ top: scroller.current.scrollHeight });
  }, [messages]);

  // A question handed over from ⌘K is asked straight away.
  const prefillSent = useRef<string | null>(null);
  useEffect(() => {
    if (askPrefill && prefillSent.current !== askPrefill) {
      prefillSent.current = askPrefill;
      void send(askPrefill);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [askPrefill]);

  async function send(text?: string): Promise<void> {
    const question = (text ?? input).trim();
    if (!question || busy) return;
    const history: AskTurn[] = messages.filter((m) => !m.error && !m.streaming).map((m) => ({ role: m.role, content: m.content }));
    runId.current = `ask-${Date.now()}`;
    setInput('');
    setBusy(true);
    setMessages((ms) => [...ms, { role: 'user', content: question }, { role: 'assistant', content: '', streaming: true }]);
    const res = await api.ask.run(runId.current, question, history);
    setMessages((ms) => [
      ...ms.slice(0, -1),
      res.ok
        ? { role: 'assistant', content: res.answer ?? '', concepts: res.concepts ?? [], citations: res.citations ?? [] }
        : { role: 'assistant', content: res.error ?? 'Something went wrong.', error: true }
    ]);
    setBusy(false);
  }

  async function save(): Promise<void> {
    if (!saving) return;
    const answer = messages[saving.index];
    const question = messages[saving.index - 1]?.content ?? '';
    const res = await api.ask.saveTakeaway({ conceptId: saving.conceptId, takeaway: saving.text, question, answer: answer?.content ?? '' });
    setMessages((ms) => ms.map((m, i) => (i === saving.index ? { ...m, saved: res.ok ? saving.conceptId : `error: ${res.error ?? 'failed'}` } : m)));
    setSaving(null);
  }

  return (
    <aside
      data-testid="ask-drawer"
      data-theme={theme}
      className="kb-shell fixed right-0 top-11 bottom-0 z-40 w-[460px] max-w-[92vw] border-l flex flex-col shadow-2xl"
      style={{ borderColor: 'var(--kb-border-strong)' }}
    >
      <div className="flex items-center justify-between px-4 py-3 border-b" style={{ borderColor: 'var(--kb-border)', background: 'var(--kb-surface)' }}>
        <div>
          <div className="kb-mono text-xs uppercase tracking-widest" style={{ color: 'var(--kb-accent)' }}>
            ⌘J // ASK YOUR LIBRARY
          </div>
          <div className="kb-mono text-xs mt-0.5" style={{ color: 'var(--kb-text-3)' }}>
            {llm ? `Answers only from what you saved · ${llm}` : 'Connect an AI model in Settings to ask questions'}
          </div>
        </div>
        <div className="flex items-center gap-2">
          {messages.length > 0 && (
            <button type="button" onClick={() => setMessages([])} className="kb-mono text-xs px-2 py-1 rounded border kb-interactive" style={{ borderColor: 'var(--kb-border)', color: 'var(--kb-text-3)' }}>
              CLEAR
            </button>
          )}
          <button type="button" aria-label="Close" onClick={() => setAskOpen(false)} className="kb-mono text-xs px-2 py-1 rounded border kb-interactive" style={{ borderColor: 'var(--kb-border)', color: 'var(--kb-text-2)' }}>
            ESC
          </button>
        </div>
      </div>

      <div ref={scroller} className="flex-1 overflow-y-auto kb-scroll p-4 space-y-4">
        {messages.length === 0 && (
          <div className="space-y-3 pt-6">
            <p className="text-sm" style={{ color: 'var(--kb-text-2)' }}>
              Ask anything. Answers come only from what you’ve saved, with links back to the topic and the original source.
            </p>
            {['When should I pick an LSM-tree over a B-tree?', 'What did I learn about LLM evals?', 'How do my backend concepts connect?'].map((q) => (
              <button key={q} type="button" onClick={() => setInput(q)} className="block w-full text-left kb-card-2 rounded-md px-3 py-2 text-xs kb-interactive" style={{ color: 'var(--kb-text-2)' }}>
                {q}
              </button>
            ))}
          </div>
        )}
        {messages.map((m, i) =>
          m.role === 'user' ? (
            <div key={i} className="flex justify-end">
              <div className="max-w-[85%] rounded-lg px-3 py-2 text-sm" style={{ background: 'var(--kb-surface-2)', border: '1px solid var(--kb-border)' }}>
                {m.content}
              </div>
            </div>
          ) : (
            <div key={i} className="space-y-2" data-testid="ask-answer">
              <div className="space-y-2" style={{ color: m.error ? 'var(--kb-accent)' : 'var(--kb-text)' }}>
                {m.streaming && !m.content && (
                  <span className="kb-mono text-xs flex items-center gap-2" style={{ color: 'var(--kb-text-3)' }}>
                    <span className="kb-pulse inline-block w-1.5 h-1.5 rounded-full" style={{ background: 'var(--kb-accent)' }} />
                    RETRIEVING + THINKING…
                  </span>
                )}
                {renderMarkdown(m.content, {
                  onWikiLink: openConcept,
                  onCitation: (label) => {
                    const c = m.citations?.find((x) => x.label === label);
                    if (c) viewSource(c.sourceId);
                  }
                })}
              </div>
              {!m.streaming && !m.error && m.citations?.some((c) => m.content.includes(`[${c.label}]`)) && (
                <div className="flex flex-wrap gap-1.5" data-testid="ask-citations">
                  {m.citations.filter((c) => m.content.includes(`[${c.label}]`)).map((c) => (
                    <button
                      key={c.label}
                      type="button"
                      onClick={() => viewSource(c.sourceId)}
                      title={c.title}
                      className="kb-mono text-[11px] px-1.5 py-0.5 rounded border kb-interactive max-w-[200px] truncate"
                      style={{ borderColor: 'var(--kb-border)', color: 'var(--kb-text-3)' }}
                    >
                      [{c.label}] {c.title}
                    </button>
                  ))}
                </div>
              )}
              {!m.streaming && !m.error && (m.concepts?.length ?? 0) > 0 && (
                <div className="pt-1">
                  {m.saved ? (
                    <div className="kb-mono text-xs" data-testid="ask-saved" style={{ color: m.saved.startsWith('error') ? 'var(--kb-accent)' : 'var(--kb-green)' }}>
                      {m.saved.startsWith('error') ? m.saved : `✓ SAVED TO [[${m.saved}]] — new chat source + synthesis bullet`}
                    </div>
                  ) : saving?.index === i ? (
                    <div className="kb-card-2 rounded-lg p-3 space-y-2">
                      <div className="kb-mono text-xs" style={{ color: 'var(--kb-text-3)' }}>
                        SAVE TAKEAWAY TO CONCEPT
                      </div>
                      <select
                        value={saving.conceptId}
                        onChange={(e) => setSaving({ ...saving, conceptId: e.target.value })}
                        className="w-full px-2 py-1.5 rounded border kb-mono text-xs outline-none"
                        style={{ background: 'var(--kb-bg)', borderColor: 'var(--kb-border-strong)', color: 'var(--kb-text)' }}
                      >
                        {m.concepts!.map((c) => (
                          <option key={c.id} value={c.id}>
                            {c.title}
                          </option>
                        ))}
                      </select>
                      <textarea
                        rows={3}
                        data-testid="ask-takeaway"
                        value={saving.text}
                        onChange={(e) => setSaving({ ...saving, text: e.target.value })}
                        className="w-full rounded border p-2 text-xs outline-none resize-none"
                        style={{ background: 'var(--kb-bg)', borderColor: 'var(--kb-border-strong)', color: 'var(--kb-text)' }}
                      />
                      <div className="flex justify-end gap-2">
                        <button type="button" onClick={() => setSaving(null)} className="kb-mono text-xs px-2.5 py-1 rounded border kb-interactive" style={{ borderColor: 'var(--kb-border)', color: 'var(--kb-text-3)' }}>
                          CANCEL
                        </button>
                        <button
                          type="button"
                          data-testid="ask-save-confirm"
                          disabled={saving.text.trim().length < 5}
                          onClick={() => void save()}
                          className="kb-mono text-xs px-3 py-1 rounded font-semibold disabled:opacity-40"
                          style={{ background: 'var(--kb-accent)', color: '#09090b' }}
                        >
                          SAVE
                        </button>
                      </div>
                    </div>
                  ) : (
                    <button
                      type="button"
                      data-testid="ask-save"
                      onClick={() => setSaving({ index: i, conceptId: m.concepts![0]!.id, text: firstSentence(m.content) })}
                      className="kb-mono text-xs px-2.5 py-1 rounded border kb-interactive"
                      style={{ borderColor: 'var(--kb-accent-border)', color: 'var(--kb-accent)' }}
                    >
                      + SAVE TAKEAWAY TO CONCEPT
                    </button>
                  )}
                </div>
              )}
            </div>
          )
        )}
      </div>

      <div className="border-t p-3 space-y-2" style={{ borderColor: 'var(--kb-border)', background: 'var(--kb-surface)' }}>
        <textarea
          ref={inputRef}
          data-testid="ask-input"
          rows={2}
          value={input}
          disabled={!llm}
          onChange={(e) => setInput(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.shiftKey) {
              e.preventDefault();
              void send();
            }
          }}
          placeholder={llm ? 'Ask your vault… (↵ to send, ⇧↵ newline)' : 'Configure an LLM provider in 06 / Settings first'}
          className="w-full rounded-lg border p-2.5 text-sm outline-none resize-none disabled:opacity-50"
          style={{ background: 'var(--kb-bg)', borderColor: 'var(--kb-border-strong)', color: 'var(--kb-text)' }}
        />
        <div className="flex items-center justify-between">
          <span className="kb-mono text-[11px]" style={{ color: 'var(--kb-text-3)' }}>
            Top-6 concepts via BM25 + semantic RRF
          </span>
          <button
            type="button"
            data-testid="ask-send"
            disabled={!llm || busy || !input.trim()}
            onClick={() => void send()}
            className="kb-mono text-xs px-3 py-1.5 rounded font-semibold disabled:opacity-40"
            style={{ background: 'var(--kb-accent)', color: '#09090b' }}
          >
            {busy ? 'STREAMING…' : 'ASK →'}
          </button>
        </div>
      </div>
    </aside>
  );
}
