import { useCallback, useEffect, useId, useMemo, useState } from "react";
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
import { CopyableIdentifier } from "./CopyableIdentifier";

export interface WebAuthnSigningPanelProps {
  signingRequestId: string;
  sessionId: string;
  frozenContextHash: string;
  authDigestScheme: AuthDigestScheme;
  webauthnRpId?: string;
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

const HEX_32_BYTES_REGEX = /^[0-9a-f]{64}$/i;

function isValidHexDigest32(hexValue: string | null | undefined): hexValue is string {
  return typeof hexValue === "string" && HEX_32_BYTES_REGEX.test(hexValue.trim());
}

function decodeHexToBytes(hexString: string): Uint8Array<ArrayBuffer> {
  const normalizedHex = hexString.trim().replace(/^0x/i, "");
  const byteCount = Math.floor(normalizedHex.length / 2);
  const buffer = new ArrayBuffer(byteCount);
  const bytes = new Uint8Array(buffer);
  for (let byteIndex = 0; byteIndex < byteCount; byteIndex += 1) {
    const hexPair = normalizedHex.slice(byteIndex * 2, byteIndex * 2 + 2);
    bytes[byteIndex] = parseInt(hexPair, 16);
  }
  return bytes;
}

function decodeBase64UrlToBytes(base64UrlValue: string): Uint8Array<ArrayBuffer> {
  const base64Standard = base64UrlValue.replace(/-/g, "+").replace(/_/g, "/");
  const paddingLength = (4 - (base64Standard.length % 4)) % 4;
  const paddedBase64 = base64Standard + "=".repeat(paddingLength);
  const binaryString = atob(paddedBase64);
  const buffer = new ArrayBuffer(binaryString.length);
  const bytes = new Uint8Array(buffer);
  for (let charIndex = 0; charIndex < binaryString.length; charIndex += 1) {
    bytes[charIndex] = binaryString.charCodeAt(charIndex);
  }
  return bytes;
}

function encodeBufferToBase64Url(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer);
  let binaryString = "";
  for (let byteIndex = 0; byteIndex < bytes.length; byteIndex += 1) {
    binaryString += String.fromCharCode(bytes[byteIndex]);
  }
  return btoa(binaryString).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

function isWebAuthnSupported(): boolean {
  return (
    typeof navigator !== "undefined" &&
    typeof navigator.credentials !== "undefined" &&
    typeof navigator.credentials.get === "function"
  );
}

function isAuthenticatorAssertionResponse(
  response: AuthenticatorResponse,
): response is AuthenticatorAssertionResponse {
  return "authenticatorData" in response && "clientDataJSON" in response && "signature" in response;
}

/**
 * Browser WebAuthn passkey co-signing panel (`WEBAUTHN_EXTERNAL`).
 * Invokes `navigator.credentials.get()` against the frozen challenge bytes,
 * encodes assertion fields as base64url, and submits with `expectedFrozenContextHash`.
 */
export function WebAuthnSigningPanel({
  signingRequestId,
  sessionId,
  frozenContextHash,
  authDigestScheme: _authDigestScheme,
  webauthnRpId,
  participants,
  entries,
  isSigningDisabled,
  submitSignature,
  onSignatureSubmitted,
  onRefreshRequest,
  onUnauthorized,
}: WebAuthnSigningPanelProps) {
  const webauthnParticipants = useMemo(
    () =>
      participants.filter(
        (participant) =>
          participant.signerType === "WEBAUTHN_EXTERNAL" &&
          participant.verifierAddress !== null &&
          participant.publicKeyHex !== null,
      ),
    [participants],
  );

  const [selectedParticipantId, setSelectedParticipantId] = useState<string>(
    webauthnParticipants[0]?.id ?? "",
  );
  const [selectedEntryId, setSelectedEntryId] = useState<string>(entries[0]?.id ?? "");
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [successMessage, setSuccessMessage] = useState<string | null>(null);

  useEffect(() => {
    if (
      webauthnParticipants.length > 0 &&
      !webauthnParticipants.some((participant) => participant.id === selectedParticipantId)
    ) {
      setSelectedParticipantId(webauthnParticipants[0].id);
    }
  }, [selectedParticipantId, webauthnParticipants]);

  useEffect(() => {
    if (entries.length > 0 && !entries.some((entryItem) => entryItem.id === selectedEntryId)) {
      setSelectedEntryId(entries[0].id);
    }
  }, [entries, selectedEntryId]);

  const selectedParticipant =
    webauthnParticipants.find((participant) => participant.id === selectedParticipantId) ??
    webauthnParticipants[0] ??
    null;

  const selectedEntry =
    entries.find((entryItem) => entryItem.id === selectedEntryId) ?? entries[0] ?? null;

  const webauthnAvailable = isWebAuthnSupported();

  const { execute: executePasskeySign, isPending: isSigning } = useAsyncAction(
    useCallback(async () => {
      if (!selectedParticipant || !selectedEntry) {
        return;
      }

      if (!selectedParticipant.verifierAddress || !selectedParticipant.publicKeyHex) {
        setErrorMessage(
          "Selected WebAuthn participant is missing a verifier address or secp256r1 public key.",
        );
        return;
      }

      if (!isWebAuthnSupported()) {
        setErrorMessage("WebAuthn passkey signing is not supported in this browser or context.");
        return;
      }

      setErrorMessage(null);
      setSuccessMessage(null);

      // Backend verifyWebAuthnSignature always verifies clientDataJSON.challenge against authDigestHex
      // for both preimage-v1 and legacy-concat authorization schemes.
      if (!isValidHexDigest32(selectedEntry.authDigestHex)) {
        setErrorMessage(
          "Selected authorization entry is missing a valid 32-byte authDigestHex challenge.",
        );
        return;
      }

      const challengeBytes = decodeHexToBytes(selectedEntry.authDigestHex);

      const allowCredentials: PublicKeyCredentialDescriptor[] | undefined =
        selectedParticipant.credentialIdBase64Url
          ? [
              {
                type: "public-key",
                id: decodeBase64UrlToBytes(selectedParticipant.credentialIdBase64Url),
              },
            ]
          : undefined;

      const publicKeyOptions: PublicKeyCredentialRequestOptions = {
        challenge: challengeBytes,
        userVerification: "preferred",
        ...(webauthnRpId ? { rpId: webauthnRpId } : {}),
        ...(allowCredentials ? { allowCredentials } : {}),
      };

      let assertionCredential: Credential | null;
      try {
        assertionCredential = await navigator.credentials.get({
          publicKey: publicKeyOptions,
        });
      } catch (caughtWebAuthnError) {
        const webauthnErrorName =
          caughtWebAuthnError &&
          typeof caughtWebAuthnError === "object" &&
          "name" in caughtWebAuthnError
            ? String((caughtWebAuthnError as { name: unknown }).name)
            : null;
        if (webauthnErrorName === "NotAllowedError") {
          setErrorMessage(
            "Passkey prompt was cancelled or timed out. Click Sign with Passkey to try again.",
          );
          return;
        }
        const webauthnErrorMessage =
          caughtWebAuthnError &&
          typeof caughtWebAuthnError === "object" &&
          "message" in caughtWebAuthnError &&
          typeof (caughtWebAuthnError as { message: unknown }).message === "string"
            ? (caughtWebAuthnError as { message: string }).message
            : "Passkey authentication failed.";
        setErrorMessage(webauthnErrorMessage);
        return;
      }

      if (
        !assertionCredential ||
        typeof assertionCredential !== "object" ||
        !("response" in assertionCredential)
      ) {
        setErrorMessage("Passkey prompt did not return a valid WebAuthn assertion.");
        return;
      }

      const publicKeyCredential = assertionCredential as PublicKeyCredential;
      if (!isAuthenticatorAssertionResponse(publicKeyCredential.response)) {
        setErrorMessage("Unexpected WebAuthn response type; expected an assertion response.");
        return;
      }

      const assertionResponse = publicKeyCredential.response;
      const authenticatorDataBase64Url = encodeBufferToBase64Url(
        assertionResponse.authenticatorData,
      );
      const clientDataJsonBase64Url = encodeBufferToBase64Url(assertionResponse.clientDataJSON);
      const signatureBase64Url = encodeBufferToBase64Url(assertionResponse.signature);

      try {
        const updatedRequest = await submitSignature(signingRequestId, {
          signerType: "WEBAUTHN_EXTERNAL",
          authorizationEntryId: selectedEntry.id,
          sessionId,
          expectedFrozenContextHash: frozenContextHash,
          verifierAddress: selectedParticipant.verifierAddress,
          publicKeyHex: selectedParticipant.publicKeyHex,
          authenticatorDataBase64Url,
          clientDataJsonBase64Url,
          signatureBase64Url,
        });

        setSuccessMessage("WebAuthn passkey signature verified and recorded.");
        onSignatureSubmitted(updatedRequest);
      } catch (caughtApiError) {
        if (caughtApiError instanceof ApiClientError && caughtApiError.status === 401) {
          onUnauthorized();
          return;
        }

        if (caughtApiError instanceof ApiClientError && caughtApiError.status === 410) {
          setErrorMessage("This signing request has expired. Reloading the latest status.");
          await onRefreshRequest();
          return;
        }

        if (caughtApiError instanceof ApiClientError && caughtApiError.status === 409) {
          setErrorMessage(
            caughtApiError.message ||
              "Conflict: passkey signature already recorded or this session is no longer active.",
          );
          return;
        }

        if (caughtApiError instanceof ApiClientError && caughtApiError.status === 422) {
          setErrorMessage(
            caughtApiError.message ||
              "Passkey signature verification failed or frozen context hash mismatch detected.",
          );
          return;
        }

        const normalizedError = normalizeApiError(caughtApiError);
        setErrorMessage(normalizedError.userMessage);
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
      webauthnRpId,
    ]),
  );

  const formIdPrefix = useId();
  const participantSelectId = `${formIdPrefix}-webauthn-participant`;
  const entrySelectId = `${formIdPrefix}-webauthn-entry`;

  if (webauthnParticipants.length === 0) {
    return (
      <div className="webauthn-empty-state">
        <p className="text-body">
          No <code className="text-mono-code">WEBAUTHN_EXTERNAL</code> participants are configured
          for this signing request.
        </p>
      </div>
    );
  }

  const activeChallengeHex = selectedEntry?.authDigestHex ?? "";

  return (
    <div className="webauthn-panel">
      <style>{WEBAUTHN_PANEL_STYLES}</style>

      {!webauthnAvailable && (
        <div className="banner banner--warn" role="alert">
          <strong>WebAuthn Unavailable</strong>
          <p className="webauthn-banner-text">
            This browser or context does not expose{" "}
            <code className="text-mono-code">navigator.credentials.get</code>.
          </p>
        </div>
      )}

      <div className="webauthn-selectors-grid">
        <div className="field">
          <label htmlFor={participantSelectId} className="field-label">
            WebAuthn Passkey Participant
          </label>
          <select
            id={participantSelectId}
            className="select"
            value={selectedParticipant?.id ?? ""}
            disabled={isSigningDisabled || isSigning}
            onChange={(changeEvent) => {
              setSelectedParticipantId(changeEvent.target.value);
              setErrorMessage(null);
            }}
          >
            {webauthnParticipants.map((participant) => (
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
              disabled={isSigningDisabled || isSigning}
              onChange={(changeEvent) => {
                setSelectedEntryId(changeEvent.target.value);
                setErrorMessage(null);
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
        <dl className="webauthn-context-box">
          <div className="webauthn-context-row">
            <dt className="text-meta">Verifier Contract</dt>
            <dd>
              <CopyableIdentifier
                value={selectedParticipant.verifierAddress ?? ""}
                kind="contract"
                truncate
              />
            </dd>
          </div>

          <div className="webauthn-context-row">
            <dt className="text-meta">Passkey Public Key (secp256r1)</dt>
            <dd>
              <CopyableIdentifier
                value={selectedParticipant.publicKeyHex ?? ""}
                kind="hash"
                truncate
              />
            </dd>
          </div>

          <div className="webauthn-context-row">
            <dt className="text-meta">Credential ID</dt>
            <dd className="text-mono-code">
              {selectedParticipant.credentialIdBase64Url ? (
                <CopyableIdentifier
                  value={selectedParticipant.credentialIdBase64Url}
                  kind="hash"
                  truncate
                />
              ) : (
                "Discoverable passkey (any matching credential)"
              )}
            </dd>
          </div>

          {selectedEntry && (
            <div className="webauthn-context-row">
              <dt className="text-meta">WebAuthn Challenge (authDigestHex)</dt>
              <dd>
                <CopyableIdentifier value={activeChallengeHex} kind="hash" truncate />
              </dd>
            </div>
          )}
        </dl>
      )}

      {errorMessage && (
        <div className="banner banner--danger" role="alert">
          <strong>Passkey Signing Failed</strong>
          <p className="webauthn-banner-text">{errorMessage}</p>
        </div>
      )}

      {successMessage && (
        <div className="banner banner--ready" role="status">
          <strong>{successMessage}</strong>
        </div>
      )}

      <div className="webauthn-submit-row">
        <button
          type="button"
          className="btn btn-primary touch-target webauthn-submit-button"
          onClick={() => void executePasskeySign()}
          disabled={isSigningDisabled || isSigning || !webauthnAvailable}
          aria-busy={isSigning}
        >
          {isSigning && <span className="btn-spinner" aria-hidden="true" />}
          <span>{isSigning ? "Waiting for Passkey…" : "Sign with Passkey"}</span>
        </button>
      </div>
    </div>
  );
}

const WEBAUTHN_PANEL_STYLES = `
.webauthn-panel {
  display: flex;
  flex-direction: column;
  gap: var(--space-4);
}

.webauthn-selectors-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: var(--space-4);
}

.webauthn-context-box {
  margin: 0;
  padding: var(--space-3);
  background-color: var(--bg-subtle);
  border: 1px solid var(--border-default);
  border-radius: var(--radius-control);
  display: flex;
  flex-direction: column;
  gap: var(--space-3);
}

.webauthn-context-row {
  display: flex;
  flex-direction: column;
  gap: 4px;
  min-width: 0;
}

.webauthn-context-row dt {
  color: var(--text-secondary);
}

.webauthn-context-row dd {
  margin: 0;
  min-width: 0;
  overflow-wrap: anywhere;
}

.webauthn-banner-text {
  margin: var(--space-1) 0 0;
}

.webauthn-submit-row {
  display: flex;
  justify-content: flex-start;
}

.webauthn-empty-state {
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

@media (max-width: 767px) {
  .webauthn-panel {
    padding-bottom: calc(var(--space-6) + env(safe-area-inset-bottom, 0px));
  }

  .webauthn-submit-row {
    position: sticky;
    bottom: 0;
    z-index: var(--z-sticky);
    background-color: var(--bg-surface);
    border-top: 1px solid var(--border-default);
    padding: var(--space-3) 0 calc(var(--space-3) + env(safe-area-inset-bottom, 0px));
    margin-top: var(--space-2);
  }

  .webauthn-submit-button {
    width: 100%;
    min-height: 48px;
  }
}

@media (max-width: 639px) {
  .webauthn-selectors-grid {
    grid-template-columns: minmax(0, 1fr);
  }
}
`;
