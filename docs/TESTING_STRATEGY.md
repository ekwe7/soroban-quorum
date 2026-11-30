# Soroban Quorum — Testing Strategy

**Last Updated:** 2026-11-30  
**Status:** Active QA Strategy (Grounded in Implemented Vitest Suite + Planned Phase 1.5 E2E)  
**Scope:** Testing pyramid, implemented test suites, unverified surfaces, failure/security coverage, and commands

---

## 1. Purpose

This document defines the quality assurance strategy across `soroban-quorum-server/` and `soroban-quorum-client/`, distinguishing **executed and passing suites** from **unimplemented / unverified test layers**.

---

## 2. Testing Pyramid & Current Verification Status

| Layer | Scope | Tooling | Current Status |
|---|---|---|---|
| **Layer 1: Unit Tests** | Pure Soroban XDR, digest preimages, host `compareScVal`, Ed25519/WebAuthn/Delegated verifiers, audit SHA-256 chain | `vitest` (`tests/unit/*.test.ts`) | **Implemented & Passed (`2` files, `7/7` tests)** |
| **Layer 2: API + PostgreSQL Integration** | Real Docker Postgres (`5437`), Fastify HTTP injection, Drizzle transactions, worker expiration sweep, DB tampering catch (`422`) | `vitest` (`tests/integration/api-persistence.test.ts`, mocked RPC) | **Implemented & Passed (`1` file, `1/1` test)** |
| **Layer 3: Live Stellar Testnet** | Ephemeral OZ `v0.7.3`/`v0.8.0` SmartAccount deployment & `TC-01`–`TC-07` execution on Testnet (`Protocol 30`) | `vitest` + `RUN_TESTNET_TESTS=1` (`tests/integration/testnet-experiments.test.ts`) | **Implemented & Passed (`1` file, `6/6` tests)** |
| **Layer 4: Frontend Component / Unit** | React forms, validation, DTO formatting, state recovery banners | Not configured yet (Vitest/RTL planned) | **Not Yet Implemented** |
| **Layer 5: Browser E2E (WebAuthn & Wallet Extensions)** | Real Chromium `navigator.credentials.get` virtual authenticator + Freighter/Varial SEP-43 signing | Playwright planned | **Not Executed / Unverified** |
| **Layer 6: External OpenZeppelin Relayer** | Real Relayer Channels `{ func, auth }` HTTP submission | Manual / sandbox staging test planned | **Blocked by External Dependency (`relayerUrl: null`)** |

---

## 3. Existing Test Suite Inventory (`soroban-quorum-server/tests/`)

1. **`tests/unit/stellar.test.ts` (`6` tests — Executed & Passed):**
   - Host-order `compareScVal` (`65B` `0x00...` key sorts before `32B` `0x01...`).
   - `preimage-v1` vs `legacy-concat` distinct `authDigest` + Ed25519 signature pass & tamper fail.
   - WebAuthn P-256 verification + `origin` rejection + `rpIdHash` rejection.
   - Nested `Delegated G...` `__check_auth` construction, expiry enforcement, and verification.
   - `WALLET_MUTATION_FUNCTIONS` detection + `ADDRESS_WITH_DELEGATES` rejection.
   - `extractFromSimulatedTransaction` + `computeFrozenContextHash` sensitivity.
2. **`tests/unit/audit.test.ts` (`1` test — Executed & Passed):**
   - Multi-event SHA-256 chain verification (`valid: true`) and payload tamper detection (`brokenAtSeq: 1`).
3. **`tests/integration/api-persistence.test.ts` (`1` test — Executed & Passed):**
   - End-to-end 2-of-3 mixed request across two sessions (`Ed25519` + `WebAuthn` + `Delegated G...`), mutation guard rejection (`400`), wrong frozen hash rejection (`422`), `POST /assemble` detection of direct Postgres signature tampering (`422`), worker expiration sweep (`EXPIRED`), and full `verifyAuditChain`.
4. **`tests/integration/testnet-experiments.test.ts` (`6` tests — Executed & Passed on Testnet):**
   - `TC-01`: Multi-session Ed25519 + Ed25519 + outer FeePayer sequence bump executes on Testnet.
   - `TC-02`: Mixed software WebAuthn P-256 + Delegated `G...` across sessions executes on Testnet.
   - `TC-03 & TC-07`: Mutated `signatureExpirationLedger` and `context_rule_ids` fail both off-chain and in Testnet simulation.
   - `TC-04`: Live upgrade `v0.7.3` -> `v0.8.0` triggers `INVALIDATED` mid-proposal.
   - `TC-05`: Expired `signatureExpirationLedger` blocked by coordinator and Testnet simulation.
   - `TC-06`: Mismatched `rpId`/origin WebAuthn rejected off-chain *(browser DOM unverified)*.

---

## 4. Planned Test Additions Required for Phase 1.5 Release

1. **Bug-Fix Regression Tests (`soroban-quorum-server`):**
   - Verify lazy-expiration in `POST /signatures` & `POST /assemble` commits `EXPIRED` even when returning `410` (after fix).
   - Verify concurrent `POST /submit` locking prevents duplicate network submission.
   - Verify malformed `:id` returns `400` (not `500`) and duplicate `frozenContextHash` returns `409`.
   - Verify `SUBMITTED` reconciliation worker tick ([OPD-03](./OPEN_PRODUCT_DECISIONS.md#opd-03--post-submission-submitted-reconciliation-and-failed-retry-policy)).
2. **Playwright + Chromium WebAuthn / Wallet Tests (`soroban-quorum-client`):**
   - CDP Virtual Authenticator passkey signing over `authDigestHex`.
   - Mocked/extension Freighter & Varial SEP-43 `signAuthEntry` delegated `G...` signing.
   - Form validation, wallet-mutation confirmation modal, audit chain viewer, and `410`/`422`/`502` recovery states.

---

## 5. Reproducible Verification Commands

```bash
# Backend static + offline unit checks
cd soroban-quorum-server
pnpm build && pnpm typecheck && pnpm lint && pnpm test:unit

# Backend Postgres integration (requires infrastructure/docker-compose.yml postgres up on 5437)
pnpm db:migrate && pnpm test:integration

# Live Stellar Testnet (requires Postgres + Testnet RPC & Friendbot access)
pnpm test:testnet

# Frontend build, typecheck & lint
cd ../soroban-quorum-client
pnpm build && pnpm typecheck && pnpm lint
```
