# Soroban Quorum — User Journeys

**Last Updated:** 2026-11-30  
**Status:** Active Specification  
**Scope:** End-to-end Phase 1 journeys, noting current implementation vs. planned Web Console parity

---

## 1. Purpose

This document traces the 11 core operational journeys across **Soroban Quorum**, showing pre-conditions, step-by-step system behavior, failure/recovery paths, and current support status across backend and frontend.

---

## 2. Journey Matrix

| # | Journey | Primary Actor | Backend Status | Current UI Status | Flow Diagram |
|---|---|---|---|---|---|
| **J-01** | Register or inspect a SmartAccount | Owner / Operator | Implemented | Partial (no scheme override field) | [account-management.md](./design/user-flows/account-management.md) |
| **J-02** | Create a signing request | Proposer | Implemented | Planned (missing in `App.tsx`) | [signing-request-creation.md](./design/user-flows/signing-request-creation.md) |
| **J-03** | Identify & invite required signers | Proposer | Partial (`signing_participants`; no invite delivery) | Partial (display only) | [asynchronous-cosigning.md](./design/user-flows/asynchronous-cosigning.md) |
| **J-04** | Sign via Ed25519 / Delegated `G...` / WebAuthn | Co-Signer | Implemented | Planned (missing in `App.tsx`) | [wallet-signing.md](./design/user-flows/wallet-signing.md), [webauthn-signing.md](./design/user-flows/webauthn-signing.md) |
| **J-05** | Resume a partially completed request | Co-Signer / Operator | Implemented | Partial (inspect only) | [asynchronous-cosigning.md](./design/user-flows/asynchronous-cosigning.md) |
| **J-06** | Handle an expired authorization | Co-Signer / Operator / Worker | Implemented (note lazy-expiry DB bug) | Planned error banner | [use-case-diagram.png](./diagrams/png/use-case-diagram.png) |
| **J-07** | Handle an invalid or mutated context | Co-Signer / Worker | Implemented (`422` / `INVALIDATED`) | Planned recovery banner | [class-backend-architecture.png](./diagrams/png/class-backend-architecture.png) |
| **J-08** | Re-simulate an assembled authorization | Operator | Implemented | Implemented | [transaction-submission.md](./design/user-flows/transaction-submission.md) |
| **J-09** | Submit a transaction (`RPC` / `RELAYER`) | Operator | Implemented (`RELAYER` live unverified) | Planned | [transaction-submission.md](./design/user-flows/transaction-submission.md) |
| **J-10** | Inspect transaction outcomes | Operator / Proposer | Partial (attempts stored; no `SUBMITTED` poller) | Planned | [sequence-assembly-resim-submit.png](./diagrams/png/sequence-assembly-resim-submit.png) |
| **J-11** | Review tamper-evident audit activity | Security Operator | Implemented | Planned | [class-backend-architecture.png](./diagrams/png/class-backend-architecture.png) |

---

## 3. Detailed Journeys

### J-01: Registering or Inspecting a SmartAccount
- **Pre-condition:** SmartAccount contract `C...` is deployed on the configured Stellar network (`STELLAR_NETWORK_PASSPHRASE`).
- **Steps:**
  1. Actor navigates to SmartAccounts and submits `{ contractId, label, networkPassphrase?, authDigestSchemeOverride? }`.
  2. Backend verifies `networkPassphrase === config.stellarNetworkPassphrase`, inspects RPC network passphrase, and queries `getContractData(LedgerKeyContractInstance)` (`rpc-client.ts`).
  3. Backend resolves WASM hash against `KNOWN_AUTH_DIGEST_SCHEMES` (`legacy-concat` vs `preimage-v1`) or requires `authDigestSchemeOverride` for unknown WASM hashes (`400` if missing).
  4. Account is persisted in `smart_accounts` (`201 Created`) and logged in `audit_events` (`SMART_ACCOUNT_REGISTERED`).
  5. Actor selects the account to inspect `contractId`, `currentWasmHash`, `authDigestScheme`, and `schemeOverride`.
- **Failure Paths:** Duplicate `(network_passphrase, contract_id)` returns `409 CONFLICT`; RPC mismatch returns `400 VALIDATION_ERROR`.

