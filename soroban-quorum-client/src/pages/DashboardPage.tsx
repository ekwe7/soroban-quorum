import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { CopyableIdentifier } from "../components/domain/CopyableIdentifier";
import { CountdownLedgerChip } from "../components/domain/CountdownLedgerChip";
import { StatusBadge } from "../components/domain/StatusBadge";
import { useNodeStatus } from "../context/NodeStatusContext";
import { apiClient, fetchAllSigningRequests, fetchAllSmartAccounts } from "../services/api";
import { normalizeApiError } from "../services/apiErrors";
import type {
  ListSigningRequestsQuery,
  ListSmartAccountsQuery,
  PaginatedSigningRequestsResponse,
  PaginatedSmartAccountsResponse,
  SigningRequestSummaryDto,
  SmartAccountDto,
} from "../types/api";
import { LEDGER_WARNING_THRESHOLD } from "../utils/ledger";

const MAX_RECENT_ACCOUNTS_DISPLAYED = 5;

export interface DashboardApiClient {
  listSmartAccounts: (query?: ListSmartAccountsQuery) => Promise<PaginatedSmartAccountsResponse>;
  listSigningRequests: (
    query?: ListSigningRequestsQuery,
  ) => Promise<PaginatedSigningRequestsResponse>;
}

export interface DashboardPageProps {
  client?: DashboardApiClient;
}

function sortRequestsByUrgencyAscending(
  requests: readonly SigningRequestSummaryDto[],
): SigningRequestSummaryDto[] {
  return [...requests].sort((firstRequest, secondRequest) => {
    const expirationDelta = firstRequest.minExpirationLedger - secondRequest.minExpirationLedger;
    if (expirationDelta !== 0) {
      return expirationDelta;
    }
    return firstRequest.title.localeCompare(secondRequest.title);
  });
}

function selectRecentSmartAccounts(
  accounts: readonly SmartAccountDto[],
  maxCount: number,
): SmartAccountDto[] {
  const sortedAccounts = [...accounts].sort((firstAccount, secondAccount) => {
    const firstCreatedMs = Date.parse(firstAccount.createdAt);
    const secondCreatedMs = Date.parse(secondAccount.createdAt);
    if (Number.isFinite(firstCreatedMs) && Number.isFinite(secondCreatedMs)) {
      return secondCreatedMs - firstCreatedMs;
    }
    return 0;
  });
  return sortedAccounts.slice(0, maxCount);
}

function isActionRequiredStatus(status: SigningRequestSummaryDto["status"]): boolean {
  return status === "OPEN" || status === "READY";
}

function isExpiringSoon(
  signingRequest: SigningRequestSummaryDto,
  rpcLatestLedger: number | null,
): boolean {
  if (!isActionRequiredStatus(signingRequest.status) || rpcLatestLedger === null) {
    return false;
  }
  return signingRequest.minExpirationLedger - rpcLatestLedger <= LEDGER_WARNING_THRESHOLD;
}

