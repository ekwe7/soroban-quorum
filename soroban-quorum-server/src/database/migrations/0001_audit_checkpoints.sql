CREATE TABLE IF NOT EXISTS audit_checkpoints (
  id UUID PRIMARY KEY,
  checkpoint_seq BIGINT NOT NULL UNIQUE,
  event_hash TEXT NOT NULL CHECK (event_hash ~ '^[0-9a-f]{64}$'),
  verified_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS audit_checkpoints_seq_desc_idx
  ON audit_checkpoints (checkpoint_seq DESC);
