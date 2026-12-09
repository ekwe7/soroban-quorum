import { useCallback, useEffect, useId, useMemo, useRef, useState, type FormEvent } from "react";
import { Link } from "react-router-dom";
import { CopyableIdentifier } from "../components/domain/CopyableIdentifier";
import { useOperatorAuth } from "../context/OperatorAuthContext";
import { createApiClient } from "../services/api";
import { ApiClientError, normalizeApiError } from "../services/apiErrors";
import type { AuditEntityType, GlobalAuditFeedQuery, GlobalAuditFeedResponse } from "../types/api";
import { formatTimestamp } from "../utils/formatting";
import { isValidUuid } from "../utils/validation";

const AUDIT_PAGE_SIZE = 25;

const AUDIT_ENTITY_TYPES: readonly AuditEntityType[] = [
  "SMART_ACCOUNT",
  "SIGNING_REQUEST",
  "SIGNING_SESSION",
  "TRANSACTION_ATTEMPT",
];

export interface GlobalAuditClient {
  listAuditEvents: (query?: GlobalAuditFeedQuery) => Promise<GlobalAuditFeedResponse>;
}

export interface GlobalAuditPageProps {
  client?: GlobalAuditClient;
}

export function GlobalAuditPage({ client }: GlobalAuditPageProps) {
  const { token, actorLabel, onUnauthorized } = useOperatorAuth();
  const tokenRef = useRef<string | null>(token);
  const actorLabelRef = useRef<string>(actorLabel);

  useEffect(() => {
    tokenRef.current = token;
    actorLabelRef.current = actorLabel;
  }, [actorLabel, token]);

  const resolvedClient = useMemo<GlobalAuditClient>(() => {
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

  const entityTypeFieldId = useId();
  const entityIdFieldId = useId();
  const eventTypeFieldId = useId();
  const actorFieldId = useId();
  const fullVerifyFieldId = useId();

  // Draft form controls
  const [draftEntityType, setDraftEntityType] = useState<"" | AuditEntityType>("");
  const [draftEntityId, setDraftEntityId] = useState<string>("");
  const [draftEventType, setDraftEventType] = useState<string>("");
  const [draftActor, setDraftActor] = useState<string>("");
  const [draftFullVerify, setDraftFullVerify] = useState<boolean>(false);

  // Applied filter state
  const [appliedFilters, setAppliedFilters] = useState<
    Omit<GlobalAuditFeedQuery, "limit" | "offset">
  >({});
  const [offset, setOffset] = useState<number>(0);

  const [auditResponse, setAuditResponse] = useState<GlobalAuditFeedResponse | null>(null);
  const [isLoading, setIsLoading] = useState<boolean>(true);
  const [validationError, setValidationError] = useState<string | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [isForbidden, setIsForbidden] = useState<boolean>(false);
  const [isUnauthorized, setIsUnauthorized] = useState<boolean>(false);
  const [expandedEventIds, setExpandedEventIds] = useState<Record<string, boolean>>({});
  const activeSequenceRef = useRef(0);
  const isMountedRef = useRef(true);

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
    };
  }, []);

  const loadAuditEvents = useCallback(
    async (isCancelledCheck?: () => boolean) => {
      const sequenceNumber = ++activeSequenceRef.current;

      if (isMountedRef.current) {
        setIsLoading(true);
        setErrorMessage(null);
        setIsForbidden(false);
        setIsUnauthorized(false);
      }

      try {
        const response = await resolvedClient.listAuditEvents({
          ...appliedFilters,
          limit: AUDIT_PAGE_SIZE,
          offset,
        });

        if (
          !isMountedRef.current ||
          isCancelledCheck?.() ||
          sequenceNumber !== activeSequenceRef.current
        ) {
          return;
        }

        setAuditResponse(response);
      } catch (caughtError) {
        if (
          !isMountedRef.current ||
          isCancelledCheck?.() ||
          sequenceNumber !== activeSequenceRef.current
        ) {
          return;
        }

        setAuditResponse(null);

        if (caughtError instanceof ApiClientError) {
          if (caughtError.status === 401) {
            setIsUnauthorized(true);
            onUnauthorized();
            return;
          }
          if (caughtError.status === 403) {
            setIsForbidden(true);
            return;
          }
        }

        const normalizedError = normalizeApiError(caughtError);
        setErrorMessage(normalizedError.userMessage);
      } finally {
        if (
          isMountedRef.current &&
          !isCancelledCheck?.() &&
          sequenceNumber === activeSequenceRef.current
        ) {
          setIsLoading(false);
        }
      }
    },
    [appliedFilters, offset, onUnauthorized, resolvedClient],
  );

  useEffect(() => {
    let isCancelled = false;
    void loadAuditEvents(() => isCancelled);
    return () => {
      isCancelled = true;
    };
  }, [loadAuditEvents]);

  function handleApplyFilters(submitEvent: FormEvent<HTMLFormElement>) {
    submitEvent.preventDefault();
    const trimmedEntityId = draftEntityId.trim();
    if (trimmedEntityId.length > 0 && !isValidUuid(trimmedEntityId)) {
      setValidationError("Entity ID filter must be a valid UUID.");
      return;
    }

    setValidationError(null);
    setOffset(0);
    setAppliedFilters({
      ...(draftEntityType ? { entityType: draftEntityType } : {}),
      ...(trimmedEntityId.length > 0 ? { entityId: trimmedEntityId } : {}),
      ...(draftEventType.trim().length > 0 ? { eventType: draftEventType.trim() } : {}),
      ...(draftActor.trim().length > 0 ? { actor: draftActor.trim() } : {}),
      ...(draftFullVerify ? { fullVerify: true } : {}),
    });
  }

  function handleClearFilters() {
    setDraftEntityType("");
    setDraftEntityId("");
    setDraftEventType("");
    setDraftActor("");
    setDraftFullVerify(false);
    setValidationError(null);
    setOffset(0);
    setAppliedFilters({});
  }

  function togglePayloadExpansion(eventId: string) {
    setExpandedEventIds((previousState) => ({
      ...previousState,
      [eventId]: !previousState[eventId],
    }));
  }

  const events = auditResponse?.events ?? [];
  const totalEvents = auditResponse?.total ?? 0;
  const isFullVerificationUsed = appliedFilters.fullVerify === true;
  const hasPreviousPage = offset > 0;
  const hasNextPage = offset + events.length < totalEvents;

  return (
    <div className="global-audit-page">
      <style>{GLOBAL_AUDIT_STYLES}</style>

      <header className="global-audit-header">
        <div>
          <h1 className="text-page-title">Global Audit Log</h1>
          <p className="text-meta">
            Chronological SHA-256 hash-chained audit events across smart accounts, signing requests,
            sessions, and transaction attempts.
          </p>
        </div>

        <button
          type="button"
          className="btn btn-secondary touch-target"
          onClick={() => void loadAuditEvents()}
          disabled={isLoading}
        >
          {isLoading ? "Refreshing…" : "Refresh"}
        </button>
      </header>

      <section className="card" aria-labelledby="audit-filters-heading">
        <h2 id="audit-filters-heading" className="text-section-title">
          Filters & Chain Verification
        </h2>

        <form className="global-audit-filters" onSubmit={handleApplyFilters} noValidate>
          <div className="field">
            <label htmlFor={entityTypeFieldId} className="field-label">
              Entity Type
            </label>
            <select
              id={entityTypeFieldId}
              className="select"
              value={draftEntityType}
              onChange={(changeEvent) =>
                setDraftEntityType(changeEvent.target.value as "" | AuditEntityType)
              }
            >
              <option value="">All Entity Types</option>
              {AUDIT_ENTITY_TYPES.map((entityTypeOption) => (
                <option key={entityTypeOption} value={entityTypeOption}>
                  {entityTypeOption}
                </option>
              ))}
            </select>
          </div>

          <div className="field">
            <label htmlFor={entityIdFieldId} className="field-label">
              Entity ID (UUID)
            </label>
            <input
              id={entityIdFieldId}
              type="text"
              className="input text-mono-code"
              value={draftEntityId}
              onChange={(changeEvent) => setDraftEntityId(changeEvent.target.value)}
              placeholder="550e8400-e29b-41d4-a716-..."
            />
          </div>

          <div className="field">
            <label htmlFor={eventTypeFieldId} className="field-label">
              Event Type
            </label>
            <input
              id={eventTypeFieldId}
              type="text"
              className="input"
              maxLength={120}
              value={draftEventType}
              onChange={(changeEvent) => setDraftEventType(changeEvent.target.value)}
              placeholder="SIGNING_REQUEST_CREATED"
            />
          </div>

          <div className="field">
            <label htmlFor={actorFieldId} className="field-label">
              Actor
            </label>
            <input
              id={actorFieldId}
              type="text"
              className="input"
              maxLength={160}
              value={draftActor}
              onChange={(changeEvent) => setDraftActor(changeEvent.target.value)}
              placeholder="operator-alice"
            />
          </div>

          <div className="global-audit-filter-footer">
            <label htmlFor={fullVerifyFieldId} className="global-audit-checkbox-label">
              <input
                id={fullVerifyFieldId}
                type="checkbox"
                checked={draftFullVerify}
                onChange={(changeEvent) => setDraftFullVerify(changeEvent.target.checked)}
              />
              <span>Run full genesis-to-head chain verification (fullVerify)</span>
            </label>

            <div className="global-audit-filter-actions">
              <button type="submit" className="btn btn-primary touch-target">
                Apply Filters
              </button>
              <button
                type="button"
                className="btn btn-secondary touch-target"
                onClick={handleClearFilters}
              >
                Clear
              </button>
            </div>
          </div>
        </form>

        {validationError && (
          <p className="field-error" role="alert">
            {validationError}
          </p>
        )}
      </section>

      {isUnauthorized && (
        <section className="card global-audit-state-card" role="status">
          <h2 className="text-section-title">Authentication Required</h2>
          <p className="text-body">Provide operator credentials to query the audit feed.</p>
          <button type="button" className="btn btn-primary touch-target" onClick={onUnauthorized}>
            Configure Operator Token
          </button>
        </section>
      )}

      {isForbidden && (
        <section className="card global-audit-state-card" role="alert">
          <h2 className="text-section-title">Access Forbidden (403)</h2>
          <p className="text-body">
            Your current credentials are not permitted to access this audit log.
          </p>
        </section>
      )}

      {errorMessage && (
        <section className="banner banner--danger global-audit-error-banner" role="alert">
          <div>
            <strong>Failed to load audit events</strong>
            <p className="text-body global-audit-error-detail">{errorMessage}</p>
          </div>
          <button
            type="button"
            className="btn btn-secondary touch-target"
            onClick={() => void loadAuditEvents()}
          >
            Retry
          </button>
        </section>
      )}

      {auditResponse && (
        <>
          {auditResponse.chainValid === false ? (
            <div className="banner banner--danger" role="alert">
              <strong>Hash-Chain Integrity Failure</strong>
              <p className="global-audit-banner-text">
                {auditResponse.chainIntegrity.brokenAtSeq !== undefined
                  ? `Chain verification failed at sequence #${auditResponse.chainIntegrity.brokenAtSeq}. `
                  : ""}
                {auditResponse.chainIntegrity.reason ??
                  "Stored event hashes do not match the expected SHA-256 chain."}
              </p>
            </div>
          ) : events.length > 0 ? (
            <div className="banner banner--ready" role="status">
              <strong>
                {isFullVerificationUsed
                  ? "Full Hash-Chain Verified"
                  : "Checkpoint Hash-Chain Verified"}
              </strong>
              <span className="text-meta">
                {isFullVerificationUsed
                  ? "All recorded audit events verified from genesis."
                  : "Verified from the latest server checkpoint; enable fullVerify to scan from genesis."}
              </span>
            </div>
          ) : (
            <div className="banner banner--warn" role="status">
              <strong>No matching audit events displayed</strong>
              <span className="text-meta">
                Hash-chain status is not attested for an empty result set.
              </span>
            </div>
          )}

          <section className="card" aria-labelledby="audit-events-heading">
            <div className="global-audit-list-header">
              <h2 id="audit-events-heading" className="text-section-title">
                Audit Events ({totalEvents})
              </h2>
              <span className="text-meta">
                Showing {events.length === 0 ? 0 : offset + 1}–{offset + events.length} of{" "}
                {totalEvents}
              </span>
            </div>

            {events.length === 0 ? (
              <p className="text-body">No audit events match the current filters.</p>
            ) : (
              <div className="global-audit-events-list">
                {events.map((auditEvent) => {
                  const isExpanded = Boolean(expandedEventIds[auditEvent.id]);
                  const entityLink =
                    auditEvent.entityType === "SIGNING_REQUEST"
                      ? `/requests/${auditEvent.entityId}`
                      : auditEvent.entityType === "SMART_ACCOUNT"
                        ? `/accounts/${auditEvent.entityId}`
                        : null;

                  return (
                    <article key={auditEvent.id} className="global-audit-event-card">
                      <div className="global-audit-event-top">
                        <div className="global-audit-event-badges">
                          <span className="status-badge status-badge--muted text-mono-code">
                            #{auditEvent.seq}
                          </span>
                          <span className="status-badge status-badge--open">
                            {auditEvent.eventType}
                          </span>
                          <span className="text-meta">{auditEvent.entityType}</span>
                        </div>

                        <div className="global-audit-timestamp">
                          <time dateTime={auditEvent.createdAt} title={auditEvent.createdAt}>
                            {formatTimestamp(auditEvent.createdAt)}
                          </time>
                          <span className="text-meta text-mono-code">
                            UTC: {auditEvent.createdAt}
                          </span>
                        </div>
                      </div>

                      <dl className="global-audit-meta-grid">
                        <div>
                          <dt className="text-meta">Actor</dt>
                          <dd className="text-mono-code">{auditEvent.actor}</dd>
                        </div>
                        <div>
                          <dt className="text-meta">Entity ID</dt>
                          <dd className="global-audit-entity-cell">
                            <CopyableIdentifier value={auditEvent.entityId} kind="hash" truncate />
                            {entityLink && (
                              <Link to={entityLink} className="text-meta">
                                View
                              </Link>
                            )}
                          </dd>
                        </div>
                        <div>
                          <dt className="text-meta">Previous Hash</dt>
                          <dd>
                            <CopyableIdentifier
                              value={auditEvent.prevEventHash}
                              kind="hash"
                              truncate
                            />
                          </dd>
                        </div>
                        <div>
                          <dt className="text-meta">Event Hash</dt>
                          <dd>
                            <CopyableIdentifier value={auditEvent.eventHash} kind="hash" truncate />
                          </dd>
                        </div>
                      </dl>

                      <div>
                        <button
                          type="button"
                          className="btn btn-ghost touch-target"
                          aria-expanded={isExpanded}
                          onClick={() => togglePayloadExpansion(auditEvent.id)}
                        >
                          {isExpanded ? "Hide Metadata Payload" : "Show Metadata Payload"}
                        </button>

                        {isExpanded && (
                          <pre className="global-audit-payload-pre">
                            <code>{JSON.stringify(auditEvent.payload, null, 2)}</code>
                          </pre>
                        )}
                      </div>
                    </article>
                  );
                })}
              </div>
            )}

            <div className="global-audit-pagination">
              <button
                type="button"
                className="btn btn-secondary touch-target"
                disabled={!hasPreviousPage || isLoading}
                onClick={() =>
                  setOffset((currentOffset) => Math.max(0, currentOffset - AUDIT_PAGE_SIZE))
                }
              >
                Previous
              </button>
              <button
                type="button"
                className="btn btn-secondary touch-target"
                disabled={!hasNextPage || isLoading}
                onClick={() => setOffset((currentOffset) => currentOffset + AUDIT_PAGE_SIZE)}
              >
                Next
              </button>
            </div>
          </section>
        </>
      )}
    </div>
  );
}

