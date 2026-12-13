import { useEffect, type ReactNode } from 'react';
import { useApp } from '../store/app';

/** Factory-style modal: blurred backdrop, hairline frame, Esc / backdrop click to close. */
export function Modal(props: { onClose: () => void; children: ReactNode; width?: string; testId?: string; top?: boolean }) {
  const theme = useApp((s) => s.theme);
  const { onClose } = props;
  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);
  return (
    <div
      className={`fixed inset-0 z-50 kb-backdrop flex justify-center ${props.top ? 'items-start pt-[12vh]' : 'items-center'}`}
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        data-testid={props.testId}
        role="dialog"
        aria-modal="true"
        className={`kb-shell rounded-xl border overflow-hidden shadow-2xl w-[94vw] ${props.width ?? 'max-w-2xl'} max-h-[84vh] flex flex-col`}
        data-theme={theme}
        style={{ borderColor: 'var(--kb-border-strong)' }}
      >
        {props.children}
      </div>
    </div>
  );
}
