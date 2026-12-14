import { useEffect, useRef, useState } from 'react';
import type { IngestMode, IngestStep, IngestTraceEvent, IngestUiResult } from '../../../shared/api';
import { api } from './api';
import { markMilestone } from './milestones';

export type DetectedKind = 'link' | 'chat' | 'text' | 'file' | 'empty';

const URL_RE = /^https?:\/\/\S+$/i;
const CHAT_RE = /^(user|human|me|you|assistant|claude|chatgpt|gpt|ai|model)\s*:/im;

/** One box takes anything: a link, an AI chat transcript or plain text. */
export function detectInput(text: string, filePath: string | null): DetectedKind {
  if (filePath) return 'file';
  const t = text.trim();
  if (!t) return 'empty';
  if (URL_RE.test(t)) return 'link';
  const speakerLines = t.split('\n').filter((l) => CHAT_RE.test(l)).length;
  return speakerLines >= 2 ? 'chat' : 'text';
}

export const KIND_LABEL: Record<DetectedKind, string> = {
  link: 'LINK',
  chat: 'AI CHAT',
  text: 'TEXT / NOTES',
  file: 'FILE',
  empty: ''
};

/** Plain-language progress for each pipeline step. */
export const STEP_LABEL: Record<IngestStep, string> = {
  extract: 'Reading it',
  snapshot: 'Keeping a copy',
  candidates: 'Finding related topics',
  plan: 'Working out what’s new',
  apply: 'Updating your topics',
  write: 'Writing notes',
  index: 'Making it searchable',
  embed: 'Making it searchable',
  commit: 'Saving a version'
};

export interface IngestInput {
  kind: DetectedKind;
  text: string;
  filePath: string | null;
  /** Overrides auto-detection for pasted text. */
  textKind?: 'text' | 'chat';
  title?: string;
  why?: string;
  dryRun?: boolean;
}

/** Runs the real ingest pipeline and streams its trace. Shared by the Save modal and Today's quick capture. */
export function useIngest() {
  const [running, setRunning] = useState(false);
  const [trace, setTrace] = useState<IngestTraceEvent[]>([]);
  const [result, setResult] = useState<IngestUiResult | null>(null);
  const runId = useRef<string | null>(null);

  useEffect(
    () =>
      api.ingest.onTrace((msg) => {
        if (msg.runId === runId.current) setTrace((t) => [...t, msg.event]);
      }),
    []
  );

  const run = async (input: IngestInput): Promise<IngestUiResult> => {
    const id = `run-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    runId.current = id;
    setTrace([]);
    setResult(null);
    setRunning(true);
    const mode: IngestMode = input.kind === 'file' ? 'file' : input.kind === 'link' ? 'url' : 'text';
    let res: IngestUiResult;
    try {
      res = await api.ingest.run({
        runId: id,
        mode,
        ...(mode === 'file' && input.filePath ? { filePath: input.filePath } : {}),
        ...(mode === 'url' ? { url: input.text.trim() } : {}),
        ...(mode === 'text' ? { text: input.text, textKind: input.textKind ?? (input.kind === 'chat' ? 'chat' : 'text') } : {}),
        ...(input.title?.trim() ? { title: input.title.trim() } : {}),
        ...(input.why?.trim() ? { userTake: input.why.trim() } : {}),
        ...(input.dryRun ? { dryRun: true } : {})
      });
    } catch (err) {
      res = { ok: false, error: (err as Error).message.replace(/^Error invoking remote method '[^']+': /, '') };
    }
    if (res.ok && res.status !== 'preview') markMilestone('saved');
    setResult(res);
    setRunning(false);
    return res;
  };

  const reset = (): void => {
    runId.current = null;
    setTrace([]);
    setResult(null);
  };

  const current = trace.length ? trace[trace.length - 1] : null;
  return { run, running, trace, result, reset, currentStep: current ? STEP_LABEL[current.step] : null };
}
