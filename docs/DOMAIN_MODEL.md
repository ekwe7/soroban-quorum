# Soroban Quorum — Domain Model & Lifecycle

**Last Updated:** 2026-11-30  
**Status:** Active Specification (Aligned with `soroban-quorum-server/src/`)  
**Scope:** Phase 1 Domain Entities, State Machines, Implementation Discrepancies & Phase 2 Boundary

---

## 1. Purpose

This document defines the canonical Phase 1 domain model persisted in PostgreSQL (`soroban-quorum-server/src/database/schema/index.ts`), all lifecycle state machines, and exact differences between nominal transitions and current code behavior.

Related diagrams: [Domain Model Class Diagram](./diagrams/png/class-domain-model.png), [Database ER Diagram](./diagrams/png/erd-database.png).

---

## 2. Core Invariant: The Frozen Authorization Context

Once a `SigningRequest` is created, these **7 context fields** per `AuthorizationEntry` (plus request-level `networkPassphrase`, `smartAccountContractId`, and `authDigestScheme`) form an immutable cryptographic commitment (`frozen_context_hash = sha256(canonical_json)` in `src/integrations/stellar/auth-payload.ts`):

1. `networkPassphrase`
2. `contractId` (`C...` smart account address)
3. `rootInvocationXdr` (canonical base64 `SorobanAuthorizedInvocation`)
4. `nonce` (signed 64-bit integer string per `AuthorizationEntry`)
5. `signatureExpirationLedger` (`u32`)
6. `contextRuleIds` (`u32[]` ordered array bound into `AuthPayload` & `AuthDigestPreimage`)
7. `authDigestScheme` (`"legacy-concat"` | `"preimage-v1"`)

Mutating any of these fields alters `signature_payload` or `authDigest` and invalidates all partial signatures. Soroban Quorum refuses mutation after creation and re-verifies `frozen_context_hash` on every signature submission, assembly, re-simulation, and broadcast.

---

## 3. State Machines (Exact Implemented Behavior)

### 3.1 `SigningRequestStatus`
Valid values (`SIGNING_REQUEST_STATUSES`): `OPEN | READY | SUBMITTED | EXECUTED | FAILED | EXPIRED | CANCELLED | INVALIDATED`

