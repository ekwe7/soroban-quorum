import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Link, useParams } from "react-router-dom";
import { CopyableIdentifier } from "../components/domain/CopyableIdentifier";
import { useOperatorAuth } from "../context/OperatorAuthContext";
import { createApiClient } from "../services/api";
import { ApiClientError, normalizeApiError } from "../services/apiErrors";
import type { AuditTrailQuery, AuditTrailResponse } from "../types/api";
import { formatTimestamp } from "../utils/formatting";
import { isValidUuid } from "../utils/validation";

const AUDIT_PAGE_LIMIT = 20;

export interface AuditTrailClient {
  getAuditTrail: (signingRequestId: string, query?: AuditTrailQuery) => Promise<AuditTrailResponse>;
}

export interface AuditTrailPageProps {
  client?: AuditTrailClient;
  pageLimit?: number;
}

/**
 * Audit Trail & Hash-Chain Verification (`Page 13`, `/requests/:requestId/audit`).
 * Displays chronological SHA-256 hash-chained audit events, chain integrity status,
 * cryptographic prevEventHash/eventHash identifiers, and offset pagination.
 */
export function AuditTrailPage({ client, pageLimit = AUDIT_PAGE_LIMIT }: AuditTrailPageProps) {
  const { requestId = "" } = useParams();
  const { token, actorLabel, onUnauthorized } = useOperatorAuth();

  const tokenRef = useRef(token);
  const actorLabelRef = useRef(actorLabel);
  tokenRef.current = token;
  actorLabelRef.current = actorLabel;

  const resolvedClient = useMemo((): AuditTrailClient => {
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

  const isRequestIdValidUuid = isValidUuid(requestId);

  const [auditResponse, setAuditResponse] = useState<AuditTrailResponse | null>(null);
  const [currentOffset, setCurrentOffset] = useState<number>(0);
  const [isLoading, setIsLoading] = useState<boolean>(isRequestIdValidUuid);
  const [isRefreshing, setIsRefreshing] = useState<boolean>(false);
  const [isInvalidUuid, setIsInvalidUuid] = useState<boolean>(!isRequestIdValidUuid);
  const [isNotFound, setIsNotFound] = useState<boolean>(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const isMountedRef = useRef(true);
  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
    };
  }, []);

  useEffect(() => {
    setCurrentOffset(0);
  }, [requestId]);

  const loadAuditTrail = useCallback(
    async (targetOffset: number, isManualRefresh: boolean) => {
      if (!isRequestIdValidUuid) {
        if (isMountedRef.current) {
          setIsInvalidUuid(true);
          setIsLoading(false);
          setAuditResponse(null);
        }
        return;
      }

      if (isMountedRef.current) {
        setIsInvalidUuid(false);
        setIsNotFound(false);
        setErrorMessage(null);
        if (isManualRefresh) {
          setIsRefreshing(true);
        } else {
          setIsLoading(true);
        }
      }

      try {
        const fetchedAudit = await resolvedClient.getAuditTrail(requestId, {
          limit: pageLimit,
          offset: targetOffset,
        });
        if (!isMountedRef.current) {
          return;
        }
        setAuditResponse(fetchedAudit);
      } catch (caughtError) {
        if (!isMountedRef.current) {
          return;
        }

        if (caughtError instanceof ApiClientError && caughtError.status === 401) {
          onUnauthorized();
          return;
        }

        const normalizedError = normalizeApiError(caughtError);
        if (
          normalizedError.status === 400 ||
          (caughtError instanceof ApiClientError && caughtError.status === 400)
        ) {
          setIsInvalidUuid(true);
          setAuditResponse(null);
          return;
        }

        if (
          normalizedError.status === 404 ||
          normalizedError.code === "NOT_FOUND" ||
          (caughtError instanceof ApiClientError && caughtError.status === 404)
        ) {
          setIsNotFound(true);
          setAuditResponse(null);
          return;
        }

        setErrorMessage(normalizedError.userMessage);
      } finally {
        if (isMountedRef.current) {
          setIsLoading(false);
          setIsRefreshing(false);
        }
      }
    },
    [isRequestIdValidUuid, onUnauthorized, pageLimit, requestId, resolvedClient],
  );

  useEffect(() => {
    void loadAuditTrail(currentOffset, false);
  }, [currentOffset, loadAuditTrail]);

  // ── Recovery states ─────────────────────────────────────────────────────

  if (isInvalidUuid) {
    return (
      <section aria-labelledby="invalid-audit-request-heading">
        <style>{AUDIT_TRAIL_PAGE_STYLES}</style>
        <div className="card audit-recovery-card">
          <span className="status-badge status-badge--danger">Invalid Request ID</span>
          <h1 id="invalid-audit-request-heading" className="text-page-title">
            Invalid Signing Request ID
          </h1>
          <p className="text-body">
            The route parameter <code className="text-mono-code">{requestId}</code> is not a valid
            signing request UUID.
          </p>
          <Link to="/requests" className="btn btn-primary">
            Back to Signing Requests
          </Link>
        </div>
      </section>
    );
  }

  if (isNotFound) {
    return (
      <section aria-labelledby="not-found-audit-request-heading">
        <style>{AUDIT_TRAIL_PAGE_STYLES}</style>
        <div className="card audit-recovery-card">
          <span className="status-badge status-badge--muted">404 Not Found</span>
          <h1 id="not-found-audit-request-heading" className="text-page-title">
            Signing Request Not Found
          </h1>
          <p className="text-body">
            No signing request exists with ID <code className="text-mono-code">{requestId}</code>.
          </p>
          <Link to="/requests" className="btn btn-primary">
            Back to Signing Requests
          </Link>
        </div>
      </section>
    );
  }

  if (isLoading && !auditResponse) {
    return (
      <section aria-label="Loading audit trail">
        <style>{AUDIT_TRAIL_PAGE_STYLES}</style>
        <div className="card audit-loading-card" aria-busy="true">
          <div className="skeleton skeleton--title" />
          <div className="skeleton skeleton--block" />
        </div>
      </section>
    );
  }

  if (errorMessage && !auditResponse) {
    return (
      <section aria-labelledby="error-audit-request-heading">
        <style>{AUDIT_TRAIL_PAGE_STYLES}</style>
        <div className="card audit-recovery-card" role="alert">
          <span className="status-badge status-badge--danger">Load Error</span>
          <h1 id="error-audit-request-heading" className="text-page-title">
            Unable to Load Audit Trail
          </h1>
          <p className="text-body">{errorMessage}</p>
          <div className="audit-recovery-actions">
            <button
              type="button"
              className="btn btn-primary"
              onClick={() => void loadAuditTrail(currentOffset, true)}
            >
              Retry
            </button>
            <Link to={`/requests/${requestId}`} className="btn btn-secondary">
              Back to Request
            </Link>
          </div>
        </div>
      </section>
    );
  }

  if (!auditResponse) {
    return null;
  }

  const hasPreviousPage = currentOffset > 0;
  const hasNextPage = currentOffset + auditResponse.events.length < auditResponse.total;

  return (
    <section aria-labelledby="audit-trail-heading">
      <style>{AUDIT_TRAIL_PAGE_STYLES}</style>

      <header className="audit-page-header">
        <div>
          <h1 id="audit-trail-heading" className="text-page-title">
            Audit Trail &amp; Integrity Chain
          </h1>
          <p className="text-body audit-subtitle">
            {auditResponse.total} chronological audit{" "}
            {auditResponse.total === 1 ? "event" : "events"} recorded for this signing request.
          </p>
        </div>

        <div className="audit-header-actions">
          <button
            type="button"
            className="btn btn-secondary"
            onClick={() => void loadAuditTrail(currentOffset, true)}
            disabled={isRefreshing}
          >
            {isRefreshing ? "Refreshing…" : "Refresh"}
          </button>
          <Link to={`/requests/${requestId}`} className="btn btn-secondary">
            Back to Request
          </Link>
        </div>
      </header>

      {/* ── Hash-Chain Verification Banner ── */}
      {auditResponse.chainValid ? (
        <div className="banner banner--ready audit-integrity-banner" role="status">
          <div className="audit-integrity-row">
            <strong>Hash Chain Verified</strong>
            <span className="status-badge status-badge--ready">VERIFIED</span>
          </div>
          <p className="audit-banner-text">
            Every event hash matches its predecessor SHA-256 link with zero detected tampering.
          </p>
        </div>
      ) : (
        <div className="banner banner--danger audit-integrity-banner" role="alert">
          <div className="audit-integrity-row">
            <strong>Audit Hash-Chain Tampered</strong>
            <span className="status-badge status-badge--danger">
              {auditResponse.chainIntegrity.brokenAtSeq !== undefined
                ? `BROKEN AT #${auditResponse.chainIntegrity.brokenAtSeq}`
                : "BROKEN"}
            </span>
          </div>
          <p className="audit-banner-text">
            {auditResponse.chainIntegrity.reason ??
              "SHA-256 chain verification failed. Inspect sequence numbers and event hashes below."}
          </p>
        </div>
      )}

      {/* ── Events List ── */}
      <div className="card audit-events-card">
        {auditResponse.events.length === 0 ? (
          <p className="text-meta">No audit events recorded for this page.</p>
        ) : (
          <ol className="audit-event-list">
            {auditResponse.events.map((auditEvent) => (
              <li key={auditEvent.id} className="audit-event-item">
                <div className="audit-event-top">
                  <div className="audit-event-title-row">
                    <span className="status-badge status-badge--info text-mono-code">
                      #{auditEvent.seq}
                    </span>
                    <strong className="text-mono-code">{auditEvent.eventType}</strong>
                  </div>
                  <span className="text-meta">{formatTimestamp(auditEvent.createdAt)}</span>
                </div>

                <dl className="audit-event-meta-grid">
                  <div className="audit-event-meta-pair">
                    <dt className="text-meta">Actor</dt>
                    <dd className="text-mono-code">{auditEvent.actor}</dd>
                  </div>

                  <div className="audit-event-meta-pair">
                    <dt className="text-meta">Previous Event Hash</dt>
                    <dd>
                      <CopyableIdentifier value={auditEvent.prevEventHash} kind="hash" truncate />
                    </dd>
                  </div>

                  <div className="audit-event-meta-pair audit-event-meta-pair--wide">
                    <dt className="text-meta">Event Hash (SHA-256)</dt>
                    <dd>
                      <CopyableIdentifier value={auditEvent.eventHash} kind="hash" truncate />
                    </dd>
                  </div>
                </dl>

                <details className="audit-payload-details">
                  <summary className="text-meta audit-payload-summary">
                    Event Payload JSON
                  </summary>
                  <pre className="audit-payload-pre text-mono-code">
                    {JSON.stringify(auditEvent.payload, null, 2)}
                  </pre>
                </details>
              </li>
            ))}
          </ol>
        )}

        {/* ── Pagination ── */}
        <div className="audit-pagination-bar">
          <span className="text-meta">
            Showing {auditResponse.events.length === 0 ? 0 : currentOffset + 1}–
            {currentOffset + auditResponse.events.length} of {auditResponse.total}
          </span>
          <div className="audit-pagination-buttons">
            <button
              type="button"
              className="btn btn-secondary"
              disabled={!hasPreviousPage || isLoading || isRefreshing}
              onClick={() =>
                setCurrentOffset((previousOffset) => Math.max(0, previousOffset - pageLimit))
              }
            >
              Previous
            </button>
            <button
              type="button"
              className="btn btn-secondary"
              disabled={!hasNextPage || isLoading || isRefreshing}
              onClick={() =>
                setCurrentOffset((previousOffset) => previousOffset + pageLimit)
              }
            >
              Next
            </button>
          </div>
        </div>
      </div>
    </section>
  );
}

