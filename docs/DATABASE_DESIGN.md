# Soroban Quorum — Database Design

**Last Updated:** 2026-11-30  
**Status:** Active Specification (Verified Against `0000_initial.sql` & Drizzle Schema)  
**Scope:** PostgreSQL 16 schema, constraints, indexes, connection pooling, and migrations

---

## 1. Purpose

This document specifies the exact PostgreSQL schema defined in `soroban-quorum-server/src/database/migrations/0000_initial.sql` and `soroban-quorum-server/src/database/schema/index.ts`, plus the pool and migration runner behavior.

ER Diagram: [erd-database.png](./diagrams/png/erd-database.png).

---

## 2. Database Ownership, Pool & Migrations

- **Backend-Only Ownership:** PostgreSQL (`soroban-quorum-postgres` on `postgres:16-alpine`, host port `5437` -> container `5432`) is accessed exclusively by `soroban-quorum-server` API & Worker processes. `soroban-quorum-client` never connects directly to Postgres.
- **Connection Pool (`src/database/connection/index.ts`):** `pg.Pool({ connectionString, max: 10 })` wrapped by `drizzle(pool, { schema })`.
- **Migration Runner (`src/database/migrations/migrate.ts`):**
  - Resolves `.sql` files from compiled dir or `../../../src/database/migrations`.
  - Creates `_quorum_migrations (filename TEXT PRIMARY KEY, applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW())`.
  - Sorts filenames lexicographically and executes each unapplied file inside `BEGIN` / `COMMIT` (`ROLLBACK` on failure).
  - **Current Limitations:** Single-runner assumption (no advisory lock on `_quorum_migrations`), no checksum drift check on already-applied `.sql` files, and no down-migrations.

---

## 3. Exact Schema Specification (`8` Domain Tables + `_quorum_migrations`)

> **Zero Key Custody Guarantee:** No table contains private seeds (`S...`), mnemonics, keystores, or WebAuthn private keys.

### 3.1 `_quorum_migrations`
| Column | SQL Type | Constraints |
|---|---|---|
| `filename` | `TEXT` | `PRIMARY KEY` |
| `applied_at` | `TIMESTAMPTZ` | `NOT NULL DEFAULT NOW()` |

### 3.2 `smart_accounts`
| Column | SQL Type | Constraints |
|---|---|---|
| `id` | `UUID` | `PRIMARY KEY` |
| `network_passphrase` | `TEXT` | `NOT NULL` |
| `contract_id` | `TEXT` | `NOT NULL CHECK (contract_id ~ '^C[A-Z2-7]{55}$')` |
| `label` | `TEXT` | `NOT NULL` |
| `current_wasm_hash` | `TEXT` | Nullable |
| `auth_digest_scheme` | `TEXT` | `NOT NULL CHECK (auth_digest_scheme IN ('legacy-concat', 'preimage-v1'))` |
| `scheme_override` | `BOOLEAN` | `NOT NULL DEFAULT FALSE` |
| `created_at` | `TIMESTAMPTZ` | `NOT NULL DEFAULT NOW()` |
| `updated_at` | `TIMESTAMPTZ` | `NOT NULL DEFAULT NOW()` |
- **Unique:** `smart_accounts_network_contract_unique (network_passphrase, contract_id)`
- **Indexes:** `smart_accounts_contract_idx (contract_id)`

### 3.3 `signing_requests`
| Column | SQL Type | Constraints |
|---|---|---|
| `id` | `UUID` | `PRIMARY KEY` |
| `smart_account_id` | `UUID` | `NOT NULL REFERENCES smart_accounts(id) ON DELETE CASCADE` |
| `title` | `TEXT` | `NOT NULL` |
| `description` | `TEXT` | Nullable |
| `status` | `TEXT` | `NOT NULL CHECK (status IN ('OPEN','READY','SUBMITTED','EXECUTED','FAILED','EXPIRED','CANCELLED','INVALIDATED'))` |
| `required_threshold` | `INTEGER` | `NOT NULL CHECK (required_threshold >= 1 AND required_threshold <= 15)` |
| `min_expiration_ledger` | `INTEGER` | `NOT NULL CHECK (min_expiration_ledger >= 1)` |
| `host_function_xdr` | `TEXT` | `NOT NULL` |
| `invocation_summary` | `JSONB` | `NOT NULL` |
| `is_wallet_mutation` | `BOOLEAN` | `NOT NULL DEFAULT FALSE` |
| `wallet_mutation_functions` | `JSONB` | `NOT NULL DEFAULT '[]'::jsonb` |
| `frozen_context_json` | `JSONB` | `NOT NULL` |
| `frozen_context_hash` | `TEXT` | `NOT NULL CHECK (frozen_context_hash ~ '^[0-9a-f]{64}$')` |
| `created_at` | `TIMESTAMPTZ` | `NOT NULL DEFAULT NOW()` |
| `updated_at` | `TIMESTAMPTZ` | `NOT NULL DEFAULT NOW()` |
- **Unique:** `signing_requests_account_frozen_unique (smart_account_id, frozen_context_hash)`
- **Indexes:** `signing_requests_status_exp_idx (status, min_expiration_ledger)`, `signing_requests_account_created_idx (smart_account_id, created_at DESC)`

