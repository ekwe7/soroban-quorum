# Soroban Quorum — Implementation Roadmap

**Last Updated:** 2026-11-30  
**Status:** Active Roadmap  
**Scope:** Phase 0 (Done), Phase 1 Completion Track, Phase 2 High-Level Direction (`TimelockController`), Future Considerations

---

## 1. Purpose

This roadmap sequences remaining work between the verified Phase 1 backend vertical slice and full `v0.1.0` readiness before beginning **Phase 2: Timelock Operations**.

---

## 2. Phase Overview

```text
Phase 0 (Completed) ──▶ Phase 1A Backend Slice (Verified) ──▶ Phase 1B UI + Hardening (Next) ──▶ Phase 2: Timelock Ops (Planned) ──▶ Future (SocialRecovery / RBAC)
```

---

## 3. Phase Breakdown

### Phase 0 — Research & Foundation (**Completed**)
- **Deliverables Completed:** Ecosystem discovery, source-level technical validation (`stellar_soroban_quorum_technical_validation_2026-11-30/`), locked Narrow MVP Option A boundary, initial monorepo vertical slice (`91423ff`), and safe structural separation into independent `soroban-quorum-server/`, `soroban-quorum-client/`, and `infrastructure/` (`f72ac7a`).
- **Definition of Done:** Verified in [PHASE_1_IMPLEMENTATION_REPORT.md](./PHASE_1_IMPLEMENTATION_REPORT.md) and [STRUCTURE_REORGANISATION_REPORT.md](./STRUCTURE_REORGANISATION_REPORT.md).

### Phase 1 — Asynchronous Soroban Co-Signing (**Backend Verified; Frontend & Hardening Remaining**)

#### Phase 1A — Core Backend & Testnet Verification (**Done**)
- `14` Fastify endpoints, `8` Drizzle PostgreSQL tables, Ed25519 / WebAuthn / Delegated `G...` verification, `compareScVal` host sorting, `resimulateAndAssemble`, RPC polling, Relayer adapter (code-complete), expiration & WASM drift worker, and SHA-256 `audit_events` chain.
- Proven via unit (`7/7`), Postgres integration (`1/1`), and live Testnet `TC-01`–`TC-07` (`6/6`).

#### Phase 1B — Stability Fixes, Decision Resolution & Complete Web Console (**Remaining for `v0.1.0` Release**)
- **Dependencies:** Stakeholder decisions on [OPEN_PRODUCT_DECISIONS.md](./OPEN_PRODUCT_DECISIONS.md) (`OPD-01`–`OPD-12`).
- **Backend Hardening Milestones:**
  1. Fix lazy-expiration transaction rollback (`co-signing-service.ts`).
  2. Add transitional lock/idempotency guard across `POST /submit` + background polling for `SUBMITTED` attempts (`OPD-03`).
  3. Add UUID validation middleware and Postgres `23505` -> `409` error mapping.
  4. Implement approved `OPD-01` auth/RBAC, `OPD-02` cancel endpoint, and `OPD-09` pagination/audit checkpointing.
- **Frontend Console Milestones (Specified in [docs/design/](./design/UI_UX_OVERVIEW.md)):**
  1. Multi-route navigation shell, SmartAccount detail & override UI (`Pages 01–04`).
  2. Signing Request Creation builder with mutation guard & participant management (`Pages 05–08`).
  3. Interactive signing sessions (`Page 09`), Freighter/Varial SEP-43 Delegated signing (`Page 10`), and browser DOM WebAuthn passkey ceremony (`Page 11`).
  4. Auth entry inspector (`Page 12`), outer re-simulation & submission console (`Pages 13–14`), Audit Chain viewer (`Page 15`), and explicit recovery screens (`Page 16`).
- **QA Milestone:** Playwright browser WebAuthn & wallet E2E tests + accessibility audit + optional Relayer staging check.
- **Phase 1 DoD:** All checklist items in [REQUIREMENTS_TRACEABILITY.md](./REQUIREMENTS_TRACEABILITY.md#4-phase-1-release-readiness-checklist-v010) checked green.

### Phase 2 — Timelock Operations (**High-Level Future Direction — Not Started**)
- **Architectural Boundary:** Reference [use-case-diagram.png](./diagrams/png/use-case-diagram.png) (`UC-P2: Timelock Queue (Planned Phase 2 - Excluded)`).
- **High-Level Goals (Explicitly Unimplemented in Phase 1):**
  - Explicit `TimelockController` contract registration (`timelock_controllers`, `timelock_operations`, `timelock_dependencies`).
  - Worker hybrid event (`OperationScheduled`/`Executed`/`Cancelled`) + `TimelockStorageKey` ledger readiness polling.
  - Manual calldata import verified by `keccak256` against on-chain `operation_id`.
  - Predecessor operation DAG inspection and one-click creation of Phase 1 `SigningRequest` proposals to execute or cancel timelocked admin actions via `SmartAccount.__check_auth`.
- **Priority / Dependencies:** Blocked until Phase 1B Web Console and `OPD-01`..`OPD-04` stability fixes ship cleanly.

### Future Considerations (Post-Phase 2)
- **`SocialRecovery` Security Watchdog:** Re-evaluate only after `OpenZeppelin/stellar-accounts` `0.9.0+` stabilizes on `crates.io` and Testnet WASM hashes.
- **Selective Account Discovery:** Lightweight optional Schema-2 event helpers vs. keeping explicit contract registration.
- **Multi-Team Workspaces & Notifications:** Webhook/Slack/email alerting when proposals approach expiration ledger or become `READY`.
