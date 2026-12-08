ALTER TABLE transaction_attempts
  ADD COLUMN IF NOT EXISTS relayer_transaction_id TEXT,
  ADD COLUMN IF NOT EXISTS idempotency_key TEXT,
  ADD COLUMN IF NOT EXISTS last_relayer_status TEXT,
  ADD COLUMN IF NOT EXISTS last_reconciled_at TIMESTAMPTZ;

CREATE UNIQUE INDEX IF NOT EXISTS tx_attempts_idempotency_key_unique
  ON transaction_attempts (idempotency_key)
  WHERE idempotency_key IS NOT NULL;

CREATE INDEX IF NOT EXISTS tx_attempts_relayer_tx_id_idx
  ON transaction_attempts (submission_channel, relayer_transaction_id)
  WHERE relayer_transaction_id IS NOT NULL;

CREATE UNIQUE INDEX IF NOT EXISTS tx_attempts_one_active_per_request_idx
  ON transaction_attempts (signing_request_id)
  WHERE status IN ('SUBMITTED', 'TIMEOUT');