### 3.4 `authorization_entries`
| Column | SQL Type | Constraints |
|---|---|---|
| `id` | `UUID` | `PRIMARY KEY` |
| `signing_request_id` | `UUID` | `NOT NULL REFERENCES signing_requests(id) ON DELETE CASCADE` |
| `entry_index` | `INTEGER` | `NOT NULL CHECK (entry_index >= 0)` |
| `entry_role` | `TEXT` | `NOT NULL CHECK (entry_role IN ('ROOT', 'SUB_INVOCATION'))` |
| `contract_id` | `TEXT` | `NOT NULL CHECK (contract_id ~ '^[CG][A-Z2-7]{55}$')` |
| `nonce` | `TEXT` | `NOT NULL` |
| `signature_expiration_ledger` | `INTEGER` | `NOT NULL CHECK (signature_expiration_ledger >= 1)` |
| `context_rule_ids` | `JSONB` | `NOT NULL` |
| `signature_payload_hex` | `TEXT` | `NOT NULL CHECK (signature_payload_hex ~ '^[0-9a-f]{64}$')` |
| `auth_digest_hex` | `TEXT` | `NOT NULL CHECK (auth_digest_hex ~ '^[0-9a-f]{64}$')` |
| `root_invocation_xdr` | `TEXT` | `NOT NULL` |
| `unsigned_entry_xdr` | `TEXT` | `NOT NULL` |
| `created_at` | `TIMESTAMPTZ` | `NOT NULL DEFAULT NOW()` |
- **Unique:** `auth_entries_request_idx_unique (signing_request_id, entry_index)`

### 3.5 `signing_participants`
| Column | SQL Type | Constraints |
|---|---|---|
| `id` | `UUID` | `PRIMARY KEY` |
| `signing_request_id` | `UUID` | `NOT NULL REFERENCES signing_requests(id) ON DELETE CASCADE` |
| `signer_type` | `TEXT` | `NOT NULL CHECK (signer_type IN ('ED25519_EXTERNAL', 'WEBAUTHN_EXTERNAL', 'DELEGATED_G'))` |
| `signer_fingerprint` | `TEXT` | `NOT NULL` |
| `verifier_address` | `TEXT` | Nullable |
| `public_key_hex` | `TEXT` | Nullable |
| `account_address` | `TEXT` | Nullable |
| `label` | `TEXT` | Nullable |
| `created_at` | `TIMESTAMPTZ` | `NOT NULL DEFAULT NOW()` |
- **Unique:** `participants_request_fp_unique (signing_request_id, signer_fingerprint)`

### 3.6 `signing_sessions`
| Column | SQL Type | Constraints |
|---|---|---|
| `id` | `UUID` | `PRIMARY KEY` |
| `signing_request_id` | `UUID` | `NOT NULL REFERENCES signing_requests(id) ON DELETE CASCADE` |
| `status` | `TEXT` | `NOT NULL CHECK (status IN ('ACTIVE', 'COMPLETED', 'EXPIRED', 'CLOSED'))` |
| `created_by` | `TEXT` | Nullable |
| `last_assembled_auth_xdrs` | `JSONB` | Nullable |
| `created_at` | `TIMESTAMPTZ` | `NOT NULL DEFAULT NOW()` |
| `updated_at` | `TIMESTAMPTZ` | `NOT NULL DEFAULT NOW()` |
| `closed_at` | `TIMESTAMPTZ` | Nullable |
- **Indexes:** `signing_sessions_request_status_idx (signing_request_id, status)`

