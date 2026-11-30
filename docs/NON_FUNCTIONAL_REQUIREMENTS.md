# Soroban Quorum — Non-Functional Requirements

**Last Updated:** 2026-11-30  
**Status:** Active Specification  
**Scope:** Security, Determinism, Concurrency, Reliability, Performance, Observability, and Compatibility Requirements

---

## 1. Purpose

This document defines the quality attributes and operational constraints (`NFR-*`) that Soroban Quorum must satisfy across backend, database, worker, and frontend layers.

---

## 2. Non-Functional Requirements Matrix

| ID | Category | Requirement | Current State | Verification / Reference |
|---|---|---|---|---|
| **NFR-01** | Zero Key Custody | PostgreSQL, API DTOs, environment examples, and UI storage must never persist `S...` secret seeds, mnemonics, or WebAuthn private credentials. | **Implemented** | Schema inspection (`0000_initial.sql`), API DTO audit |
| **NFR-02** | Secret Redaction | Logs must redact HTTP `Authorization`, `Set-Cookie`, `DATABASE_URL` password, and `RELAYER_API_KEY` (emitting only boolean `relayerApiKeyConfigured`). | **Implemented** | `src/app.ts`, `src/config/index.ts` |
| **NFR-03** | Zero-Trust Assembly | Re-verify all stored signatures cryptographically from raw fields inside `assembleAuthorization` rather than trusting `verified_offchain`. | **Implemented** | `tests/integration/api-persistence.test.ts` (tampering test passes) |
| **NFR-04** | Soroban Cryptographic Determinism | Compute `CAP-71` `ADDRESS_V2` preimages via `@stellar/stellar-sdk` and sort `AuthPayload.signers` `ScMap` entries using exact host-order `compareScVal` (content before length for `Bytes`). | **Implemented** | `tests/unit/stellar.test.ts`, `TC-02` on Testnet |
| **NFR-05** | Concurrency & Locking Integrity | Concurrent partial signature submissions, worker sweeps, and audit appends must serialize cleanly (`SELECT ... FOR UPDATE`, `SKIP LOCKED`, `pg_advisory_xact_lock(99887766)`). | **Partially Implemented** (`POST /submit` lacks lock across external RPC call) | `co-signing-service.ts`, `audit.ts`, `OPD-03` |
| **NFR-06** | Audit Tamper-Evidence | Every audit insert computes deterministic SHA-256 over canonical sorted JSON referencing `prevEventHash`, linking sequentially from `0`x64 genesis. | **Implemented** | `tests/unit/audit.test.ts`, `api-persistence.test.ts` |
| **NFR-07** | Worker Fault Isolation | Failure to inspect one SmartAccount's WASM via RPC during a worker tick must be logged and skipped without aborting expiration sweeps or other accounts. | **Implemented** | `workers/expiration-worker.ts` |
| **NFR-08** | Migration Safety | Database migrations must execute deterministically inside SQL transactions and track applied filenames in `_quorum_migrations`. | **Implemented** *(single-migrator only; no migration lock)* | `src/database/migrations/migrate.ts` |
| **NFR-09** | Input & Error Hygiene | Invalid inputs return structured `{ error: { code, message, details } }` JSON with strict HTTP semantics (`400`, `404`, `409`, `410`, `422`, `502`). | **Partially Implemented** (non-UUID `:id` & PG `23505` leak `500`) | [ERROR_HANDLING.md](./ERROR_HANDLING.md) |
| **NFR-10** | Bounded Query & Chain Verification Cost | List endpoints and audit verification should remain bounded as history grows (`O(page)` / checkpointed audit verification). | **Gap / Planned** (`GET /v1/signing-requests` and `/audit` currently perform unbounded table scans) | [OPD-09](./OPEN_PRODUCT_DECISIONS.md#opd-09--audit-trail-verification-scaling-and-list-pagination) |
| **NFR-11** | Self-Hosted Portability | Server (`soroban-quorum-server/`), client (`soroban-quorum-client/`), and PostgreSQL (`infrastructure/docker-compose.yml`, host port `5437`) build, configure, and run independently. | **Implemented** | `docs/STRUCTURE_REORGANISATION_REPORT.md` |
| **NFR-12** | Runtime & Protocol Compatibility | Verified against Node.js `v22.22.2`, pnpm `9.15.4`, PostgreSQL `16-alpine`, Stellar SDK `17.4.0`, and Stellar Testnet `Protocol 30` (`CAP-71`). | **Implemented** | `PHASE_1_IMPLEMENTATION_REPORT.md`, `STRUCTURE_REORGANISATION_REPORT.md` |
| **NFR-13** | UI Responsive & Accessibility Targets | Web Console should target desktop (`>=1280px`) and mobile (`375px`) signing ergonomics plus WCAG 2.1 AA verification criteria (keyboard nav, contrast, ARIA live regions). | **Planned (Design Specified)** | [RESPONSIVE_DESIGN.md](./design/RESPONSIVE_DESIGN.md), [ACCESSIBILITY.md](./design/ACCESSIBILITY.md) |
| **NFR-14** | Production WebAuthn Transport Security | Real browser `navigator.credentials.get` requires HTTPS (except `localhost` dev) and aligned `WEBAUTHN_RP_ID` + `WEBAUTHN_ALLOWED_ORIGINS`. | **Design / Deployment Constraint** (browser ceremony unverified) | [DEPLOYMENT_GUIDE.md](./DEPLOYMENT_GUIDE.md) |
