-- Soroban Quorum Phase 1 Initial Schema
-- Zero private keys, seed phrases, or WebAuthn secret credentials are ever stored.

CREATE TABLE IF NOT EXISTS _quorum_migrations (
  filename TEXT PRIMARY KEY,
  applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS smart_accounts (
  id UUID PRIMARY KEY,
  network_passphrase TEXT NOT NULL,
  contract_id TEXT NOT NULL CHECK (contract_id ~ '^C[A-Z2-7]{55}$'),
  label TEXT NOT NULL,
  current_wasm_hash TEXT,
  auth_digest_scheme TEXT NOT NULL CHECK (auth_digest_scheme IN ('legacy-concat', 'preimage-v1')),
  scheme_override BOOLEAN NOT NULL DEFAULT FALSE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT smart_accounts_network_contract_unique UNIQUE (network_passphrase, contract_id)
);

CREATE INDEX IF NOT EXISTS smart_accounts_contract_idx ON smart_accounts (contract_id);

CREATE TABLE IF NOT EXISTS signing_requests (
  id UUID PRIMARY KEY,
  smart_account_id UUID NOT NULL REFERENCES smart_accounts(id) ON DELETE CASCADE,
  title TEXT NOT NULL,
  description TEXT,
  status TEXT NOT NULL CHECK (
    status IN ('OPEN', 'READY', 'SUBMITTED', 'EXECUTED', 'FAILED', 'EXPIRED', 'CANCELLED', 'INVALIDATED')
  ),
  required_threshold INTEGER NOT NULL CHECK (required_threshold >= 1 AND required_threshold <= 15),
  min_expiration_ledger INTEGER NOT NULL CHECK (min_expiration_ledger >= 1),
  host_function_xdr TEXT NOT NULL,
  invocation_summary JSONB NOT NULL,
  is_wallet_mutation BOOLEAN NOT NULL DEFAULT FALSE,
  wallet_mutation_functions JSONB NOT NULL DEFAULT '[]'::jsonb,
  frozen_context_json JSONB NOT NULL,
  frozen_context_hash TEXT NOT NULL CHECK (frozen_context_hash ~ '^[0-9a-f]{64}$'),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT signing_requests_account_frozen_unique UNIQUE (smart_account_id, frozen_context_hash)
);

CREATE INDEX IF NOT EXISTS signing_requests_status_exp_idx
  ON signing_requests (status, min_expiration_ledger);
CREATE INDEX IF NOT EXISTS signing_requests_account_created_idx
  ON signing_requests (smart_account_id, created_at DESC);

CREATE TABLE IF NOT EXISTS authorization_entries (
  id UUID PRIMARY KEY,
  signing_request_id UUID NOT NULL REFERENCES signing_requests(id) ON DELETE CASCADE,
  entry_index INTEGER NOT NULL CHECK (entry_index >= 0),
  entry_role TEXT NOT NULL CHECK (entry_role IN ('ROOT', 'SUB_INVOCATION')),
  contract_id TEXT NOT NULL CHECK (contract_id ~ '^[CG][A-Z2-7]{55}$'),
  nonce TEXT NOT NULL,
  signature_expiration_ledger INTEGER NOT NULL CHECK (signature_expiration_ledger >= 1),
  context_rule_ids JSONB NOT NULL,
  signature_payload_hex TEXT NOT NULL CHECK (signature_payload_hex ~ '^[0-9a-f]{64}$'),
  auth_digest_hex TEXT NOT NULL CHECK (auth_digest_hex ~ '^[0-9a-f]{64}$'),
  root_invocation_xdr TEXT NOT NULL,
  unsigned_entry_xdr TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT auth_entries_request_idx_unique UNIQUE (signing_request_id, entry_index)
);

CREATE TABLE IF NOT EXISTS signing_participants (
  id UUID PRIMARY KEY,
  signing_request_id UUID NOT NULL REFERENCES signing_requests(id) ON DELETE CASCADE,
  signer_type TEXT NOT NULL CHECK (signer_type IN ('ED25519_EXTERNAL', 'WEBAUTHN_EXTERNAL', 'DELEGATED_G')),
  signer_fingerprint TEXT NOT NULL,
  verifier_address TEXT,
  public_key_hex TEXT,
  account_address TEXT,
  label TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT participants_request_fp_unique UNIQUE (signing_request_id, signer_fingerprint)
);

CREATE TABLE IF NOT EXISTS signing_sessions (
  id UUID PRIMARY KEY,
  signing_request_id UUID NOT NULL REFERENCES signing_requests(id) ON DELETE CASCADE,
  status TEXT NOT NULL CHECK (status IN ('ACTIVE', 'COMPLETED', 'EXPIRED', 'CLOSED')),
  created_by TEXT,
  last_assembled_auth_xdrs JSONB,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  closed_at TIMESTAMPTZ
);

CREATE INDEX IF NOT EXISTS signing_sessions_request_status_idx
  ON signing_sessions (signing_request_id, status);

CREATE TABLE IF NOT EXISTS collected_signatures (
  id UUID PRIMARY KEY,
  authorization_entry_id UUID NOT NULL REFERENCES authorization_entries(id) ON DELETE CASCADE,
  signing_request_id UUID NOT NULL REFERENCES signing_requests(id) ON DELETE CASCADE,
  session_id UUID REFERENCES signing_sessions(id) ON DELETE SET NULL,
  signer_type TEXT NOT NULL CHECK (signer_type IN ('ED25519_EXTERNAL', 'WEBAUTHN_EXTERNAL', 'DELEGATED_G')),
  signer_fingerprint TEXT NOT NULL,
  verifier_address TEXT,
  public_key_hex TEXT,
  account_address TEXT,
  signature_hex TEXT,
  webauthn_auth_data_b64u TEXT,
  webauthn_client_data_b64u TEXT,
  delegated_entry_xdr TEXT,
  verified_offchain BOOLEAN NOT NULL DEFAULT TRUE,
  verified_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT collected_sigs_entry_fp_unique UNIQUE (authorization_entry_id, signer_fingerprint)
);

CREATE INDEX IF NOT EXISTS collected_sigs_request_idx
  ON collected_signatures (signing_request_id, verified_at);

CREATE TABLE IF NOT EXISTS transaction_attempts (
  id UUID PRIMARY KEY,
  signing_request_id UUID NOT NULL REFERENCES signing_requests(id) ON DELETE CASCADE,
  session_id UUID REFERENCES signing_sessions(id) ON DELETE SET NULL,
  submission_channel TEXT NOT NULL CHECK (submission_channel IN ('RPC', 'RELAYER')),
  status TEXT NOT NULL CHECK (status IN ('RESIMULATED', 'SUBMITTED', 'SUCCESS', 'FAILED', 'TIMEOUT')),
  fee_payer_address TEXT,
  assembled_tx_xdr TEXT,
  tx_hash TEXT,
  ledger_number INTEGER,
  error_message TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS tx_attempts_request_created_idx
  ON transaction_attempts (signing_request_id, created_at DESC);

CREATE TABLE IF NOT EXISTS audit_events (
  id UUID PRIMARY KEY,
  seq BIGINT GENERATED ALWAYS AS IDENTITY UNIQUE,
  entity_type TEXT NOT NULL,
  entity_id TEXT NOT NULL,
  event_type TEXT NOT NULL,
  actor TEXT NOT NULL,
  payload JSONB NOT NULL,
  prev_event_hash TEXT NOT NULL,
  event_hash TEXT NOT NULL CHECK (event_hash ~ '^[0-9a-f]{64}$'),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS audit_events_entity_seq_idx
  ON audit_events (entity_id, seq ASC);
