import { useCallback, useEffect, useId, useMemo, useRef, useState, type FormEvent } from "react";
import { Link, useParams } from "react-router-dom";
import { CopyableIdentifier } from "../components/domain/CopyableIdentifier";
import { CountdownLedgerChip } from "../components/domain/CountdownLedgerChip";
import { StatusBadge } from "../components/domain/StatusBadge";
import { XdrViewer } from "../components/domain/XdrViewer";
import { useNodeStatus } from "../context/NodeStatusContext";
import { useOperatorAuth } from "../context/OperatorAuthContext";
import { useAsyncAction } from "../hooks/useAsyncAction";
import { createApiClient, fetchAllSigningRequests } from "../services/api";
import { ApiClientError, normalizeApiError } from "../services/apiErrors";
import type {
  AuthDigestScheme,
  GetSmartAccountQuery,
  ListSigningRequestsQuery,
  PaginatedSigningRequestsResponse,
  SigningRequestSummaryDto,
  SmartAccountDetailDto,
  SmartAccountDto,
  SmartAccountWasmInspectionDto,
  UpdateSmartAccountPayload,
} from "../types/api";
import { formatTimestamp } from "../utils/formatting";
import { isValidUuid } from "../utils/validation";

export type SmartAccountDetailResult = SmartAccountDto &
  Partial<Pick<SmartAccountDetailDto, "requestCounts" | "wasmInspection">>;

export interface SmartAccountDetailClient {
  getSmartAccount: (
    smartAccountId: string,
    query?: GetSmartAccountQuery,
  ) => Promise<SmartAccountDetailResult>;
  listSigningRequests: (
    query?: ListSigningRequestsQuery,
  ) => Promise<PaginatedSigningRequestsResponse>;
  updateSmartAccount?: (
    smartAccountId: string,
    payload: UpdateSmartAccountPayload,
  ) => Promise<SmartAccountDto>;
}

export interface SmartAccountDetailPageProps {
  client?: SmartAccountDetailClient;
}

