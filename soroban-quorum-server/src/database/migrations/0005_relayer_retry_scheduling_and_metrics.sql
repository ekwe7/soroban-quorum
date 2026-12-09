-- PR-R4D: Persistent retry scheduling, Retry-After backoff, and cross-process metrics counters.
ALTER TABLE transaction_attempts
  ADD COLUMN IF NOT EXISTS next_retry_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS retry_count INTEGER NOT NULL DEFAULT 0;

CREATE INDEX IF NOT EXISTS tx_attempts_retry_schedule_idx
  ON transaction_attempts (status, next_retry_at, lease_expires_at)
  WHERE status IN ('SUBMITTED', 'TIMEOUT');

CREATE TABLE IF NOT EXISTS relayer_metrics_counters (
  metric_name TEXT PRIMARY KEY,
  metric_value BIGINT NOT NULL DEFAULT 0,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
