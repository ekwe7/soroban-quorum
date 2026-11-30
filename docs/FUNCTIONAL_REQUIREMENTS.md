# Soroban Quorum — Functional Requirements

**Last Updated:** 2026-11-30  
**Status:** Active Specification  
**Scope:** Backend & Frontend Functional Requirements for Phase 1 (`Implemented` vs. `Partially Implemented` vs. `Planned`)

---

## 1. Purpose

This specification enumerates concrete, testable functional requirements (`FR-*`) mapped directly to verified backend modules (`soroban-quorum-server/src/`) and Phase 1 frontend specifications (`soroban-quorum-client/`).

---

## 2. Functional Requirements Inventory

### 2.1 SmartAccount Registry (`FR-01`–`FR-03`)
| ID | Requirement | Status | Primary Source Reference |
|---|---|---|---|
| **FR-01** | Register a deployed Soroban SmartAccount (`C[A-Z2-7]{55}`) with a human label and optional `networkPassphrase` matching server config; inspect live WASM hash via RPC and map against `KNOWN_AUTH_DIGEST_SCHEMES` (`legacy-concat` vs `preimage-v1`). | **Implemented** | `co-signing-service.ts`, `auth-digest.ts`, `rpc-client.ts` |
| **FR-02** | Require explicit `authDigestSchemeOverride` when live WASM hash is absent from `KNOWN_AUTH_DIGEST_SCHEMES`; reject passphrase mismatches (`400`) and duplicate `(networkPassphrase, contractId)` registrations (`409`). | **Implemented** | `co-signing-service.ts`, `schemas.ts` |
| **FR-03** | List registered SmartAccounts ordered newest-first (`GET /v1/smart-accounts`) and retrieve details by ID (`GET /v1/smart-accounts/:id`). | **Implemented** *(missing `:id` UUID pre-check & pagination)* | `routes/smart-accounts.ts` |

