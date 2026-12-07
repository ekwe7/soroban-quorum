import { useEffect, useId, useRef, useState } from "react";
import { useDialogFocus } from "./useDialogFocus";

export interface MutationConfirmModalProps {
  isOpen: boolean;
  walletMutationFunctions: readonly string[];
  isConfirming: boolean;
  onClose: () => void;
  onAcknowledgeAndResubmit: () => void;
}

/**
 * Shown when POST /v1/signing-requests returns a 400 with error.details.walletMutations.
 * Forces explicit operator acknowledgement before resubmitting with allowWalletMutation: true.
 */
export function MutationConfirmModal({
  isOpen,
  walletMutationFunctions,
  isConfirming,
  onClose,
  onAcknowledgeAndResubmit,
}: MutationConfirmModalProps) {
  const [hasCheckedAcknowledgement, setHasCheckedAcknowledgement] = useState(false);
  const modalDialogRef = useRef<HTMLElement | null>(null);
  const headingId = useId();
  const checkboxId = useId();

  useDialogFocus({
    isOpen,
    preventClose: isConfirming,
    onClose,
    dialogRef: modalDialogRef,
  });

  useEffect(() => {
    setHasCheckedAcknowledgement(false);
  }, [isOpen]);

  if (!isOpen) {
    return null;
  }

  return (
    <div
      className="modal-backdrop"
      onClick={(clickEvent) => {
        if (clickEvent.target === clickEvent.currentTarget && !isConfirming) {
          onClose();
        }
      }}
    >
      <style>{MUTATION_CONFIRM_MODAL_STYLES}</style>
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
            Wallet Mutation Detected
          </h2>
          <button
            type="button"
            className="btn btn-ghost modal-close-button"
            onClick={onClose}
            disabled={isConfirming}
            aria-label="Close Wallet Mutation Detected"
          >
            Close
          </button>
        </div>

        <div className="modal-body text-body">
          <div className="banner banner--danger" role="alert">
            <strong>Security Warning — Wallet Mutation Guard</strong>
            <p className="mutation-modal-warning-text">
              This signing request contains authorization entries that will modify the SmartAccount's
              signers, policies, or WASM code. These are irreversible on-chain changes. Proceed only
              if you have explicitly reviewed the transaction payload.
            </p>
          </div>

          <div>
            <p className="text-body mutation-modal-detected-label">
              Detected wallet mutation functions:
            </p>
            <ul className="mutation-modal-function-list" aria-label="Wallet mutation functions">
              {walletMutationFunctions.map((functionName) => (
                <li key={functionName} className="mutation-modal-function-item text-mono-code">
                  {functionName}
                </li>
              ))}
            </ul>
          </div>

          <div className="mutation-modal-checkbox-row">
            <input
              id={checkboxId}
              type="checkbox"
              className="mutation-modal-checkbox"
              checked={hasCheckedAcknowledgement}
              disabled={isConfirming}
              onChange={(changeEvent) =>
                setHasCheckedAcknowledgement(changeEvent.target.checked)
              }
            />
            <label htmlFor={checkboxId} className="text-body mutation-modal-checkbox-label">
              I understand this request modifies SmartAccount signers, policies, or WASM code and I
              have reviewed the transaction payload.
            </label>
          </div>
        </div>

        <div className="modal-footer">
          <button
            type="button"
            className="btn btn-secondary"
            onClick={onClose}
            disabled={isConfirming}
          >
            Cancel
          </button>
          <button
            type="button"
            className="btn btn-danger"
            onClick={onAcknowledgeAndResubmit}
            disabled={!hasCheckedAcknowledgement || isConfirming}
          >
            {isConfirming && <span className="btn-spinner" aria-hidden="true" />}
            <span>Acknowledge &amp; Freeze Request</span>
          </button>
        </div>
      </section>
    </div>
  );
}

const MUTATION_CONFIRM_MODAL_STYLES = `
.mutation-modal-warning-text {
  margin: var(--space-2) 0 0;
  font-size: var(--text-body-size);
  line-height: var(--text-body-line);
}

.mutation-modal-detected-label {
  margin: 0 0 var(--space-2);
}

.mutation-modal-function-list {
  list-style: none;
  margin: 0;
  padding: 0;
  display: flex;
  flex-direction: column;
  gap: var(--space-1);
}

.mutation-modal-function-item {
  background-color: var(--status-danger-bg);
  color: var(--status-danger-fg);
  padding: var(--space-1) var(--space-2);
  border-radius: var(--radius-control);
  display: inline-block;
  width: fit-content;
}

.mutation-modal-checkbox-row {
  display: flex;
  align-items: flex-start;
  gap: var(--space-3);
  padding: var(--space-3);
  background-color: var(--bg-subtle);
  border: 1px solid var(--border-default);
  border-radius: var(--radius-control);
}

.mutation-modal-checkbox {
  margin-top: 2px;
  flex-shrink: 0;
  width: 16px;
  height: 16px;
  accent-color: var(--danger-primary);
  cursor: pointer;
}

.mutation-modal-checkbox:disabled {
  cursor: not-allowed;
}

.mutation-modal-checkbox-label {
  cursor: pointer;
}
`;
