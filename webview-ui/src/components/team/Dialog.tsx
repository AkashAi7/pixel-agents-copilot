import { type ReactNode, type RefObject, useEffect, useId } from 'react';

interface Props {
  /** Call `close()` on it to dismiss the dialog and return focus to whatever opened it. */
  dialog: RefObject<HTMLDialogElement | null>;
  title: string;
  onClose: () => void;
  children: ReactNode;
}

export function Dialog({ dialog, title, onClose, children }: Props) {
  const titleId = useId();

  useEffect(() => {
    const element = dialog.current;
    if (!element || element.open) return;
    element.showModal();
    element.querySelector<HTMLElement>('input:checked, input, textarea')?.focus();
  }, [dialog]);

  return (
    <dialog ref={dialog} aria-labelledby={titleId} className="hq-dialog" onClose={onClose}>
      <header className="hq-drawer-head">
        <h2 id={titleId}>{title}</h2>
        <button
          type="button"
          className="hq-icon"
          aria-label={`Close ${title.toLowerCase()}`}
          onClick={() => dialog.current?.close()}
        >
          ×
        </button>
      </header>
      {children}
    </dialog>
  );
}
