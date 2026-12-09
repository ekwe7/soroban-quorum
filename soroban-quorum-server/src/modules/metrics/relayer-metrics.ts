import { sql } from "drizzle-orm";
import type pino from "pino";
import { relayerMetricsCounters, type QuorumDb } from "../../database/index.js";

export const RELAYER_METRIC_NAMES = [
  "relayer_submission_accepted_total",
  "relayer_submission_ambiguous_total",
  "relayer_submission_rejected_total",
  "relayer_submission_recovered_total",
  "relayer_duplicate_conflict_total",
  "relayer_rate_limited_total",
  "relayer_retry_scheduled_total",
  "relayer_retry_delayed_total",
  "relayer_retry_cap_reached_total",
  "relayer_idempotency_gone_total",
  "relayer_reconciliation_success_total",
  "relayer_reconciliation_failure_total",
  "relayer_worker_lease_acquired_total",
  "relayer_worker_claim_conflict_total",
  "relayer_worker_lease_expired_takeover_total",
  "relayer_worker_tick_error_total",
] as const;

export type RelayerMetricName = (typeof RELAYER_METRIC_NAMES)[number];

export interface RelayerOperationalMetricsSnapshot {
  timestamp: string;
  counters: Record<RelayerMetricName, number>;
  gauges: {
    relayer_attempts_submitted_gauge: number;
    relayer_attempts_timeout_gauge: number;
    relayer_attempts_active_lease_gauge: number;
    relayer_attempts_expired_lease_gauge: number;
    relayer_attempts_scheduled_backoff_gauge: number;
    relayer_attempts_idempotency_gone_gauge: number;
  };
}

/**
 * Atomically increments low-cardinality relayer metric counters in PostgreSQL.
 * Must be called post-commit outside FOR UPDATE transactions; failures are logged and swallowed
 * so observability never invalidates committed business state.
 */
export async function incrementRelayerMetrics(
  db: QuorumDb,
  increments: Partial<Record<RelayerMetricName, number>>,
  logger?: Pick<pino.Logger, "warn">,
): Promise<void> {
  const entries = Object.entries(increments).filter(
    (entry): entry is [RelayerMetricName, number] =>
      typeof entry[1] === "number" && Number.isFinite(entry[1]) && entry[1] > 0,
  );
  if (entries.length === 0) {
    return;
  }

  try {
    for (const [metricName, delta] of entries) {
      const safeDelta = Math.trunc(delta);
      if (safeDelta <= 0) continue;
      await db
        .insert(relayerMetricsCounters)
        .values({
          metricName,
          metricValue: safeDelta,
          updatedAt: sql`NOW()`,
        })
        .onConflictDoUpdate({
          target: relayerMetricsCounters.metricName,
          set: {
            metricValue: sql`${relayerMetricsCounters.metricValue} + ${safeDelta}`,
            updatedAt: sql`NOW()`,
          },
        });
    }
  } catch (metricsError) {
    logger?.warn(
      { error: metricsError instanceof Error ? metricsError.message : String(metricsError) },
      "Failed to persist cross-process relayer metric counter increment",
    );
  }
}

export async function getRelayerOperationalMetrics(
  db: QuorumDb,
): Promise<RelayerOperationalMetricsSnapshot> {
  const rows = await db.select().from(relayerMetricsCounters);
  const counters = Object.fromEntries(RELAYER_METRIC_NAMES.map((name) => [name, 0])) as Record<
    RelayerMetricName,
    number
  >;

  for (const row of rows) {
    if (row.metricName in counters) {
      counters[row.metricName as RelayerMetricName] = Number(row.metricValue ?? 0);
    }
  }

  const gaugeResult = await db.execute(sql`
    SELECT
      COUNT(*) FILTER (WHERE submission_channel = 'RELAYER' AND status = 'SUBMITTED')::int AS submitted_count,
      COUNT(*) FILTER (WHERE submission_channel = 'RELAYER' AND status = 'TIMEOUT')::int AS timeout_count,
      COUNT(*) FILTER (WHERE submission_channel = 'RELAYER' AND status IN ('SUBMITTED', 'TIMEOUT') AND lease_expires_at > NOW())::int AS active_lease_count,
      COUNT(*) FILTER (WHERE submission_channel = 'RELAYER' AND status IN ('SUBMITTED', 'TIMEOUT') AND lease_expires_at IS NOT NULL AND lease_expires_at <= NOW())::int AS expired_lease_count,
      COUNT(*) FILTER (WHERE submission_channel = 'RELAYER' AND status IN ('SUBMITTED', 'TIMEOUT') AND next_retry_at IS NOT NULL AND next_retry_at > NOW())::int AS scheduled_backoff_count,
      COUNT(*) FILTER (WHERE submission_channel = 'RELAYER' AND last_relayer_status = 'idempotency_gone_404')::int AS idempotency_gone_count
    FROM transaction_attempts
  `);

  const g = (gaugeResult.rows[0] ?? {}) as Record<string, unknown>;
  return {
    timestamp: new Date().toISOString(),
    counters,
    gauges: {
      relayer_attempts_submitted_gauge: Number(g.submitted_count ?? 0),
      relayer_attempts_timeout_gauge: Number(g.timeout_count ?? 0),
      relayer_attempts_active_lease_gauge: Number(g.active_lease_count ?? 0),
      relayer_attempts_expired_lease_gauge: Number(g.expired_lease_count ?? 0),
      relayer_attempts_scheduled_backoff_gauge: Number(g.scheduled_backoff_count ?? 0),
      relayer_attempts_idempotency_gone_gauge: Number(g.idempotency_gone_count ?? 0),
    },
  };
}

export function formatPrometheusMetrics(snapshot: RelayerOperationalMetricsSnapshot): string {
  const lines: string[] = [];
  for (const [name, value] of Object.entries(snapshot.counters)) {
    lines.push(`# TYPE ${name} counter`);
    lines.push(`${name} ${value}`);
  }
  for (const [name, value] of Object.entries(snapshot.gauges)) {
    lines.push(`# TYPE ${name} gauge`);
    lines.push(`${name} ${value}`);
  }
  return `${lines.join("\n")}\n`;
}
