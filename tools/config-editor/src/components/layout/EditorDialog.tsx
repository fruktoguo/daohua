import { useId, useLayoutEffect, useRef, type ReactNode } from 'react';

interface EditorDialogProps {
  title: string;
  summary: ReactNode;
  action: ReactNode;
  onClose: () => void;
  children: ReactNode;
}

/** 两个只读工具窗共用浏览器模态层，关闭时恢复触发按钮的焦点，长内容在窗内独立滚动。 */
export function EditorDialog({ title, summary, action, onClose, children }: EditorDialogProps) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  useLayoutEffect(() => {
    const dialog = dialogRef.current!;
    dialog.showModal();
    return () => dialog.close();
  }, []);

  return (
    <dialog
      ref={dialogRef}
      aria-labelledby={titleId}
      className="editor-dialog m-auto rounded-2xl bg-zinc-950 text-zinc-100 border border-zinc-700 shadow-2xl overflow-hidden"
      onCancel={event => {
        event.preventDefault();
        onClose();
      }}
      onClick={event => {
        if (event.target !== event.currentTarget) return;
        const { left, right, top, bottom } = event.currentTarget.getBoundingClientRect();
        if (event.clientX < left || event.clientX > right || event.clientY < top || event.clientY > bottom) onClose();
      }}
    >
      <div className="editor-dialog-heading bg-zinc-900/60 border-b border-zinc-800">
        <h2 id={titleId} className="text-sm font-bold">{title}</h2>
        <button type="button" onClick={onClose} aria-label="关闭"
          className="editor-dialog-close text-zinc-300 hover:text-white rounded-lg hover:bg-zinc-800">✕</button>
        <div className="editor-dialog-actions">{summary}{action}</div>
      </div>
      <div className="editor-dialog-body overflow-y-auto overscroll-contain flex flex-col gap-4 text-sm">
        {children}
      </div>
    </dialog>
  );
}
