# Soroban Quorum — Product Requirements Document (PRD)

**Last Updated:** 2026-11-30  
**Status:** Active Specification (Aligned with Phase 1 Backend Implementation + Phase 1.5 UI Plan)  
**Scope:** Full Product Requirements for Phase 1 Asynchronous Co-Signing; Phase 2 noted strictly as future direction

---

## 1. Purpose & Product Overview

**Soroban Quorum** provides persistent, verifiable, zero-custody multi-party authorization coordination for OpenZeppelin Soroban `SmartAccount` contracts on Stellar.

The repository currently delivers:
- **Implemented & Verified:** Backend coordination runtime (`soroban-quorum-server/` — 14 Fastify endpoints, PostgreSQL/Drizzle persistence, Ed25519 / Delegated `G...` / WebAuthn P-256 verification, assembly, RPC re-simulation, RPC/Relayer submission, expiration & WASM scheme-drift worker, SHA-256 audit hash chain, and live Stellar Testnet verification `TC-01`–`TC-07`).
- **Prototype / Remaining Phase 1 Work:** Frontend console (`soroban-quorum-client/` — currently a single-screen SmartAccount registration, request list/detail inspection, and re-simulation UI) lacks interactive request creation, browser WebAuthn/wallet signing, assembly/submission controls, audit viewer, and lifecycle fixes recorded in [OPEN_PRODUCT_DECISIONS.md](./OPEN_PRODUCT_DECISIONS.md).

---

## 2. Problem Statement

Teams governing Soroban smart accounts lack self-hosted coordination software capable of collecting partial `SorobanAuthorizationEntry` signatures asynchronously across sessions and devices without losing signatures to fee-payer sequence bumps, silently mutating authorization parameters, mis-sorting `ScMap` signer keys, or exposing private keys to a central server.

---

## 3. Goals & Objectives

| ID | Objective | Measurement Signal |
|---|---|---|
| **G-01** | Enable persistent multi-session asynchronous co-signing for Soroban `SmartAccount` contracts without key custody | Signers in separate sessions submit valid Ed25519, Delegated `G...`, and WebAuthn signatures verified on-chain (proven by `TC-01`, `TC-02`) |
| **G-02** | Prevent signature invalidation or silent parameter tampering mid-approval | Immutable `frozen_context_hash` check + worker WASM scheme-drift invalidation (`TC-03`, `TC-04`, `TC-07`) |
| **G-03** | Decouple outer transaction fee-payer assembly from inner co-signer signatures | Outer sequence bump + `POST /resimulate` + `POST /submit` succeeds without re-signing (`TC-01`) |
| **G-04** | Surface privileged smart-account mutations explicitly | Requests invoking any of 11 `WALLET_MUTATION_FUNCTIONS` require `allowWalletMutation=true` and UI warning |
| **G-05** | Deliver an accessible, auditable self-hosted operator console | Completion of [UI/UX Design Pages](./design/PAGE_INVENTORY.md) backed by verified APIs and E2E tests |

---

## 4. Non-Goals

