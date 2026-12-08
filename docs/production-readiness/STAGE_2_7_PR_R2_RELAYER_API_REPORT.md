# Stage 2.7 PR-R2 — OpenZeppelin Relayer API Contract & Status Mapping

**Base Commit:** `0b893f9cb6fad2daad73fd3f4d3cbe933e6664bd` (`origin/main` after PR #51)  
**Branch:** `feat/stage-2-7-r2-relayer-api`  
**Worktree:** `/tmp/soroban-quorum-stage-2-7-r2-relayer-api`  
**Date:** 2026-12-08

---

## 1. Verified Integration Target & Official Documentation

- **Primary Repository Target:** **OpenZeppelin Stellar Channels (`{ func, auth }`)** as established by `soroban-quorum-server/.env.example:25` (`Optional OpenZeppelin Relayer Channels Submission Adapter`), `docs/ARCHITECTURE.md:61` (`Optional HTTP forwarding of { func, auth } to Relayer Channels`), `docs/COSIGNING_FLOW.md:67`, and `co-signing-service.ts:2118-2121` (which forwards `{ func, auth }` without a `feePayerAddress`).
- **Secondary Relayer REST Support:** `OpenZeppelinRelayerClient` also supports standard OpenZeppelin Relayer REST endpoints (`POST /api/v1/relayers/{relayer_id}/transactions` with `{ transaction_xdr, network, fee_bump, max_fee }` and `GET /api/v1/relayers/{relayer_id}/transactions/{transaction_id}`) when `RELAYER_ID` is configured (`src/config/index.ts`).
- **Official Documentation Checked (2026-12-08):**
  - `https://docs.openzeppelin.com/relayer/stellar`
  - `https://docs.openzeppelin.com/relayer/api/sendtransaction`
  - `https://docs.openzeppelin.com/relayer/api/gettransactionbyid`
  - `https://github.com/OpenZeppelin/openzeppelin-relayer` (`@openzeppelin/relayer-plugin-channels` `submitSorobanTransaction({ func, auth })`)

---

## 2. Previous Adapter Behavior vs. Corrected Contract

- **Previous issues (`relayer-client.ts` before PR-R2):**
  1. Ignored `data.id` / `id` and fabricated `txHash` from `transactionId` when `hash` was missing.
  2. Used unsafe `as` type casts without Zod schema validation.
  3. Collapsed `"mined"`, `"sent"`, `"submitted"`, and unknown external statuses into `"CONFIRMED"` (`"mined"`) or `"PENDING"` without preserving raw external status.
  4. Silently masked HTTP `404` on status polling as `{ status: "PENDING" }`.
- **Corrected behavior (`relayer-client.ts`):**
  1. **Endpoints:** Uses `${url}/api/v1/relayers/${encodeURIComponent(relayerId)}/transactions` when `RELAYER_ID` is set, or `${url}` directly when `RELAYER_URL` is a full Channels/transactions URL.
  2. **Authentication:** `Authorization: Bearer ${apiKey}` (`Accept: application/json`, `Content-Type: application/json` on `POST`).
  3. **Response parsing (`zod` validated, zero `any`):** Extracts `relayerTransactionId = record.id ?? record.transactionId` (required; rejects if missing, never fabricated from `txHash`) and `txHash = record.hash ?? record.txHash ?? null` (nullable; never fabricated from `relayerTransactionId`).
  4. **Error & timeout classification:** Classifies `401`/`403`, `429`, `400`/`422`, `404` (missing transaction), `5xx` (transient `PENDING` on `GET`, `BlockchainSubmissionError` on `POST`), malformed JSON/schema, network failures, and `AbortSignal.timeout(timeoutMs)` timeouts cleanly.

---

## 3. Status Mapping Table

| External OpenZeppelin Status | `RelayerTransactionStatus` | Terminal? | `transaction_attempts.status` | `signing_requests.status` | Worker Action |
|---|---|---|---|---|---|
| `pending`, `queued`, `accepted` | `PENDING` | No | `SUBMITTED` | `SUBMITTED` | Poll again; persist `rawStatus` |
| `sent`, `submitted`, `mined`, `processing`, `broadcast` | `PROCESSING` | No | `SUBMITTED` | `SUBMITTED` | Poll again (`mined` is no longer prematurely `CONFIRMED`); persist `rawStatus` |
| `confirmed`, `completed`, `success` | `CONFIRMED` | **Yes** | `SUCCESS` | `EXECUTED` | Close sessions, persist `txHash` & `rawStatus` |
| `failed`, `reverted`, `expired`, `cancelled`, `canceled`, `rejected` | `FAILED` | **Yes** | `FAILED` | `FAILED` | Persist `errorMessage` & `rawStatus` |
| Any unrecognized / empty status | `UNKNOWN` | No | `SUBMITTED` | `SUBMITTED` | Preserve `rawStatus` in `lastRelayerStatus`; keep polling without failing |

---

## 4. Identifier Persistence & PR-R1 Integration

- `co-signing-service.ts` persists `relayerTransactionId`, `txHash` (`null` when absent), `lastRelayerStatus` (`relayerResponse.rawStatus`), and `lastReconciledAt`.
- `expiration-worker.ts` polls strictly by `relayerTransactionId || txHash`, preserves raw external status via `persistPendingRelayerCheck` (`WHERE status IN ('SUBMITTED', 'TIMEOUT')`), and never downgrades terminal `SUCCESS`/`FAILED` rows on late `PENDING` checks.

---

## 5. Test Results (Mocked HTTP & Isolated Postgres — No Live Relayer Calls)

- **Server `format:check`, `typecheck`, `lint`, `build`:** **PASSED**.
- **Server Unit Tests (`pnpm test:unit`):** **PASSED** (`5/5` files, `36/36` tests, including `tests/unit/relayer-client.test.ts` covering Channels & REST payloads, missing ID rejection, missing hash preservation, malformed JSON/schema, `400`/`401`/`404`/`429`/`5xx`, timeouts, and all status mappings).
- **Database Migrations (`pnpm db:migrate` on fresh `postgres:16-alpine`):** **PASSED** (`0000`–`0002`).
- **PostgreSQL Integration Tests (`pnpm test:integration` on fresh `postgres:16-alpine`):** **PASSED** (`5/5` files, `51/51` tests, including `7/7` in `tests/integration/relayer-persistence.test.ts`).

---

## 6. Security Review, Known Limitations & Outstanding PR-R3 Work

- **Security:** `RELAYER_API_KEY` is never logged or exposed (`redactConfigForLogs`, `/v1/config`, Pino `LOG_REDACT_PATHS`); untrusted JSON is validated with `zod`; `getTransactionStatus` validates non-empty `relayerTransactionId` and URL-encodes path segments.
- **Known Limitations:** All Relayer HTTP calls in PR-R2 are verified against deterministic `globalThis.fetch` mocks, not a live OpenZeppelin Relayer staging service.
- **Outstanding PR-R3 Work:** `Idempotency-Key` header forwarding, reconcile-before-retry state transitions on ambiguous submission timeouts/`409`/`429`, and blocking `/retry` until reconciliation completes.