### J-02: Creating a Signing Request
- **Pre-condition:** SmartAccount is registered; proposer holds either `simulatedTransactionXdr` OR `hostFunctionXdr` + `authEntryXdrs`.
- **Steps:**
  1. Proposer specifies `smartAccountId`, `title`, `requiredThreshold` (`1..15`), `contextRuleIds` (`>= 1` rule ID), optional `signatureExpirationLedger`, XDR payload, and `participants`.
  2. Backend extracts smart-account auth entries (rejecting `ADDRESS_WITH_DELEGATES`), validates `signatureExpirationLedger >= latestLedger + AUTH_EXPIRATION_MIN_BUFFER_LEDGERS` (unless test flag), and compares live WASM hash against `smart_accounts.currentWasmHash` (`422` on mismatch).
  3. `inspectWalletMutations` scans invocations for any of the 11 `WALLET_MUTATION_FUNCTIONS` on `smartAccountContractId`. If present and `allowWalletMutation !== true`, backend rejects (`400`) prompting explicit confirmation.
  4. Backend computes `signaturePayloadHex`, `authDigestHex`, `frozenContextHash`, persists `signing_requests` (`OPEN`), `authorization_entries`, `signing_participants`, initial `ACTIVE` `signing_sessions` (`createdBy: "initiator"`), and `SIGNING_REQUEST_CREATED` audit event.
