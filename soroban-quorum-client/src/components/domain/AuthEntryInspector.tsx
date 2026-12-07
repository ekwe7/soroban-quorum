import { useCallback, useEffect, useId, useMemo, useState } from "react";
import { useAsyncAction } from "../../hooks/useAsyncAction";
import { ApiClientError, normalizeApiError } from "../../services/apiErrors";
import type {
  AssembleAuthorizationResponse,
  AuthorizationEntryDto,
  SigningRequestStatus,
  SigningSessionDto,
} from "../../types/api";
import { CopyableIdentifier } from "./CopyableIdentifier";
import { XdrViewer } from "./XdrViewer";

export interface AuthEntryInspectorProps {
  signingRequestId: string;
  status: SigningRequestStatus;
  requiredThreshold: number;
  verifiedSignatureCount: number;
  minExpirationLedger: number;
  rpcLatestLedger: number | null;
  frozenContextHash: string;
  hostFunctionXdr: string;
  invocationSummary: Record<string, unknown>;
  entries: readonly AuthorizationEntryDto[];
  sessions?: readonly SigningSessionDto[];
  assembleAuthorization: (
    signingRequestId: string,
    sessionId?: string,
  ) => Promise<AssembleAuthorizationResponse>;
  onRefreshRequest: () => Promise<void> | void;
  onUnauthorized: () => void;
}

const ASSEMBLABLE_STATUSES: ReadonlySet<SigningRequestStatus> = new Set(["OPEN", "READY"]);

function isDesktopViewport(): boolean {
  if (typeof window === "undefined") {
    return true;
  }
  return window.innerWidth >= 640;
}

function readSummaryString(
  invocationSummary: Record<string, unknown>,
  fieldName: string,
): string | null {
  const fieldValue = invocationSummary[fieldName];
  return typeof fieldValue === "string" && fieldValue.trim().length > 0 ? fieldValue : null;
}

function readSummaryNumber(
  invocationSummary: Record<string, unknown>,
  fieldName: string,
): number | null {
  const fieldValue = invocationSummary[fieldName];
  return typeof fieldValue === "number" && Number.isFinite(fieldValue) ? fieldValue : null;
}

/**
 * Technical inspector for multi-entry Soroban authorization contexts (`Page 12`).
 * Supports ROOT / SUB_INVOCATION tab switching, decoded invocationSummary fields,
 * collapsible XdrViewer blocks, and on-demand POST /assemble payload verification.
 */