### 2.2 Signing Request & Context Freezing (`FR-04`–`FR-09`)
| ID | Requirement | Status | Primary Source Reference |
|---|---|---|---|
| **FR-04** | Accept either `simulatedTransactionXdr` OR `hostFunctionXdr` + non-empty `authEntryXdrs`; extract `SorobanAuthorizationEntry` items targeting `smartAccount.contractId`. | **Implemented** *(non-smart-account entries ignored; [OPD-05](./OPEN_PRODUCT_DECISIONS.md#opd-05--multi-entry-transactions-and-external-co-authorized-contracts))* | `auth-payload.ts`, `co-signing-service.ts` |
| **FR-05** | Support `sorobanCredentialsAddress` and `CAP-71` `sorobanCredentialsAddressV2`; explicitly reject `sorobanCredentialsAddressWithDelegates` (`CAP-71-01`). | **Implemented** | `auth-digest.ts` |
| **FR-06** | Compute canonical `signaturePayloadHex` (`buildAuthorizationEntryPreimage`), `authDigestHex` (`legacy-concat` vs `preimage-v1`), and SHA-256 `frozenContextHash`; refuse live WASM hash drift vs `smart_accounts.currentWasmHash` (`422`). | **Implemented** | `auth-digest.ts`, `auth-payload.ts` |
| **FR-07** | Inspect `rootInvocation` and recursive `subInvocations` for the 11 `WALLET_MUTATION_FUNCTIONS` on `smartAccountContractId`; block creation (`400`) unless `allowWalletMutation: true`. | **Implemented** | `auth-payload.ts:11-23,216-242` |
| **FR-08** | Enforce `signatureExpirationLedger >= latestLedger + AUTH_EXPIRATION_MIN_BUFFER_LEDGERS` (`120` default) unless `allowShortExpirationForTest: true` (still requiring `> latestLedger`). | **Implemented** | `co-signing-service.ts` |
| **FR-09** | Validate `1 <= requiredThreshold <= participants.length <= 15`, deduplicate participants by `signer_fingerprint`, persist request + entries + participants + initial `ACTIVE` session atomically. | **Implemented** | `co-signing-service.ts`, `0000_initial.sql` |

### 2.3 Sessions & Asynchronous Co-Signing (`FR-10`–`FR-15`)
| ID | Requirement | Status | Primary Source Reference |
|---|---|---|---|
| **FR-10** | Retrieve request summaries (`GET /v1/signing-requests`) and full details (`GET /v1/signing-requests/:id`) including entries, participants, signatures, sessions, and attempts. | **Implemented** *(summary count accurate; list lacks pagination; UI detail count bug on `App.tsx:175`)* | `routes/signing-requests.ts`, `co-signing-service.ts` |
| **FR-11** | Open signing sessions (`POST /v1/signing-requests/:id/sessions`) while request status is `OPEN` or `READY`. | **Implemented** *(`createOrGetSigningSession` always inserts new session; [OPD-04](./OPEN_PRODUCT_DECISIONS.md#opd-04--participant-discovery-invite-links-and-session-lifecycle))* | `co-signing-service.ts` |
| **FR-12** | Reject partial signatures when request status is not `OPEN`/`READY` (`409`), `latestLedger >= expirationLedger` (`410`), `expectedFrozenContextHash` disagrees or stored context was tampered (`422`), signer is not in `signing_participants` (`422`), or signer already signed that entry (`409`). | **Implemented** *(note lazy-expiry DB rollback bug in tx)* | `co-signing-service.ts` |
| **FR-13** | Verify `ED25519_EXTERNAL` signatures (32-byte key, 64-byte sig, 32-byte `authDigest`). | **Implemented** | `signature-verifier.ts` |
| **FR-14** | Verify `WEBAUTHN_EXTERNAL` assertions off-chain: P-256 uncompressed key, `type === "webauthn.get"`, `challenge === base64url(authDigest)`, `origin ∈ WEBAUTHN_ALLOWED_ORIGINS`, `rpIdHash === sha256(WEBAUTHN_RP_ID)`, flags `UP` & `UV` & backup consistency, ASN.1 DER or IEEE P1363 low-S normalization & ECDSA verification. | **Implemented** *(browser DOM ceremony unverified)* | `signature-verifier.ts` |
| **FR-15** | Verify `DELEGATED_G` nested `__check_auth` `SorobanAuthorizationEntry` (`scAddressTypeAccount`, live ledger expiry, 0 sub-invocations, exact `delegatedAuthArgs`, valid Ed25519 signature over nested entry preimage) and automatically transition request `OPEN -> READY` when all entries meet `requiredThreshold`. | **Implemented** | `delegated-auth.ts`, `co-signing-service.ts` |

### 2.4 Assembly, Re-Simulation & Submission (`FR-16`–`FR-18`)
| ID | Requirement | Status | Primary Source Reference |
|---|---|---|---|
| **FR-16** | Zero-trust assembly (`POST /assemble`): lock request `FOR UPDATE`, verify threshold met, re-verify every persisted signature mathematically, sort `AuthPayload.signers` `ScMap` via host-order `compareScVal`, and append signed nested `DELEGATED_G` auth entries. | **Implemented** | `co-signing-service.ts`, `auth-payload.ts` |
| **FR-17** | Re-simulate outer transaction (`POST /resimulate`) with fresh `feePayerAddress` sequence via RPC `simulateTransaction` + `assembleTransaction`, persisting a `RESIMULATED` `transaction_attempts` row. | **Implemented** | `co-signing-service.ts`, `rpc-client.ts` |
| **FR-18** | Submit via `RPC` (verifying submitted tx has 1 `invokeHostFunction` op with byte-for-byte matching `func` and `auth[]`, then polling `getTransaction` up to `45s`) OR via optional `RELAYER` (`OpenZeppelinRelayerClient` `POST { func, auth }`). | **Implemented** *(Relayer live endpoint unverified; concurrent `/submit` race & missing `SUBMITTED` poller noted in [OPD-03](./OPEN_PRODUCT_DECISIONS.md#opd-03--post-submission-submitted-reconciliation-and-failed-retry-policy))* | `co-signing-service.ts`, `relayer-client.ts` |

### 2.5 Background Worker & Audit (`FR-19`–`FR-21`)
| ID | Requirement | Status | Primary Source Reference |
|---|---|---|---|
| **FR-19** | Worker periodically sweeps `OPEN`/`READY` requests with `minExpirationLedger <= latestLedger` (`FOR UPDATE SKIP LOCKED`), marking requests and `ACTIVE` sessions `EXPIRED`. | **Implemented** | `workers/expiration-worker.ts` |
| **FR-20** | Worker checks registered `SmartAccount` live WASM hashes; if hash changes across known `authDigestScheme` values, updates `smart_accounts`, sets open requests `INVALIDATED`, and closes `ACTIVE` sessions (`CLOSED`). | **Implemented** *(`schemeOverride` & unknown-WASM gaps tracked in [OPD-07](./OPEN_PRODUCT_DECISIONS.md#opd-07--smartaccount-wasm-upgrade--schemeoverride-handling))* | `workers/expiration-worker.ts` |
| **FR-21** | Append every state mutation to hash-chained `audit_events` under `pg_advisory_xact_lock(99887766)` and expose `GET /v1/signing-requests/:id/audit` with full `verifyAuditChain` result. | **Implemented** *(O(N) audit scan; [OPD-09](./OPEN_PRODUCT_DECISIONS.md#opd-09--audit-trail-verification-scaling-and-list-pagination))* | `modules/audit/audit.ts`, `routes/signing-requests.ts` |

### 2.6 Frontend Web Console (`FR-22`–`FR-25`)
| ID | Requirement | Status | Target Spec |
|---|---|---|---|
| **FR-22** | Inspect SmartAccounts, register new SmartAccounts (including `authDigestSchemeOverride`), and view live ledger readiness status. | **Partially Implemented** (missing override & dedicated account view) | [PAGE_INVENTORY.md](./design/PAGE_INVENTORY.md) |
| **FR-23** | Create Signing Requests from simulated tx or manual host function/auth XDR with wallet-mutation confirmation, threshold/rule inputs, and participant builder. | **Planned (Phase 1.5)** | [signing-request-creation.md](./design/user-flows/signing-request-creation.md) |
| **FR-24** | Submit signatures interactively via browser WebAuthn passkey ceremony (`navigator.credentials.get`), Freighter/Varial SEP-43 Delegated `G...` wallet signing, and Ed25519 signature paste across resumed sessions. | **Planned (Phase 1.5)** | [wallet-signing.md](./design/user-flows/wallet-signing.md), [webauthn-signing.md](./design/user-flows/webauthn-signing.md) |
| **FR-25** | Assemble, re-simulate, submit (`RPC` / `RELAYER`), view `transaction_attempts` outcomes, verify `audit_events` chain integrity, and render explicit recovery banners (`EXPIRED`, `INVALIDATED`, `422`). | **Partially Implemented** (`resimulate` only; submit, attempts & audit UI planned) | [PAGE_INVENTORY.md](./design/PAGE_INVENTORY.md) |
