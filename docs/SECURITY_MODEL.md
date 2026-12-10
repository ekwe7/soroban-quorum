# Soroban Quorum — Security Model

**Last Updated:** 2026-11-30  
**Status:** Active Security Specification (Updated & Verified Against Source Code)  
**Scope:** Cryptographic & Trust Invariants, Audit Hash-Chain Specification, Implemented vs. Recommended Future Controls

---

## 1. Purpose

This document specifies Soroban Quorum's security invariants, cryptographic enforcement layers, audit hash-chain specification, and the explicit boundary between **controls implemented today** and **hardening recommended before untrusted multi-user production exposure**.

See also: [THREAT_MODEL.md](./THREAT_MODEL.md) for the structured threat matrix and [Backend Services & Audit Architecture](./diagrams/png/class-backend-architecture.png) / [Diagrams Index](./diagrams/README.md).

---

## 2. Core Implemented Security Invariants

1. **Zero Private-Key Custody (`src/database/schema/index.ts`, `src/shared/schemas.ts`):**
   - PostgreSQL has **zero columns** for `S...` secret seeds, BIP-39 mnemonics, encrypted keystores, or passkey private keys.
   - HTTP endpoints accept only public addresses (`C...`, `G...`), public keys, public XDRs, WebAuthn public assertion payloads, and cryptographic signatures.
   - Pino HTTP redaction strips `req.headers.authorization` and `res.headers.set-cookie` (`src/app.ts`), while `redactConfigForLogs` (`src/config/index.ts`) masks `DATABASE_URL` passwords (`***`) and omits `RELAYER_API_KEY` (logging only `relayerApiKeyConfigured: boolean`).

2. **Off-Chain Signature Verification vs. On-Chain Authorization (`src/integrations/stellar/`):**
   - **Off-chain verification (`signature-verifier.ts`, `delegated-auth.ts`):** Proves mathematically that public key `K` signed the frozen 32-byte `authDigest` (or nested `Delegated` `__check_auth` payload) under `STELLAR_NETWORK_PASSPHRASE`. It does **not** evaluate live smart-account policy quotas (`SimpleThreshold`, `WeightedThreshold`, `SpendingLimit`, or `ContextRule.valid_until`).
   - **On-chain evaluation (`rpc.simulateTransaction` / ledger execution):** Remains the authoritative source for smart-account policy rules at simulation and submission time.

3. **WebAuthn Origin & `rpIdHash` Enforcement (`src/integrations/stellar/signature-verifier.ts`):**
   - OpenZeppelin's on-chain `webauthn.rs` verifier deliberately omits `origin` and `rpIdHash` checks.
   - Soroban Quorum **strictly validates** off-chain before persistence:
     - Uncompressed P-256 key (`>= 65` bytes, prefix `0x04`, first 65 bytes used for SPKI).
     - `clientDataJSON` `<= 1024` bytes, `type === "webauthn.get"`, `challenge === base64url(authDigest)`, and `origin ∈ WEBAUTHN_ALLOWED_ORIGINS`.
     - `authenticatorData >= 37` bytes, `authenticatorData[0..32] === sha256(WEBAUTHN_RP_ID)`, `UP (0x01)` & `UV (0x04)` flags set, and `!(!BE && BS)`.
     - High-S rejection/normalization (`s <= P256_ORDER / 2`) over ASN.1 DER or IEEE P1363 signatures.

4. **Database Tampering Defense-in-Depth (`CoSigningService.assembleAuthorization`):**
   - Never trusts cached `collected_signatures.verified_offchain = true` alone.
   - Re-computes `frozenContextHash` from `frozenContextJson` (`422` on mismatch), re-checks `authDigestHex`, and mathematically re-verifies every stored signature (`Ed25519`, `WebAuthn`, `Delegated G...`) inside `SELECT ... FOR UPDATE` before assembling XDR.

5. **Protocol 27 `CAP-71` Address-Bound Preimages & Unsupported `ADDRESS_WITH_DELEGATES` Guard (`auth-digest.ts`):**
   - Uses `@stellar/stellar-sdk` `buildAuthorizationEntryPreimage` for `SOROBAN_CREDENTIALS_ADDRESS_V2` (`CAP-71`) and explicitly rejects `sorobanCredentialsAddressWithDelegates` (`CAP-71-01`).