export function SmartAccountDetailPage({ client }: SmartAccountDetailPageProps) {
  const { accountId = "" } = useParams();
  const { rpcLatestLedger, isNodeDegraded } = useNodeStatus();
  const { token, actorLabel, onUnauthorized } = useOperatorAuth();

  const tokenRef = useRef(token);
  const actorLabelRef = useRef(actorLabel);
  tokenRef.current = token;
  actorLabelRef.current = actorLabel;

  const resolvedClient = useMemo((): SmartAccountDetailClient => {
    if (client) {
      return client;
    }
    return createApiClient({
      getCredentials: () => ({
        token: tokenRef.current,
        actorLabel: actorLabelRef.current,
      }),
      onUnauthorized,
    });
  }, [client, onUnauthorized]);

  const isAccountIdValidUuid = isValidUuid(accountId);

  const [smartAccount, setSmartAccount] = useState<SmartAccountDetailResult | null>(null);
  const [liveWasmInspection, setLiveWasmInspection] =
    useState<SmartAccountWasmInspectionDto | null>(null);
  const [associatedRequests, setAssociatedRequests] = useState<SigningRequestSummaryDto[]>([]);
  const [isLoading, setIsLoading] = useState<boolean>(isAccountIdValidUuid);
  const [isNotFound, setIsNotFound] = useState(false);
  const [fetchErrorMessage, setFetchErrorMessage] = useState<string | null>(null);

  const [labelInput, setLabelInput] = useState<string>("");
  const [schemeSelection, setSchemeSelection] = useState<"auto" | AuthDigestScheme>("auto");
  const [updateSuccessMessage, setUpdateSuccessMessage] = useState<string | null>(null);
  const [updateValidationError, setUpdateValidationError] = useState<string | null>(null);
  const isMountedRef = useRef(true);
  const activeLoadSequenceRef = useRef(0);

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
    };
  }, []);

  const loadAccountDetail = useCallback(
    async (isCancelledCheck?: () => boolean) => {
      if (!isAccountIdValidUuid) {
        return;
      }

      const loadSequence = ++activeLoadSequenceRef.current;

      if (isMountedRef.current) {
        setIsLoading(true);
        setIsNotFound(false);
        setFetchErrorMessage(null);
      }

      try {
        const [loadedAccount, allAccountRequests] = await Promise.all([
          resolvedClient.getSmartAccount(accountId),
          fetchAllSigningRequests((query) => resolvedClient.listSigningRequests(query), {
            smartAccountId: accountId,
          }),
        ]);

        if (
          !isMountedRef.current ||
          isCancelledCheck?.() ||
          loadSequence !== activeLoadSequenceRef.current
        ) {
          return;
        }

        const matchingRequests = allAccountRequests
          .filter((signingRequest) => signingRequest.smartAccountId === accountId)
          .sort(
            (firstRequest, secondRequest) =>
              firstRequest.minExpirationLedger - secondRequest.minExpirationLedger,
          );

        setSmartAccount(loadedAccount);
        setLiveWasmInspection(loadedAccount.wasmInspection ?? null);
        setLabelInput(loadedAccount.label);
        setSchemeSelection(loadedAccount.schemeOverride ? loadedAccount.authDigestScheme : "auto");
        setAssociatedRequests(matchingRequests);
      } catch (caughtError) {
        if (
          !isMountedRef.current ||
          isCancelledCheck?.() ||
          loadSequence !== activeLoadSequenceRef.current
        ) {
          return;
        }

        const normalizedError = normalizeApiError(caughtError);
        if (
          normalizedError.status === 404 ||
          normalizedError.code === "NOT_FOUND" ||
          (caughtError instanceof ApiClientError && caughtError.status === 404)
        ) {
          setIsNotFound(true);
          setSmartAccount(null);
          return;
        }

        setFetchErrorMessage(normalizedError.userMessage);
      } finally {
        if (
          isMountedRef.current &&
          !isCancelledCheck?.() &&
          loadSequence === activeLoadSequenceRef.current
        ) {
          setIsLoading(false);
        }
      }
    },
    [accountId, isAccountIdValidUuid, resolvedClient],
  );

  useEffect(() => {
    let isCancelled = false;
    void loadAccountDetail(() => isCancelled);
    return () => {
      isCancelled = true;
    };
  }, [loadAccountDetail]);

  const {
    execute: runInspectWasm,
    isPending: isInspectingWasm,
    error: inspectWasmError,
  } = useAsyncAction(async () => {
    const inspectedAccount = await resolvedClient.getSmartAccount(accountId, {
      inspectWasm: true,
    });
    if (isMountedRef.current) {
      setSmartAccount(inspectedAccount);
      setLiveWasmInspection(inspectedAccount.wasmInspection ?? null);
    }
  });

  const {
    execute: runUpdateAccount,
    isPending: isUpdatingAccount,
    error: updateAccountError,
  } = useAsyncAction(async (payload: UpdateSmartAccountPayload) => {
    if (!resolvedClient.updateSmartAccount) {
      return;
    }
    const updatedAccount = await resolvedClient.updateSmartAccount(accountId, payload);
    if (isMountedRef.current) {
      setSmartAccount((previousAccount) => ({
        ...updatedAccount,
        requestCounts: previousAccount?.requestCounts,
        wasmInspection: previousAccount?.wasmInspection ?? liveWasmInspection ?? undefined,
      }));
      setLabelInput(updatedAccount.label);
      setSchemeSelection(updatedAccount.schemeOverride ? updatedAccount.authDigestScheme : "auto");
      setUpdateSuccessMessage("SmartAccount settings updated.");
    }
  });

  function handleSubmitAccountUpdate(submitEvent: FormEvent<HTMLFormElement>) {
    submitEvent.preventDefault();
    setUpdateSuccessMessage(null);

    const trimmedLabel = labelInput.trim();
    if (trimmedLabel.length === 0 || trimmedLabel.length > 120) {
      setUpdateValidationError("Label must be between 1 and 120 characters.");
      return;
    }

    setUpdateValidationError(null);
    const payload: UpdateSmartAccountPayload = {
      label: trimmedLabel,
      ...(schemeSelection === "auto"
        ? { clearSchemeOverride: true }
        : { authDigestSchemeOverride: schemeSelection }),
    };

    void runUpdateAccount(payload);
  }

  const formIdPrefix = useId();
  const labelInputId = `${formIdPrefix}-label`;
  const schemeSelectId = `${formIdPrefix}-scheme`;

  const createRequestHref = useMemo(
    () => `/requests/new?smartAccountId=${encodeURIComponent(accountId)}`,
    [accountId],
  );

  if (!isAccountIdValidUuid) {
    return (
      <section
        className="account-detail-page"
        data-route-id="account-detail"
        aria-labelledby="account-detail-invalid-title"
      >
        <style>{SMART_ACCOUNT_DETAIL_STYLES}</style>
        <div className="account-detail-recovery-card" role="alert">
          <span className="status-badge status-badge--danger">400 Invalid Account ID</span>
          <h1 id="account-detail-invalid-title" className="text-page-title">
            Invalid SmartAccount ID
          </h1>
          <p className="text-body">
            The route parameter{" "}
            <code className="text-mono-code account-detail-inline-code">{accountId}</code> is not a
            valid UUID. Select a registered SmartAccount from the directory.
          </p>
          <div>
            <Link to="/accounts" className="btn btn-primary">
              Return to Smart Accounts
            </Link>
          </div>
        </div>
      </section>
    );
  }

  if (isLoading && smartAccount === null) {
    return (
      <section
        className="account-detail-page"
        data-route-id="account-detail"
        aria-busy="true"
        aria-label="Loading SmartAccount details"
      >
        <style>{SMART_ACCOUNT_DETAIL_STYLES}</style>
        <div className="skeleton-card account-detail-skeleton-card" />
        <div className="skeleton-card account-detail-skeleton-card" />
      </section>
    );
  }

  if (isNotFound) {
    return (
      <section
        className="account-detail-page"
        data-route-id="account-detail"
        aria-labelledby="account-detail-not-found-title"
      >
        <style>{SMART_ACCOUNT_DETAIL_STYLES}</style>
        <div className="account-detail-recovery-card" role="alert">
          <span className="status-badge status-badge--muted">404 Not Found</span>
          <h1 id="account-detail-not-found-title" className="text-page-title">
            SmartAccount not found
          </h1>
          <p className="text-body">
            No SmartAccount record exists for identifier{" "}
            <code className="text-mono-code account-detail-inline-code">{accountId}</code>.
          </p>
          <div>
            <Link to="/accounts" className="btn btn-primary">
              Return to Smart Accounts
            </Link>
          </div>
        </div>
      </section>
    );
  }

  if (fetchErrorMessage !== null && smartAccount === null) {
    return (
      <section
        className="account-detail-page"
        data-route-id="account-detail"
        aria-labelledby="account-detail-error-title"
      >
        <style>{SMART_ACCOUNT_DETAIL_STYLES}</style>
        <div className="banner banner--danger" role="alert">
          <div className="account-detail-error-content">
            <h1 id="account-detail-error-title" className="text-section-title">
              Unable to load SmartAccount details
            </h1>
            <span className="text-body">{fetchErrorMessage}</span>
          </div>
          <div className="account-detail-error-actions">
            <button
              type="button"
              className="btn btn-secondary"
              onClick={() => void loadAccountDetail()}
            >
              Retry
            </button>
            <Link to="/accounts" className="btn btn-ghost">
              Return to Smart Accounts
            </Link>
          </div>
        </div>
      </section>
    );
  }

  if (smartAccount === null) {
    return null;
  }

  return (
    <section
      className="account-detail-page"
      data-route-id="account-detail"
      aria-labelledby="account-detail-title"
    >
      <style>{SMART_ACCOUNT_DETAIL_STYLES}</style>

      <nav className="account-detail-breadcrumb text-meta" aria-label="Breadcrumb">
        <Link to="/accounts" className="account-detail-breadcrumb-link">
          Smart Accounts
        </Link>
        <span aria-hidden="true">/</span>
        <span>{smartAccount.label}</span>
      </nav>

      <div className="account-detail-header">
        <div className="account-detail-title-group">
          <h1 id="account-detail-title" className="text-page-title">
            {smartAccount.label}
          </h1>
          <div className="account-detail-badges">
            <span
              className={
                smartAccount.authDigestScheme === "preimage-v1"
                  ? "status-badge status-badge--open"
                  : "status-badge status-badge--warn"
              }
            >
              <span aria-hidden="true">
                {smartAccount.authDigestScheme === "preimage-v1" ? "✓" : "⚠"}
              </span>
              <span>{smartAccount.authDigestScheme}</span>
            </span>
            {smartAccount.schemeOverride && (
              <span className="status-badge status-badge--warn">Override</span>
            )}
          </div>
        </div>

        {isNodeDegraded ? (
          <button
            type="button"
            className="btn btn-primary"
            disabled
            title="Coordinator or Stellar RPC is unavailable. New signing requests are disabled."
          >
            + New Request for Account
          </button>
        ) : (
          <Link to={createRequestHref} className="btn btn-primary">
            + New Request for Account
          </Link>
        )}
      </div>

      <div className="banner banner--open" role="note">
        <div className="account-detail-note">
          <strong>SmartAccount Lifecycle Scope (OPD-12)</strong>
          <span className="text-body">
            Account labels and auth digest scheme overrides can be updated below. Archiving or
            deleting registered SmartAccounts remains deferred in Phase 1 to preserve audit-trail
            references.
          </span>
        </div>
      </div>

      <section className="account-detail-card" aria-labelledby="account-metadata-heading">
        <h2 id="account-metadata-heading" className="text-section-title">
          Contract Metadata
        </h2>

        <dl className="account-detail-dl">
          <div className="account-detail-dl-row">
            <dt className="text-meta">Contract ID</dt>
            <dd className="account-detail-dl-value">
              <CopyableIdentifier value={smartAccount.contractId} kind="contract" />
            </dd>
          </div>

          <div className="account-detail-dl-row">
            <dt className="text-meta">Network Passphrase</dt>
            <dd className="account-detail-dl-value text-mono-code">
              {smartAccount.networkPassphrase}
            </dd>
          </div>

          <div className="account-detail-dl-row">
            <dt className="text-meta">Auth Digest Scheme</dt>
            <dd className="account-detail-dl-value text-mono-code">
              {smartAccount.authDigestScheme}
            </dd>
          </div>

          <div className="account-detail-dl-row">
            <dt className="text-meta">Scheme Override</dt>
            <dd className="account-detail-dl-value">
              {smartAccount.schemeOverride ? "Yes (Manual Override)" : "No (Auto-detected)"}
            </dd>
          </div>

          <div className="account-detail-dl-row account-detail-dl-row--full">
            <dt className="text-meta">Current WASM Hash</dt>
            <dd className="account-detail-dl-value">
              {smartAccount.currentWasmHash ? (
                <div className="account-detail-wasm-stack">
                  <CopyableIdentifier value={smartAccount.currentWasmHash} kind="hash" truncate />
                  <XdrViewer
                    label="Inspect Full WASM Hash Hex"
                    xdr={smartAccount.currentWasmHash}
                    collapsible
                    defaultOpen={false}
                    downloadFilename={`${smartAccount.id}-wasm-hash.txt`}
                  />
                </div>
              ) : (
                <span className="text-meta">Unavailable (registered with manual override)</span>
              )}
            </dd>
          </div>

          <div className="account-detail-dl-row">
            <dt className="text-meta">Created At</dt>
            <dd className="account-detail-dl-value text-mono-code">
              {formatTimestamp(smartAccount.createdAt)}
            </dd>
          </div>

          <div className="account-detail-dl-row">
            <dt className="text-meta">Updated At</dt>
            <dd className="account-detail-dl-value text-mono-code">
              {formatTimestamp(smartAccount.updatedAt)}
            </dd>
          </div>
        </dl>
      </section>

      <section className="account-detail-card" aria-labelledby="account-wasm-inspection-heading">
        <div className="account-detail-requests-header">
          <div>
            <h2 id="account-wasm-inspection-heading" className="text-section-title">
              Live On-Chain WASM Drift Inspection
            </h2>
            <p className="text-meta">
              Queries Soroban RPC for the deployed contract instance WASM hash and scheme.
            </p>
          </div>
          <button
            type="button"
            className="btn btn-secondary"
            onClick={() => void runInspectWasm()}
            disabled={isInspectingWasm || isNodeDegraded}
          >
            {isInspectingWasm ? "Inspecting…" : "Inspect Live WASM"}
          </button>
        </div>

        {inspectWasmError && (
          <div className="banner banner--danger" role="alert">
            <span>{inspectWasmError.userMessage}</span>
          </div>
        )}

        {liveWasmInspection && (
          <div className="account-detail-wasm-result">
            {liveWasmInspection.driftDetected && (
              <div className="banner banner--warn" role="alert">
                <strong>WASM Scheme Drift Detected</strong>
                <span>
                  {liveWasmInspection.evaluation.invalidationReason ??
                    "The live contract WASM hash differs from the stored snapshot. Review or update the digest scheme override below if needed."}
                </span>
              </div>
            )}

            <dl className="account-detail-dl">
              <div className="account-detail-dl-row">
                <dt className="text-meta">Live WASM Hash</dt>
                <dd className="account-detail-dl-value">
                  {liveWasmInspection.liveWasmHash ? (
                    <CopyableIdentifier
                      value={liveWasmInspection.liveWasmHash}
                      kind="hash"
                      truncate
                    />
                  ) : (
                    <span className="text-meta">Unavailable</span>
                  )}
                </dd>
              </div>
              <div className="account-detail-dl-row">
                <dt className="text-meta">Detected Scheme</dt>
                <dd className="account-detail-dl-value text-mono-code">
                  {liveWasmInspection.inferredScheme ?? "Unknown WASM"}
                </dd>
              </div>
            </dl>
          </div>
        )}
      </section>

      {resolvedClient.updateSmartAccount && (
        <section className="account-detail-card" aria-labelledby="account-update-heading">
          <div>
            <h2 id="account-update-heading" className="text-section-title">
              Update Account Label &amp; Scheme Override
            </h2>
            <p className="text-meta">
              Adjust the human-readable label or configure a manual auth digest scheme override.
            </p>
          </div>

          <form
            className="account-detail-update-form"
            onSubmit={handleSubmitAccountUpdate}
            noValidate
          >
            <div className="account-detail-dl">
              <div className="field">
                <label htmlFor={labelInputId} className="field-label">
                  Account Label
                </label>
                <input
                  id={labelInputId}
                  type="text"
                  className="input"
                  value={labelInput}
                  disabled={isUpdatingAccount || isNodeDegraded}
                  onChange={(changeEvent) => {
                    setLabelInput(changeEvent.target.value);
                    setUpdateValidationError(null);
                    setUpdateSuccessMessage(null);
                  }}
                />
              </div>

              <div className="field">
                <label htmlFor={schemeSelectId} className="field-label">
                  Auth Digest Scheme Mode
                </label>
                <select
                  id={schemeSelectId}
                  className="select"
                  value={schemeSelection}
                  disabled={isUpdatingAccount || isNodeDegraded}
                  onChange={(changeEvent) => {
                    setSchemeSelection(changeEvent.target.value as "auto" | AuthDigestScheme);
                    setUpdateSuccessMessage(null);
                  }}
                >
                  <option value="auto">Auto-detect from Live WASM</option>
                  <option value="preimage-v1">Override: preimage-v1 (OZ v0.8.0+)</option>
                  <option value="legacy-concat">Override: legacy-concat (OZ v0.7.3)</option>
                </select>
              </div>
            </div>

            {updateValidationError && (
              <p className="field-error" role="alert">
                {updateValidationError}
              </p>
            )}

            {updateAccountError && (
              <div className="banner banner--danger" role="alert">
                <span>{updateAccountError.userMessage}</span>
              </div>
            )}

            {updateSuccessMessage && (
              <div className="banner banner--ready" role="status">
                <span>{updateSuccessMessage}</span>
              </div>
            )}

            <div>
              <button
                type="submit"
                className="btn btn-primary"
                disabled={isUpdatingAccount || isNodeDegraded}
                aria-busy={isUpdatingAccount}
              >
                {isUpdatingAccount ? "Saving…" : "Save Account Changes"}
              </button>
            </div>
          </form>
        </section>
      )}

      <section className="account-detail-card" aria-labelledby="account-requests-heading">
        <div className="account-detail-requests-header">
          <div>
            <h2 id="account-requests-heading" className="text-section-title">
              Associated Signing Requests
            </h2>
            <p className="text-meta">
              Requests targeting this SmartAccount ({associatedRequests.length}).
            </p>
          </div>
        </div>

        {associatedRequests.length === 0 ? (
          <div className="account-detail-empty-state">
            <p className="text-body">No signing requests created for this SmartAccount yet.</p>
            {!isNodeDegraded && (
              <Link to={createRequestHref} className="btn btn-secondary">
                Create Signing Request
              </Link>
            )}
          </div>
        ) : (
          <div className="table-container account-detail-table-container">
            <table className="data-table account-detail-requests-table">
              <thead>
                <tr>
                  <th scope="col">Request</th>
                  <th scope="col">Status</th>
                  <th scope="col">Quorum</th>
                  <th scope="col">Expires</th>
                </tr>
              </thead>
              <tbody>
                {associatedRequests.map((signingRequest) => (
                  <tr key={signingRequest.id}>
                    <td className="account-detail-request-primary">
                      <div className="account-detail-request-title-group">
                        <Link
                          to={`/requests/${signingRequest.id}`}
                          className="account-detail-request-link"
                        >
                          {signingRequest.title}
                        </Link>
                        {signingRequest.isWalletMutation && <StatusBadge status="MUTATION_GUARD" />}
                      </div>
                    </td>
                    <td data-label="Status">
                      <StatusBadge status={signingRequest.status} />
                    </td>
                    <td data-label="Quorum">
                      <span
                        className="text-mono-code"
                        aria-label={`${signingRequest.verifiedSignatureCount} of ${signingRequest.requiredThreshold} signatures`}
                      >
                        {signingRequest.verifiedSignatureCount} / {signingRequest.requiredThreshold}
                      </span>
                    </td>
                    <td data-label="Expires">
                      <CountdownLedgerChip
                        minExpirationLedger={signingRequest.minExpirationLedger}
                        rpcLatestLedger={rpcLatestLedger}
                      />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </section>
  );
}

const SMART_ACCOUNT_DETAIL_STYLES = `
.account-detail-page {
  display: flex;
  flex-direction: column;
  gap: var(--space-5);
  min-width: 0;
}

.account-detail-breadcrumb {
  display: flex;
  align-items: center;
  gap: var(--space-2);
  flex-wrap: wrap;
}

.account-detail-breadcrumb-link {
  color: var(--brand-primary);
  text-decoration: none;
  font-weight: 500;
}

.account-detail-breadcrumb-link:hover {
  text-decoration: underline;
}

.account-detail-header {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: var(--space-4);
  flex-wrap: wrap;
}

.account-detail-title-group {
  display: flex;
  flex-direction: column;
  gap: var(--space-2);
  min-width: 0;
}

.account-detail-badges {
  display: flex;
  align-items: center;
  gap: var(--space-2);
  flex-wrap: wrap;
}

.account-detail-note {
  display: flex;
  flex-direction: column;
  gap: var(--space-1);
}

.account-detail-card {
  background-color: var(--bg-surface);
  border: 1px solid var(--border-default);
  border-radius: var(--radius-card);
  padding: var(--space-5);
  display: flex;
  flex-direction: column;
  gap: var(--space-4);
  min-width: 0;
}

.account-detail-dl {
  margin: 0;
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: var(--space-4);
}

.account-detail-dl-row {
  display: flex;
  flex-direction: column;
  gap: var(--space-1);
  min-width: 0;
}

.account-detail-dl-row--full {
  grid-column: 1 / -1;
}

.account-detail-dl-value {
  margin: 0;
  color: var(--text-primary);
  overflow-wrap: anywhere;
}

.account-detail-wasm-stack {
  display: flex;
  flex-direction: column;
  gap: var(--space-2);
}

.account-detail-wasm-result,
.account-detail-update-form {
  display: flex;
  flex-direction: column;
  gap: var(--space-3);
}

.account-detail-recovery-card {
  background-color: var(--bg-surface);
  border: 1px solid var(--border-default);
  border-radius: var(--radius-card);
  padding: var(--space-6);
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: var(--space-3);
}

.account-detail-recovery-card p {
  margin: 0;
}

.account-detail-inline-code {
  background-color: var(--bg-subtle);
  padding: 2px var(--space-2);
  border-radius: var(--radius-control);
}

.account-detail-skeleton-card {
  height: 160px;
}

.account-detail-error-content {
  display: flex;
  flex-direction: column;
  gap: var(--space-1);
}

.account-detail-error-actions {
  display: flex;
  align-items: center;
  gap: var(--space-2);
  flex-wrap: wrap;
}

.account-detail-requests-header p {
  margin: var(--space-1) 0 0;
}

.account-detail-empty-state {
  background-color: var(--bg-canvas);
  border: 1px dashed var(--border-strong);
  border-radius: var(--radius-card);
  padding: var(--space-5);
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: var(--space-3);
}

.account-detail-empty-state p {
  margin: 0;
}

.account-detail-request-title-group {
  display: flex;
  align-items: center;
  gap: var(--space-2);
  flex-wrap: wrap;
}

.account-detail-request-link {
  color: var(--brand-primary);
  font-weight: 600;
  text-decoration: none;
  overflow-wrap: anywhere;
}

.account-detail-request-link:hover {
  color: var(--brand-hover);
  text-decoration: underline;
}

@media (max-width: 767px) {
  .account-detail-card {
    padding: var(--space-4);
  }

  .account-detail-dl {
    grid-template-columns: minmax(0, 1fr);
  }

  .account-detail-table-container {
    border: 0;
    background-color: transparent;
    overflow-x: visible;
  }

  .account-detail-requests-table thead {
    position: absolute;
    width: 1px;
    height: 1px;
    padding: 0;
    margin: -1px;
    overflow: hidden;
    clip: rect(0, 0, 0, 0);
    white-space: nowrap;
    border: 0;
  }

  .account-detail-requests-table,
  .account-detail-requests-table tbody {
    display: block;
    width: 100%;
  }

  .account-detail-requests-table tbody tr {
    display: flex;
    flex-direction: column;
    gap: var(--space-2);
    padding: var(--space-4);
    border: 1px solid var(--border-default);
    border-radius: var(--radius-card);
    background-color: var(--bg-canvas);
    margin-bottom: var(--space-3);
    min-width: 0;
  }

  .account-detail-requests-table tbody td {
    display: flex;
    align-items: center;
    justify-content: space-between;
    flex-wrap: wrap;
    gap: var(--space-2);
    height: auto;
    min-height: 0;
    padding: 0;
    border: 0;
    width: 100%;
    min-width: 0;
  }

  .account-detail-requests-table tbody td.account-detail-request-primary {
    justify-content: flex-start;
    padding-bottom: var(--space-2);
    border-bottom: 1px solid var(--border-default);
  }

  .account-detail-requests-table tbody td[data-label]::before {
    content: attr(data-label);
    font-size: var(--text-meta-size);
    line-height: var(--text-meta-line);
    font-weight: var(--text-meta-weight);
    color: var(--text-secondary);
    flex-shrink: 0;
  }
}
`;
