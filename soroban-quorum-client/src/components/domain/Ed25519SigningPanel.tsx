import { useCallback, useEffect, useId, useMemo, useState, type FormEvent } from "react";
import { useAsyncAction } from "../../hooks/useAsyncAction";
import { ApiClientError, normalizeApiError } from "../../services/apiErrors";
import type {
  AuthDigestScheme,
  AuthorizationEntryDto,
  SigningParticipantDto,
  SigningRequestDetailDto,
  SubmitSignaturePayload,
} from "../../types/api";
import { truncateMiddle } from "../../utils/formatting";
import { isValidEd25519SignatureHex } from "../../utils/validation";
import { CopyableIdentifier } from "./CopyableIdentifier";

export interface Ed25519SigningPanelProps {
  signingRequestId: string;
  sessionId: string;
  frozenContextHash: string;
  authDigestScheme: AuthDigestScheme;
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

/**
 * Off-chain Ed25519 signature submission panel for co-signers in a SigningSession.
 * Displays the exact frozen digest for the active authDigestScheme, validates the
 * 128-hex-character signature client-side, and submits with expectedFrozenContextHash.
 */
export function Ed25519SigningPanel({
  signingRequestId,
  sessionId,
  frozenContextHash,
  authDigestScheme,
  participants,
  entries,
  isSigningDisabled,
  submitSignature,
  onSignatureSubmitted,
  onRefreshRequest,
  onUnauthorized,
}: Ed25519SigningPanelProps) {
  const ed25519Participants = useMemo(
    () =>
      participants.filter(
        (participant) =>
          participant.signerType === "ED25519_EXTERNAL" &&
          participant.verifierAddress !== null &&
          participant.publicKeyHex !== null,
      ),
    [participants],
  );

  const [selectedParticipantId, setSelectedParticipantId] = useState<string>(
    ed25519Participants[0]?.id ?? "",
  );
  const [selectedEntryId, setSelectedEntryId] = useState<string>(entries[0]?.id ?? "");
  const [signatureHexInput, setSignatureHexInput] = useState<string>("");
  const [validationErrorMessage, setValidationErrorMessage] = useState<string | null>(null);
  const [submissionErrorMessage, setSubmissionErrorMessage] = useState<string | null>(null);
  const [successMessage, setSuccessMessage] = useState<string | null>(null);

  useEffect(() => {
    if (
      ed25519Participants.length > 0 &&
      !ed25519Participants.some((participant) => participant.id === selectedParticipantId)
    ) {
      setSelectedParticipantId(ed25519Participants[0].id);
    }
  }, [ed25519Participants, selectedParticipantId]);

  useEffect(() => {
    if (entries.length > 0 && !entries.some((entryItem) => entryItem.id === selectedEntryId)) {
      setSelectedEntryId(entries[0].id);
    }
  }, [entries, selectedEntryId]);

  const selectedParticipant =
    ed25519Participants.find((participant) => participant.id === selectedParticipantId) ??
    ed25519Participants[0] ??
    null;

  const selectedEntry =
    entries.find((entryItem) => entryItem.id === selectedEntryId) ?? entries[0] ?? null;

  const trimmedSignatureHex = signatureHexInput.trim().replace(/\s+/g, "");

  const { execute: executeSubmitSignature, isPending: isSubmitting } = useAsyncAction(
    useCallback(async () => {
      if (!selectedParticipant || !selectedEntry) {
        return;
      }

      if (!selectedParticipant.verifierAddress || !selectedParticipant.publicKeyHex) {
        setValidationErrorMessage(
          "Selected participant is missing a verifier address or Ed25519 public key.",
        );
        return;
      }

      if (!isValidEd25519SignatureHex(trimmedSignatureHex)) {
        setValidationErrorMessage(
          "Ed25519 signature must be exactly 128 hexadecimal characters (64 bytes).",
        );
        return;
      }

      setValidationErrorMessage(null);
      setSubmissionErrorMessage(null);
      setSuccessMessage(null);

      try {
        const updatedRequest = await submitSignature(signingRequestId, {
          signerType: "ED25519_EXTERNAL",
          authorizationEntryId: selectedEntry.id,
          sessionId,
          expectedFrozenContextHash: frozenContextHash,
          verifierAddress: selectedParticipant.verifierAddress,
          publicKeyHex: selectedParticipant.publicKeyHex,
          signatureHex: trimmedSignatureHex.toLowerCase(),
        });

        setSignatureHexInput("");
        setSuccessMessage("Ed25519 signature verified and recorded.");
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
              "Conflict: signature already recorded or this signing session is no longer active.",
          );
          return;
        }

        if (caughtError instanceof ApiClientError && caughtError.status === 422) {
          setSubmissionErrorMessage(
            caughtError.message ||
              "Signature verification failed or frozen context hash mismatch detected.",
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
      trimmedSignatureHex,
    ]),
  );

  function handleFormSubmit(submitEvent: FormEvent<HTMLFormElement>) {
    submitEvent.preventDefault();

    if (!isValidEd25519SignatureHex(trimmedSignatureHex)) {
      setValidationErrorMessage(
        "Ed25519 signature must be exactly 128 hexadecimal characters (64 bytes).",
      );
      return;
    }

    void executeSubmitSignature();
  }

  const formIdPrefix = useId();
  const participantSelectId = `${formIdPrefix}-participant`;
  const entrySelectId = `${formIdPrefix}-entry`;
  const signatureTextareaId = `${formIdPrefix}-signature-hex`;

  if (ed25519Participants.length === 0) {
    return (
      <div className="ed25519-empty-state">
        <p className="text-body">
          No <code className="text-mono-code">ED25519_EXTERNAL</code> participants are configured
          for this signing request.
        </p>
      </div>
    );
  }

  const isLegacyDigestScheme = authDigestScheme === "legacy-concat";
  const digestToSignLabel = isLegacyDigestScheme
    ? "Sign authDigestHex (legacy-concat)"
    : "Sign signaturePayloadHex (preimage-v1)";

  return (
    <form className="ed25519-panel-form" onSubmit={handleFormSubmit} noValidate>
      <style>{ED25519_PANEL_STYLES}</style>

      <div className="ed25519-selectors-grid">
        <div className="field">
          <label htmlFor={participantSelectId} className="field-label">
            Ed25519 Participant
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
            {ed25519Participants.map((participant) => (
              <option key={participant.id} value={participant.id}>
                {participant.label ?? truncateMiddle(participant.publicKeyHex ?? "", 8, 6)}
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
        <dl className="ed25519-context-box">
          <div className="ed25519-context-row">
            <dt className="text-meta">Verifier Contract</dt>
            <dd>
              <CopyableIdentifier
                value={selectedParticipant.verifierAddress ?? ""}
                kind="contract"
                truncate
              />
            </dd>
          </div>

          <div className="ed25519-context-row">
            <dt className="text-meta">Ed25519 Public Key</dt>
            <dd>
              <CopyableIdentifier
                value={selectedParticipant.publicKeyHex ?? ""}
                kind="hash"
                truncate
              />
            </dd>
          </div>

          {selectedEntry && (
            <>
              <div className="ed25519-context-row">
                <dt className="text-meta">
                  Signature Payload Hex{" "}
                  {!isLegacyDigestScheme && (
                    <span className="status-badge status-badge--info">{digestToSignLabel}</span>
                  )}
                </dt>
                <dd>
                  <CopyableIdentifier
                    value={selectedEntry.signaturePayloadHex}
                    kind="hash"
                    truncate
                  />
                </dd>
              </div>

              <div className="ed25519-context-row">
                <dt className="text-meta">
                  Auth Digest Hex{" "}
                  {isLegacyDigestScheme && (
                    <span className="status-badge status-badge--info">{digestToSignLabel}</span>
                  )}
                </dt>
                <dd>
                  <CopyableIdentifier value={selectedEntry.authDigestHex} kind="hash" truncate />
                </dd>
              </div>
            </>
          )}
        </dl>
      )}

      <div className="field">
        <label htmlFor={signatureTextareaId} className="field-label">
          Ed25519 Signature Hex (128 hex characters)
        </label>
        <textarea
          id={signatureTextareaId}
          className="textarea textarea--mono"
          rows={3}
          value={signatureHexInput}
          disabled={isSigningDisabled || isSubmitting}
          placeholder="Paste 128-character hex Ed25519 signature…"
          aria-invalid={validationErrorMessage !== null}
          onChange={(changeEvent) => {
            setSignatureHexInput(changeEvent.target.value);
            if (validationErrorMessage) {
              setValidationErrorMessage(null);
            }
          }}
        />
        <p className="field-hint text-meta">
          Sign the highlighted digest offline with your Ed25519 key and paste the 64-byte hex
          signature here.
        </p>
        {validationErrorMessage && (
          <p className="field-error" role="alert">
            {validationErrorMessage}
          </p>
        )}
      </div>

      {submissionErrorMessage && (
        <div className="banner banner--danger" role="alert">
          <strong>Signature Submission Failed</strong>
          <p className="ed25519-banner-text">{submissionErrorMessage}</p>
        </div>
      )}

      {successMessage && (
        <div className="banner banner--ready" role="status">
          <strong>{successMessage}</strong>
        </div>
      )}

      <div className="ed25519-submit-row">
        <button
          type="submit"
          className="btn btn-primary touch-target"
          disabled={isSigningDisabled || isSubmitting}
          aria-busy={isSubmitting}
        >
          {isSubmitting && <span className="btn-spinner" aria-hidden="true" />}
          <span>{isSubmitting ? "Verifying Signature…" : "Submit Ed25519 Signature"}</span>
        </button>
      </div>
    </form>
  );
}

const ED25519_PANEL_STYLES = `
.ed25519-panel-form {
  display: flex;
  flex-direction: column;
  gap: var(--space-4);
}

.ed25519-selectors-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: var(--space-4);
}

.ed25519-context-box {
  margin: 0;
  padding: var(--space-3);
  background-color: var(--bg-subtle);
  border: 1px solid var(--border-default);
  border-radius: var(--radius-control);
  display: flex;
  flex-direction: column;
  gap: var(--space-3);
}

.ed25519-context-row {
  display: flex;
  flex-direction: column;
  gap: 4px;
  min-width: 0;
}

.ed25519-context-row dt {
  color: var(--text-secondary);
  display: flex;
  align-items: center;
  gap: var(--space-2);
  flex-wrap: wrap;
}

.ed25519-context-row dd {
  margin: 0;
  min-width: 0;
  overflow-wrap: anywhere;
}

.ed25519-banner-text {
  margin: var(--space-1) 0 0;
}

.ed25519-submit-row {
  display: flex;
  justify-content: flex-start;
}

.ed25519-empty-state {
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
  .ed25519-selectors-grid {
    grid-template-columns: minmax(0, 1fr);
  }
}
`;
