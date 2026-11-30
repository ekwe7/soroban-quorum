# Soroban Quorum — Error Handling

**Last Updated:** 2026-11-30  
**Status:** Verified Against `src/shared/errors.ts` & `src/app.ts`  
**Scope:** Error taxonomy, HTTP status mapping, RPC/Relayer/Worker failure modes, and UI recovery expectations

---

## 1. Purpose

This document describes how `soroban-quorum-server` classifies, serializes, and handles operational, cryptographic, persistence, and network errors, including known unhandled edge cases.

Related diagram: [Backend Architecture & QuorumError Hierarchy](./diagrams/png/class-backend-architecture.png).

---

## 2. Error Class Hierarchy (`src/shared/errors.ts`)

Every intentional domain/validation failure inherits from `QuorumError(message, code, statusCode, details?)`:

| Error Class | Code | HTTP Status | Trigger Examples | Recovery Action |
|---|---|---|---|---|
| `ValidationError` | `VALIDATION_ERROR` | `400` | Zod failure, bad contract/public key, `threshold > participants`, `ADDRESS_WITH_DELEGATES`, unacknowledged `WALLET_MUTATION_FUNCTIONS`, buffer `< minBuffer`, missing `RELAYER_URL` | Fix request inputs, acknowledge mutation if intended, or supply fresh expiration ledger |
| `NotFoundError` | `NOT_FOUND` | `404` | Unknown `smartAccountId`, `signingRequestId`, or `authorizationEntryId` | Return to listing / verify UUID |
| `ConflictError` | `CONFLICT` | `409` | Duplicate SmartAccount on same network, duplicate signer on entry, action on non-`OPEN`/`READY` request, insufficient signatures during `/assemble` | Reload request state; inspect current status (`EXECUTED`, `EXPIRED`, etc.) |
| `ExpiredAuthorizationError` | `EXPIRED_AUTHORIZATION` | `410` | `latestLedger >= signatureExpirationLedger` on `/signatures` or `/assemble` | Recreate signing request with new expiration ledger |
| `AuthorizationIntegrityError` | `AUTHORIZATION_INTEGRITY_ERROR` | `422` | Wrong `expectedFrozenContextHash`, corrupted `frozen_context_json`, unauthorized signer, bad Ed25519/WebAuthn/Delegated sig, RPC `submit` XDR mismatch, WASM hash mismatch on create | Stop signing immediately; reload context or inspect [audit trail](./API_SPECIFICATION.md#59-get-v1signing-requestsidaudit) |
| `BlockchainSubmissionError` | `BLOCKCHAIN_SUBMISSION_ERROR` | `502` | Soroban RPC `simulateTransaction` error, RPC `FAILED` tx after submit, Relayer HTTP error | Inspect simulation/on-chain error message; see [OPD-03](./OPEN_PRODUCT_DECISIONS.md#opd-03--post-submission-submitted-reconciliation-and-failed-retry-policy) |
| *(Unhandled)* | `INTERNAL_ERROR` | `500` | Unexpected PG errors or runtime faults | Client displays safe retry; server logs full stack |

Global Fastify handler (`src/app.ts:32-52`) strips internal error messages for any status `>= 500`, returning `{ error: { code: "INTERNAL_ERROR", message: "Internal server error" } }`.

---

## 3. Documented Error Handling Gaps (Observed in Code)

1. **Lazy-Expiration Transaction Rollback (`co-signing-service.ts:695-703, 898-908`):** Setting `status = 'EXPIRED'` inside `this.db.transaction(...)` and immediately throwing `ExpiredAuthorizationError` causes PostgreSQL to roll back the `UPDATE`. Clients receive `410`, while Postgres remains `OPEN`/`READY` until `expiration-worker` sweeps it.
2. **Malformed UUID Params Return `500`:** `GET /v1/smart-accounts/:id` and `/v1/signing-requests/:id*` do not Zod-validate UUID format before querying Postgres, causing invalid UUID syntax exceptions (`22P02`) to return `500 INTERNAL_ERROR` instead of `400`.
3. **Duplicate `frozenContextHash` Returns `500`:** Submitting identical frozen context twice on the same SmartAccount violates `signing_requests_account_frozen_unique` (`23505`), which is not caught and converted into `409 CONFLICT`.
4. **Invalid `sessionId` FK Returns `500`:** Supplying a valid UUID that does not exist in `signing_sessions` fails FK insert on `collected_signatures` / `transaction_attempts`.
5. **Failed RPC Submission Commits `FAILED` Then Throws `502`:** Intentionally writes `transaction_attempts` (`FAILED`) + `signing_requests.status = FAILED` in Tx 2 before throwing `502`, so clients see an error HTTP code while Postgres retains forensic evidence.

---

## 4. Worker & Client Error Isolation

- **Background Worker (`workers/expiration-worker.ts`):** Wraps RPC WASM inspection per `SmartAccount` in `try/catch`, logging `{ contractId, err }` warning and continuing across remaining accounts. Outer loop logs tick failures without terminating the polling process (unless `WORKER_RUN_ONCE=true`).
- **Web Client (`soroban-quorum-client/src/services/api.ts`):** Parses `payload.error.message` on non-`2xx` responses and surfaces the message cleanly in UI banners without mutating local optimistic state.