- Custody of secret seeds (`S...`), hardware mnemonics, or private passkeys.
- Cross-domain WebAuthn passkey portability beyond configured `rpId` / `allowedOrigins`.
- Global blockchain indexing across unregistered Soroban contracts (Schema-2 crawler).
- Implementing Phase 2 `TimelockController` scheduling/execution or `SocialRecovery` watchdogs during Phase 1.
- Full multi-tenant SaaS user/billing management ([OPD-01](./OPEN_PRODUCT_DECISIONS.md#opd-01--authentication-access-control-and-audit-attribution) tracks RBAC decisions).

---

## 5. Target Users & Personas

See [USER_PERSONAS.md](./USER_PERSONAS.md) for detailed profiles (unvalidated hypotheses):
1. **Smart-Account Owner** (`P-01`)
2. **Transaction Proposer** (`P-02`)
3. **Required Co-Signer** (`P-03`)
4. **Treasury / Security Operator** (`P-04`)
5. **Technical Administrator** (`P-05`)

---

## 6. User Needs

- **Proposers** need to extract and inspect Soroban authorization entries from a simulated invocation, bind participant signers and thresholds, and obtain a shareable coordination record.
- **Co-Signers** need clear human-readable summaries, explicit warnings when wallet signers/policies/WASM are mutated, and native support for CLI Ed25519, Stellar wallet (`G...`), or browser passkey (`WebAuthn`).
- **Operators** need accurate progress counters, live ledger expiration margins, safe outer fee-payer re-simulation without touching inner signatures, and verifiable audit chains.
- **Administrators** need clean environment configuration, isolated PostgreSQL storage (`5437` default host port), log redaction, and reliable readiness checks.

---

## 7. Functional & Non-Functional Requirements Summary

Detailed specifications live in [FUNCTIONAL_REQUIREMENTS.md](./FUNCTIONAL_REQUIREMENTS.md) and [NON_FUNCTIONAL_REQUIREMENTS.md](./NON_FUNCTIONAL_REQUIREMENTS.md).

### Core Functional Areas (`FR-*`)
- **FR-01..FR-03:** SmartAccount registration with live WASM hash inspection & dual digest scheme selection (`legacy-concat` vs `preimage-v1`).
- **FR-04..FR-09:** Signing request creation from `simulatedTransactionXdr` or `hostFunctionXdr` + `authEntryXdrs`, `frozen_context_hash` computation, wallet mutation guard, minimum expiration buffer check, and participant registration.
- **FR-10..FR-15:** Session management and off-chain verification for Ed25519 External, WebAuthn P-256 (with origin/`rpIdHash`/low-S checks), and Delegated `G...` (`__check_auth`) signers.
- **FR-16..FR-20:** Zero-trust signature re-verification & `AuthPayload` assembly (`compareScVal` host ordering), RPC `resimulateAndAssemble`, byte-for-byte outer tx submission & polling (`RPC` / `RELAYER`), worker expiration & WASM drift invalidation, and tamper-evident `audit_events`.
- **FR-21..FR-25 (Planned UI Completion):** Interactive client workflows covering request creation, browser WebAuthn & Freighter/Varial signing, assembly/submission, audit inspection, and error recovery.

### Core Non-Functional Areas (`NFR-*`)
- **NFR-01..NFR-03:** Zero key custody, secret redaction in logs, strict origin/`rpIdHash`/mutation security invariants.
- **NFR-04..NFR-06:** Deterministic Soroban XDR canonicalization, `SELECT ... FOR UPDATE` / advisory lock transactional integrity, audit hash-chain verifiability.
- **NFR-07..NFR-12:** Worker fault isolation, responsive desktop/mobile accessibility targets, Protocol 27/30 compatibility, and documented current scaling bounds ([OPD-09](./OPEN_PRODUCT_DECISIONS.md#opd-09--audit-trail-verification-scaling-and-list-pagination)).

---

## 8. Key User Stories & Acceptance Criteria

| Story ID | User Story | Key Acceptance Criteria |
|---|---|---|
| **US-01** | As an **Owner**, I want to register my SmartAccount contract ID and auto-detect its WASM digest scheme (`v0.7.3` vs `v0.8.0+`) so co-signers always compute valid digests. | `AC-01`: `POST /v1/smart-accounts` fetches live WASM hash, maps known hashes to `legacy-concat` or `preimage-v1`, requires explicit override for unknown WASMs, and rejects network passphrase mismatch (`400`). |
| **US-02** | As a **Proposer**, I want to freeze an authorization request from a simulated transaction with a threshold and expiration ledger so signers cannot approve drifting parameters. | `AC-02`: `POST /v1/signing-requests` validates threshold, buffer ledgers (`>= latestLedger + minBuffer`), rejects unacknowledged `WALLET_MUTATION_FUNCTIONS` (`400`), rejects `ADDRESS_WITH_DELEGATES`, and persists immutable `frozen_context_hash`. |
| **US-03** | As a **Co-Signer**, I want to join across separate sessions and submit an Ed25519, Delegated `G...`, or WebAuthn P-256 signature verified immediately off-chain. | `AC-03`: `POST /signatures` validates frozen hash (`422`), expiry (`410`), authorization (`422`), duplicate signer (`409`), and crypto proof (`422`), transitioning `OPEN -> READY` once every entry meets `requiredThreshold`. |
| **US-04** | As an **Operator**, I want to re-simulate the assembled authorization with a fresh fee-payer account sequence without invalidating co-signer signatures. | `AC-04`: `POST /resimulate` re-verifies DB signatures cleanly, simulates via Soroban RPC for the specified `feePayerAddress`, and returns `assembledTransactionXdr` (`TC-01`). |
| **US-05** | As an **Operator**, I want to submit the fee-payer-signed transaction via RPC (with byte-for-byte XDR verification) or optional Relayer and review an intact audit trail. | `AC-05`: `POST /submit` verifies `func` and `auth[]` match assembled output (`422` otherwise), records `TransactionAttempt`, updates status, and preserves an unbroken `GET /audit` SHA-256 hash chain. |
| **US-06** | As a **Security Operator**, I want expired requests or contracts whose WASM upgraded across digest schemes mid-approval to invalidate automatically. | `AC-06`: Background worker sweeps expired requests (`EXPIRED`) and invalidates open requests (`INVALIDATED`) upon WASM scheme drift (`TC-04`, `TC-05`). |

---

## 9. Business Rules

1. **Frozen Context Immutability (`BR-01`):** No signature is accepted unless `expectedFrozenContextHash` matches the request's immutable SHA-256 hash and recomputed `frozenContextJson` matches.
2. **Wallet Mutation Explicit Acknowledgement (`BR-02`):** Any invocation (root or sub-invocation) targeting `smartAccountContractId` with one of the 11 `WALLET_MUTATION_FUNCTIONS` must fail creation unless `allowWalletMutation: true`.
3. **Minimum Expiration Buffer (`BR-03`):** Production requests must leave at least `AUTH_EXPIRATION_MIN_BUFFER_LEDGERS` (`120` ledgers, ~10 minutes) above `latestLedger` unless `allowShortExpirationForTest: true`.
4. **Zero-Trust Re-Verification (`BR-04`):** `assembleAuthorization` always mathematically re-verifies every persisted signature from raw XDR/hex columns and never relies solely on `verified_offchain = true`.
5. **Exact XDR Integrity on RPC Submit (`BR-05`):** An operator-submitted `signedTransactionXdr` must contain exactly 1 `invokeHostFunction` operation whose `func` and `auth[]` match server-assembled XDR byte-for-byte.
6. **Participant Deduplication (`BR-06`):** One `signer_fingerprint` can only sign a given `authorization_entry_id` once (`409 CONFLICT` on repeat).

---

## 10. Constraints, Dependencies & Risks

- **Constraints:** No secret storage; Protocol 27+ `CAP-71` `ADDRESS_V2` semantics; `CAP-71-01` `ADDRESS_WITH_DELEGATES` explicitly unsupported; WebAuthn bound strictly to deployment `WEBAUTHN_RP_ID`.
- **External Dependencies:** `@stellar/stellar-sdk` `^17.4.0`, Soroban RPC (`getLatestLedger`, `getContractData`, `getAccount`, `simulateTransaction`, `sendTransaction`, `getTransaction`), PostgreSQL 16 (`drizzle-orm` + `pg`), Node.js `>=22.12.0`, optional OpenZeppelin Relayer Channels HTTP API.
- **Top Risks (detailed in [THREAT_MODEL.md](./THREAT_MODEL.md)):** Unauthenticated routes ([OPD-01](./OPEN_PRODUCT_DECISIONS.md#opd-01--authentication-access-control-and-audit-attribution)), concurrent `POST /submit` race window, lazy-expiry DB rollback bug in API service, unpolled `SUBMITTED` attempts, and unverified browser WebAuthn / Freighter-Varial DOM integration.

---

## 11. MVP Boundaries & Success Metrics

- **MVP Boundary:** Strictly defined in [MVP_SCOPE.md](./MVP_SCOPE.md). Phase 2 Timelock Operations and `SocialRecovery` are excluded.
- **Success Metrics:**
  - `100%` of offline unit tests (`7/7`), Postgres integration tests (`1/1`), and Testnet protocol experiments (`TC-01`–`TC-07`, `6/6`) pass on the target release commit.
  - `0` private key materials persisted in DB or printed in Pino logs (`redactConfigForLogs`).
  - Browser E2E matrix (Freighter/Varial + Chromium WebAuthn virtual authenticator + all 17 UI pages) implemented and passing prior to Phase 1 production release (`v0.1.0`).