### 3.7 `collected_signatures`
| Column | SQL Type | Constraints |
|---|---|---|
| `id` | `UUID` | `PRIMARY KEY` |
| `authorization_entry_id` | `UUID` | `NOT NULL REFERENCES authorization_entries(id) ON DELETE CASCADE` |
| `signing_request_id` | `UUID` | `NOT NULL REFERENCES signing_requests(id) ON DELETE CASCADE` |
| `session_id` | `UUID` | `REFERENCES signing_sessions(id) ON DELETE SET NULL` |
| `signer_type` | `TEXT` | `NOT NULL CHECK (signer_type IN ('ED25519_EXTERNAL', 'WEBAUTHN_EXTERNAL', 'DELEGATED_G'))` |
| `signer_fingerprint` | `TEXT` | `NOT NULL` |
| `verifier_address` | `TEXT` | Nullable |
| `public_key_hex` | `TEXT` | Nullable |
| `account_address` | `TEXT` | Nullable |
| `signature_hex` | `TEXT` | Nullable |
| `webauthn_auth_data_b64u` | `TEXT` | Nullable |
| `webauthn_client_data_b64u` | `TEXT` | Nullable |
| `delegated_entry_xdr` | `TEXT` | Nullable |
| `verified_offchain` | `BOOLEAN` | `NOT NULL DEFAULT TRUE` |
| `verified_at` | `TIMESTAMPTZ` | `NOT NULL DEFAULT NOW()` |
| `created_at` | `TIMESTAMPTZ` | `NOT NULL DEFAULT NOW()` |
- **Unique:** `collected_sigs_entry_fp_unique (authorization_entry_id, signer_fingerprint)`
- **Indexes:** `collected_sigs_request_idx (signing_request_id, verified_at)`

### 3.8 `transaction_attempts`
| Column | SQL Type | Constraints |
|---|---|---|
| `id` | `UUID` | `PRIMARY KEY` |
| `signing_request_id` | `UUID` | `NOT NULL REFERENCES signing_requests(id) ON DELETE CASCADE` |
| `session_id` | `UUID` | `REFERENCES signing_sessions(id) ON DELETE SET NULL` |
| `submission_channel` | `TEXT` | `NOT NULL CHECK (submission_channel IN ('RPC', 'RELAYER'))` |
| `status` | `TEXT` | `NOT NULL CHECK (status IN ('RESIMULATED', 'SUBMITTED', 'SUCCESS', 'FAILED', 'TIMEOUT'))` |
| `fee_payer_address` | `TEXT` | Nullable |
| `assembled_tx_xdr` | `TEXT` | Nullable |
| `tx_hash` | `TEXT` | Nullable |
| `ledger_number` | `INTEGER` | Nullable |
| `error_message` | `TEXT` | Nullable |
| `created_at` | `TIMESTAMPTZ` | `NOT NULL DEFAULT NOW()` |
| `updated_at` | `TIMESTAMPTZ` | `NOT NULL DEFAULT NOW()` |
- **Indexes:** `tx_attempts_request_created_idx (signing_request_id, created_at DESC)`

### 3.9 `audit_events`
| Column | SQL Type | Constraints |
|---|---|---|
| `id` | `UUID` | `PRIMARY KEY` |
| `seq` | `BIGINT` | `GENERATED ALWAYS AS IDENTITY UNIQUE` |
| `entity_type` | `TEXT` | `NOT NULL` *(validated in TypeScript enum only; no SQL CHECK)* |
| `entity_id` | `TEXT` | `NOT NULL` *(intentionally no FK so entity cleanup/archival leaves history intact)* |
| `event_type` | `TEXT` | `NOT NULL` |
| `actor` | `TEXT` | `NOT NULL` |
| `payload` | `JSONB` | `NOT NULL` |
| `prev_event_hash` | `TEXT` | `NOT NULL` |
| `event_hash` | `TEXT` | `NOT NULL CHECK (event_hash ~ '^[0-9a-f]{64}$')` |
| `created_at` | `TIMESTAMPTZ` | `NOT NULL DEFAULT NOW()` |
- **Indexes:** `audit_events_entity_seq_idx (entity_id, seq ASC)`
