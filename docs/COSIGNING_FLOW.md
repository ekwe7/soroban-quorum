# Soroban Quorum — Asynchronous Co-Signing Flow

**Last Updated:** 2026-11-30  
**Status:** Active Engineering Walkthrough (Verified Against `CoSigningService`)  
**Scope:** End-to-end Phase 1 co-signing lifecycle, session resumption, assembly, re-simulation, and submission

---

## 1. Purpose

This document traces the concrete lifecycle executed by `CoSigningService` (`soroban-quorum-server/src/services/co-signing-service.ts`), `soroban-quorum-server/src/integrations/stellar/`, and `expiration-worker.ts` (`soroban-quorum-server/src/workers/expiration-worker.ts`).

Visual references: [Async Co-Signing Sequence](./diagrams/png/sequence-async-cosigning.png), [Creation Sequence](./diagrams/png/sequence-signing-request-creation.png), [Signer Verification Sequence](./diagrams/png/sequence-signing-methods.png), [Assembly, Re-Simulation & Submission](./diagrams/png/sequence-assembly-resim-submit.png).

---

## 2. End-to-End Lifecycle Steps

1. **Register Smart Account (`POST /v1/smart-accounts`):**
   - Operator supplies `{ contractId, label, networkPassphrase?, authDigestSchemeOverride? }`.
   - Server validates `contractId` (`/^C[A-Z2-7]{55}$/`) and ensures `networkPassphrase === config.stellarNetworkPassphrase`.
   - `StellarRpcClient` checks `getNetwork()` passphrase and calls `getContractData(LedgerKeyContractInstance)` (`src/integrations/stellar/rpc-client.ts`) to read live WASM hash.
   - Maps known hashes via `KNOWN_AUTH_DIGEST_SCHEMES` (`legacy-concat` for `1b5f...` / `203e...`; `preimage-v1` for `c514...`), or requires `authDigestSchemeOverride` for unknown WASMs.
   - Persists `smart_accounts` and appends `SMART_ACCOUNT_REGISTERED` audit event.

2. **Simulate Invocation Client/Initiator-Side:**
   - Proposer builds a Soroban invocation externally (Stellar CLI, SDK script, or wallet) and simulates it with Soroban RPC to obtain `simulatedTransactionXdr` OR `(hostFunctionXdr, authEntryXdrs)`.

