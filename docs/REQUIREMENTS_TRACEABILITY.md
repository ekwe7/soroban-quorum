# Soroban Quorum — Requirements Traceability Matrix

**Last Updated:** 2026-11-30  
**Status:** Active Traceability Audit  
**Scope:** End-to-end mapping from PRD/FR/NFR/User Stories -> API -> DB -> Code -> UI Page -> Tests -> Verification Status

---

## 1. Purpose

This document provides complete audit traceability across product requirements, backend modules, database tables, planned/current UI pages, and verification results, plus a concrete **Phase 1 Release-Readiness Checklist**.

Verification Legend:
- `Executed and passed`
- `Executed and failed`
- `Not executed`
- `Blocked by external dependencies`
- `Not yet implemented`

---

## 2. Requirements Traceability Matrix

| Req / Story | API Endpoint(s) | DB Entity | Backend Module(s) | UI Page ([PAGE_INVENTORY](./design/PAGE_INVENTORY.md)) | Test Case(s) | Verification Status |
|---|---|---|---|---|---|---|
| **FR-01..03 / US-01** SmartAccount Registry & WASM Scheme | `POST /v1/smart-accounts`, `GET /v1/smart-accounts`, `GET /v1/smart-accounts/:id` | `smart_accounts` | `routes/smart-accounts.ts`, `auth-digest.ts`, `rpc-client.ts` | Page 03, Page 04 | `api-persistence.test.ts`, `testnet-experiments.test.ts` (`TC-04`) | **Executed and passed** *(UI override input missing)* |
| **FR-04..09 / US-02** Request Creation, Freeze & Mutation Guard | `POST /v1/signing-requests` | `signing_requests`, `authorization_entries`, `signing_participants`, `signing_sessions` | `routes/signing-requests.ts`, `auth-payload.ts`, `auth-digest.ts`, `co-signing-service.ts` | Page 06 | `stellar.test.ts`, `api-persistence.test.ts`, `TC-01..03`, `TC-07` | **Executed and passed** *(Page 06 UI not yet built)* |
| **FR-10..11 / US-03** Request Listing, Detail & Sessions | `GET /v1/signing-requests`, `GET /v1/signing-requests/:id`, `POST .../sessions` | `signing_requests`, `signing_sessions`, `signing_participants` | `routes/signing-requests.ts`, `co-signing-service.ts` | Page 02, Page 05, Page 07, Page 08, Page 09 | `api-persistence.test.ts`, `TC-01`, `TC-02` | **Executed and passed** *(Detail/Sessions UI partial; Page 08/09 UI planned)* |
| **FR-13** Ed25519 External Verification | `POST .../signatures` | `collected_signatures` | `signature-verifier.ts`, `co-signing-service.ts` | Page 09 | `stellar.test.ts`, `api-persistence.test.ts`, `TC-01` | **Executed and passed** *(UI input planned)* |
| **FR-14** WebAuthn P-256 + `origin`/`rpIdHash`/Low-S | `POST .../signatures` | `collected_signatures` | `signature-verifier.ts`, `co-signing-service.ts` | Page 11 | `stellar.test.ts`, `api-persistence.test.ts`, `TC-02`, `TC-06` | **Backend Executed and passed**; Browser DOM UI: **Not yet implemented / Not executed** |
| **FR-15** Delegated `G...` Nested `__check_auth` | `POST .../signatures` | `collected_signatures` | `delegated-auth.ts`, `co-signing-service.ts` | Page 10 | `stellar.test.ts`, `api-persistence.test.ts`, `TC-02` | **Backend Executed and passed**; Wallet extension UI: **Not yet implemented / Not executed** |
| **FR-16** Zero-Trust Re-Verify & Host-Order Assembly | `POST .../assemble` | `collected_signatures`, `signing_sessions` | `auth-payload.ts` (`compareScVal`), `co-signing-service.ts` | Page 12, Page 13 | `stellar.test.ts`, `api-persistence.test.ts` (tamper check), `TC-01`, `TC-02` | **Executed and passed** *(UI assembly trigger planned)* |
| **FR-17** Outer Fee-Payer Re-Simulation | `POST .../resimulate` | `transaction_attempts` | `rpc-client.ts`, `co-signing-service.ts` | Page 13 | `TC-01` (sequence advance), manual `App.tsx` smoke check | **Executed and passed** |
| **FR-18 / US-05** Transaction Submit (`RPC`) | `POST .../submit` (`RPC`) | `transaction_attempts`, `signing_requests`, `signing_sessions` | `rpc-client.ts`, `co-signing-service.ts` | Page 14 | `TC-01`, `TC-02` | **Executed and passed** *(Submit UI Page 14 planned)* |
| **FR-18** Transaction Submit (`RELAYER`) | `POST .../submit` (`RELAYER`) | `transaction_attempts`, `signing_requests` | `relayer-client.ts`, `co-signing-service.ts` | Page 14 | Code inspection + unit-level structure only | **Blocked by external dependencies** (`relayerUrl: null`, live endpoint unverified) |
| **FR-19..20 / US-06** Expiration & WASM Drift Sweeps | *(Worker)* | `signing_requests`, `signing_sessions`, `smart_accounts` | `workers/expiration-worker.ts` | Page 16 | `api-persistence.test.ts` (expiry), `TC-04`, `TC-05`, `WORKER_RUN_ONCE` | **Executed and passed** *(except API lazy-expiry rollback bug)* |
| **FR-21** Tamper-Evident Audit Chain | `GET .../audit` | `audit_events` | `modules/audit/audit.ts`, `routes/signing-requests.ts` | Page 15 | `audit.test.ts`, `api-persistence.test.ts` | **Executed and passed** *(Audit UI Page 15 planned)* |
| **FR-22..25** Full Web Console UX & Recovery | All endpoints | — | — | Pages 01–17 | Vite build/typecheck/lint + dev `200` check only; no Playwright | **Not yet implemented** *(only single-view `App.tsx` prototype exists)* |