export function AuthEntryInspector({
  signingRequestId,
  status,
  requiredThreshold,
  verifiedSignatureCount,
  minExpirationLedger,
  rpcLatestLedger,
  frozenContextHash,
  hostFunctionXdr,
  invocationSummary,
  entries,
  sessions = [],
  assembleAuthorization,
  onRefreshRequest,
  onUnauthorized,
}: AuthEntryInspectorProps) {
  const [selectedEntryIndex, setSelectedEntryIndex] = useState<number>(0);
  const [assembledResponse, setAssembledResponse] =
    useState<AssembleAuthorizationResponse | null>(null);
  const [assembleErrorMessage, setAssembleErrorMessage] = useState<string | null>(null);
  const [integrityAlertMessage, setIntegrityAlertMessage] = useState<string | null>(null);

  const tablistId = useId();
  const shouldDefaultOpenXdr = useMemo(() => isDesktopViewport(), []);

  useEffect(() => {
    if (selectedEntryIndex >= entries.length) {
      setSelectedEntryIndex(0);
    }
  }, [entries.length, selectedEntryIndex]);

  const activeEntry = entries[selectedEntryIndex] ?? entries[0] ?? null;

  const isLedgerExpired =
    rpcLatestLedger !== null && rpcLatestLedger >= minExpirationLedger;
  const isThresholdMet = verifiedSignatureCount >= requiredThreshold;
  const isStatusAssemblable = ASSEMBLABLE_STATUSES.has(status);
  const canAssemblePayload = isThresholdMet && isStatusAssemblable && !isLedgerExpired;

  const activeSessionWithCachedXdr = useMemo(
    () =>
      sessions.find(
        (sessionItem) =>
          Array.isArray(sessionItem.lastAssembledAuthXdrs) &&
          sessionItem.lastAssembledAuthXdrs.length > 0,
      ) ?? null,
    [sessions],
  );

  const { execute: executeAssemblePreview, isPending: isAssembling } = useAsyncAction(
    useCallback(async () => {
      setAssembleErrorMessage(null);
      setIntegrityAlertMessage(null);

      try {
        const activeSession = sessions.find((sessionItem) => sessionItem.status === "ACTIVE");
        const response = await assembleAuthorization(signingRequestId, activeSession?.id);
        setAssembledResponse(response);
      } catch (caughtError) {
        if (caughtError instanceof ApiClientError && caughtError.status === 401) {
          onUnauthorized();
          return;
        }

        if (caughtError instanceof ApiClientError && caughtError.status === 410) {
          setAssembleErrorMessage(
            "This signing request has expired. Reloading the latest request state.",
          );
          await onRefreshRequest();
          return;
        }

        if (
          caughtError instanceof ApiClientError &&
          (caughtError.status === 422 || caughtError.code === "AUTHORIZATION_INTEGRITY_ERROR")
        ) {
          setIntegrityAlertMessage(
            caughtError.message ||
              "Authorization integrity error: assembled payload does not match frozen context.",
          );
          return;
        }

        if (caughtError instanceof ApiClientError && caughtError.status === 409) {
          setAssembleErrorMessage(
            caughtError.message ||
              "Cannot assemble yet: quorum threshold is not met or session is inactive.",
          );
          return;
        }

        const normalizedError = normalizeApiError(caughtError);
        setAssembleErrorMessage(normalizedError.userMessage);
      }
    }, [
      assembleAuthorization,
      onRefreshRequest,
      onUnauthorized,
      sessions,
      signingRequestId,
    ]),
  );

  const summaryType = readSummaryString(invocationSummary, "type");
  const summaryContractAddress = readSummaryString(invocationSummary, "contractAddress");
  const summaryFunctionName = readSummaryString(invocationSummary, "functionName");
  const summaryArgCount = readSummaryNumber(invocationSummary, "argCount");
  const hasStructuredSummary =
    summaryType !== null ||
    summaryContractAddress !== null ||
    summaryFunctionName !== null ||
    summaryArgCount !== null;

  const displayedAssembledXdrs =
    assembledResponse?.assembledAuthEntryXdrs ??
    activeSessionWithCachedXdr?.lastAssembledAuthXdrs ??
    null;

  return (
    <section className="card auth-inspector-card" aria-labelledby="auth-inspector-heading">
      <style>{AUTH_ENTRY_INSPECTOR_STYLES}</style>

      <div className="auth-inspector-header">
        <div>
          <h2 id="auth-inspector-heading" className="text-section-title">
            Authorization Entry Inspector
          </h2>
          <p className="text-meta auth-inspector-subtitle">
            Inspect frozen ROOT and SUB_INVOCATION entries, digests, and assembled AuthPayload XDRs.
          </p>
        </div>

        <button
          type="button"
          className="btn btn-primary"
          onClick={() => void executeAssemblePreview()}
          disabled={!canAssemblePayload || isAssembling}
          aria-busy={isAssembling}
        >
          {isAssembling && <span className="btn-spinner" aria-hidden="true" />}
          <span>Inspect Assembled AuthPayload</span>
        </button>
      </div>

      {!canAssemblePayload && (
        <p className="text-meta auth-inspector-gate-note">
          {!isStatusAssemblable
            ? `Assembly preview is unavailable while request status is ${status}.`
            : isLedgerExpired
              ? "Assembly preview is disabled because the authorization expiration ledger has passed."
              : `Assembly preview requires ${requiredThreshold} verified signatures (currently ${verifiedSignatureCount}).`}
        </p>
      )}

      {integrityAlertMessage && (
        <div className="banner banner--danger" role="alert">
          <strong>Authorization Integrity Error</strong>
          <p className="auth-inspector-banner-text">{integrityAlertMessage}</p>
        </div>
      )}

      {assembleErrorMessage && (
        <div className="banner banner--warn" role="alert">
          <strong>Assembly Preview Unavailable</strong>
          <p className="auth-inspector-banner-text">{assembleErrorMessage}</p>
        </div>
      )}

      {/* ── Decoded Invocation Summary + Host Function XDR ── */}
      <div className="auth-inspector-section">
        <h3 className="text-meta auth-inspector-section-heading">Invocation Summary</h3>
        {hasStructuredSummary ? (
          <dl className="auth-inspector-meta-grid">
            {summaryType && (
              <div className="auth-inspector-meta-item">
                <dt className="text-meta">Type</dt>
                <dd className="text-mono-code">{summaryType}</dd>
              </div>
            )}
            {summaryFunctionName && (
              <div className="auth-inspector-meta-item">
                <dt className="text-meta">Function</dt>
                <dd className="text-mono-code">{summaryFunctionName}</dd>
              </div>
            )}
            {summaryContractAddress && (
              <div className="auth-inspector-meta-item auth-inspector-meta-item--wide">
                <dt className="text-meta">Contract Address</dt>
                <dd>
                  <CopyableIdentifier value={summaryContractAddress} kind="contract" truncate />
                </dd>
              </div>
            )}
            {summaryArgCount !== null && (
              <div className="auth-inspector-meta-item">
                <dt className="text-meta">Argument Count</dt>
                <dd className="text-mono-code">{summaryArgCount}</dd>
              </div>
            )}
          </dl>
        ) : (
          <pre className="auth-inspector-json-fallback text-mono-code">
            {JSON.stringify(invocationSummary, null, 2)}
          </pre>
        )}

        <XdrViewer
          label="Host Function XDR"
          xdr={hostFunctionXdr}
          collapsible
          defaultOpen={shouldDefaultOpenXdr}
          downloadFilename={`${signingRequestId}-host-function.xdr`}
        />
      </div>

      {/* ── Entry Switcher (role="tablist" when > 1 entry) ── */}
      <div className="auth-inspector-section">
        <h3 className="text-meta auth-inspector-section-heading">
          Authorization Entries ({entries.length})
        </h3>

        {entries.length > 1 && (
          <div
            id={tablistId}
            className="auth-inspector-tablist"
            role="tablist"
            aria-label="Authorization entries"
          >
            {entries.map((entryItem, index) => {
              const isSelected = index === selectedEntryIndex;
              return (
                <button
                  key={entryItem.id}
                  type="button"
                  role="tab"
                  aria-selected={isSelected}
                  className={`auth-inspector-tab ${isSelected ? "auth-inspector-tab--active" : ""}`}
                  onClick={() => setSelectedEntryIndex(index)}
                >
                  Entry #{entryItem.entryIndex} [{entryItem.entryRole}]
                </button>
              );
            })}
          </div>
        )}

        {activeEntry ? (
          <div
            className="auth-inspector-entry-panel"
            role={entries.length > 1 ? "tabpanel" : undefined}
          >
            <div className="auth-inspector-entry-header">
              <span className="status-badge status-badge--info">
                Entry #{activeEntry.entryIndex} [{activeEntry.entryRole}]
              </span>
              <span className="text-mono-code">
                Expires #{activeEntry.signatureExpirationLedger}
              </span>
            </div>

            <dl className="auth-inspector-meta-grid">
              <div className="auth-inspector-meta-item">
                <dt className="text-meta">Nonce</dt>
                <dd className="text-mono-code">{activeEntry.nonce}</dd>
              </div>

              <div className="auth-inspector-meta-item">
                <dt className="text-meta">Context Rule IDs</dt>
                <dd className="text-mono-code">
                  {activeEntry.contextRuleIds.length > 0
                    ? activeEntry.contextRuleIds.join(", ")
                    : "—"}
                </dd>
              </div>

              <div className="auth-inspector-meta-item auth-inspector-meta-item--wide">
                <dt className="text-meta">Signature Payload Hex</dt>
                <dd>
                  <CopyableIdentifier
                    value={activeEntry.signaturePayloadHex}
                    kind="hash"
                    truncate
                  />
                </dd>
              </div>

              <div className="auth-inspector-meta-item auth-inspector-meta-item--wide">
                <dt className="text-meta">Auth Digest Hex</dt>
                <dd>
                  <CopyableIdentifier value={activeEntry.authDigestHex} kind="hash" truncate />
                </dd>
              </div>
            </dl>

            <XdrViewer
              label={`Entry #${activeEntry.entryIndex} Root Invocation XDR`}
              xdr={activeEntry.rootInvocationXdr}
              collapsible
              defaultOpen={shouldDefaultOpenXdr}
              downloadFilename={`${signingRequestId}-entry-${activeEntry.entryIndex}-root-invocation.xdr`}
            />

            <XdrViewer
              label={`Entry #${activeEntry.entryIndex} Unsigned Entry XDR`}
              xdr={activeEntry.unsignedEntryXdr}
              collapsible
              defaultOpen={shouldDefaultOpenXdr}
              downloadFilename={`${signingRequestId}-entry-${activeEntry.entryIndex}-unsigned.xdr`}
            />
          </div>
        ) : (
          <p className="text-meta">No authorization entries recorded for this request.</p>
        )}
      </div>

      {/* ── Assembled AuthPayload Preview ── */}
      {displayedAssembledXdrs && displayedAssembledXdrs.length > 0 && (
        <div className="auth-inspector-section" aria-label="Assembled AuthPayload preview">
          <div className="auth-inspector-assembled-header">
            <h3 className="text-meta auth-inspector-section-heading">
              Assembled AuthPayload ({displayedAssembledXdrs.length} entries)
            </h3>
            {assembledResponse && (
              <span
                className={`status-badge ${
                  assembledResponse.frozenContextHash === frozenContextHash
                    ? "status-badge--ready"
                    : "status-badge--danger"
                }`}
              >
                {assembledResponse.frozenContextHash === frozenContextHash
                  ? "Frozen Context Hash Verified"
                  : "Frozen Context Hash Mismatch"}
              </span>
            )}
          </div>

          {displayedAssembledXdrs.map((assembledXdr, assembledIndex) => (
            <XdrViewer
              key={`assembled-${assembledIndex}`}
              label={`Assembled Auth Entry #${assembledIndex} XDR`}
              xdr={assembledXdr}
              collapsible
              defaultOpen={shouldDefaultOpenXdr}
              downloadFilename={`${signingRequestId}-assembled-entry-${assembledIndex}.xdr`}
            />
          ))}
        </div>
      )}
    </section>
  );
}