6. **Wallet Mutation Guard (`auth-payload.ts:11-23, 216-242`):**
   - Recursively inspects `rootInvocation` and all `subInvocations` targeting `smartAccountContractId` for all **11 privileged functions**: `execute`, `upgrade`, `add_policy`, `remove_policy`, `add_signer`, `remove_signer`, `add_context_rule`, `remove_context_rule`, `batch_add_signer`, `update_context_rule_name`, `update_context_rule_valid_until`. Creation fails (`400`) unless `allowWalletMutation: true`.

7. **Byte-for-Byte Outer Submission Integrity (`CoSigningService.submitTransaction`):**
   - For `channel: "RPC"`, decodes caller-supplied `signedTransactionXdr` and verifies it contains **1 `invokeHostFunction`** operation whose `func` XDR and `auth[]` XDRs match server-assembled output identically (`422` on mismatch).

---

## 3. Tamper-Evident Audit Log Specification (`src/modules/audit/audit.ts`)

> [!NOTE]
> Corrected from an earlier draft that erroneously listed `seq` inside the hash input and omitted `actor`. The formula below matches `computeAuditEventHash` in `soroban-quorum-server/src/modules/audit/audit.ts:18-32` exactly.

- **Concurrency Serialization:** Every `appendAuditEvent` acquires PostgreSQL transactional advisory lock `pg_advisory_xact_lock(99887766)` before reading the latest `seq DESC` row and inserting the next link.
- **Genesis Seed:** `GENESIS_AUDIT_HASH = "0".repeat(64)`.
- **Exact Hash Preimage:**
  ```text
  event_hash = sha256(JSON.stringify({
    prevEventHash,          // 64-hex string (genesis for first row)
    entityType,             // SMART_ACCOUNT | SIGNING_REQUEST | SIGNING_SESSION | TRANSACTION_ATTEMPT
    entityId,               // UUID string
    eventType,              // e.g. SIGNING_REQUEST_CREATED, SIGNATURE_COLLECTED
    actor,                  // "operator" | "initiator" | signerFingerprint | feePayerAddress | "system" | "worker" | "relayer"
    payload: stableSortValue(payload), // recursively alphabetized JSON object keys
    createdAtIso            // UTC ISO-8601 timestamp recorded at insert
  }))
  ```
- **Note on `seq`:** `seq` (`BIGINT GENERATED ALWAYS AS IDENTITY`) orders events monotonically (`verifyAuditChain` sorts by `seq ASC`) and is validated for continuity in query order, while the hash binds the content fields above.
- **What it guarantees:** Editing `payload`, `actor`, `eventType`, timestamps, deleting rows, or reordering existing rows inside Postgres breaks `verifyAuditChain()` deterministically (verified by unit and Postgres integration tests).
- **Honest Limits:** With DB superuser write access **and** host control, an attacker could rewrite the entire table from `seq = 1`. Periodic external anchoring of head `event_hash` to WORM/object storage or chain memos is recommended for high-assurance deployments.

---

## 4. Implemented vs. Recommended Future Controls

| Control Area | Implemented Today | Recommended Hardening Before Public/Untrusted Exposure |
|---|---|---|
| **API Auth & RBAC** | Constant-time `OPERATOR_API_TOKEN` Bearer auth (`auth.ts`) on all operator mutations, `/v1/metrics`, and operator read routes (`/v1/smart-accounts*`, `/v1/signing-requests`, `/v1/signing-requests/:id/audit`, `/v1/audit`), with fail-closed `NODE_ENV=production` validation; `GET /v1/signing-requests/:id` & `POST .../signatures` open for co-signers | Multi-user RBAC / per-operator OIDC attribution ([OPD-01](./OPEN_PRODUCT_DECISIONS.md#opd-01--authentication-access-control-and-audit-attribution)) |
| **Submission Atomicity** | DB claim lock (`tx_attempts_one_active_per_request_idx`), `Idempotency-Key`, durable worker leases (`lease_token` fencing), and terminal-state guards | Live hosted Relayer & Testnet operator validation |
| **WebAuthn Origin & Replay** | `origin`, `rpIdHash`, `challenge` (`authDigest`), `UP`/`UV`, `!(!BE && BS)`, low-S enforced off-chain; Chromium CDP E2E verified | Optional WebAuthn `signCount` monotonic enforcement |
| **Worker Drift Guard** | Marks `INVALIDATED` on known digest-scheme changes, unknown WASM upgrades, or WASM upgrades under `schemeOverride` | Continue monitoring OpenZeppelin `stellar-accounts` releases |
| **Transport & CORS** | Multi-origin `CORS_ORIGIN` validation, `TRUST_PROXY` hop/IP validation, Caddy TLS reverse proxy (`docker-compose.prod.yml`) | Enforce HTTPS termination for WebAuthn `rpId` in deployment |