| From | To | Exact Trigger in Code (`CoSigningService` / `expiration-worker.ts`) | Notes / Discrepancies |
|---|---|---|---|
| *(new)* | `OPEN` | `POST /v1/signing-requests` | Initial status upon creation (`createSigningRequest`) |
| `OPEN` | `READY` | `POST /signatures` when every entry reaches `>= requiredThreshold` unique verified signers | Additional participants can still sign while in `READY` |
| `OPEN` / `READY` | `EXPIRED` | `runWorkerTick` (`SELECT ... FOR UPDATE SKIP LOCKED` where `minExpirationLedger <= latestLedger`) | **API Bug:** Lazy check inside `submitSignature` & `assembleAuthorization` writes `EXPIRED` then throws `ExpiredAuthorizationError` inside `db.transaction`, rolling back the DB write; API returns `410` while DB waits for worker |
| `OPEN` / `READY` | `INVALIDATED` | `runWorkerTick` when `live.wasmHashHex` changes AND `live.inferredScheme !== null && live.inferredScheme !== acc.authDigestScheme` | Ignores `scheme_override` and does NOT invalidate if upgraded to unknown WASM (`inferredScheme === null`; [OPD-07](./OPEN_PRODUCT_DECISIONS.md#opd-07--smartaccount-wasm-upgrade--schemeoverride-handling)) |
| `OPEN` / `READY` *(threshold met)* | `EXECUTED` | `POST /submit` (`channel: "RPC"`) when `getTransaction` returns `SUCCESS` | Updates passed `sessionId` (if any) to `COMPLETED` |
| `OPEN` / `READY` *(threshold met)* | `FAILED` | `POST /submit` (`channel: "RPC"`) when `sendTransaction` or `getTransaction` returns `FAILED` | Commits `FAILED` then throws `502`; no retry path currently exists ([OPD-03](./OPEN_PRODUCT_DECISIONS.md#opd-03--post-submission-submitted-reconciliation-and-failed-retry-policy)) |
| `OPEN` / `READY` *(threshold met)* | `SUBMITTED` | `POST /submit` (`channel: "RELAYER"`) OR `POST /submit` (`channel: "RPC"`) when polling reaches `TIMEOUT` (`45s`) | **Gap:** No worker poller reconciles `SUBMITTED -> EXECUTED/FAILED` ([OPD-03](./OPEN_PRODUCT_DECISIONS.md#opd-03--post-submission-submitted-reconciliation-and-failed-retry-policy)) |
| `OPEN` / `READY` | `CANCELLED` | **NOT IMPLEMENTED** | Enum & SQL `CHECK` exist, but no route/service transitions to `CANCELLED` ([OPD-02](./OPEN_PRODUCT_DECISIONS.md#opd-02--signing-request-cancellation-workflow)) |

### 3.2 `SigningSessionStatus`
Valid values (`SIGNING_SESSION_STATUSES`): `ACTIVE | COMPLETED | EXPIRED | CLOSED`

- Created as `ACTIVE` on `POST /v1/signing-requests` (`createdBy: "initiator"`) and on every `POST /v1/signing-requests/:id/sessions` (`createOrGetSigningSession` always inserts a new row).
- `ACTIVE -> COMPLETED`: Triggered **only** in `submitTransaction` (`channel: "RPC"`, `outcome.status === "SUCCESS"`, and `input.sessionId` provided) for that single `sessionId`. Other `ACTIVE` sessions on the same request stay `ACTIVE`; `RELAYER` never marks sessions `COMPLETED`.
- `ACTIVE -> EXPIRED`: Triggered by `runWorkerTick` expiration sweep on all `ACTIVE` sessions of expired requests.
- `ACTIVE -> CLOSED`: Triggered by `runWorkerTick` WASM scheme-drift invalidation on all `ACTIVE` sessions of invalidated requests. No manual close/revoke endpoint exists.

### 3.3 `TransactionAttemptStatus`
Valid values (`TRANSACTION_ATTEMPT_STATUSES`): `RESIMULATED | SUBMITTED | SUCCESS | FAILED | TIMEOUT`

- Each `/resimulate` inserts an immutable `RESIMULATED` row (`RPC`).
- Each `/submit` inserts a **new** row (`SUBMITTED` for `RELAYER`; `SUCCESS | FAILED | TIMEOUT` for `RPC`).

---

## 4. Persistent Entities (`8` Phase 1 Domain Tables)

| Table | Purpose | Key Integrity Guarantees |
|---|---|---|
| `smart_accounts` | Registered `C...` smart accounts | `UNIQUE (network_passphrase, contract_id)`; stores public `current_wasm_hash`, `auth_digest_scheme`, `scheme_override`; **zero private keys**. |
| `signing_requests` | Co-signing intent + frozen snapshot | `UNIQUE (smart_account_id, frozen_context_hash)`; tracks `required_threshold`, `status`, `min_expiration_ledger`, `host_function_xdr`, `is_wallet_mutation`. |
| `authorization_entries` | Per-entry frozen auth credentials | `UNIQUE (signing_request_id, entry_index)`; stores `entry_role` (`ROOT` vs `SUB_INVOCATION`), `nonce`, `signature_expiration_ledger`, `context_rule_ids`, `signature_payload_hex`, `auth_digest_hex`, `unsigned_entry_xdr`. |
| `signing_participants` | Snapshot of expected co-signers | `UNIQUE (signing_request_id, signer_fingerprint)`; `signer_type` (`ED25519_EXTERNAL`, `WEBAUTHN_EXTERNAL`, `DELEGATED_G`), `verifier_address`, public key / `G...` address ONLY. |
| `signing_sessions` | Multi-session coordination state | Links to `signing_request_id`; tracks `status`, `created_by`, `last_assembled_auth_xdrs`, timestamps across restarts/reloads. |
| `collected_signatures` | Verified cryptographic proofs | `UNIQUE (authorization_entry_id, signer_fingerprint)`; stores public `signature_hex` / `webauthn_*` / `delegated_entry_xdr`, `verified_at`, `session_id`. Re-verified before assembly. |
| `transaction_attempts` | Re-simulation & broadcast attempts | Stores `submission_channel` (`RPC` / `RELAYER`), `status`, `fee_payer_address`, `assembled_tx_xdr`, `tx_hash`, `ledger_number`, `error_message`. |
| `audit_events` | Tamper-evident hash-chained log | `seq BIGINT GENERATED ALWAYS AS IDENTITY`, `prev_event_hash`, `event_hash` over `{ prevEventHash, entityType, entityId, eventType, actor, canonicalPayload, createdAtIso }`, serialized via `pg_advisory_xact_lock(99887766)`. |

---

## 5. Phase 2 Timelock Architectural Boundary (Not Implemented in Phase 1)

Phase 2 will add `timelock_controllers`, `timelock_operations`, and `timelock_dependencies` alongside `soroban-quorum-server/src/workers/` event+storage hybrid pollers (`OperationScheduled`/`Executed`/`Cancelled` + `TimelockStorageKey`), linking `execute` / `__check_auth` self-admin calls directly to `signing_requests`. No timelock tables, columns, or routes exist in Phase 1.