---

## 3. Non-Functional Verification Summary

- `NFR-01` (Zero Key Custody) & `NFR-02` (Log Redaction): Verified by schema/config inspection & worker output (`relayerApiKeyConfigured: false`).
- `NFR-04` (Determinism) & `NFR-06` (Audit Hash Chain): **Executed and passed** (`7/7` unit tests + integration + Testnet).
- `NFR-05` (Submission concurrency lock), `NFR-09` (UUID param mapping), `NFR-10` (Pagination / audit checkpointing): Documented gaps awaiting `OPD-*` resolution.
- `NFR-13` / `NFR-14` (Accessibility audit / HTTPS WebAuthn browser E2E): **Not executed / Not yet implemented**.

---

## 4. Phase 1 Release-Readiness Checklist (`v0.1.0`)

- [x] Server builds, typechecks (`tsc`), lints (`eslint`), migrates (`0000_initial.sql`), and passes unit (`7/7`), Postgres integration (`1/1`), and Testnet (`TC-01`–`TC-07`, `6/6`) suites.
- [x] Independent `soroban-quorum-server/`, `soroban-quorum-client/`, and `infrastructure/docker-compose.yml` layout verified cleanly on host port `5437`.
- [ ] Resolve open decisions in [OPEN_PRODUCT_DECISIONS.md](./OPEN_PRODUCT_DECISIONS.md) (`OPD-01` auth, `OPD-02` cancel, `OPD-03` retry/`SUBMITTED` poller, `OPD-04` sessions, `OPD-05` multi-entry).
- [ ] Fix code-level defects recorded in [TECHNICAL_DESIGN.md](./TECHNICAL_DESIGN.md) (lazy-expiry rollback, concurrent `/submit` lock, UUID validation, `App.tsx:175` count bug).
- [ ] Implement full multi-page UI per [docs/design/PAGE_INVENTORY.md](./design/PAGE_INVENTORY.md).
- [ ] Execute Playwright browser E2E suite (WebAuthn virtual authenticator + wallet extension SEP-43 + accessibility axe checks).
- [ ] Verify live OpenZeppelin Relayer Channels endpoint against staging (`RELAYER_URL`) or mark Relayer submission explicitly beta/optional in release notes.
