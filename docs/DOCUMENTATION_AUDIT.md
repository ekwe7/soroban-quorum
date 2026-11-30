# Soroban Quorum — Documentation Audit

**Last Updated:** 2026-11-30  
**Status:** Completed Audit Baseline  
**Scope:** Documentation comparison between `/home/ekwe/soroban-sentinel/` (reference) and `/home/ekwe/soroban-quorum/` (target) prior to Phase 2

---

## 1. Purpose

This document evaluates the completeness, accuracy, and structural discipline of the existing Soroban Quorum documentation against two benchmarks:
1. The **Soroban Sentinel** reference repository (`/home/ekwe/soroban-sentinel/`), inspected read-only across all 21 Markdown files (`5,117` lines).
2. The **actual Phase 1 implementation** of Soroban Quorum (`soroban-quorum-server/`, `soroban-quorum-client/`, `infrastructure/`), verified directly against source files, Zod schemas, SQL migrations, and tests.

---

## 2. Reference Audit: Soroban Sentinel Documentation Practices

### 2.1 Inventory Inspected in `/home/ekwe/soroban-sentinel/`
- **Top-level (`6` files, `1,334` lines):** `README.md`, `CONTRIBUTING.md`, `CONTRIBUTOR_REWARD_TRACKING.md`, `INTEGRATION_AUDIT_REPORT.md`, `INTEGRATION_STABILIZATION_REPORT.md`, `INTEGRATION_TEST_BASELINE.md`.
- **`docs/` (`15` files, `3,783` lines, flat directory):** `ARCHITECTURE_DECISION.md`, `BUILD_PLAN_5_DAYS.md`, `GITHUB_ACTION.md`, `IMPLEMENTATION_ROADMAP.md`, `MVP_EXECUTION_PLAN.md`, `MVP_SCOPE.md`, `MVP_VALIDATION_CHECKLIST.md`, `OPEN_SOURCE_CONTRIBUTION_PLAN.md`, `PRD.md`, `RELEASE_NOTES_v0.1.0.md`, `RESEARCH_AND_REFERENCES.md`, `SECURITY_AUDIT_REPORT.md`, `SECURITY.md`, `TECHNICAL_DESIGN.md`, `TESTING_STRATEGY.md`.
- **Standalone diagram files:** `0` (all `11` diagrams in Sentinel are inline fenced ASCII/Unicode blocks).

### 2.2 Practices Adopted for Soroban Quorum
1. **Standardized document headers & metadata:** H1 title followed by `Last Updated`, `Status`, `Scope`, and explicit Purpose section.
2. **Traceability IDs:** Consistent numbering across specs (`FR-*`, `NFR-*`, `US-*`, `AC-*`, `TH-*`, `OPD-*`) so requirements map unambiguously to routes, tables, UI screens, and tests.
3. **Evidence-first engineering honesty:** Explicit separation of **Implemented**, **Partially Implemented**, **Planned**, and **Unverified** capabilities; explicit boundary exclusion lists; verifiable test commands.
4. **Module responsibility & dependency rules tables:** Concise tables specifying allowed/forbidden dependencies across backend layers and client/server boundaries.
5. **Dual-layer testing & boundary matrix:** Clear documentation of offline unit tests, Postgres integration tests, live Testnet tests, failure/boundary cases, and unverified browser/external paths.

