import { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { CopyableIdentifier } from "../components/domain/CopyableIdentifier";
import {
  RegisterAccountDrawer,
  type RegisterAccountClient,
} from "../components/modals/RegisterAccountDrawer";
import { useOperatorAuth } from "../context/OperatorAuthContext";
import { createApiClient, fetchAllSmartAccounts } from "../services/api";
import { normalizeApiError } from "../services/apiErrors";
import type {
  ListSmartAccountsQuery,
  PaginatedSmartAccountsResponse,
  SmartAccountDto,
} from "../types/api";
import { formatTimestamp, truncateMiddle } from "../utils/formatting";

export interface SmartAccountsPageClient extends RegisterAccountClient {
  listSmartAccounts: (query?: ListSmartAccountsQuery) => Promise<PaginatedSmartAccountsResponse>;
}

export interface SmartAccountsPageProps {
  client?: SmartAccountsPageClient;
}

export function SmartAccountsPage({ client }: SmartAccountsPageProps) {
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

  const [smartAccounts, setSmartAccounts] = useState<SmartAccountDto[]>([]);
  const [searchFilterInput, setSearchFilterInput] = useState("");
  const [isLoading, setIsLoading] = useState(true);
  const [hasLoadedOnce, setHasLoadedOnce] = useState(false);
  const [fetchErrorMessage, setFetchErrorMessage] = useState<string | null>(null);
  const [isRegisterDrawerOpen, setIsRegisterDrawerOpen] = useState(
    () => searchParams.get("register") === "1",
  );

  const isMountedRef = useRef(true);
  const searchInputId = useId();

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
    };
  }, []);

  useEffect(() => {
    if (searchParams.get("register") === "1") {
      setIsRegisterDrawerOpen(true);
    }
  }, [searchParams]);

  const loadSmartAccounts = useCallback(
    async (isCancelledCheck?: () => boolean) => {
      if (isMountedRef.current) {
        setIsLoading(true);
        setFetchErrorMessage(null);
      }

      try {
        const loadedAccounts = await fetchAllSmartAccounts((query) =>
          resolvedClient.listSmartAccounts(query),
        );
        if (!isMountedRef.current || isCancelledCheck?.()) {
          return;
        }

        setSmartAccounts(loadedAccounts);
        setHasLoadedOnce(true);
      } catch (caughtError) {
        if (!isMountedRef.current || isCancelledCheck?.()) {
          return;
        }
        const normalizedError = normalizeApiError(caughtError);
        setFetchErrorMessage(normalizedError.userMessage);
      } finally {
        if (isMountedRef.current && !isCancelledCheck?.()) {
          setIsLoading(false);
        }
      }
    },
    [resolvedClient],
  );

  useEffect(() => {
    let isCancelled = false;
    void loadSmartAccounts(() => isCancelled);
    return () => {
      isCancelled = true;
    };
  }, [loadSmartAccounts]);

  const normalizedSearchTerm = searchFilterInput.trim().toLowerCase();
  const filteredSmartAccounts = useMemo(() => {
    if (normalizedSearchTerm.length === 0) {
      return smartAccounts;
    }

    return smartAccounts.filter(
      (smartAccount) =>
        smartAccount.label.toLowerCase().includes(normalizedSearchTerm) ||
        smartAccount.contractId.toLowerCase().includes(normalizedSearchTerm),
    );
  }, [normalizedSearchTerm, smartAccounts]);

  const handleOpenRegisterDrawer = useCallback(() => {
    setIsRegisterDrawerOpen(true);
  }, []);

  const handleCloseRegisterDrawer = useCallback(() => {
    setIsRegisterDrawerOpen(false);
    if (searchParams.has("register")) {
      const nextSearchParams = new URLSearchParams(searchParams);
      nextSearchParams.delete("register");
      setSearchParams(nextSearchParams, { replace: true });
    }
  }, [searchParams, setSearchParams]);

  function handleAccountRegistered(createdAccount: SmartAccountDto) {
    setSmartAccounts((previousAccounts) => {
      const remainingAccounts = previousAccounts.filter(
        (existingAccount) => existingAccount.id !== createdAccount.id,
      );
      return [createdAccount, ...remainingAccounts];
    });
    setHasLoadedOnce(true);
    handleCloseRegisterDrawer();
    void loadSmartAccounts();
  }

  return (
    <section
      className="accounts-page"
      data-route-id="accounts-list"
      aria-labelledby="smart-accounts-page-title"
    >
      <style>{SMART_ACCOUNTS_PAGE_STYLES}</style>

      <div className="accounts-header">
        <div className="accounts-title-block">
          <h1 id="smart-accounts-page-title" className="text-page-title">
            Smart Accounts
          </h1>
          <p className="text-body accounts-subtitle">
            Registered Soroban SmartAccount contracts, detected WASM hashes, and authorization
            digest schemes.
          </p>
        </div>

        <button type="button" className="btn btn-primary" onClick={handleOpenRegisterDrawer}>
          + Register Smart Account
        </button>
      </div>

      {fetchErrorMessage !== null && (
        <div className="banner banner--danger accounts-error-banner" role="alert">
          <div className="accounts-error-content">
            <strong>Failed to load SmartAccounts</strong>
            <span className="text-body">{fetchErrorMessage}</span>
          </div>
          <button
            type="button"
            className="btn btn-secondary"
            onClick={() => void loadSmartAccounts()}
            disabled={isLoading}
          >
            {isLoading && <span className="btn-spinner" aria-hidden="true" />}
            <span>Retry</span>
          </button>
        </div>
      )}

      <div className="accounts-toolbar">
        <div className="field accounts-search-field">
          <label htmlFor={searchInputId} className="field-label">
            Search SmartAccounts
          </label>
          <input
            id={searchInputId}
            type="search"
            className="input"
            value={searchFilterInput}
            onChange={(changeEvent) => setSearchFilterInput(changeEvent.target.value)}
            placeholder="Filter by label or C... contract ID"
          />
        </div>
        <span className="text-meta accounts-count-label">
          {filteredSmartAccounts.length} of {smartAccounts.length} shown
        </span>
      </div>

      {isLoading && !hasLoadedOnce ? (
        <div
          className="accounts-skeleton-panel"
          aria-busy="true"
          aria-label="Loading SmartAccounts"
        >
          <div className="skeleton-line" />
          <div className="skeleton-line" />
          <div className="skeleton-line skeleton-line--short" />
        </div>
      ) : fetchErrorMessage !== null && !hasLoadedOnce ? (
        <div className="accounts-empty-state">
          <p className="text-body">
            SmartAccounts list is unavailable until the coordinator API request succeeds.
          </p>
        </div>
      ) : smartAccounts.length === 0 ? (
        <div className="accounts-empty-state">
          <p className="text-section-title">No SmartAccounts registered</p>
          <p className="text-body">
            Register a deployed Soroban SmartAccount contract to inspect its WASM hash and create
            signing requests.
          </p>
          <button type="button" className="btn btn-primary" onClick={handleOpenRegisterDrawer}>
            Register First SmartAccount
          </button>
        </div>
      ) : filteredSmartAccounts.length === 0 ? (
        <div className="accounts-empty-state">
          <p className="text-section-title">No SmartAccounts match your search</p>
          <p className="text-body">
            No registered SmartAccounts matched &ldquo;{searchFilterInput.trim()}&rdquo;.
          </p>
          <button
            type="button"
            className="btn btn-secondary"
            onClick={() => setSearchFilterInput("")}
          >
            Clear Filter
          </button>
        </div>
      ) : (
        <div className="table-container accounts-table-container">
          <table className="data-table accounts-data-table">
            <thead>
              <tr>
                <th scope="col">Label</th>
                <th scope="col">Contract ID</th>
                <th scope="col">Digest Scheme</th>
                <th scope="col">WASM Hash</th>
                <th scope="col">Created</th>
                <th scope="col">Actions</th>
              </tr>
            </thead>
            <tbody>
              {filteredSmartAccounts.map((smartAccount) => (
                <tr key={smartAccount.id}>
                  <td className="accounts-cell-primary">
                    <span className="accounts-label-text">{smartAccount.label}</span>
                  </td>
                  <td data-label="Contract ID">
                    <CopyableIdentifier value={smartAccount.contractId} kind="contract" truncate />
                  </td>
                  <td data-label="Digest Scheme">
                    <div className="accounts-scheme-badges">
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
                  </td>
                  <td data-label="WASM Hash">
                    {smartAccount.currentWasmHash ? (
                      <code
                        className="text-mono-code accounts-wasm-code"
                        title={smartAccount.currentWasmHash}
                        aria-label={`WASM hash ${smartAccount.currentWasmHash}`}
                      >
                        {truncateMiddle(smartAccount.currentWasmHash)}
                      </code>
                    ) : (
                      <span className="text-meta">Unknown</span>
                    )}
                  </td>
                  <td data-label="Created">
                    <span className="text-meta text-mono-code">
                      {formatTimestamp(smartAccount.createdAt)}
                    </span>
                  </td>
                  <td data-label="Actions">
                    <Link
                      to={`/accounts/${smartAccount.id}`}
                      className="btn btn-secondary accounts-inspect-link"
                    >
                      Inspect
                    </Link>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      <RegisterAccountDrawer
        isOpen={isRegisterDrawerOpen}
        onClose={handleCloseRegisterDrawer}
        existingAccounts={smartAccounts}
        onRegistered={handleAccountRegistered}
        client={resolvedClient}
      />
    </section>
  );
}

const SMART_ACCOUNTS_PAGE_STYLES = `
.accounts-page {
  display: flex;
  flex-direction: column;
  gap: var(--space-5);
  min-width: 0;
}

.accounts-header {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: var(--space-4);
  flex-wrap: wrap;
}

.accounts-title-block {
  display: flex;
  flex-direction: column;
  gap: var(--space-1);
  min-width: 0;
}

.accounts-subtitle {
  margin: 0;
  color: var(--text-secondary);
}

.accounts-error-banner {
  align-items: center;
}

.accounts-error-content {
  display: flex;
  flex-direction: column;
  gap: var(--space-1);
}

.accounts-toolbar {
  display: flex;
  align-items: flex-end;
  justify-content: space-between;
  gap: var(--space-4);
  flex-wrap: wrap;
  background-color: var(--bg-surface);
  border: 1px solid var(--border-default);
  border-radius: var(--radius-card);
  padding: var(--space-4);
}

.accounts-search-field {
  flex: 1 1 280px;
  max-width: 440px;
}

.accounts-count-label {
  padding-bottom: var(--space-2);
}

.accounts-skeleton-panel {
  background-color: var(--bg-surface);
  border: 1px solid var(--border-default);
  border-radius: var(--radius-card);
  padding: var(--space-5);
  display: flex;
  flex-direction: column;
  gap: var(--space-3);
}

.accounts-empty-state {
  background-color: var(--bg-surface);
  border: 1px dashed var(--border-strong);
  border-radius: var(--radius-card);
  padding: var(--space-6);
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: var(--space-3);
}

.accounts-empty-state p {
  margin: 0;
}

.accounts-label-text {
  font-weight: 600;
  color: var(--text-primary);
  overflow-wrap: anywhere;
}

.accounts-scheme-badges {
  display: inline-flex;
  align-items: center;
  gap: var(--space-2);
  flex-wrap: wrap;
}

.accounts-wasm-code {
  color: var(--text-secondary);
}

.accounts-inspect-link {
  min-height: 32px;
  padding: var(--space-1) var(--space-3);
}

@media (max-width: 767px) {
  .accounts-table-container {
    border: 0;
    background-color: transparent;
    overflow-x: visible;
  }

  .accounts-data-table thead {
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

  .accounts-data-table,
  .accounts-data-table tbody {
    display: block;
    width: 100%;
  }

  .accounts-data-table tbody tr {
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

  .accounts-data-table tbody tr:last-child {
    margin-bottom: 0;
    border-bottom: 1px solid var(--border-default);
  }

  .accounts-data-table tbody td {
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

  .accounts-data-table tbody td.accounts-cell-primary {
    justify-content: flex-start;
    padding-bottom: var(--space-2);
    border-bottom: 1px solid var(--border-default);
  }

  .accounts-data-table tbody td[data-label]::before {
    content: attr(data-label);
    font-size: var(--text-meta-size);
    line-height: var(--text-meta-line);
    font-weight: var(--text-meta-weight);
    color: var(--text-secondary);
    flex-shrink: 0;
  }
}
`;
