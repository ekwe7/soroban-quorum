import { useCallback, useEffect, useId, useMemo, useState, type FormEvent } from "react";
import { useAsyncAction } from "../../hooks/useAsyncAction";
import { ApiClientError, normalizeApiError } from "../../services/apiErrors";
import type {
  AuthorizationEntryDto,
  SigningParticipantDto,
  SigningRequestDetailDto,
  SubmitSignaturePayload,
} from "../../types/api";
import { truncateMiddle } from "../../utils/formatting";
import { isBase64 } from "../../utils/validation";
import { CopyableIdentifier } from "./CopyableIdentifier";
import { XdrViewer } from "./XdrViewer";

export interface DelegatedSigningPanelProps {
  signingRequestId: string;
  sessionId: string;
  frozenContextHash: string;
  participants: readonly SigningParticipantDto[];
  entries: readonly AuthorizationEntryDto[];
  isSigningDisabled: boolean;
  submitSignature: (
    signingRequestId: string,
    payload: SubmitSignaturePayload,
  ) => Promise<SigningRequestDetailDto>;
  onSignatureSubmitted: (updatedRequest: SigningRequestDetailDto) => void;
  onRefreshRequest: () => Promise<void> | void;
  onUnauthorized: () => void;
}

function trimBase64Payload(rawInput: string): string {
  return rawInput.trim().replace(/[\r\n\s]+/g, "");
}

/**
 * Delegated Stellar Account (`DELEGATED_G`) co-signing panel for SigningSessionPage.
 * Exposes `accountAddress` and `unsignedEntryXdr` for external wallet signing, validates
 * the pasted `signedAuthEntryXdr` base64 payload, and submits with `expectedFrozenContextHash`.
 */
