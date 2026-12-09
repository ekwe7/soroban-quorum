import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useOperatorAuth } from "../context/OperatorAuthContext";
import { createApiClient } from "../services/api";
import { ApiClientError, normalizeApiError } from "../services/apiErrors";
import type {
  PublicRuntimeConfigDto,
  RelayerGaugeName,
  RelayerMetricName,
  RelayerOperationalMetricsDto,
} from "../types/api";
import { formatTimestamp } from "../utils/formatting";

export interface OperationalMetricsClient {
  getPublicConfig: () => Promise<PublicRuntimeConfigDto>;
  getOperationalMetrics: () => Promise<RelayerOperationalMetricsDto>;
}

export interface OperationalMetricsPageProps {
  client?: OperationalMetricsClient;
}

interface GaugeDescriptor {
  key: RelayerGaugeName;
  label: string;
  description: string;
}

interface CounterDescriptor {
  key: RelayerMetricName;
  label: string;
  group: "Submission Outcomes" | "Retries & Idempotency" | "Reconciliation & Worker Activity";
}

const GAUGE_DESCRIPTORS: readonly GaugeDescriptor[] = [
  {
    key: "relayer_attempts_submitted_gauge",
    label: "Submitted Attempts",
    description: "Broadcasts currently awaiting ledger confirmation.",
  },
  {
    key: "relayer_attempts_timeout_gauge",
    label: "Timed-Out Attempts",
    description: "Submissions whose confirmation remained unresolved within the polling window.",
  },
  {
    key: "relayer_attempts_active_lease_gauge",
    label: "Active Worker Leases",
    description: "Reconciliation leases currently held by worker instances.",
  },
  {
    key: "relayer_attempts_expired_lease_gauge",
    label: "Expired Worker Leases",
    description: "Stale leases eligible for worker takeover.",
  },
  {
    key: "relayer_attempts_scheduled_backoff_gauge",
    label: "Scheduled Retry Backoff",
    description: "Attempts queued for delayed reconciliation retry.",
  },
  {
    key: "relayer_attempts_idempotency_gone_gauge",
    label: "Idempotency Gone",
    description: "Attempts whose relayer idempotency record expired (410).",
  },
];

const COUNTER_DESCRIPTORS: readonly CounterDescriptor[] = [
  {
    key: "relayer_submission_accepted_total",
    label: "Submissions Accepted",
    group: "Submission Outcomes",
  },
  {
    key: "relayer_submission_ambiguous_total",
    label: "Ambiguous Submissions",
    group: "Submission Outcomes",
  },
  {
    key: "relayer_submission_rejected_total",
    label: "Submissions Rejected",
    group: "Submission Outcomes",
  },
  {
    key: "relayer_submission_recovered_total",
    label: "Submissions Recovered",
    group: "Submission Outcomes",
  },
  {
    key: "relayer_duplicate_conflict_total",
    label: "Duplicate Conflicts",
    group: "Submission Outcomes",
  },
  {
    key: "relayer_rate_limited_total",
    label: "Rate Limited (429)",
    group: "Submission Outcomes",
  },
  {
    key: "relayer_retry_scheduled_total",
    label: "Retries Scheduled",
    group: "Retries & Idempotency",
  },
  {
    key: "relayer_retry_delayed_total",
    label: "Retries Delayed",
    group: "Retries & Idempotency",
  },
  {
    key: "relayer_retry_cap_reached_total",
    label: "Retry Cap Reached",
    group: "Retries & Idempotency",
  },
  {
    key: "relayer_idempotency_gone_total",
    label: "Idempotency Gone Events",
    group: "Retries & Idempotency",
  },
  {
    key: "relayer_reconciliation_success_total",
    label: "Reconciliations Succeeded",
    group: "Reconciliation & Worker Activity",
  },
  {
    key: "relayer_reconciliation_failure_total",
    label: "Reconciliations Failed",
    group: "Reconciliation & Worker Activity",
  },
  {
    key: "relayer_worker_lease_acquired_total",
    label: "Worker Leases Acquired",
    group: "Reconciliation & Worker Activity",
  },
  {
    key: "relayer_worker_claim_conflict_total",
    label: "Worker Claim Conflicts",
    group: "Reconciliation & Worker Activity",
  },
  {
    key: "relayer_worker_lease_expired_takeover_total",
    label: "Expired Lease Takeovers",
    group: "Reconciliation & Worker Activity",
  },
  {
    key: "relayer_worker_tick_error_total",
    label: "Worker Tick Errors",
    group: "Reconciliation & Worker Activity",
  },
];