3. **Create & Freeze Signing Request (`POST /v1/signing-requests`):**
   - Extracts `hostFunctionXdr` and `SorobanAuthorizationEntry[]` filtered to `account.contractId` (note: non-smart-account entries are currently dropped; see [OPD-05](./OPEN_PRODUCT_DECISIONS.md#opd-05--multi-entry-transactions-and-external-co-authorized-contracts)).
   - Rejects `sorobanCredentialsAddressWithDelegates` (`CAP-71-01`).
   - Checks live SmartAccount WASM hash matches `smart_accounts.currentWasmHash` (`422 AUTHORIZATION_INTEGRITY_ERROR` if drifted).
   - Runs `inspectWalletMutations` recursively over invocations against the 11 `WALLET_MUTATION_FUNCTIONS`; rejects (`400`) unless `allowWalletMutation: true`.
   - Validates `signatureExpirationLedger >= latestLedger + AUTH_EXPIRATION_MIN_BUFFER_LEDGERS` (`120` default), or `> latestLedger` if `allowShortExpirationForTest: true`.
   - Validates `requiredThreshold <= participants.length` and unique `signer_fingerprint` per participant.
   - Computes `signaturePayload` (`buildAuthorizationEntryPreimage`), `authDigest` (`legacy-concat` or `preimage-v1`), and SHA-256 `frozenContextHash`.
   - Inserts `signing_requests` (`OPEN`), `authorization_entries`, `signing_participants`, initial `ACTIVE` `signing_sessions` (`createdBy: "initiator"`), and `SIGNING_REQUEST_CREATED` audit event.

4. **Open Additional Signing Sessions (`POST /v1/signing-requests/:id/sessions`):**
   - Verifies request exists and `status IN ('OPEN', 'READY')` (`409` otherwise).
   - Inserts a new `ACTIVE` `signing_sessions` row (`SIGNING_SESSION_OPENED`) so distributed co-signers can resume and act independently hours or days later.

5. **Submit Heterogeneous Partial Signatures (`POST /v1/signing-requests/:id/signatures`):**
   - Inside `db.transaction` with `SELECT ... FOR UPDATE` on `signing_requests`:
     - Verifies `status IN ('OPEN', 'READY')` (`409`), `latestLedger < targetEntry.signatureExpirationLedger` (`410`), and frozen context + `expectedFrozenContextHash` equality (`422`).
     - Verifies signer fingerprint exists in `signing_participants` (`422`) and has not already signed this `authorizationEntryId` (`409`).
     - Verifies `targetEntry.authDigestHex` matches stored digest (`422`).
     - Runs type-specific off-chain verifier (`Ed25519` / `WebAuthn P-256` / `Delegated G... __check_auth`).
     - Persists `collected_signatures`, appends `SIGNATURE_COLLECTED`, and if every entry now has `>= requiredThreshold` unique verified signers, updates `signing_requests.status = 'READY'` (`SIGNING_REQUEST_READY`).
   - **Known Expiry Defect:** If `latestLedger >= expirationLedger`, throwing `ExpiredAuthorizationError` inside the DB transaction rolls back the `EXPIRED` update; background worker persists `EXPIRED` on its next sweep.

6. **Zero-Trust Reload & Canonical Assembly (`POST /v1/signing-requests/:id/assemble`):**
   - Locks `signing_requests` (`FOR UPDATE`), verifies `status IN ('OPEN', 'READY')` and expiry (`410`), re-computes `frozenContextHash` (`422`).
   - Ensures every `authorization_entries` row has `>= requiredThreshold` signatures (`409`).
   - **Mathematically re-verifies every persisted signature** (`verifyEd25519ExternalSignature`, `verifyWebAuthnSignature`, or `verifyDelegatedAuthEntry` against `latestLedger`).
   - Builds `AuthPayload { context_rule_ids, signers }` sorted strictly by Soroban host-order `compareScVal` (`content before length` for `ScBytes`), inserts `Buffer.alloc(0)` for each `Delegated G...` signer, writes credentials onto the smart-account entry, and appends signed nested `DELEGATED_G` `SorobanAuthorizationEntry` items.
   - Stores `lastAssembledAuthXdrs` on `sessionId` (if provided) and appends `AUTHORIZATION_ASSEMBLED`.

7. **Outer Fee-Payer Re-Simulation (`POST /v1/signing-requests/:id/resimulate`):**
   - Invokes `assembleAuthorization`, then queries RPC `getAccount(feePayerAddress)` (fresh sequence number) and executes `simulateTransaction` + `rpc.assembleTransaction`.
   - Refreshing `SorobanTransactionData` (footprint, instructions, resource fee) preserves inner co-signer `auth[]` untouched.
   - Persists `transaction_attempts` (`RESIMULATED`) and `TRANSACTION_RESIMULATED`.

8. **Submit & Confirm (`POST /v1/signing-requests/:id/submit`):**
   - Invokes `assembleAuthorization` cleanly.
   - **Channel `RPC`:** Requires `signedTransactionXdr`; decodes envelope and enforces **exact** 1 `invokeHostFunction` op with byte-for-byte identical `func` XDR and `auth[]` XDRs (`422` otherwise). Sends tx via `sendTransaction` and polls `getTransaction` every `1500ms` up to `45_000ms`. Persists `transaction_attempts` (`SUCCESS` | `FAILED` | `TIMEOUT`), sets `signing_requests.status` (`EXECUTED` | `FAILED` | `SUBMITTED`), marks passed `sessionId` `COMPLETED` only on `SUCCESS`, and appends audit event. Throws `502` *after* commit if `FAILED`.
   - **Channel `RELAYER`:** Requires `RELAYER_URL`; posts `{ func, auth }` to `OpenZeppelinRelayerClient`, persists `transaction_attempts` (`SUBMITTED`), sets `signing_requests.status = 'SUBMITTED'`, logs `TRANSACTION_SUBMITTED_RELAYER`.
   - **Known Gaps:** No background poller transitions `SUBMITTED` -> `EXECUTED`/`FAILED`, and concurrent `/submit` calls are not locked across network submission ([OPD-03](./OPEN_PRODUCT_DECISIONS.md#opd-03--post-submission-submitted-reconciliation-and-failed-retry-policy)).
