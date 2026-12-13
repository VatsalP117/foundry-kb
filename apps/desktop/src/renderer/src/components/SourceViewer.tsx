import { useApp } from '../store/app';
import { Modal } from './Modal';
import { RawSourceFrame } from './RawSourceFrame';

/** Standalone immutable-source reader opened from ⌘K source hits. */
export function SourceViewer({ sourceId }: { sourceId: string }) {
  const close = useApp((s) => s.viewSource);
  return (
    <Modal onClose={() => close(null)} width="max-w-4xl" testId="source-viewer">
      <div className="flex items-center justify-between px-4 py-3 border-b" style={{ background: 'var(--kb-surface)', borderColor: 'var(--kb-border)' }}>
        <span className="kb-mono text-xs font-semibold uppercase tracking-wider truncate">sources/{sourceId}.md</span>
        <button
          type="button"
          onClick={() => close(null)}
          className="kb-mono text-xs px-2 py-1 rounded border"
          style={{ borderColor: 'var(--kb-border)', color: 'var(--kb-text-2)' }}
        >
          CLOSE
        </button>
      </div>
      <div className="p-4 overflow-y-auto kb-scroll" style={{ background: 'var(--kb-bg)' }}>
        <RawSourceFrame sourceId={sourceId} height={560} />
      </div>
    </Modal>
  );
}
