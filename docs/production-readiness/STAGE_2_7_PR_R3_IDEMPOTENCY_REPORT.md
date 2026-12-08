# Stage 2.7 PR-R3 — Idempotency, Reconcile-Before-Retry & Crash Recovery

**Base Commit:** `d22bcd29705ad65f0074b3b4b23ffcc4183c5ec5` (`origin/main` after PR #52)  
**Branch:** `feat/stage-2-7-r3-idempotency`  
**Worktree:** `/tmp/soroban-quorum-stage-2-7-r3-idempotency`  
**Date:** 2026-12-08

---

## 1. Implemented Changes

- **Idempotency-Key & Correlation Headers (`soroban-quorum-server/src/integrations/openzeppelin/relayer-client.ts`):**
  - `submitSponsored` forwards persisted `Idempotency-Key` and `X-Correlation-Id` (`attemptId`); `getTransactionStatus` forwards `X-Correlation-Id`.
  - Added `RelayerSubmissionError` (`isAmbiguous`, `httpStatus`, `retryAfterMs`) separating definitive client rejections (`400`/`401`/`403`/`422`, `isAmbiguous: false`) from ambiguous outcomes (`timeout`, network error, `409`, `429` with `Retry-After` parsing, `5xx`, malformed responses, `isAmbiguous: true`).
  - HTTP `409` responses carrying an existing transaction record recover `relayerTransactionId` cleanly; `409` without a record throws `RelayerSubmissionError` (`isAmbiguous: true`).
  - Added `getMetricsSnapshot()` tracking `submissionAttempts`, `submissionAccepted`, `ambiguousOutcomes`, `reconciliationAttempts`, `duplicateConflicts`, `rateLimitedCount`, and `relayerErrors`.
- **Reconcile-Before-Retry (`soroban-quorum-server/src/services/co-signing-service.ts`):**
  - `submitTransaction` passes `idempotencyKey` and `attemptId` to `submitSponsored`.
  - Ambiguous submission errors call `markRelayerAttemptAmbiguousCommitted` (sets `transaction_attempts.status = 'TIMEOUT'`, `lastRelayerStatus = 'unknown_outcome'`, keeps `signing_requests.status = 'SUBMITTED'`, logs `TRANSACTION_TIMEOUT_RELAYER`) instead of immediately marking `FAILED`.
  - `reopenFailedSigningRequest` (`POST /retry`) explicitly blocks reopening (`409 ConflictError`) while any attempt is in `SUBMITTED` or `TIMEOUT`.
- **Crash / Timeout Recovery (`soroban-quorum-server/src/workers/expiration-worker.ts`):**
  - When a `RELAYER` attempt is `SUBMITTED` or `TIMEOUT` with `relayerTransactionId = NULL`, `txHash = NULL`, and `idempotencyKey != NULL` (plus session `lastAssembledAuthXdrs`), `reconcileSubmittedRequests` re-submits idempotently with the **same** `idempotencyKey` and `attemptId` to recover `relayerTransactionId` before polling status.

---

## 2. Validation Results

- **Server `format:check`, `typecheck`, `lint`, `build`:** **PASSED**.
- **Server Unit Tests (`pnpm test:unit`):** **PASSED** (`5/5` files, `37/37` tests, including `8/8` in `tests/unit/relayer-client.test.ts`).
- **Database Migrations (`pnpm db:migrate` on fresh `postgres:16-alpine`):** **PASSED** (`0000`–`0002`).
- **PostgreSQL Integration Tests (`pnpm test:integration` on fresh `postgres:16-alpine`):** **PASSED** (`5/5` files, `52/52` tests, including `8/8` in `tests/integration/relayer-persistence.test.ts` and updated `B4-02` in `tests/integration/api-day4-resilience.test.ts`).

---

## 3. Remaining Work (PR-R4)

- **Live Staging Verification (`PR-R4`):** Gated `RUN_RELAYER_STAGING_TESTS=1` suite against a real OpenZeppelin Relayer staging instance with live Testnet confirmation remains outstanding.