- **Gap Note:** If the transaction also contains auth entries for non-smart-account contracts, `createSigningRequest` currently ignores them ([OPD-05](./OPEN_PRODUCT_DECISIONS.md#opd-05--multi-entry-transactions-and-external-co-authorized-contracts)).

### J-03: Identifying or Inviting Required Signers
- **Steps:**
  1. During creation, proposer supplies exact participant descriptors (`ED25519_EXTERNAL`, `WEBAUTHN_EXTERNAL`, or `DELEGATED_G`). Backend derives deterministic `signer_fingerprint` values and blocks duplicate fingerprints (`400`).
  2. Proposer distributes the `signingRequestId` URL (or opens a session via `POST /v1/signing-requests/:id/sessions`) out-of-band to co-signers.
- **Unresolved Gap:** Soroban Quorum stores zero email/webhook targets and provides no capability-token invite system ([OPD-04](./OPEN_PRODUCT_DECISIONS.md#opd-04--participant-discovery-invite-links-and-session-lifecycle)).

### J-04: Signing Through Supported Signer Methods
- **Common Pre-Checks (`POST /signatures`):** Locks `signing_requests` (`FOR UPDATE`), checks status `OPEN`/`READY` (`409` otherwise), checks `latestLedger < targetEntry.signatureExpirationLedger` (`410` otherwise), checks `expectedFrozenContextHash` + recomputed frozen context (`422`), verifies participant is listed (`422`), prevents double-signing per entry (`409`).
- **Branch A — `ED25519_EXTERNAL`:** Co-signer signs `authDigestHex` (32 bytes) offline (CLI / hardware tool) and submits `{ verifierAddress, publicKeyHex, signatureHex }`. Backend verifies Ed25519 signature over `authDigestHex`.
- **Branch B — `DELEGATED_G`:** Co-signer signs a nested `SorobanAuthorizationEntry` calling `smartAccountContractId.__check_auth(delegatedAuthArgs)` via Stellar wallet (`Freighter` / `Varial` SEP-43 or CLI) and submits `{ accountAddress, signedAuthEntryXdr }`. Backend checks credential account address, `signatureExpirationLedger > latestLedger`, zero sub-invocations, `__check_auth` target & exact `delegatedAuthArgs`, and Ed25519 signature(s).
- **Branch C — `WEBAUTHN_EXTERNAL`:** Browser Web Console invokes `navigator.credentials.get({ challenge: authDigestBytes, rpId })` *(planned UI; tested via software P-256 fixture in `TC-02`)* and submits `{ authenticatorDataBase64Url, clientDataJsonBase64Url, signatureBase64Url }`. Backend verifies `type === "webauthn.get"`, `challenge`, `origin ∈ WEBAUTHN_ALLOWED_ORIGINS`, `rpIdHash === sha256(WEBAUTHN_RP_ID)`, `UP` & `UV` flags, backup flag consistency, and low-S ECDSA P-256 signature.
- **Outcome:** Persists `collected_signatures`, appends `SIGNATURE_COLLECTED`, and transitions `OPEN -> READY` (`SIGNING_REQUEST_READY`) once every entry satisfies `requiredThreshold`.

### J-05: Resuming a Partially Completed Request
- **Steps:**
  1. A second co-signer opens `/requests/:id` hours later.
  2. Client calls `GET /v1/signing-requests/:id`, optionally calls `POST /sessions` (`ACTIVE` session recorded with `SIGNING_SESSION_OPENED`), displays frozen context, warning banners, remaining ledger buffer, and verified vs. pending participants.
  3. Co-signer submits their signature; backend persists alongside Session 1 signatures.
  4. **Session Gap:** `sessionId` ownership/status isn't validated on `/signatures`, and prior unused `ACTIVE` sessions remain open after execution ([OPD-04](./OPEN_PRODUCT_DECISIONS.md#opd-04--participant-discovery-invite-links-and-session-lifecycle)).

### J-06: Handling an Expired Authorization
- **Path A (Worker Sweep):** `expiration-worker.ts` runs every `WORKER_POLL_INTERVAL_MS` (`5000ms`), locks `OPEN`/`READY` requests with `minExpirationLedger <= latestLedger`, transitions request and `ACTIVE` sessions to `EXPIRED`, logs `SIGNING_REQUEST_EXPIRED`.
- **Path B (API Attempt Before Worker):** Calling `POST /signatures` or `/assemble` when `latestLedger >= expirationLedger` returns HTTP `410 EXPIRED_AUTHORIZATION`.
  - **Code Defect:** `co-signing-service.ts` writes `EXPIRED` inside the same transaction that throws `ExpiredAuthorizationError`, rolling back the status update in Postgres until the worker runs.
- **Recovery:** No extensions are possible on frozen entries; proposer must build a new request with a fresh `signatureExpirationLedger`.

### J-07: Handling an Invalid or Mutated Signing Context
- **Sub-case A — Frozen Context Tampering / Mismatch:** Co-signer submits stale/wrong `expectedFrozenContextHash`, or stored DB JSON was altered -> API returns `422 AUTHORIZATION_INTEGRITY_ERROR` and refuses signature/assembly.
- **Sub-case B — Stored Signature Tampering:** Direct DB modification of `collected_signatures.signature_hex` -> `POST /assemble` re-verifies every signature from raw bytes and returns `422 AUTHORIZATION_INTEGRITY_ERROR`.
- **Sub-case C — Mid-Flight WASM Upgrade Scheme Drift:** Worker detects `live.wasmHashHex !== acc.currentWasmHash` with `live.inferredScheme !== acc.authDigestScheme`, updates `smart_accounts`, sets open requests `INVALIDATED`, closes `ACTIVE` sessions (`CLOSED`), and records `SIGNING_REQUEST_INVALIDATED_SCHEME_DRIFT` (`TC-04`).
- **Recovery:** Proposer recreates the signing request under the updated account digest scheme.

### J-08: Re-Simulating an Assembled Authorization
- **Pre-condition:** Request is `OPEN` or `READY` and all entries meet `requiredThreshold`.
- **Steps:**
  1. Operator enters any funded `feePayerAddress` (`G...`) and optional `feeStroops` (`100000` default) and invokes `POST /v1/signing-requests/:id/resimulate`.
  2. Server runs `assembleAuthorization` (zero-trust re-verification + host-order `compareScVal` `ScMap` assembly + nested delegated entries), fetches fresh `feePayerAddress` sequence via RPC, runs `simulateTransaction` + `rpc.assembleTransaction`, and records a `RESIMULATED` `transaction_attempts` row + `TRANSACTION_RESIMULATED` audit event.
  3. UI receives `assembledTransactionXdr` + `minResourceFee` + `latestLedger`. Inner signatures remain completely valid even if fee-payer sequence changed (`TC-01`).

### J-09: Submitting a Transaction (`RPC` or `RELAYER`)
- **Branch A (`channel: "RPC"`):** Operator signs `assembledTransactionXdr` with the fee-payer wallet/CLI and sends `{ channel: "RPC", signedTransactionXdr }` to `POST /submit`. Server re-assembles expected XDR, verifies the submitted tx has 1 `invokeHostFunction` op with byte-for-byte identical `func` and `auth[]` (`422` otherwise), submits to RPC, and polls `getTransaction` up to `45s`.
- **Branch B (`channel: "RELAYER"`):** Operator invokes `{ channel: "RELAYER" }` (requires `RELAYER_URL`). Server POSTs `{ func, auth }` to OpenZeppelin Relayer Channels API, records `SUBMITTED` attempt, sets request `SUBMITTED`. *(Live endpoint unverified.)*

### J-10: Inspecting Transaction Outcomes
- **Steps:**
  - On `RPC` `SUCCESS`: `transaction_attempts` row is `SUCCESS` with `txHash` and `ledgerNumber`; `signing_requests.status = EXECUTED`; passed `sessionId` marked `COMPLETED`.
  - On `RPC` `FAILED`: attempt row + `FAILED` request status committed before returning `502 BLOCKCHAIN_SUBMISSION_ERROR`. *(Note: no retry endpoint/transition exists yet; see [OPD-03](./OPEN_PRODUCT_DECISIONS.md#opd-03--post-submission-submitted-reconciliation-and-failed-retry-policy)).*
  - On `RPC` `TIMEOUT` or `RELAYER`: status stays `SUBMITTED`; operator inspects `txHash` on a Stellar block explorer manually because no background submission poller exists yet.

### J-11: Reviewing Audit Activity
- **Steps:** Security operator opens Audit Activity view (`GET /v1/signing-requests/:id/audit`). Server verifies the entire SHA-256 `audit_events` hash chain (`verifyAuditChain`) from `GENESIS_AUDIT_HASH` (`64` zeros), returns `chainIntegrity: { valid, brokenAtSeq?, reason? }` plus chronological events for that `signingRequestId`.
