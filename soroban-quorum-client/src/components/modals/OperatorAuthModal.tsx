import { useEffect, useId, useRef, useState, type FormEvent } from "react";
import { useOperatorAuth } from "../../context/OperatorAuthContext";
import { useDialogFocus } from "./useDialogFocus";

const MAX_ACTOR_LABEL_LENGTH = 128;

export function OperatorAuthModal() {
  const {
    isAuthModalOpen,
    isAuthenticated,
    actorLabel,
    setCredentials,
    clearCredentials,
    closeAuthModal,
  } = useOperatorAuth();

  const [tokenInput, setTokenInput] = useState("");
  const [actorLabelInput, setActorLabelInput] = useState(actorLabel);
  const [tokenValidationError, setTokenValidationError] = useState<string | null>(null);

  const modalDialogRef = useRef<HTMLElement | null>(null);
  const headingId = useId();
  const tokenInputId = useId();
  const tokenErrorId = useId();
  const actorLabelInputId = useId();
  const privacyNoticeId = useId();

  useDialogFocus({
    isOpen: isAuthModalOpen,
    preventClose: false,
    onClose: closeAuthModal,
    dialogRef: modalDialogRef,
  });

  useEffect(() => {
    if (isAuthModalOpen) {
      setTokenInput("");
      setActorLabelInput(actorLabel);
      setTokenValidationError(null);
    }
  }, [actorLabel, isAuthModalOpen]);

  if (!isAuthModalOpen) {
    return null;
  }

  function handleFormSubmit(submitEvent: FormEvent<HTMLFormElement>) {
    submitEvent.preventDefault();
    const trimmedToken = tokenInput.trim();
    if (trimmedToken.length === 0) {
      setTokenValidationError("Enter an operator Bearer token to authenticate write requests.");
      return;
    }

    const trimmedActorLabel = actorLabelInput.trim();
    setCredentials(trimmedToken, trimmedActorLabel);
    setTokenInput("");
    setTokenValidationError(null);
  }

  function handleClearCredentials() {
    clearCredentials();
    setTokenInput("");
    setTokenValidationError(null);
    closeAuthModal();
  }

  return (
    <div
      className="modal-backdrop"
      onClick={(clickEvent) => {
        if (clickEvent.target === clickEvent.currentTarget) {
          closeAuthModal();
        }
      }}
    >
      <style>{OPERATOR_AUTH_MODAL_STYLES}</style>
      <section
        ref={modalDialogRef}
        className="modal-dialog operator-auth-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby={headingId}
        aria-describedby={privacyNoticeId}
        tabIndex={-1}
      >
        <div className="modal-header">
          <h2 id={headingId} className="text-section-title">
            Operator Authentication
          </h2>
          <button
            type="button"
            className="btn btn-ghost modal-close-button"
            onClick={closeAuthModal}
            aria-label="Close Operator Authentication"
          >
            Close
          </button>
        </div>

        <div id={privacyNoticeId} className="banner banner--open" role="note">
          <div className="operator-auth-note">
            <strong>In-Memory Session Only</strong>
            <span className="text-body">
              Your Bearer token is held strictly in browser memory for this session, is never
              written to localStorage or sessionStorage, and clears automatically on reload.
            </span>
          </div>
        </div>

        <form className="operator-auth-form" onSubmit={handleFormSubmit} noValidate>
          <div className="field">
            <label htmlFor={tokenInputId} className="field-label">
              Operator Bearer Token
            </label>
            <input
              id={tokenInputId}
              type="password"
              className="input input--mono"
              autoComplete="off"
              value={tokenInput}
              onChange={(changeEvent) => {
                setTokenInput(changeEvent.target.value);
                if (tokenValidationError !== null) {
                  setTokenValidationError(null);
                }
              }}
              placeholder="Paste OPERATOR_API_TOKEN"
              aria-invalid={tokenValidationError !== null}
              aria-describedby={tokenValidationError !== null ? tokenErrorId : undefined}
            />
            {tokenValidationError !== null && (
              <p id={tokenErrorId} className="field-error" role="alert">
                {tokenValidationError}
              </p>
            )}
          </div>

          <div className="field">
            <label htmlFor={actorLabelInputId} className="field-label">
              Operator Actor Label (Optional)
            </label>
            <input
              id={actorLabelInputId}
              type="text"
              className="input"
              maxLength={MAX_ACTOR_LABEL_LENGTH}
              value={actorLabelInput}
              onChange={(changeEvent) => setActorLabelInput(changeEvent.target.value)}
              placeholder="operator"
            />
            <span className="text-meta">
              Sent in the x-quorum-actor audit header (up to {MAX_ACTOR_LABEL_LENGTH} characters).
            </span>
          </div>

          <div className="operator-auth-footer">
            {isAuthenticated && (
              <button
                type="button"
                className="btn btn-danger operator-auth-clear-button"
                onClick={handleClearCredentials}
              >
                Clear Token
              </button>
            )}
            <div className="operator-auth-footer-actions">
              <button type="button" className="btn btn-secondary" onClick={closeAuthModal}>
                Cancel
              </button>
              <button type="submit" className="btn btn-primary">
                Save Credentials
              </button>
            </div>
          </div>
        </form>
      </section>
    </div>
  );
}

const OPERATOR_AUTH_MODAL_STYLES = `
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

.operator-auth-note {
  display: flex;
  flex-direction: column;
  gap: var(--space-1);
}

.operator-auth-form {
  display: flex;
  flex-direction: column;
  gap: var(--space-4);
}

.operator-auth-footer {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--space-3);
  flex-wrap: wrap;
  padding-top: var(--space-2);
  border-top: 1px solid var(--border-default);
}

.operator-auth-footer-actions {
  display: flex;
  align-items: center;
  gap: var(--space-3);
  margin-left: auto;
}
`;