const AUTH_ENTRY_INSPECTOR_STYLES = `
.auth-inspector-card {
  display: flex;
  flex-direction: column;
  gap: var(--space-4);
  min-width: 0;
}

.auth-inspector-header {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: var(--space-3);
  flex-wrap: wrap;
}

.auth-inspector-subtitle {
  margin: var(--space-1) 0 0;
}

.auth-inspector-gate-note {
  margin: 0;
  color: var(--text-secondary);
}

.auth-inspector-banner-text {
  margin: var(--space-1) 0 0;
}

.auth-inspector-section {
  display: flex;
  flex-direction: column;
  gap: var(--space-3);
  padding-top: var(--space-3);
  border-top: 1px solid var(--border-default);
  min-width: 0;
}

.auth-inspector-section-heading {
  margin: 0;
  color: var(--text-secondary);
  font-weight: 600;
}

.auth-inspector-tablist {
  display: flex;
  align-items: center;
  gap: var(--space-2);
  flex-wrap: wrap;
}

.auth-inspector-tab {
  padding: var(--space-1) var(--space-3);
  border: 1px solid var(--border-default);
  border-radius: var(--radius-control);
  background-color: var(--bg-subtle);
  color: var(--text-secondary);
  font-size: var(--text-meta-size);
  font-weight: 500;
  cursor: pointer;
}

.auth-inspector-tab--active {
  background-color: var(--brand-primary);
  border-color: var(--brand-primary);
  color: #fff;
}

.auth-inspector-entry-panel {
  display: flex;
  flex-direction: column;
  gap: var(--space-3);
  min-width: 0;
}

.auth-inspector-entry-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--space-2);
  flex-wrap: wrap;
}

.auth-inspector-meta-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: var(--space-3);
  margin: 0;
  padding: var(--space-3);
  background-color: var(--bg-subtle);
  border: 1px solid var(--border-default);
  border-radius: var(--radius-control);
}

.auth-inspector-meta-item {
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
}

.auth-inspector-meta-item dt {
  color: var(--text-secondary);
}

.auth-inspector-meta-item dd {
  margin: 0;
  min-width: 0;
  overflow-wrap: anywhere;
}

.auth-inspector-meta-item--wide {
  grid-column: 1 / -1;
}

.auth-inspector-json-fallback {
  margin: 0;
  padding: var(--space-3);
  background-color: var(--bg-subtle);
  border: 1px solid var(--border-default);
  border-radius: var(--radius-control);
  overflow-x: auto;
  overflow-wrap: anywhere;
}

.auth-inspector-assembled-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--space-2);
  flex-wrap: wrap;
}

@media (max-width: 639px) {
  .auth-inspector-meta-grid {
    grid-template-columns: minmax(0, 1fr);
  }
}
`;