const AUDIT_TRAIL_PAGE_STYLES = `
.audit-page-header {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: var(--space-4);
  margin-bottom: var(--space-4);
  flex-wrap: wrap;
}

.audit-subtitle {
  margin: var(--space-1) 0 0;
  color: var(--text-secondary);
}

.audit-header-actions {
  display: flex;
  align-items: center;
  gap: var(--space-2);
  flex-wrap: wrap;
}

.audit-integrity-banner {
  margin-bottom: var(--space-5);
}

.audit-integrity-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--space-3);
  flex-wrap: wrap;
}

.audit-banner-text {
  margin: var(--space-1) 0 0;
}

.audit-events-card {
  display: flex;
  flex-direction: column;
  gap: var(--space-4);
}

.audit-event-list {
  list-style: none;
  margin: 0;
  padding: 0;
  display: flex;
  flex-direction: column;
  gap: var(--space-3);
}

.audit-event-item {
  border: 1px solid var(--border-default);
  border-radius: var(--radius-control);
  padding: var(--space-4);
  display: flex;
  flex-direction: column;
  gap: var(--space-3);
}

.audit-event-top {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--space-3);
  flex-wrap: wrap;
}

.audit-event-title-row {
  display: flex;
  align-items: center;
  gap: var(--space-2);
  flex-wrap: wrap;
}

.audit-event-meta-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: var(--space-3);
  margin: 0;
  padding: var(--space-3);
  background-color: var(--bg-subtle);
  border-radius: var(--radius-control);
}

.audit-event-meta-pair {
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
}

.audit-event-meta-pair dd {
  margin: 0;
  overflow-wrap: anywhere;
}

.audit-event-meta-pair--wide {
  grid-column: 1 / -1;
}

.audit-payload-details {
  border: 1px solid var(--border-default);
  border-radius: var(--radius-control);
  background-color: var(--bg-subtle);
}

.audit-payload-summary {
  padding: var(--space-2) var(--space-3);
  cursor: pointer;
  font-weight: 500;
}

.audit-payload-pre {
  margin: 0;
  padding: var(--space-3);
  border-top: 1px solid var(--border-default);
  overflow-x: auto;
  overflow-wrap: anywhere;
}

.audit-pagination-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--space-3);
  padding-top: var(--space-3);
  border-top: 1px solid var(--border-default);
  flex-wrap: wrap;
}

.audit-pagination-buttons {
  display: flex;
  gap: var(--space-2);
}

.audit-recovery-card {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: var(--space-3);
  max-width: 560px;
}

.audit-recovery-actions {
  display: flex;
  gap: var(--space-3);
  flex-wrap: wrap;
}

.audit-loading-card {
  display: flex;
  flex-direction: column;
  gap: var(--space-4);
}

.skeleton--title {
  height: 32px;
  width: 60%;
  border-radius: var(--radius-control);
  background-color: var(--bg-subtle);
}

.skeleton--block {
  height: 160px;
  width: 100%;
  border-radius: var(--radius-control);
  background-color: var(--bg-subtle);
}

.card {
  background-color: var(--bg-surface);
  border: 1px solid var(--border-default);
  border-radius: var(--radius-card);
  padding: var(--space-5);
}

.banner {
  padding: var(--space-3) var(--space-4);
  border-radius: var(--radius-control);
  font-size: var(--text-body-size);
  line-height: var(--text-body-line);
}

.banner--ready {
  background-color: var(--status-ready-bg);
  color: var(--status-ready-fg);
  border: 1px solid var(--status-ready-fg);
}

.banner--danger {
  background-color: var(--status-danger-bg);
  color: var(--status-danger-fg);
  border: 1px solid var(--status-danger-fg);
}

.btn {
  display: inline-flex;
  align-items: center;
  gap: var(--space-2);
  padding: var(--space-2) var(--space-4);
  border-radius: var(--radius-control);
  font-size: var(--text-body-size);
  font-weight: 500;
  cursor: pointer;
  border: none;
  text-decoration: none;
}

.btn:disabled {
  opacity: 0.5;
  cursor: not-allowed;
}

.btn-primary {
  background-color: var(--brand-primary);
  color: #fff;
}

.btn-secondary {
  background-color: var(--bg-subtle);
  color: var(--text-primary);
  border: 1px solid var(--border-default);
}

@media (max-width: 639px) {
  .audit-event-meta-grid {
    grid-template-columns: minmax(0, 1fr);
  }
}
`;