const GLOBAL_AUDIT_STYLES = `
.global-audit-page {
  display: flex;
  flex-direction: column;
  gap: var(--space-5);
}

.global-audit-header {
  display: flex;
  justify-content: space-between;
  align-items: flex-start;
  flex-wrap: wrap;
  gap: var(--space-3);
}

.global-audit-filters {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(200px, 1fr));
  gap: var(--space-3);
  margin-top: var(--space-3);
}

.global-audit-filter-footer {
  grid-column: 1 / -1;
  display: flex;
  justify-content: space-between;
  align-items: center;
  flex-wrap: wrap;
  gap: var(--space-3);
}

.global-audit-checkbox-label {
  display: inline-flex;
  align-items: center;
  gap: var(--space-2);
  font-size: var(--text-meta-size);
}

.global-audit-filter-actions {
  display: flex;
  gap: var(--space-2);
}

.global-audit-state-card {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: var(--space-3);
}

.global-audit-error-banner {
  display: flex;
  justify-content: space-between;
  align-items: center;
  flex-wrap: wrap;
  gap: var(--space-3);
}

.global-audit-error-detail,
.global-audit-banner-text {
  margin: var(--space-1) 0 0;
}

.global-audit-list-header {
  display: flex;
  justify-content: space-between;
  align-items: center;
  flex-wrap: wrap;
  gap: var(--space-2);
  margin-bottom: var(--space-3);
}

.global-audit-events-list {
  display: flex;
  flex-direction: column;
  gap: var(--space-3);
}

.global-audit-event-card {
  border: 1px solid var(--border-default);
  border-radius: var(--radius-control);
  background-color: var(--bg-subtle);
  padding: var(--space-3);
  display: flex;
  flex-direction: column;
  gap: var(--space-3);
}

.global-audit-event-top {
  display: flex;
  justify-content: space-between;
  align-items: flex-start;
  flex-wrap: wrap;
  gap: var(--space-2);
}

.global-audit-event-badges {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: var(--space-2);
}

.global-audit-timestamp {
  display: flex;
  flex-direction: column;
  align-items: flex-end;
  gap: 2px;
}

.global-audit-meta-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(210px, 1fr));
  gap: var(--space-3);
  margin: 0;
}

.global-audit-meta-grid dt {
  margin-bottom: 2px;
}

.global-audit-meta-grid dd {
  margin: 0;
}

.global-audit-entity-cell {
  display: flex;
  align-items: center;
  gap: var(--space-2);
}

.global-audit-payload-pre {
  margin: var(--space-2) 0 0;
  padding: var(--space-3);
  background-color: var(--bg-surface);
  border: 1px solid var(--border-default);
  border-radius: var(--radius-control);
  overflow-x: auto;
  font-size: 0.78rem;
}

.global-audit-pagination {
  display: flex;
  justify-content: flex-end;
  gap: var(--space-2);
  margin-top: var(--space-4);
}
`;
