# Stage 2.7 PR-R1 — Relayer Transaction Persistence & Recovery Foundation

**Base Commit:** `d6f6c655faf319e7e99b911dee499f4b10fcb459` (`origin/main` after PR #50 squash-merge)  
**Branch:** `feat/stage-2-7-relayer-persistence`  
**Worktree:** `/tmp/soroban-quorum-stage-2-7-r1-persistence`  
**Date:** 2026-12-08

---

## 1. Problem Addressed & Original Behavior

Before PR-R1, `transaction_attempts` (`0000_initial.sql:117-133`) stored only `tx_hash`, and `CoSigningService.submitTransaction` (`co-signing-service.ts:2133-2136`) discarded `relayerResponse.transactionId` whenever `relayerResponse.txHash` was present. Furthermore:
- `expiration-worker.ts:207-210` skipped `SUBMITTED` attempts where `txHash` was `null`, preventing recovery after an API crash between Phase 1 and Phase 3.
- `expiration-worker.ts:216` polled the relayer using `txHash` instead of `relayerTransactionId`.
- No `idempotency_key` or reconciliation metadata (`last_relayer_status`, `last_reconciled_at`) existed on `transaction_attempts`, and active-attempt uniqueness (`SUBMITTED`/`TIMEOUT`) was enforced only in application code (`SELECT` before `INSERT`) rather than at the PostgreSQL constraint layer.

---

## 2. Database Changes (`0002_relayer_persistence.sql` & `schema/index.ts`)

Added forward-safe, non-destructive migration `soroban-quorum-server/src/database/migrations/0002_relayer_persistence.sql`:
- `relayer_transaction_id TEXT NULL` — OpenZeppelin Relayer transaction ID stored independently of `tx_hash`.
- `idempotency_key TEXT NULL` — Stable per-attempt UUID generated in Phase 1 before `RELAYER` submission (`UNIQUE` partial index `tx_attempts_idempotency_key_unique WHERE idempotency_key IS NOT NULL`).
- `last_relayer_status TEXT NULL` — Last observed relayer status (`PENDING` / `CONFIRMED` / `FAILED`).
- `last_reconciled_at TIMESTAMPTZ NULL` — Timestamp of last relayer status reconciliation.
- `tx_attempts_relayer_tx_id_idx` — Index on `(submission_channel, relayer_transaction_id) WHERE relayer_transaction_id IS NOT NULL`.
- `tx_attempts_one_active_per_request_idx` — Partial unique index on `(signing_request_id) WHERE status IN ('SUBMITTED', 'TIMEOUT')`. Historical `FAILED`, `SUCCESS`, and `RESIMULATED` rows do not block future attempts.

**Rollback Considerations:** Additive nullable columns and indexes; rolling back requires dropping the 3 indexes and 4 columns via `ALTER TABLE transaction_attempts DROP COLUMN IF EXISTS ...` (no destructive changes to existing columns or data).

---

## 3. Identifier Separation, State Model & Concurrency Protection

- **Distinct Identifiers:** Internal `signing_request_id`, internal `transaction_attempts.id`, `relayer_transaction_id`, Stellar `tx_hash`, and `idempotency_key` are all stored in separate columns.
- **Null Handling:** Missing `relayerTransactionId` or `txHash` remain explicitly `NULL` (never fabricated).
- **Worker Polling & Recovery (`expiration-worker.ts`):** For `RELAYER` attempts, `reconcileSubmittedRequests` polls using `relayerTransactionId?.trim() || txHash?.trim()` (preferring `relayerTransactionId` and recovering `tx_hash = NULL` rows when `relayerTransactionId` is present), updates `lastRelayerStatus` and `lastReconciledAt` even on non-terminal `PENDING` ticks, and preserves `relayerTransactionId` when terminal `txHash` is persisted.
- **Concurrency:** Phase 1 in `co-signing-service.ts` locks `signing_requests` `FOR UPDATE`, checks `status IN ('SUBMITTED', 'TIMEOUT')`, and maps PostgreSQL `23505` unique violations on `tx_attempts_one_active_per_request_idx` to `409 ConflictError`.

---

## 4. Tests & Exact Results

- **Format, Typecheck, Lint, Build (`soroban-quorum-server`):** `format:check`, `typecheck`, `lint`, and `build` all **PASSED**.
- **Unit Tests (`pnpm test:unit`):** **PASSED** (`4/4` files, `29/29` tests).
- **Migrations (`pnpm db:migrate` on fresh `postgres:16-alpine`):** **PASSED** (`0000_initial.sql`, `0001_audit_checkpoints.sql`, `0002_relayer_persistence.sql`).
- **PostgreSQL Integration Tests (`pnpm test:integration`):** **PASSED** (`5/5` files, `50/50` tests), including `tests/integration/relayer-persistence.test.ts` (`6/6` tests covering fresh & populated-table `0002` upgrade, separate `relayerTransactionId`/`txHash` & null handling, `PENDING`→`CONFIRMED` metadata updates, simulated restart recovery with `tx_hash = NULL`, historical `FAILED` coexistence, concurrent submission `409`, DB `23505` enforcement, transaction rollback, narrowed `23505` constraint error propagation for `tx_attempts_idempotency_key_unique`/`transaction_attempts_pkey`, and guarded `PENDING` updates against `SUCCESS`/`FAILED` vs `SUBMITTED`/`TIMEOUT`).

---

## 5. Security Review Remediation Addendum (`PRR1-MED-01`, `PRR1-MED-02`)

- **`PRR1-MED-01` (`co-signing-service.ts`):** Extended `isPostgresUniqueViolation(databaseError, expectedConstraint)` to inspect `pgError.constraint` across the Drizzle `.cause` chain and added `rethrowIfActiveClaimConflict`, ensuring only `tx_attempts_one_active_per_request_idx` maps to `409 ConflictError` while `tx_attempts_idempotency_key_unique`, `transaction_attempts_pkey`, and any other unique violations propagate untouched.
- **`PRR1-MED-02` (`expiration-worker.ts`):** Extracted `persistPendingRelayerCheck` using an atomic conditional update `WHERE id = $1 AND status IN ('SUBMITTED', 'TIMEOUT')` so late `PENDING` worker polls cannot clobber `lastRelayerStatus` or `lastReconciledAt` after another worker commits `SUCCESS` or `FAILED`.

---

## 6. Remaining Risks & Explicitly Deferred Work

- **Scope Boundary:** PR-R1 provides durable relayer transaction persistence and recovery groundwork only.
- **API Contract Mismatch (PR-R2):** `OpenZeppelinRelayerClient.submitSponsored` still sends `{ func, auth }` to `POST {url}` and does not parse `data.id` (official OpenZeppelin Relayer REST uses `POST /api/v1/relayers/{id}/transactions` with `{ transaction_xdr, network, fee_bump }`). PR-R1 does not complete OpenZeppelin REST/Channels API contract alignment.
- **Idempotency Header & Reconcile-Before-Retry (PR-R3):** `idempotencyKey` is persisted in Phase 1, **but** sending `Idempotency-Key` in HTTP headers and preventing blind retries after submission timeouts belong to PR-R3. **PR-R1 does not guarantee duplicate-broadcast prevention across `/retry`.**
- **Live Staging Verification (PR-R4):** Live OpenZeppelin Relayer staging validation remains outstanding.