export function DashboardPage({ client = apiClient }: DashboardPageProps) {
  const { isNodeDegraded, rpcLatestLedger } = useNodeStatus();
  const [smartAccounts, setSmartAccounts] = useState<SmartAccountDto[]>([]);
  const [signingRequests, setSigningRequests] = useState<SigningRequestSummaryDto[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [fetchErrorMessage, setFetchErrorMessage] = useState<string | null>(null);
  const [hasLoadedOnce, setHasLoadedOnce] = useState(false);
  const isMountedRef = useRef(true);
  const activeLoadSequenceRef = useRef(0);

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
    };
  }, []);

  const loadDashboardData = useCallback(
    async (isCancelledCheck?: () => boolean) => {
      const loadSequence = ++activeLoadSequenceRef.current;

      if (isMountedRef.current) {
        setIsLoading(true);
        setFetchErrorMessage(null);
      }

      try {
        const [loadedAccounts, loadedRequests] = await Promise.all([
          fetchAllSmartAccounts((query) => client.listSmartAccounts(query)),
          fetchAllSigningRequests((query) => client.listSigningRequests(query)),
        ]);

        if (
          !isMountedRef.current ||
          isCancelledCheck?.() ||
          loadSequence !== activeLoadSequenceRef.current
        ) {
          return;
        }

        setSmartAccounts(loadedAccounts);
        setSigningRequests(loadedRequests);
        setHasLoadedOnce(true);
      } catch (caughtError) {
        if (
          !isMountedRef.current ||
          isCancelledCheck?.() ||
          loadSequence !== activeLoadSequenceRef.current
        ) {
          return;
        }
        const normalizedError = normalizeApiError(caughtError);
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
    [client],
  );

  useEffect(() => {
    let isCancelled = false;
    void loadDashboardData(() => isCancelled);
    return () => {
      isCancelled = true;
    };
  }, [loadDashboardData]);

  const needsSignaturesCount = useMemo(
    () => signingRequests.filter((signingRequest) => signingRequest.status === "OPEN").length,
    [signingRequests],
  );

  const readyToExecuteCount = useMemo(
    () => signingRequests.filter((signingRequest) => signingRequest.status === "READY").length,
    [signingRequests],
  );

  const expiringSoonCount = useMemo(
    () =>
      signingRequests.filter((signingRequest) => isExpiringSoon(signingRequest, rpcLatestLedger))
        .length,
    [rpcLatestLedger, signingRequests],
  );

  const actionRequiredRequests = useMemo(() => {
    const filteredRequests = signingRequests.filter((signingRequest) =>
      isActionRequiredStatus(signingRequest.status),
    );
    return sortRequestsByUrgencyAscending(filteredRequests);
  }, [signingRequests]);

  const recentSmartAccounts = useMemo(
    () => selectRecentSmartAccounts(smartAccounts, MAX_RECENT_ACCOUNTS_DISPLAYED),
    [smartAccounts],
  );

  const isZeroAccounts = hasLoadedOnce && smartAccounts.length === 0;
  const isNewRequestDisabled = isNodeDegraded || isLoading || smartAccounts.length === 0;

  let newRequestDisabledTooltip: string | undefined;
  if (isNodeDegraded) {
    newRequestDisabledTooltip =
      "Coordinator or Stellar RPC is unavailable. New signing requests are disabled until connectivity recovers.";
  } else if (isLoading) {
    newRequestDisabledTooltip = "Loading registered SmartAccounts...";
  } else if (smartAccounts.length === 0) {
    newRequestDisabledTooltip =
      "Register at least one SmartAccount before creating a signing request.";
  }

  return (
    <section
      className="dashboard-page"
      data-route-id="overview"
      aria-labelledby="dashboard-page-title"
    >
      <style>{DASHBOARD_PAGE_STYLES}</style>

      <div className="dashboard-header">
        <div className="dashboard-title-block">
          <h1 id="dashboard-page-title" className="text-page-title">
            Operational Overview
          </h1>
          <p className="text-body dashboard-subtitle">
            Immediate triage of pending quorum approvals, expiring authorization windows, and
            registered SmartAccounts.
          </p>
        </div>

        <div className="dashboard-header-actions">
          <Link to="/accounts?register=1" className="btn btn-secondary">
            + Register Smart Account
          </Link>

          {isNewRequestDisabled ? (
            <button
              type="button"
              className="btn btn-primary"
              disabled
              title={newRequestDisabledTooltip}
              aria-label="+ New Signing Request"
            >
              + New Signing Request
            </button>
          ) : (
            <Link to="/requests/new" className="btn btn-primary">
              + New Signing Request
            </Link>
          )}
        </div>
      </div>

      {fetchErrorMessage !== null && (
        <div className="banner banner--danger dashboard-error-banner" role="alert">
          <div className="dashboard-error-content">
            <strong>Failed to load dashboard data</strong>
            <span className="text-body">{fetchErrorMessage}</span>
          </div>
          <button
            type="button"
            className="btn btn-secondary"
            onClick={() => void loadDashboardData()}
            disabled={isLoading}
          >
            {isLoading && <span className="btn-spinner" aria-hidden="true" />}
            <span>Retry</span>
          </button>
        </div>
      )}

      {isLoading && !hasLoadedOnce ? (
        <div className="dashboard-kpi-grid" aria-busy="true" aria-label="Loading summary metrics">
          <div className="skeleton-card dashboard-kpi-skeleton" />
          <div className="skeleton-card dashboard-kpi-skeleton" />
          <div className="skeleton-card dashboard-kpi-skeleton" />
        </div>
      ) : (
        <dl className="dashboard-kpi-grid" aria-label="Operational summary">
          <div className="dashboard-kpi-card">
            <dt className="text-meta">Needs Signatures</dt>
            <dd className="dashboard-kpi-value">{needsSignaturesCount}</dd>
          </div>

          <div className="dashboard-kpi-card">
            <dt className="text-meta">Ready to Execute</dt>
            <dd className="dashboard-kpi-value">{readyToExecuteCount}</dd>
          </div>

          <div className="dashboard-kpi-card">
            <dt className="text-meta">Expiring Soon (&lt; 120 Ledgers)</dt>
            <dd
              className={
                expiringSoonCount > 0
                  ? "dashboard-kpi-value dashboard-kpi-value--warn"
                  : "dashboard-kpi-value"
              }
            >
              {expiringSoonCount}
            </dd>
          </div>
        </dl>
      )}

      <div className="grid-12 dashboard-sections-grid">
        <section className="col-span-12 dashboard-panel" aria-labelledby="action-required-heading">
          <div className="dashboard-panel-header">
            <div>
              <h2 id="action-required-heading" className="text-section-title">
                Action Required
              </h2>
              <p className="text-meta">
                OPEN and READY requests sorted by earliest expiration ledger.
              </p>
            </div>
            <Link to="/requests" className="btn btn-ghost dashboard-section-link">
              View All Requests
            </Link>
          </div>

          {isLoading && !hasLoadedOnce ? (
            <div
              className="dashboard-skeleton-stack"
              aria-busy="true"
              aria-label="Loading requests"
            >
              <div className="skeleton-line" />
              <div className="skeleton-line" />
              <div className="skeleton-line skeleton-line--short" />
            </div>
          ) : fetchErrorMessage !== null && !hasLoadedOnce ? (
            <div className="dashboard-empty-state">
              <p className="text-body">
                Signing request queue is unavailable until the API request succeeds.
              </p>
            </div>
          ) : actionRequiredRequests.length === 0 ? (
            <div className="dashboard-empty-state">
              {isZeroAccounts ? (
                <>
                  <p className="text-section-title">Register a SmartAccount to begin</p>
                  <p className="text-body">
                    Register a Soroban SmartAccount contract before proposing and collecting
                    multi-party signatures.
                  </p>
                  <Link to="/accounts?register=1" className="btn btn-primary">
                    Register Your First Account
                  </Link>
                </>
              ) : (
                <>
                  <p className="text-section-title">No open signing requests</p>
                  <p className="text-body">
                    There are no OPEN or READY requests awaiting signatures or execution right now.
                  </p>
                  <div className="dashboard-empty-actions">
                    {isNodeDegraded ? (
                      <button
                        type="button"
                        className="btn btn-primary"
                        disabled
                        title={newRequestDisabledTooltip}
                      >
                        Create Signing Request
                      </button>
                    ) : (
                      <Link to="/requests/new" className="btn btn-primary">
                        Create Signing Request
                      </Link>
                    )}
                    <Link to="/requests" className="btn btn-secondary">
                      Browse All Requests
                    </Link>
                  </div>
                </>
              )}
            </div>
          ) : (
            <div className="table-container dashboard-table-container">
              <table className="data-table dashboard-action-table">
                <thead>
                  <tr>
                    <th scope="col">Request</th>
                    <th scope="col">Status</th>
                    <th scope="col">Quorum</th>
                    <th scope="col">Expires</th>
                    <th scope="col">Smart Account</th>
                  </tr>
                </thead>
                <tbody>
                  {actionRequiredRequests.map((signingRequest) => (
                    <tr key={signingRequest.id}>
                      <td className="action-cell-primary">
                        <div className="action-title-group">
                          <Link
                            to={`/requests/${signingRequest.id}`}
                            className="dashboard-request-link"
                          >
                            {signingRequest.title}
                          </Link>
                          {signingRequest.isWalletMutation && (
                            <StatusBadge status="MUTATION_GUARD" />
                          )}
                        </div>
                      </td>
                      <td data-label="Status">
                        <StatusBadge status={signingRequest.status} />
                      </td>
                      <td data-label="Quorum">
                        <span
                          className="text-mono-code dashboard-quorum-text"
                          aria-label={`${signingRequest.verifiedSignatureCount} of ${signingRequest.requiredThreshold} signatures`}
                        >
                          {signingRequest.verifiedSignatureCount} /{" "}
                          {signingRequest.requiredThreshold}
                        </span>
                      </td>
                      <td data-label="Expires">
                        <CountdownLedgerChip
                          minExpirationLedger={signingRequest.minExpirationLedger}
                          rpcLatestLedger={rpcLatestLedger}
                        />
                      </td>
                      <td data-label="Smart Account">
                        <CopyableIdentifier
                          value={signingRequest.smartAccountContractId}
                          kind="contract"
                          truncate
                        />
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>

        <section
          className="col-span-12 dashboard-panel"
          aria-labelledby="registered-accounts-heading"
        >
          <div className="dashboard-panel-header">
            <div>
              <h2 id="registered-accounts-heading" className="text-section-title">
                Registered Smart Accounts
              </h2>
              <p className="text-meta">
                Up to {MAX_RECENT_ACCOUNTS_DISPLAYED} recently registered SmartAccount contracts.
              </p>
            </div>
            <Link to="/accounts" className="btn btn-ghost dashboard-section-link">
              View All Accounts
            </Link>
          </div>

          {isLoading && !hasLoadedOnce ? (
            <div
              className="dashboard-skeleton-stack"
              aria-busy="true"
              aria-label="Loading accounts"
            >
              <div className="skeleton-line" />
              <div className="skeleton-line skeleton-line--short" />
            </div>
          ) : fetchErrorMessage !== null && !hasLoadedOnce ? (
            <div className="dashboard-empty-state">
              <p className="text-body">
                SmartAccounts list is unavailable until the API request succeeds.
              </p>
            </div>
          ) : recentSmartAccounts.length === 0 ? (
            <div className="dashboard-empty-state">
              <p className="text-section-title">No SmartAccounts registered yet</p>
              <p className="text-body">
                Register a deployed Soroban SmartAccount contract to detect its auth digest scheme
                and coordinate co-signers.
              </p>
              <Link to="/accounts?register=1" className="btn btn-primary">
                Register Smart Account
              </Link>
            </div>
          ) : (
            <ul className="dashboard-accounts-list">
              {recentSmartAccounts.map((smartAccount) => (
                <li key={smartAccount.id} className="dashboard-account-item">
                  <div className="dashboard-account-identity">
                    <Link to={`/accounts/${smartAccount.id}`} className="dashboard-account-link">
                      {smartAccount.label}
                    </Link>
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
                  </div>

                  <div className="dashboard-account-contract">
                    <CopyableIdentifier value={smartAccount.contractId} kind="contract" truncate />
                  </div>
                </li>
              ))}
            </ul>
          )}
        </section>
      </div>
    </section>
  );
}

const DASHBOARD_PAGE_STYLES = `
.dashboard-page {
  display: flex;
  flex-direction: column;
  gap: var(--space-5);
  min-width: 0;
}

.dashboard-header {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: var(--space-4);
  flex-wrap: wrap;
}

.dashboard-title-block {
  display: flex;
  flex-direction: column;
  gap: var(--space-1);
  min-width: 0;
}

.dashboard-subtitle {
  margin: 0;
  color: var(--text-secondary);
}

.dashboard-header-actions {
  display: flex;
  align-items: center;
  gap: var(--space-2);
  flex-wrap: wrap;
}

.dashboard-error-banner {
  align-items: center;
}

.dashboard-error-content {
  display: flex;
  flex-direction: column;
  gap: var(--space-1);
}

.dashboard-kpi-grid {
  margin: 0;
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: var(--space-4);
}

.dashboard-kpi-card {
  background-color: var(--bg-surface);
  border: 1px solid var(--border-default);
  border-radius: var(--radius-card);
  padding: var(--space-4) var(--space-5);
  display: flex;
  flex-direction: column;
  gap: var(--space-2);
  min-width: 0;
}

.dashboard-kpi-value {
  margin: 0;
  font-size: 28px;
  line-height: 34px;
  font-weight: 600;
  color: var(--text-primary);
  font-variant-numeric: tabular-nums;
}

.dashboard-kpi-value--warn {
  color: var(--status-warn-fg);
}

.dashboard-kpi-skeleton {
  height: 92px;
}

.dashboard-sections-grid {
  gap: var(--space-5);
}

.dashboard-panel {
  background-color: var(--bg-surface);
  border: 1px solid var(--border-default);
  border-radius: var(--radius-card);
  padding: var(--space-5);
  display: flex;
  flex-direction: column;
  gap: var(--space-4);
  min-width: 0;
}

.dashboard-panel-header {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: var(--space-3);
  flex-wrap: wrap;
}

.dashboard-panel-header p {
  margin: var(--space-1) 0 0;
}

.dashboard-section-link {
  min-height: 32px;
  padding: var(--space-1) var(--space-3);
}

.dashboard-skeleton-stack {
  display: flex;
  flex-direction: column;
  gap: var(--space-3);
  padding: var(--space-2) 0;
}

.dashboard-empty-state {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: var(--space-3);
  padding: var(--space-5);
  background-color: var(--bg-canvas);
  border: 1px dashed var(--border-strong);
  border-radius: var(--radius-card);
}

.dashboard-empty-state p {
  margin: 0;
}

.dashboard-empty-actions {
  display: flex;
  align-items: center;
  gap: var(--space-2);
  flex-wrap: wrap;
}

.action-title-group {
  display: flex;
  align-items: center;
  gap: var(--space-2);
  flex-wrap: wrap;
}

.dashboard-request-link,
.dashboard-account-link {
  color: var(--brand-primary);
  font-weight: 600;
  text-decoration: none;
  overflow-wrap: anywhere;
}

.dashboard-request-link:hover,
.dashboard-account-link:hover {
  color: var(--brand-hover);
  text-decoration: underline;
}

.dashboard-quorum-text {
  white-space: nowrap;
  font-weight: 500;
}

.dashboard-accounts-list {
  list-style: none;
  margin: 0;
  padding: 0;
  display: flex;
  flex-direction: column;
}

.dashboard-account-item {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--space-3);
  padding: var(--space-3) 0;
  border-bottom: 1px solid var(--border-default);
  flex-wrap: wrap;
  min-width: 0;
}

.dashboard-account-item:last-child {
  border-bottom: 0;
  padding-bottom: 0;
}

.dashboard-account-item:first-child {
  padding-top: 0;
}

.dashboard-account-identity {
  display: flex;
  align-items: center;
  gap: var(--space-2);
  flex-wrap: wrap;
  min-width: 0;
}

.dashboard-account-contract {
  min-width: 0;
  max-width: 100%;
}

@media (max-width: 767px) {
  .dashboard-kpi-grid {
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: var(--space-3);
  }

  .dashboard-kpi-card {
    padding: var(--space-3) var(--space-4);
  }

  .dashboard-panel {
    padding: var(--space-4);
  }

  .dashboard-table-container {
    border: 0;
    background-color: transparent;
    overflow-x: visible;
  }

  .dashboard-action-table thead {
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

  .dashboard-action-table,
  .dashboard-action-table tbody {
    display: block;
    width: 100%;
  }

  .dashboard-action-table tbody tr {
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

  .dashboard-action-table tbody tr:last-child {
    margin-bottom: 0;
    border-bottom: 1px solid var(--border-default);
  }

  .dashboard-action-table tbody td {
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

  .dashboard-action-table tbody td.action-cell-primary {
    justify-content: flex-start;
    padding-bottom: var(--space-2);
    border-bottom: 1px solid var(--border-default);
  }

  .dashboard-action-table tbody td[data-label]::before {
    content: attr(data-label);
    font-size: var(--text-meta-size);
    line-height: var(--text-meta-line);
    font-weight: var(--text-meta-weight);
    color: var(--text-secondary);
    flex-shrink: 0;
  }

  .dashboard-account-item {
    flex-direction: column;
    align-items: flex-start;
  }
}

@media (max-width: 479px) {
  .dashboard-kpi-grid {
    grid-template-columns: minmax(0, 1fr);
  }
}
`;