export function DelegatedSigningPanel({
  signingRequestId,
  sessionId,
  frozenContextHash,
  participants,
  entries,
  isSigningDisabled,
  submitSignature,
  onSignatureSubmitted,
  onRefreshRequest,
  onUnauthorized,
}: DelegatedSigningPanelProps) {
  const delegatedParticipants = useMemo(
    () =>
      participants.filter(
        (participant) =>
          participant.signerType === "DELEGATED_G" && participant.accountAddress !== null,
      ),
    [participants],
  );

  const [selectedParticipantId, setSelectedParticipantId] = useState<string>(
    delegatedParticipants[0]?.id ?? "",
  );
  const [selectedEntryId, setSelectedEntryId] = useState<string>(entries[0]?.id ?? "");
  const [signedAuthEntryXdrInput, setSignedAuthEntryXdrInput] = useState<string>("");
  const [validationErrorMessage, setValidationErrorMessage] = useState<string | null>(null);
  const [submissionErrorMessage, setSubmissionErrorMessage] = useState<string | null>(null);
  const [successMessage, setSuccessMessage] = useState<string | null>(null);

  useEffect(() => {
    if (
      delegatedParticipants.length > 0 &&
      !delegatedParticipants.some((participant) => participant.id === selectedParticipantId)
    ) {
      setSelectedParticipantId(delegatedParticipants[0].id);
    }
  }, [delegatedParticipants, selectedParticipantId]);

  useEffect(() => {
    if (entries.length > 0 && !entries.some((entryItem) => entryItem.id === selectedEntryId)) {
      setSelectedEntryId(entries[0].id);
    }
  }, [entries, selectedEntryId]);

  const selectedParticipant =
    delegatedParticipants.find((participant) => participant.id === selectedParticipantId) ??
    delegatedParticipants[0] ??
    null;

  const selectedEntry =
    entries.find((entryItem) => entryItem.id === selectedEntryId) ?? entries[0] ?? null;

  const trimmedSignedAuthEntryXdr = trimBase64Payload(signedAuthEntryXdrInput);

  const { execute: executeSubmitDelegatedSignature, isPending: isSubmitting } = useAsyncAction(
    useCallback(async () => {
      if (!selectedParticipant || !selectedEntry) {
        return;
      }

      if (!selectedParticipant.accountAddress) {
        setValidationErrorMessage(
          "Selected delegated participant is missing a Stellar G... address.",
        );
        return;
      }

      if (trimmedSignedAuthEntryXdr.length === 0 || !isBase64(trimmedSignedAuthEntryXdr)) {
        setValidationErrorMessage(
          "Signed Authorization Entry XDR must be a valid base64-encoded string.",
        );
        return;
      }

      setValidationErrorMessage(null);
      setSubmissionErrorMessage(null);
      setSuccessMessage(null);

      try {
        const updatedRequest = await submitSignature(signingRequestId, {
          signerType: "DELEGATED_G",
          authorizationEntryId: selectedEntry.id,
          sessionId,
          expectedFrozenContextHash: frozenContextHash,
          accountAddress: selectedParticipant.accountAddress,
          signedAuthEntryXdr: trimmedSignedAuthEntryXdr,
        });

        setSignedAuthEntryXdrInput("");
        setSuccessMessage("Delegated account signature verified and recorded.");
        onSignatureSubmitted(updatedRequest);
      } catch (caughtError) {
        if (caughtError instanceof ApiClientError && caughtError.status === 401) {
          onUnauthorized();
          return;
        }

        if (caughtError instanceof ApiClientError && caughtError.status === 410) {
          setSubmissionErrorMessage(
            "This signing request has expired. Reloading the latest status.",
          );
          await onRefreshRequest();
          return;
        }

        if (caughtError instanceof ApiClientError && caughtError.status === 409) {
          setSubmissionErrorMessage(
            caughtError.message ||
              "Conflict: delegated signature already recorded or this session is no longer active.",
          );
          return;
        }

        if (caughtError instanceof ApiClientError && caughtError.status === 422) {
          setSubmissionErrorMessage(
            caughtError.message ||
              "Delegated authorization verification failed or frozen context hash mismatch detected.",
          );
          return;
        }

        const normalizedError = normalizeApiError(caughtError);
        setSubmissionErrorMessage(normalizedError.userMessage);
      }
    }, [
      frozenContextHash,
      onRefreshRequest,
      onSignatureSubmitted,
      onUnauthorized,
      selectedEntry,
      selectedParticipant,
      sessionId,
      signingRequestId,
      submitSignature,
      trimmedSignedAuthEntryXdr,
    ]),
  );

  function handleFormSubmit(submitEvent: FormEvent<HTMLFormElement>) {
    submitEvent.preventDefault();

    if (trimmedSignedAuthEntryXdr.length === 0 || !isBase64(trimmedSignedAuthEntryXdr)) {
      setValidationErrorMessage(
        "Signed Authorization Entry XDR must be a valid base64-encoded string.",
      );
      return;
    }

    void executeSubmitDelegatedSignature();
  }

  const formIdPrefix = useId();
  const participantSelectId = `${formIdPrefix}-delegated-participant`;
  const entrySelectId = `${formIdPrefix}-delegated-entry`;
  const signedXdrTextareaId = `${formIdPrefix}-signed-auth-xdr`;

  if (delegatedParticipants.length === 0) {
    return (
      <div className="delegated-empty-state">
        <p className="text-body">
          No <code className="text-mono-code">DELEGATED_G</code> participants are configured for
          this signing request.
        </p>
      </div>
    );
  }

  return (
    <form className="delegated-panel-form" onSubmit={handleFormSubmit} noValidate>
      <style>{DELEGATED_PANEL_STYLES}</style>

      <div className="delegated-selectors-grid">
        <div className="field">
          <label htmlFor={participantSelectId} className="field-label">
            Delegated Stellar Account
          </label>
          <select
            id={participantSelectId}
            className="select"
            value={selectedParticipant?.id ?? ""}
            disabled={isSigningDisabled || isSubmitting}
            onChange={(changeEvent) => {
              setSelectedParticipantId(changeEvent.target.value);
              setValidationErrorMessage(null);
            }}
          >
            {delegatedParticipants.map((participant) => (
              <option key={participant.id} value={participant.id}>
                {participant.label ?? truncateMiddle(participant.accountAddress ?? "", 8, 6)}
              </option>
            ))}
          </select>
        </div>

        {entries.length > 1 && (
          <div className="field">
            <label htmlFor={entrySelectId} className="field-label">
              Target Authorization Entry
            </label>
            <select
              id={entrySelectId}
              className="select"
              value={selectedEntry?.id ?? ""}
              disabled={isSigningDisabled || isSubmitting}
              onChange={(changeEvent) => {
                setSelectedEntryId(changeEvent.target.value);
                setValidationErrorMessage(null);
              }}
            >
              {entries.map((entryItem) => (
                <option key={entryItem.id} value={entryItem.id}>
                  Entry #{entryItem.entryIndex} [{entryItem.entryRole}]
                </option>
              ))}
            </select>
          </div>
        )}
      </div>

      {selectedParticipant && (
        <dl className="delegated-context-box">
          <div className="delegated-context-row">
            <dt className="text-meta">Delegated Account Address (G...)</dt>
            <dd>
              <CopyableIdentifier
                value={selectedParticipant.accountAddress ?? ""}
                kind="account"
                truncate
              />
            </dd>
          </div>
        </dl>
      )}

      {selectedEntry && (
        <XdrViewer
          label={`Entry #${selectedEntry.entryIndex} Unsigned Authorization Entry XDR`}
          xdr={selectedEntry.unsignedEntryXdr}
          collapsible
          defaultOpen={false}
          downloadFilename={`${signingRequestId}-entry-${selectedEntry.entryIndex}-unsigned-auth.xdr`}
        />
      )}

      <div className="field">
        <label htmlFor={signedXdrTextareaId} className="field-label">
          Signed Authorization Entry XDR (base64)
        </label>
        <textarea
          id={signedXdrTextareaId}
          className="textarea textarea--mono"
          rows={4}
          value={signedAuthEntryXdrInput}
          disabled={isSigningDisabled || isSubmitting}
          placeholder="Paste base64-encoded signed SorobanAuthorizationEntry XDR…"
          aria-invalid={validationErrorMessage !== null}
          onChange={(changeEvent) => {
            setSignedAuthEntryXdrInput(changeEvent.target.value);
            if (validationErrorMessage) {
              setValidationErrorMessage(null);
            }
          }}
        />
        <p className="field-hint text-meta">
          Sign the unsigned authorization entry above with your Stellar account wallet and paste the
          signed XDR here. Whitespace and newlines are stripped automatically.
        </p>
        {validationErrorMessage && (
          <p className="field-error" role="alert">
            {validationErrorMessage}
          </p>
        )}
      </div>

      {submissionErrorMessage && (
        <div className="banner banner--danger" role="alert">
          <strong>Delegated Signature Submission Failed</strong>
          <p className="delegated-banner-text">{submissionErrorMessage}</p>
        </div>
      )}

      {successMessage && (
        <div className="banner banner--ready" role="status">
          <strong>{successMessage}</strong>
        </div>
      )}

      <div className="delegated-submit-row">
        <button
          type="submit"
          className="btn btn-primary touch-target"
          disabled={isSigningDisabled || isSubmitting}
          aria-busy={isSubmitting}
        >
          {isSubmitting && <span className="btn-spinner" aria-hidden="true" />}
          <span>{isSubmitting ? "Verifying Signed Entry…" : "Submit Delegated Signature"}</span>
        </button>
      </div>
    </form>
  );
}

