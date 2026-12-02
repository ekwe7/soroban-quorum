import { useId, useRef, type ReactNode } from "react";
import { useDialogFocus } from "./useDialogFocus";

export interface ConfirmModalProps {
  isOpen: boolean;
  title: string;
  onClose: () => void;
  onConfirm: () => void;
  confirmLabel?: string;
  cancelLabel?: string;
  confirmVariant?: "primary" | "danger";
  isConfirming?: boolean;
  preventClose?: boolean;
  children: ReactNode;
}

export function ConfirmModal({
  isOpen,
  title,
  onClose,
  onConfirm,
  confirmLabel = "Confirm",
  cancelLabel = "Cancel",
  confirmVariant = "primary",
  isConfirming = false,
  preventClose = false,
  children,
}: ConfirmModalProps) {
  const modalDialogRef = useRef<HTMLElement | null>(null);
  const headingId = useId();
  const isDismissBlocked = preventClose || isConfirming;

  useDialogFocus({
    isOpen,
    preventClose: isDismissBlocked,
    onClose,
    dialogRef: modalDialogRef,
  });

  if (!isOpen) {
    return null;
  }

  return (
    <div
      className="modal-backdrop"
      onClick={(clickEvent) => {
        if (clickEvent.target === clickEvent.currentTarget && !isDismissBlocked) {
          onClose();
        }
      }}
    >
      <style>{CONFIRM_MODAL_STYLES}</style>
      <section
        ref={modalDialogRef}
        className="modal-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby={headingId}
        tabIndex={-1}
      >
        <div className="modal-header">
          <h2 id={headingId} className="text-section-title">
            {title}
          </h2>
          <button
            type="button"
            className="btn btn-ghost modal-close-button"
            onClick={onClose}
            disabled={isDismissBlocked}
            aria-label={`Close ${title}`}
          >
            Close
          </button>
        </div>

        <div className="modal-body text-body">{children}</div>

        <div className="modal-footer">
          <button
            type="button"
            className="btn btn-secondary"
            onClick={onClose}
            disabled={isDismissBlocked}
          >
            {cancelLabel}
          </button>
          <button
            type="button"
            className={confirmVariant === "danger" ? "btn btn-danger" : "btn btn-primary"}
            onClick={onConfirm}
            disabled={isConfirming}
          >
            {isConfirming && <span className="btn-spinner" aria-hidden="true" />}
            <span>{confirmLabel}</span>
          </button>
        </div>
      </section>
    </div>
  );
}

const CONFIRM_MODAL_STYLES = `
.modal-backdrop {
  position: fixed;
  inset: 0;
  background-color: rgba(15, 23, 42, 0.5);
  z-index: var(--z-backdrop);
  display: flex;
  align-items: center;
  justify-content: center;
  padding: var(--space-4);
}

.modal-dialog {
  width: 100%;
  max-width: 560px;
  min-width: 0;
  background-color: var(--bg-surface);
  border: 1px solid var(--border-default);
  border-radius: var(--radius-card);
  padding: var(--space-6);
  z-index: var(--z-modal);
  display: flex;
  flex-direction: column;
  gap: var(--space-4);
}

.modal-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--space-3);
}

.modal-close-button {
  min-height: 32px;
  padding: var(--space-1) var(--space-3);
}

.modal-body {
  display: flex;
  flex-direction: column;
  gap: var(--space-3);
}

.modal-footer {
  display: flex;
  align-items: center;
  justify-content: flex-end;
  gap: var(--space-3);
  padding-top: var(--space-2);
}
`;