### 2.3 Sentinel Pitfalls Avoided in Soroban Quorum
1. **No machine-local `file://` URIs** inside committed repository Markdown (Sentinel's `SECURITY_AUDIT_REPORT.md` and `INTEGRATION_STABILIZATION_REPORT.md` contained local filesystem URIs that break on other machines; Soroban Quorum uses relative links exclusively).
2. **No duplicate execution plans** (`BUILD_PLAN_5_DAYS.md` vs. `MVP_EXECUTION_PLAN.md` in Sentinel).
3. **Structured subdirectories for drawings and design specs** (`docs/diagrams/*.mmd`, `docs/design/` + `wireframes/*.svg`) instead of wide hand-aligned ASCII boxes for multi-party sequence diagrams and state machines.
4. **No root-directory clutter** with point-in-time contributor/integration reports.

### 2.4 Sentinel-Specific Documents Excluded as Non-Applicable
- `CONTRIBUTOR_REWARD_TRACKING.md`, `INTEGRATION_TEST_BASELINE.md`, `INTEGRATION_AUDIT_REPORT.md`, `INTEGRATION_STABILIZATION_REPORT.md`: Tie strictly to Sentinel's Drips Wave PR consolidation (`integration` branch).
- `docs/GITHUB_ACTION.md`: Specific to Sentinel's read-only CLI GitHub Action (`ekwe7/soroban-sentinel@v0`).
- `docs/MVP_EXECUTION_PLAN.md`: Redundant pre-scaffold blueprint.
- Sentinel domain content (`CAP-0046` TTL/archival scanning, 200-key `getLedgerEntries` chunking, autonomous bump keepers) does not apply to Soroban Quorum's `CAP-71` co-signing and governance coordination domain.

---

## 3. Soroban Quorum Documentation Audit Table

**Classifications:** `Complete` | `Needs improvement` | `Missing` | `Not applicable` | `Requires technical verification`

| Document | Exists? | Current quality | Required action | Priority |
|---|---|---|---|---|
| `README.md` (Root) | Yes | Good structure, updated post-reorg; lacks link to master doc index | Add Documentation Index link to `docs/README.md` | High |
| `docs/README.md` | No | — | Create Master Documentation Index with 10 domain groupings | Critical |
| `docs/DOCUMENTATION_AUDIT.md` | No | — | Create this audit baseline vs. Sentinel and source code | High |
| `docs/OPEN_PRODUCT_DECISIONS.md` | No | — | Log unresolved product/UX/architecture decisions (`OPD-*`) | High |
| `docs/PROJECT_OVERVIEW.md` | Yes | Accurate concise summary of MVP boundaries & components | Retain; link cleanly from `docs/README.md` | Low |
| `docs/PRODUCT_VISION.md` | No | — | Create vision, positioning, principles, non-goals, long-term direction | High |
| `docs/PRD.md` | No | — | Create full Product Requirements Document | Critical |
| `docs/MVP_SCOPE.md` | No | — | Define exact Phase 1 included/excluded/deferred scope & DoD | Critical |
| `docs/USER_PERSONAS.md` | No | — | Document 5 domain personas (explicitly marked unvalidated hypotheses) | Medium |
| `docs/USER_JOURNEYS.md` | No | — | Document all 11 end-to-end user journeys with current status | High |
| `docs/FUNCTIONAL_REQUIREMENTS.md` | No | — | Specify `FR-01`..`FR-30` with implementation status & source refs | Critical |
| `docs/NON_FUNCTIONAL_REQUIREMENTS.md` | No | — | Specify `NFR-01`..`NFR-15` (security, determinism, concurrency, scaling) | High |
| `docs/DOMAIN_MODEL.md` | Yes | Core entities accurate; misses `CANCELLED`/rollback/session nuances & uses old paths | Improve paths, add exact code state machines and discrepancies | High |
| `docs/COSIGNING_FLOW.md` | Yes | Clear sequence narrative; stale `packages/*` paths & omits multi-session details | Update paths, align with exact routes/locks, link Mermaid diagrams | High |
| `docs/ARCHITECTURE.md` | Yes | Updated for server/client split; concise but lacks component/layer matrix | Improve with module responsibility matrix & diagram links | High |
| `docs/TECHNICAL_DESIGN.md` | No | — | Document `CAP-71`, dual-digest, WebAuthn, `compareScVal`, locks, worker | Critical |
| `docs/API_SPECIFICATION.md` | No | — | Document all 14 real Fastify routes, Zod DTOs, errors, and gaps | Critical |
| `docs/DATABASE_DESIGN.md` | No | — | Document 8 domain tables + `_quorum_migrations` from `0000_initial.sql` | Critical |
| `docs/SECURITY_MODEL.md` | Yes | Good core analysis; stale paths + **incorrect audit hash formula (`seq` vs `actor`)** | **Requires technical verification** & update: fix hash preimage, split Implemented vs Planned | Critical |
| `docs/THREAT_MODEL.md` | No | — | Create structured threat catalog (`TH-01`..`TH-14`) | High |
| `docs/ERROR_HANDLING.md` | No | — | Document `QuorumError` hierarchy, HTTP mapping, unhandled DB edge cases | Medium |
| `docs/CONFIGURATION_AND_ENVIRONMENT.md` | No | — | Document all 15 server vars, 4 Postgres vars, client var, redaction | Medium |
| `docs/DEPLOYMENT_GUIDE.md` | No | — | Document Compose `5437`, migrate, API/worker/client run, TLS/auth posture | High |
| `docs/TESTING_STRATEGY.md` | No | — | Document existing 14 tests + unverified Playwright/WebAuthn/Relayer plans | High |
| `docs/REQUIREMENTS_TRACEABILITY.md` | No | — | Map `FR/NFR/US` -> endpoints/tables/modules/pages/tests + Phase 1 checklist | High |
| `docs/IMPLEMENTATION_ROADMAP.md` | No | — | Document Phase 0, Phase 1 (remaining gaps), Phase 2 overview, Future | High |
| `docs/TECHNICAL_DECISIONS.md` | Yes | ADR-001..ADR-007 present; earlier ADRs cite old `packages/*` paths | Add clarifying historical path note referencing ADR-007 | Low |
| `docs/PHASE_1_IMPLEMENTATION_REPORT.md` | Yes | Verified historical record (`91423ff`) | Retain intact as immutable Phase 1 milestone record | None |
| `docs/STRUCTURE_REORGANISATION_REPORT.md` | Yes | Verified post-reorg record (`f72ac7a`) | Retain intact as historical reorganisation record | None |
| `docs/design/*` & `wireframes/*.svg` | No | Only a 208-line single-view prototype exists in `soroban-quorum-client/src/App.tsx` | Create complete UI/UX specs, 17-page inventory, 6 flows, 3 `.mmd`, 8 SVGs | Critical |
| `docs/diagrams/*.mmd` | No | Zero `.mmd` diagrams currently exist | Create 23 architecture, ER, domain, sequence, state & flow `.mmd` files | Critical |
| `docs/GITHUB_ACTION.md` / Sentinel CI & Reward logs | No | — | **Not applicable** — Soroban Quorum is a self-hosted web/API platform, not a GitHub Action CLI | None |

---

## 4. Target Documentation Architecture (Zero-Duplicate Unified System)

Rather than duplicating `PROJECT_OVERVIEW.md`, `DOMAIN_MODEL.md`, `ARCHITECTURE.md`, `COSIGNING_FLOW.md`, `SECURITY_MODEL.md`, or `TECHNICAL_DECISIONS.md`, this audit retains and upgrades them in place while adding the missing product, specification, UI/UX design, diagram, testing, operational, and traceability artifacts under `docs/`:

- **Retained untouched (historical snapshots):** [`PHASE_1_IMPLEMENTATION_REPORT.md`](./PHASE_1_IMPLEMENTATION_REPORT.md), [`STRUCTURE_REORGANISATION_REPORT.md`](./STRUCTURE_REORGANISATION_REPORT.md).
- **Retained and upgraded in place:** [`PROJECT_OVERVIEW.md`](./PROJECT_OVERVIEW.md), [`ARCHITECTURE.md`](./ARCHITECTURE.md), [`DOMAIN_MODEL.md`](./DOMAIN_MODEL.md), [`COSIGNING_FLOW.md`](./COSIGNING_FLOW.md), [`SECURITY_MODEL.md`](./SECURITY_MODEL.md), [`TECHNICAL_DECISIONS.md`](./TECHNICAL_DECISIONS.md), [`../README.md`](../README.md).
- **Created to complete the system:** [`README.md`](./README.md) (index), Product & Scope suite, Requirements suite, Engineering/API/DB/Ops suite, [`design/`](./design/UI_UX_OVERVIEW.md), [`diagrams/`](./diagrams/README.md), [`TESTING_STRATEGY.md`](./TESTING_STRATEGY.md), [`REQUIREMENTS_TRACEABILITY.md`](./REQUIREMENTS_TRACEABILITY.md), [`IMPLEMENTATION_ROADMAP.md`](./IMPLEMENTATION_ROADMAP.md), [`OPEN_PRODUCT_DECISIONS.md`](./OPEN_PRODUCT_DECISIONS.md), and [`DOCUMENTATION_COMPLETENESS_REPORT.md`](./DOCUMENTATION_COMPLETENESS_REPORT.md).