const DELEGATED_PANEL_STYLES = `
.delegated-panel-form {
  display: flex;
  flex-direction: column;
  gap: var(--space-4);
}

.delegated-selectors-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: var(--space-4);
}

.delegated-context-box {
  margin: 0;
  padding: var(--space-3);
  background-color: var(--bg-subtle);
  border: 1px solid var(--border-default);
  border-radius: var(--radius-control);
  display: flex;
  flex-direction: column;
  gap: var(--space-2);
}

.delegated-context-row {
  display: flex;
  flex-direction: column;
  gap: 4px;
  min-width: 0;
}

.delegated-context-row dt {
  color: var(--text-secondary);
}

.delegated-context-row dd {
  margin: 0;
  min-width: 0;
  overflow-wrap: anywhere;
}

.delegated-banner-text {
  margin: var(--space-1) 0 0;
}

.delegated-submit-row {
  display: flex;
  justify-content: flex-start;
}

.delegated-empty-state {
  padding: var(--space-3);
  background-color: var(--bg-subtle);
  border: 1px solid var(--border-default);
  border-radius: var(--radius-control);
}

.banner--ready {
  background-color: var(--status-ready-bg);
  color: var(--status-ready-fg);
  border: 1px solid var(--status-ready-fg);
}

@media (max-width: 639px) {
  .delegated-selectors-grid {
    grid-template-columns: minmax(0, 1fr);
  }
}
`;
