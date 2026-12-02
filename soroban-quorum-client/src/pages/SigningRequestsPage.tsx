import { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { CopyableIdentifier } from "../components/domain/CopyableIdentifier";
import { CountdownLedgerChip } from "../components/domain/CountdownLedgerChip";
import { StatusBadge } from "../components/domain/StatusBadge";
import { useNodeStatus } from "../context/NodeStatusContext";
import { useOperatorAuth } from "../context/OperatorAuthContext";
import { createApiClient } from "../services/api";
import { normalizeApiError } from "../services/apiErrors";
import type {
  ListSigningRequestsQuery,
  PaginatedSigningRequestsResponse,
  SigningRequestStatus,
  SigningRequestSummaryDto,
} from "../types/api";
import { formatTimestamp } from "../utils/formatting";
import { isValidUuid } from "../utils/validation";

const DEFAULT_PAGE_SIZE = 25;
const ATTENTION_FETCH_LIMIT = 100;

export type RequestQueueFilterTab =
  "ALL" | "OPEN" | "READY" | "SUBMITTED" | "EXECUTED" | "ATTENTION";

interface FilterTabDefinition {
  id: RequestQueueFilterTab;
  label: string;
  apiStatus?: SigningRequestStatus;
}

const REQUEST_FILTER_TABS: readonly FilterTabDefinition[] = [
  { id: "ALL", label: "All" },
  { id: "OPEN", label: "Open", apiStatus: "OPEN" },
  { id: "READY", label: "Ready", apiStatus: "READY" },
  { id: "SUBMITTED", label: "Submitted", apiStatus: "SUBMITTED" },
  { id: "EXECUTED", label: "Executed", apiStatus: "EXECUTED" },
  { id: "ATTENTION", label: "Attention" },
];

const ATTENTION_STATUS_SET: ReadonlySet<SigningRequestStatus> = new Set([
  "FAILED",
  "EXPIRED",
  "CANCELLED",
  "INVALIDATED",
]);

export interface SigningRequestsPageClient {
  listSigningRequests: (
    query?: ListSigningRequestsQuery,
  ) => Promise<PaginatedSigningRequestsResponse>;
}

export interface SigningRequestsPageProps {
  client?: SigningRequestsPageClient;
  pageSize?: number;
}

function matchesTabStatus(
  signingRequest: SigningRequestSummaryDto,
  selectedTab: RequestQueueFilterTab,
): boolean {
  if (selectedTab === "ALL") {
    return true;
  }
  if (selectedTab === "ATTENTION") {
    return ATTENTION_STATUS_SET.has(signingRequest.status);
  }
  return signingRequest.status === selectedTab;
}

function matchesSearchQuery(
  signingRequest: SigningRequestSummaryDto,
  normalizedSearchTerm: string,
): boolean {
  if (normalizedSearchTerm.length === 0) {
    return true;
  }

  return (
    signingRequest.title.toLowerCase().includes(normalizedSearchTerm) ||
    signingRequest.id.toLowerCase().includes(normalizedSearchTerm) ||
    signingRequest.smartAccountContractId.toLowerCase().includes(normalizedSearchTerm) ||
    signingRequest.frozenContextHash.toLowerCase().includes(normalizedSearchTerm)
  );
}

export function SigningRequestsPage({
  client,
  pageSize = DEFAULT_PAGE_SIZE,
}: SigningRequestsPageProps) {
  const { rpcLatestLedger } = useNodeStatus();
  const { token, actorLabel, onUnauthorized } = useOperatorAuth();
  const [searchParams, setSearchParams] = useSearchParams();

  const tokenRef = useRef(token);
  const actorLabelRef = useRef(actorLabel);
  tokenRef.current = token;
  actorLabelRef.current = actorLabel;

  const defaultAuthenticatedClient = useMemo(
    () =>
      createApiClient({
        getCredentials: () => ({
          token: tokenRef.current,
          actorLabel: actorLabelRef.current,
        }),
        onUnauthorized,
      }),
    [onUnauthorized],
  );

  const resolvedClient = client ?? defaultAuthenticatedClient;

  const rawAccountFilterParam = searchParams.get("smartAccountId")?.trim() ?? "";
  const validSmartAccountFilterId = isValidUuid(rawAccountFilterParam)
    ? rawAccountFilterParam
    : undefined;

  const [selectedTab, setSelectedTab] = useState<RequestQueueFilterTab>("ALL");
  const [searchFilterInput, setSearchFilterInput] = useState("");
  const [paginationOffset, setPaginationOffset] = useState(0);
  const [signingRequests, setSigningRequests] = useState<SigningRequestSummaryDto[]>([]);
  const [totalMatchingCount, setTotalMatchingCount] = useState(0);
  const [isLoading, setIsLoading] = useState(true);
  const [hasLoadedOnce, setHasLoadedOnce] = useState(false);
  const [fetchErrorMessage, setFetchErrorMessage] = useState<string | null>(null);

  const isMountedRef = useRef(true);
  const requestSequenceRef = useRef(0);
  const searchInputId = useId();

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
    };
  }, []);

  const loadSigningRequests = useCallback(async () => {
    const requestSequence = requestSequenceRef.current + 1;
    requestSequenceRef.current = requestSequence;

    if (isMountedRef.current) {
      setIsLoading(true);
      setFetchErrorMessage(null);
    }

    const trimmedSearch = searchFilterInput.trim();
    const normalizedSearchTerm = trimmedSearch.toLowerCase();
    const activeTabConfig = REQUEST_FILTER_TABS.find((tabItem) => tabItem.id === selectedTab);

    const requestQuery: ListSigningRequestsQuery =
      selectedTab === "ATTENTION"
        ? {
            limit: ATTENTION_FETCH_LIMIT,
            offset: 0,
            search: trimmedSearch.length > 0 ? trimmedSearch : undefined,
            smartAccountId: validSmartAccountFilterId,
          }
        : {
            limit: pageSize,
            offset: paginationOffset,
            status: activeTabConfig?.apiStatus,
            search: trimmedSearch.length > 0 ? trimmedSearch : undefined,
            smartAccountId: validSmartAccountFilterId,
          };

    try {
      const response = await resolvedClient.listSigningRequests(requestQuery);
      if (!isMountedRef.current || requestSequenceRef.current !== requestSequence) {
        return;
      }

      const rawRequests = Array.isArray(response?.requests) ? response.requests : [];
      const tabAndSearchFiltered = rawRequests.filter(
        (signingRequest) =>
          matchesTabStatus(signingRequest, selectedTab) &&
          matchesSearchQuery(signingRequest, normalizedSearchTerm) &&
          (validSmartAccountFilterId === undefined ||
            signingRequest.smartAccountId === validSmartAccountFilterId),
      );

      if (selectedTab === "ATTENTION") {
        const paginatedSlice = tabAndSearchFiltered.slice(
          paginationOffset,
          paginationOffset + pageSize,
        );
        setSigningRequests(paginatedSlice);
        setTotalMatchingCount(tabAndSearchFiltered.length);
      } else {
        const serverCountMatchesPage = tabAndSearchFiltered.length === rawRequests.length;
        const resolvedTotalCount =
          serverCountMatchesPage && typeof response?.total === "number"
            ? response.total
            : tabAndSearchFiltered.length;
        setSigningRequests(tabAndSearchFiltered);
        setTotalMatchingCount(resolvedTotalCount);
      }

      setHasLoadedOnce(true);
    } catch (caughtError) {
      if (!isMountedRef.current || requestSequenceRef.current !== requestSequence) {
        return;
      }
      const normalizedError = normalizeApiError(caughtError);
      setFetchErrorMessage(normalizedError.userMessage);
    } finally {
      if (isMountedRef.current && requestSequenceRef.current === requestSequence) {
        setIsLoading(false);
      }
    }
  }, [
    pageSize,
    paginationOffset,
    resolvedClient,
    searchFilterInput,
    selectedTab,
    validSmartAccountFilterId,
  ]);

  useEffect(() => {
    void loadSigningRequests();
  }, [loadSigningRequests]);

  function handleTabSelection(nextTab: RequestQueueFilterTab) {
    setSelectedTab(nextTab);
    setPaginationOffset(0);
  }

  function handleSearchInputChange(nextSearchValue: string) {
    setSearchFilterInput(nextSearchValue);
    setPaginationOffset(0);
  }

  function handleClearFilters() {
    setSelectedTab("ALL");
    setSearchFilterInput("");
    setPaginationOffset(0);
    if (searchParams.has("smartAccountId")) {
      const nextParams = new URLSearchParams(searchParams);
      nextParams.delete("smartAccountId");
      setSearchParams(nextParams, { replace: true });
    }
  }

  const hasActiveFilters =
    selectedTab !== "ALL" ||
    searchFilterInput.trim().length > 0 ||
    validSmartAccountFilterId !== undefined;

  const rangeStart = totalMatchingCount === 0 ? 0 : paginationOffset + 1;
  const rangeEnd = Math.min(paginationOffset + signingRequests.length, totalMatchingCount);
  const currentPageNumber = Math.floor(paginationOffset / pageSize) + 1;
  const totalPageCount = Math.max(1, Math.ceil(totalMatchingCount / pageSize));
  const hasPreviousPage = paginationOffset > 0;
  const hasNextPage = paginationOffset + pageSize < totalMatchingCount;

  return (
    <section
      className="requests-page"
      data-route-id="requests-list"
      aria-labelledby="signing-requests-page-title"
    >
      <style>{SIGNING_REQUESTS_PAGE_STYLES}</style>

      <div className="requests-header">
        <div className="requests-title-block">
          <h1 id="signing-requests-page-title" className="text-page-title">
            Signing Requests
          </h1>
          <p className="text-body requests-subtitle">
            Operational queue of frozen multi-party SmartAccount authorization proposals across
            lifecycle states.
          </p>
        </div>

        <Link to="/requests/new" className="btn btn-primary">
          + New Signing Request
        </Link>
      </div>

      {fetchErrorMessage !== null && (
        <div className="banner banner--danger requests-error-banner" role="alert">
          <div className="requests-error-content">
            <strong>Failed to load signing requests</strong>
            <span className="text-body">{fetchErrorMessage}</span>
          </div>
          <button
            type="button"
            className="btn btn-secondary"
            onClick={() => void loadSigningRequests()}
            disabled={isLoading}
          >
            {isLoading && <span className="btn-spinner" aria-hidden="true" />}
            <span>Retry</span>
          </button>
        </div>
      )}

      <div className="requests-controls-card">
        <div
          className="requests-tablist"
          role="tablist"
          aria-label="Filter signing requests by status"
        >
          {REQUEST_FILTER_TABS.map((tabDefinition) => {
            const isSelected = selectedTab === tabDefinition.id;
            return (
              <button
                key={tabDefinition.id}
                type="button"
                role="tab"
                aria-selected={isSelected}
                className={isSelected ? "requests-tab requests-tab--active" : "requests-tab"}
                onClick={() => handleTabSelection(tabDefinition.id)}
              >
                {tabDefinition.label}
              </button>
            );
          })}
        </div>

        <div className="requests-search-row">
          <div className="field requests-search-field">
            <label htmlFor={searchInputId} className="field-label">
              Search Signing Requests
            </label>
            <input
              id={searchInputId}
              type="search"
              className="input"
              value={searchFilterInput}
              onChange={(changeEvent) => handleSearchInputChange(changeEvent.target.value)}
              placeholder="Filter by title, C... contract ID, context hash, or UUID"
            />
          </div>

          <div className="requests-toolbar-meta">
            {validSmartAccountFilterId !== undefined && (
              <span className="status-badge status-badge--open">Account Filtered</span>
            )}
            <span className="text-meta requests-count-label">
              Showing {rangeStart}&ndash;{rangeEnd} of {totalMatchingCount}
            </span>
          </div>
        </div>
      </div>

      {isLoading && !hasLoadedOnce ? (
        <div
          className="requests-skeleton-panel"
          aria-busy="true"
          aria-label="Loading signing requests"
        >
          <div className="skeleton-line" />
          <div className="skeleton-line" />
          <div className="skeleton-line skeleton-line--short" />
        </div>
      ) : fetchErrorMessage !== null && !hasLoadedOnce ? (
        <div className="requests-empty-state">
          <p className="text-body">
            Signing requests are unavailable until the coordinator API request succeeds.
          </p>
        </div>
      ) : signingRequests.length === 0 && !hasActiveFilters ? (
        <div className="requests-empty-state">
          <p className="text-section-title">No signing requests yet</p>
          <p className="text-body">
            Create a signing request from a simulated Soroban transaction or authorization payload
            to begin collecting quorum approvals.
          </p>
          <Link to="/requests/new" className="btn btn-primary">
            + New Signing Request
          </Link>
        </div>
      ) : signingRequests.length === 0 ? (
        <div className="requests-empty-state">
          <p className="text-section-title">No signing requests match your filters</p>
          <p className="text-body">
            Try switching status tabs or clearing your search query to inspect other proposals.
          </p>
          <button type="button" className="btn btn-secondary" onClick={handleClearFilters}>
            Clear Filters
          </button>
        </div>
      ) : (
        <>
          <div className="table-container requests-table-container">
            <table className="data-table requests-data-table">
              <thead>
                <tr>
                  <th scope="col">Title</th>
                  <th scope="col">Smart Account</th>
                  <th scope="col">Status</th>
                  <th scope="col">Quorum</th>
                  <th scope="col">Expiration</th>
                  <th scope="col">Context Hash</th>
                  <th scope="col">Created</th>
                </tr>
              </thead>
              <tbody>
                {signingRequests.map((signingRequest) => (
                  <tr key={signingRequest.id}>
                    <td className="requests-cell-primary">
                      <Link to={`/requests/${signingRequest.id}`} className="requests-title-link">
                        {signingRequest.title}
                      </Link>
                    </td>
                    <td data-label="Smart Account">
                      <CopyableIdentifier
                        value={signingRequest.smartAccountContractId}
                        kind="contract"
                        truncate
                      />
                    </td>
                    <td data-label="Status">
                      <div className="requests-status-badges">
                        <StatusBadge status={signingRequest.status} />
                        {signingRequest.isWalletMutation && <StatusBadge status="MUTATION_GUARD" />}
                      </div>
                    </td>
                    <td data-label="Quorum">
                      <span
                        className="text-mono-code"
                        aria-label={`${signingRequest.verifiedSignatureCount} of ${signingRequest.requiredThreshold} verified signatures`}
                      >
                        {signingRequest.verifiedSignatureCount} / {signingRequest.requiredThreshold}
                      </span>
                    </td>
                    <td data-label="Expiration">
                      <CountdownLedgerChip
                        minExpirationLedger={signingRequest.minExpirationLedger}
                        rpcLatestLedger={rpcLatestLedger}
                      />
                    </td>
                    <td data-label="Context Hash">
                      <CopyableIdentifier
                        value={signingRequest.frozenContextHash}
                        kind="hash"
                        truncate
                      />
                    </td>
                    <td data-label="Created">
                      <span className="text-meta text-mono-code">
                        {formatTimestamp(signingRequest.createdAt)}
                      </span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          <nav className="requests-pagination" aria-label="Signing requests pagination">
            <span className="text-meta">
              Page {currentPageNumber} of {totalPageCount} ({totalMatchingCount} total)
            </span>
            <div className="requests-pagination-actions">
              <button
                type="button"
                className="btn btn-secondary"
                disabled={!hasPreviousPage || isLoading}
                onClick={() =>
                  setPaginationOffset((previousOffset) => Math.max(0, previousOffset - pageSize))
                }
              >
                Previous
              </button>
              <button
                type="button"
                className="btn btn-secondary"
                disabled={!hasNextPage || isLoading}
                onClick={() => setPaginationOffset((previousOffset) => previousOffset + pageSize)}
              >
                Next
              </button>
            </div>
          </nav>
        </>
      )}
    </section>
  );
}

const SIGNING_REQUESTS_PAGE_STYLES = `
.requests-page {
  display: flex;
  flex-direction: column;
  gap: var(--space-5);
  min-width: 0;
}

.requests-header {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: var(--space-4);
  flex-wrap: wrap;
}

.requests-title-block {
  display: flex;
  flex-direction: column;
  gap: var(--space-1);
  min-width: 0;
}

.requests-subtitle {
  margin: 0;
  color: var(--text-secondary);
}

.requests-error-banner {
  align-items: center;
}

.requests-error-content {
  display: flex;
  flex-direction: column;
  gap: var(--space-1);
}

.requests-controls-card {
  background-color: var(--bg-surface);
  border: 1px solid var(--border-default);
  border-radius: var(--radius-card);
  padding: var(--space-4);
  display: flex;
  flex-direction: column;
  gap: var(--space-4);
}

.requests-tablist {
  display: flex;
  align-items: center;
  gap: var(--space-2);
  flex-wrap: wrap;
  border-bottom: 1px solid var(--border-default);
  padding-bottom: var(--space-3);
}

.requests-tab {
  min-height: 36px;
  padding: var(--space-1) var(--space-3);
  border-radius: var(--radius-control);
  border: 1px solid var(--border-default);
  background-color: var(--bg-canvas);
  color: var(--text-secondary);
  font-family: var(--font-sans);
  font-size: var(--text-body-size);
  line-height: var(--text-body-line);
  font-weight: 500;
  cursor: pointer;
}

.requests-tab:hover {
  background-color: var(--bg-subtle);
  color: var(--text-primary);
}

.requests-tab--active {
  background-color: var(--status-open-bg);
  color: var(--status-open-fg);
  border-color: #BFDBFE;
  font-weight: 600;
}

.requests-search-row {
  display: flex;
  align-items: flex-end;
  justify-content: space-between;
  gap: var(--space-4);
  flex-wrap: wrap;
}

.requests-search-field {
  flex: 1 1 300px;
  max-width: 480px;
}

.requests-toolbar-meta {
  display: inline-flex;
  align-items: center;
  gap: var(--space-3);
  padding-bottom: var(--space-2);
}

.requests-count-label {
  white-space: nowrap;
}

.requests-skeleton-panel {
  background-color: var(--bg-surface);
  border: 1px solid var(--border-default);
  border-radius: var(--radius-card);
  padding: var(--space-5);
  display: flex;
  flex-direction: column;
  gap: var(--space-3);
}

.requests-empty-state {
  background-color: var(--bg-surface);
  border: 1px dashed var(--border-strong);
  border-radius: var(--radius-card);
  padding: var(--space-6);
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: var(--space-3);
}

.requests-empty-state p {
  margin: 0;
}

.requests-title-link {
  color: var(--brand-primary);
  font-weight: 600;
  text-decoration: none;
  overflow-wrap: anywhere;
}

.requests-title-link:hover {
  color: var(--brand-hover);
  text-decoration: underline;
}

.requests-status-badges {
  display: inline-flex;
  align-items: center;
  gap: var(--space-2);
  flex-wrap: wrap;
}

.requests-pagination {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--space-3);
  flex-wrap: wrap;
}

.requests-pagination-actions {
  display: inline-flex;
  align-items: center;
  gap: var(--space-2);
}

@media (max-width: 767px) {
  .requests-table-container {
    border: 0;
    background-color: transparent;
    overflow-x: visible;
  }

  .requests-data-table thead {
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

  .requests-data-table,
  .requests-data-table tbody {
    display: block;
    width: 100%;
  }

  .requests-data-table tbody tr {
    display: flex;
    flex-direction: column;
    gap: var(--space-2);
    padding: var(--space-4);
    border: 1px solid var(--border-default);
    border-radius: var(--radius-card);
    background-color: var(--bg-surface);
    margin-bottom: var(--space-3);
    min-width: 0;
  }

  .requests-data-table tbody tr:last-child {
    margin-bottom: 0;
    border-bottom: 1px solid var(--border-default);
  }

  .requests-data-table tbody td {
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

  .requests-data-table tbody td.requests-cell-primary {
    justify-content: flex-start;
    padding-bottom: var(--space-2);
    border-bottom: 1px solid var(--border-default);
  }

  .requests-data-table tbody td[data-label]::before {
    content: attr(data-label);
    font-size: var(--text-meta-size);
    line-height: var(--text-meta-line);
    font-weight: var(--text-meta-weight);
    color: var(--text-secondary);
    flex-shrink: 0;
  }
}
`;
