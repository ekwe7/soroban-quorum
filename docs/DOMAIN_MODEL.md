# Soroban Quorum — Domain Model & Lifecycle

Before creating PostgreSQL tables, this document locks the Phase 1 co-signing domain entities and state transitions.

## 1. Core Invariant: The Frozen Authorization Context

Once a `SigningRequest` is created, these **7 fields** form an immutable cryptographic commitment (`frozen_context_hash = sha256(canonical_json)`):

1. `networkPassphrase`
2. `contractId` (`C...` smart account address)
3. `rootInvocationXdr` (canonical base64 `SorobanAuthorizedInvocation`)
4. `nonce` (signed 64-bit integer string per `AuthorizationEntry`)
5. `signatureExpirationLedger` (`u32`)
6. `contextRuleIds` (`u32[]` ordered array bound into `AuthPayload` & `AuthDigestPreimage`)
7. `authDigestScheme` (`"legacy-concat"` | `"preimage-v1"`)

Mutating any of these 7 fields changes `signature_payload` or `authDigest` and invalidates all partial signatures. Soroban Quorum **refuses** mutation after creation and re-verifies `frozen_context_hash` on every signature submission, assembly, and broadcast.

## 2. State Machines

### SigningRequest Status Lifecycle

```text
  OPEN ──(collected_verified >= threshold && latestLedger < minExpirationLedger)──▶ READY
   │                                                                                 │
   ├──(latestLedger >= minExpirationLedger)──────────────────────────────────────▶ EXPIRED
   ├──(admin/initiator cancel before broadcast)──────────────────────────────────▶ CANCELLED
   ├──(live smart account WASM scheme changed mid-flight)────────────────────────▶ INVALIDATED
   │                                                                                 │
   └─────────────────────────(READY)──(assemble & RPC/Relayer submit)──▶ SUBMITTED ──▶ EXECUTED
                                                                             │
                                                                    (on-chain revert)
                                                                             ▼
                                                                           FAILED
```

### SigningSession Status Lifecycle

- `ACTIVE`: Accepting partial signatures while parent `SigningRequest` is `OPEN` or `READY`.
- `COMPLETED`: Assembled and submitted (`EXECUTED`).
- `EXPIRED` / `CLOSED`: Superseded, expired, or cancelled.

### TransactionAttempt Status Lifecycle

- `RESIMULATED`: `rpc.resimulateAndAssemble` returned fresh `SorobanTransactionData` without altering `SorobanAuthorizationEntry` signatures.
- `SUBMITTED`: Submitted to Soroban RPC (`sendTransaction`) or OpenZeppelin Relayer.
- `SUCCESS` / `FAILED` / `TIMEOUT`: Observed network outcome.

## 3. Persistent Entities (8 Phase 1 Tables)

| Table | Purpose | Key Integrity Guarantees |
|---|---|---|
| `smart_accounts` | Registered `C...` smart accounts | `UNIQUE (network_passphrase, contract_id)`; stores public `current_wasm_hash`, `auth_digest_scheme`; **zero private keys**. |
| `signing_requests` | Co-signing intent + frozen snapshot | `UNIQUE (smart_account_id, frozen_context_hash)`; tracks `required_threshold`, `status`, `min_expiration_ledger`, `host_function_xdr`, `is_wallet_mutation`. |
| `authorization_entries` | Per-entry frozen auth credentials | `UNIQUE (signing_request_id, entry_index)`; stores `entry_role` (`ROOT` vs `SUB_INVOCATION`), `nonce`, `signature_expiration_ledger`, `context_rule_ids`, `signature_payload_hex`, `auth_digest_hex`, `unsigned_entry_xdr`. |
| `signing_participants` | Snapshot of expected co-signers | `UNIQUE (signing_request_id, signer_fingerprint)`; `signer_type` (`ED25519_EXTERNAL`, `WEBAUTHN_EXTERNAL`, `DELEGATED_G`), `verifier_address`, public key / `G...` address ONLY. |
| `signing_sessions` | Multi-session coordination state | Links to `signing_request_id`; tracks `status`, `last_assembled_auth_xdrs`, timestamps across restarts/reloads. |
| `collected_signatures` | Verified cryptographic proofs | `UNIQUE (authorization_entry_id, signer_fingerprint)`; stores public `signature_hex` / `WebAuthnSigData` / `delegated_entry_xdr`, `verified_at`, `session_id`. Re-verified before assembly. |
| `transaction_attempts` | Re-simulation & broadcast attempts | Stores fresh `assembled_tx_xdr` / `tx_hash`, `fee_payer_address`, `submission_channel` (`RPC` / `RELAYER`), `ledger_number`, error details. |
| `audit_events` | Tamper-evident hash-chained log | `seq BIGSERIAL`, `prev_event_hash`, `event_hash = sha256(prev || canonical_fields)`, immutable insert-only log. |

## 4. Phase 2 Timelock Architectural Boundary (Not Implemented in Phase 1)

Phase 2 will add `timelock_controllers`, `timelock_operations`, and `timelock_dependencies` alongside `apps/worker` event+storage hybrid pollers (`OperationScheduled`/`Executed`/`Cancelled` + `TimelockStorageKey::OperationLedger`), linking `execute` / `__check_auth` self-admin calls directly to `signing_requests`. No speculative timelock columns pollute Phase 1 tables.
