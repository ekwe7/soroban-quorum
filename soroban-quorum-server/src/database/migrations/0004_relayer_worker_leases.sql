-- PR-R4B: Durable database-backed leases for API submission and multi-worker reconciliation.
-- next_retry_at is intentionally deferred to PR-R4D.
ALTER TABLE transaction_attempts
  ADD COLUMN IF NOT EXISTS lease_owner TEXT,
  ADD COLUMN IF NOT EXISTS lease_token UUID,
  ADD COLUMN IF NOT EXISTS lease_expires_at TIMESTAMPTZ;

CREATE INDEX IF NOT EXISTS tx_attempts_active_lease_idx
  ON transaction_attempts (status, lease_expires_at)
  WHERE status IN ('SUBMITTED', 'TIMEOUT');
