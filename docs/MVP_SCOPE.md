# Soroban Quorum — MVP Scope (Phase 1)

**Last Updated:** 2026-11-30  
**Status:** Active Scope Contract  
**Scope:** Exact boundary of Phase 1 (Asynchronous Soroban Co-Signing) prior to Phase 2 (Timelock Operations)

---

## 1. Purpose

This document defines the exact boundary of **Phase 1: Asynchronous Soroban Co-Signing**—separating what is **already implemented and verified** in the codebase, what **remains to finish Phase 1 (`v0.1.0` readiness)**, what is **deferred to Phase 2**, and what is **explicitly excluded**.

---

## 2. Features Included in Phase 1

### 2.1 Backend & Protocol Core — **Implemented & Verified**
- SmartAccount registration (`POST /v1/smart-accounts`, `GET /v1/smart-accounts`, `GET /v1/smart-accounts/:id`) with live RPC WASM inspection and `KNOWN_AUTH_DIGEST_SCHEMES` mapping (`legacy-concat` for `v0.7.3`/early Protocol 27; `preimage-v1` for `v0.8.0+`, plus manual override for unknown hashes).
- Signing request creation & context freezing (`POST /v1/signing-requests`) from `simulatedTransactionXdr` or `hostFunctionXdr` + `authEntryXdrs`.
- Wallet-mutation guard inspecting invocations for all 11 `WALLET_MUTATION_FUNCTIONS` on the smart account (`allowWalletMutation` gate).
- Explicit rejection of `CAP-71-01` `sorobanCredentialsAddressWithDelegates`.
- Persistent signing sessions (`POST /v1/signing-requests/:id/sessions`) and detail/list reads (`GET /v1/signing-requests`, `GET /v1/signing-requests/:id`).
- Asynchronous partial signature collection & off-chain verification (`POST /v1/signing-requests/:id/signatures`) for:
  - `ED25519_EXTERNAL`
  - `WEBAUTHN_EXTERNAL` (P-256 low-S + `origin` + `rpIdHash` + `UP`/`UV`/backup flags)
  - `DELEGATED_G` (nested `__check_auth` `SorobanAuthorizationEntry` verification + expiration check)
- Canonical `AuthPayload` assembly (`POST /assemble`) with Soroban host-order `compareScVal` sorting and zero-trust mathematical re-verification of all stored signatures.
- Outer fee-payer transaction re-simulation (`POST /resimulate`) using fresh `getAccount` sequence numbers.
- Transaction submission (`POST /submit`) via user-signed `RPC` XDR (byte-for-byte verified) or external `RELAYER` adapter (code-complete; live Relayer HTTP endpoint `UNVERIFIED`).
- Background worker (`src/worker.ts`) for periodic expiration sweeps (`EXPIRED`) and WASM scheme-drift invalidation (`INVALIDATED`).
- Transactional SHA-256 hash-chained audit logging (`audit_events` + `GET /v1/signing-requests/:id/audit`).

### 2.2 Frontend Console (`soroban-quorum-client/`) — **Partial Prototype vs. Phase 1 Completion Target**
- **Currently Implemented in `src/App.tsx`:** Top ledger/ready health bar, SmartAccount list + basic registration form, SigningRequest summary list, single-request inspection (mutation warning, `entries[0].authDigestHex`, `invocationSummary`, participants list), and outer fee-payer `Re-simulate` button.
- **Required to Complete Phase 1 UI (Specified in [docs/design/](./design/PAGE_INVENTORY.md)):**
  - Multi-page navigation shell with deep-linked request & session views.
  - Signing Request Creation UI (XDR extraction, threshold, context rules, expiration, participants, mutation ack).
  - In-browser signing flows: Ed25519 manual/external helper, Freighter/Varial SEP-43 Delegated `G...` signing, and browser DOM `navigator.credentials.get` WebAuthn signing.
  - Assembly, RPC Fee-Payer signing / submission, TransactionAttempt history display, and Audit Chain verification viewer.
  - Responsive mobile co-signer view + error/recovery screens (`EXPIRED`, `INVALIDATED`, tampered context).

### 2.3 Remaining Phase 1 Stability Fixes Identified During Audit
Before declaring Phase 1 production-ready, resolve/decide items documented in [OPEN_PRODUCT_DECISIONS.md](./OPEN_PRODUCT_DECISIONS.md):
- Lazy-expiration DB rollback inside `submitSignature` / `assembleAuthorization` transactions.
- Worker reconciliation for `SUBMITTED` (Relayer/RPC timeout) attempts & `FAILED` retry decision ([OPD-03](./OPEN_PRODUCT_DECISIONS.md#opd-03--post-submission-submitted-reconciliation-and-failed-retry-policy)).
- Concurrent `POST /submit` locking guard.
- Path `:id` UUID validation and `23505` duplicate conflict mapping (`409`).
- Decision on auth/RBAC ([OPD-01](./OPEN_PRODUCT_DECISIONS.md#opd-01--authentication-access-control-and-audit-attribution)) and request cancellation ([OPD-02](./OPEN_PRODUCT_DECISIONS.md#opd-02--signing-request-cancellation-workflow)).

---

## 3. Features Explicitly Excluded from Phase 1

- **Private-key or seed custody** (`S...` keys, mnemonics, or WebAuthn private keys in DB or backend).
- **Network-wide Schema-2 account discovery / Mercury-style global indexing.**
- **Cross-origin passkey federation** outside the deployment's `WEBAUTHN_RP_ID`.
- **Full `CAP-71-01` `ADDRESS_WITH_DELEGATES` auth entries** (rejected in `auth-digest.ts`).
- **Automated policy inference from arbitrary custom smart-account WASMs** without known hash mapping or manual override.

---

## 4. Features Deferred to Phase 2 & Beyond

- **Phase 2 — Timelock Operations:** `TimelockController` registration, event+storage hybrid indexing (`OperationScheduled`/`Executed`/`Cancelled` + `TimelockStorageKey`), predecessor dependency DAGs, `keccak256` calldata import/verification, and `__check_auth` timelock self-administration.
- **Future Post-Phase 2:** `SocialRecovery` security watchdog (waiting on `stellar-accounts 0.9.0` publication on `crates.io`), multi-tenant organization workspaces, webhook/email notifications.

---

## 5. Phase 1 Definition of Done & Release Criteria

1. **Protocol & Backend Verification:** Unit tests, Postgres integration tests, and live Stellar Testnet tests (`TC-01`–`TC-07`) pass with zero failures on release candidate commit.
2. **Lifecycle Defect Resolution:** Lazy-expiration rollback, `SUBMITTED` reconciliation (`OPD-03`), concurrent `POST /submit` guard, and `:id` validation gaps are resolved or explicitly gated per approved `OPD-*` decisions.
3. **Browser & Wallet E2E Verification:** Web Console implements all 17 core/sub-views in [PAGE_INVENTORY.md](./design/PAGE_INVENTORY.md), and Playwright tests pass for Chromium virtual WebAuthn passkeys and wallet signing flows.
4. **Security & Audit Readiness:** No secrets in git history or logs, zero unacknowledged `High`/`Critical` findings in `THREAT_MODEL.md`, and complete `RELEASE_NOTES`.
5. **Documentation Completeness:** API, DB, security, deployment, UI/UX, and traceability docs match implemented code 1:1.