const COUNTER_GROUPS: readonly CounterDescriptor["group"][] = [
  "Submission Outcomes",
  "Retries & Idempotency",
  "Reconciliation & Worker Activity",
];

type AccessBlockReason = "none" | "auth_required" | "forbidden";

export function OperationalMetricsPage({ client }: OperationalMetricsPageProps) {
  const { isAuthenticated, token, actorLabel, onUnauthorized } = useOperatorAuth();
  const tokenRef = useRef<string | null>(token);
  const actorLabelRef = useRef<string>(actorLabel);

  useEffect(() => {
    tokenRef.current = token;
    actorLabelRef.current = actorLabel;
  }, [actorLabel, token]);

  const resolvedClient = useMemo<OperationalMetricsClient>(() => {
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

  const [metricsSnapshot, setMetricsSnapshot] = useState<RelayerOperationalMetricsDto | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [accessBlockReason, setAccessBlockReason] = useState<AccessBlockReason>("none");
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const activeSequenceRef = useRef(0);
  const isMountedRef = useRef(true);

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
    };
  }, []);

  const loadMetrics = useCallback(
    async (isCancelledCheck?: () => boolean) => {
      const sequenceNumber = ++activeSequenceRef.current;

      if (isMountedRef.current) {
        setIsLoading(true);
        setErrorMessage(null);
        setAccessBlockReason("none");
      }

      try {
        const publicConfig = await resolvedClient.getPublicConfig();
        if (
          !isMountedRef.current ||
          isCancelledCheck?.() ||
          sequenceNumber !== activeSequenceRef.current
        ) {
          return;
        }

        if (publicConfig.authRequired !== false && !isAuthenticated) {
          setMetricsSnapshot(null);
          setAccessBlockReason("auth_required");
          return;
        }

        const snapshot = await resolvedClient.getOperationalMetrics();
        if (
          !isMountedRef.current ||
          isCancelledCheck?.() ||
          sequenceNumber !== activeSequenceRef.current
        ) {
          return;
        }

        if (
          !snapshot ||
          typeof snapshot !== "object" ||
          typeof snapshot.counters !== "object" ||
          snapshot.counters === null ||
          typeof snapshot.gauges !== "object" ||
          snapshot.gauges === null
        ) {
          setMetricsSnapshot(null);
          setErrorMessage("Received unexpected metrics payload format from API.");
          return;
        }

        setMetricsSnapshot(snapshot);
      } catch (caughtError) {
        if (
          !isMountedRef.current ||
          isCancelledCheck?.() ||
          sequenceNumber !== activeSequenceRef.current
        ) {
          return;
        }

        // Never leave stale metrics visible when an operator check or refresh fails.
        setMetricsSnapshot(null);

        if (caughtError instanceof ApiClientError) {
          if (caughtError.status === 401) {
            setAccessBlockReason("auth_required");
            onUnauthorized();
            return;
          }
          if (caughtError.status === 403) {
            setAccessBlockReason("forbidden");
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
    [isAuthenticated, onUnauthorized, resolvedClient],
  );

  useEffect(() => {
    let isCancelled = false;
    void loadMetrics(() => isCancelled);
    return () => {
      isCancelled = true;
    };
  }, [loadMetrics]);

  const hasZeroActivity = useMemo(() => {
    if (!metricsSnapshot) {
      return false;
    }
    const allCounterValues = Object.values(metricsSnapshot.counters ?? {});
    const allGaugeValues = Object.values(metricsSnapshot.gauges ?? {});
    return [...allCounterValues, ...allGaugeValues].every((value) => value === 0);
  }, [metricsSnapshot]);

  return (
    <div className="metrics-page">
      <style>{OPERATIONAL_METRICS_STYLES}</style>

      <header className="metrics-header">
        <div>
          <h1 className="text-page-title">Operational Metrics</h1>
          <p className="text-meta">
            Operator-only relayer gauges (current state) and cumulative counters from{" "}
            <code>GET /v1/metrics</code>.
          </p>
        </div>

        <button
          type="button"
          className="btn btn-secondary touch-target"
          onClick={() => void loadMetrics()}
          disabled={isLoading}
        >
          {isLoading ? "Refreshing…" : "Refresh Metrics"}
        </button>
      </header>

      {isLoading && !metricsSnapshot && (
        <section className="card metrics-state-card" aria-busy="true" aria-label="Loading metrics">
          <div className="skeleton-line" />
          <div className="skeleton-line" />
          <div className="skeleton-line skeleton-line--short" />
        </section>
      )}

      {!isLoading && accessBlockReason === "auth_required" && (
        <section className="card metrics-state-card" role="status">
          <h2 className="text-section-title">Operator Authentication Required</h2>
          <p className="text-body">
            Relayer operational metrics require an authenticated operator Bearer token. Sign in with
            operator credentials to view live counters and gauges.
          </p>
          <button type="button" className="btn btn-primary touch-target" onClick={onUnauthorized}>
            Configure Operator Token
          </button>
        </section>
      )}

      {!isLoading && accessBlockReason === "forbidden" && (
        <section className="card metrics-state-card" role="alert">
          <h2 className="text-section-title">Access Forbidden (403)</h2>
          <p className="text-body">
            Your current credentials are not authorized to access operator relayer metrics.
          </p>
          <button type="button" className="btn btn-secondary touch-target" onClick={onUnauthorized}>
            Update Operator Credentials
          </button>
        </section>
      )}

      {!isLoading && errorMessage && (
        <section className="banner banner--danger metrics-error-banner" role="alert">
          <div>
            <strong>Failed to load operational metrics</strong>
            <p className="text-body metrics-error-detail">{errorMessage}</p>
          </div>
          <button
            type="button"
            className="btn btn-secondary touch-target"
            onClick={() => void loadMetrics()}
          >
            Retry
          </button>
        </section>
      )}

      {metricsSnapshot && (
        <>
          <div className="card metrics-timestamp-bar">
            <span className="text-meta">Snapshot captured:</span>
            <strong className="text-mono-code">{formatTimestamp(metricsSnapshot.timestamp)}</strong>
            <span className="text-meta text-mono-code">({metricsSnapshot.timestamp})</span>
          </div>

          {hasZeroActivity && (
            <div className="banner banner--warn" role="status">
              <strong>No relayer activity recorded yet.</strong> All counters and active gauges are
              currently zero.
            </div>
          )}

          <section className="card metrics-section" aria-labelledby="gauges-heading">
            <div className="metrics-section-header">
              <div>
                <h2 id="gauges-heading" className="text-section-title">
                  Current Gauges (Point-in-Time State)
                </h2>
                <p className="text-meta">
                  Live database counts of in-flight attempts and worker leases at snapshot time.
                </p>
              </div>
              <span className="status-badge status-badge--open">Gauges</span>
            </div>

            <div className="metrics-gauge-grid">
              {GAUGE_DESCRIPTORS.map((gaugeItem) => {
                const gaugeValue = metricsSnapshot.gauges[gaugeItem.key] ?? 0;
                return (
                  <article key={gaugeItem.key} className="metrics-gauge-card">
                    <span className="text-meta">{gaugeItem.label}</span>
                    <strong className="metrics-gauge-value text-mono-code">{gaugeValue}</strong>
                    <span className="text-meta">{gaugeItem.description}</span>
                    <code className="metrics-key-code">{gaugeItem.key}</code>
                  </article>
                );
              })}
            </div>
          </section>

          <section className="card metrics-section" aria-labelledby="counters-heading">
            <div className="metrics-section-header">
              <div>
                <h2 id="counters-heading" className="text-section-title">
                  Cumulative Counters (Monotonic Totals)
                </h2>
                <p className="text-meta">
                  Persistent PostgreSQL counters accumulated across coordinator and worker
                  processes.
                </p>
              </div>
              <span className="status-badge status-badge--muted">Counters</span>
            </div>

            <div className="metrics-groups-stack">
              {COUNTER_GROUPS.map((groupName) => {
                const groupCounters = COUNTER_DESCRIPTORS.filter(
                  (counterItem) => counterItem.group === groupName,
                );
                return (
                  <div key={groupName} className="metrics-counter-group">
                    <h3 className="metrics-group-title">{groupName}</h3>
                    <div className="table-container">
                      <table className="data-table metrics-table">
                        <thead>
                          <tr>
                            <th scope="col">Metric</th>
                            <th scope="col">Key</th>
                            <th scope="col">Total</th>
                          </tr>
                        </thead>
                        <tbody>
                          {groupCounters.map((counterItem) => (
                            <tr key={counterItem.key}>
                              <td>{counterItem.label}</td>
                              <td>
                                <code className="metrics-key-code">{counterItem.key}</code>
                              </td>
                              <td className="text-mono-code metrics-counter-value">
                                {metricsSnapshot.counters[counterItem.key] ?? 0}
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  </div>
                );
              })}
            </div>
          </section>
        </>
      )}
    </div>
  );
}

const OPERATIONAL_METRICS_STYLES = `
.metrics-page {
  display: flex;
  flex-direction: column;
  gap: var(--space-5);
}

.metrics-header {
  display: flex;
  justify-content: space-between;
  align-items: flex-start;
  flex-wrap: wrap;
  gap: var(--space-3);
}

.metrics-state-card {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: var(--space-3);
}

.metrics-error-banner {
  display: flex;
  justify-content: space-between;
  align-items: center;
  flex-wrap: wrap;
  gap: var(--space-3);
}

.metrics-error-detail {
  margin: var(--space-1) 0 0;
}

.metrics-timestamp-bar {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: var(--space-2);
  padding: var(--space-3) var(--space-4);
}

.metrics-section {
  display: flex;
  flex-direction: column;
  gap: var(--space-4);
}

.metrics-section-header {
  display: flex;
  justify-content: space-between;
  align-items: flex-start;
  flex-wrap: wrap;
  gap: var(--space-2);
}

.metrics-gauge-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(220px, 1fr));
  gap: var(--space-3);
}

.metrics-gauge-card {
  border: 1px solid var(--border-default);
  border-radius: var(--radius-control);
  background-color: var(--bg-subtle);
  padding: var(--space-3);
  display: flex;
  flex-direction: column;
  gap: var(--space-1);
}

.metrics-gauge-value {
  font-size: 1.5rem;
  line-height: 1.2;
}

.metrics-key-code {
  font-size: 0.75rem;
  color: var(--text-secondary);
  word-break: break-all;
}

.metrics-groups-stack {
  display: flex;
  flex-direction: column;
  gap: var(--space-4);
}

.metrics-counter-group {
  display: flex;
  flex-direction: column;
  gap: var(--space-2);
}

.metrics-group-title {
  margin: 0;
  font-size: var(--text-body-size);
  font-weight: 600;
}

.metrics-table th,
.metrics-table td {
  text-align: left;
}

.metrics-counter-value {
  font-weight: 600;
}
`;
