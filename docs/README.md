# Soroban Quorum — Master Documentation Index

**Last Updated:** 2026-11-30  
**Status:** Complete Phase 1 Documentation, Specification, Architecture & UI/UX Suite  
**Scope:** Central navigation for all Soroban Quorum product, engineering, design, security, testing, and operational documentation

---

## 1. Product and Business

- [Project Overview](./PROJECT_OVERVIEW.md) — Concise summary of why Soroban Quorum exists, locked Narrow MVP Option A boundary, and component layout.
- [Product Vision](./PRODUCT_VISION.md) — Product positioning vs. `smart-account-kit` / classic multisig / indexers, design principles, explicit non-goals, and multi-phase direction.
- [Product Requirements Document (PRD)](./PRD.md) — Core goals, user needs, functional/non-functional summaries, user stories, business rules, constraints, dependencies, and risks.
- [User Personas](./USER_PERSONAS.md) — Profiles for Smart-Account Owner, Transaction Proposer, Required Co-Signer, Treasury/Security Operator, and Technical Administrator *(explicitly tagged as unvalidated hypotheses)*.
- [User Journeys](./USER_JOURNEYS.md) — Step-by-step walkthroughs of all `11` end-to-end journeys with implementation and recovery notes.
- [Open Product Decisions](./OPEN_PRODUCT_DECISIONS.md) — Active register (`OPD-01`–`OPD-12`) capturing unresolved auth, cancellation, retry, session, multi-entry, and UX policy decisions.

---

## 2. Requirements and Scope

- [MVP Scope (Phase 1)](./MVP_SCOPE.md) — Exact Phase 1 included, remaining, excluded, and Phase 2 deferred boundaries plus Definition of Done.
- [Functional Requirements](./FUNCTIONAL_REQUIREMENTS.md) — Concrete `FR-01`–`FR-25` specs tagged `Implemented`, `Partially Implemented`, or `Planned (Phase 1.5/2)` with source links.
- [Non-Functional Requirements](./NON_FUNCTIONAL_REQUIREMENTS.md) — Concrete `NFR-01`–`NFR-14` covering zero custody, redaction, determinism, concurrency locks, scaling, and compatibility.

---

## 3. Architecture and Engineering

- [System Architecture](./ARCHITECTURE.md) — Independent `soroban-quorum-server/`, `soroban-quorum-client/`, and `infrastructure/` topology, module responsibility matrix, and Phase 2 isolation boundary.
- [Technical Design](./TECHNICAL_DESIGN.md) — `CAP-71` preimages, `preimage-v1` vs `legacy-concat`, `compareScVal` host ordering, `WALLET_MUTATION_FUNCTIONS`, WebAuthn/Delegated verifiers, DB locks, worker ticks, and code defects.
- [Domain Model & Lifecycle](./DOMAIN_MODEL.md) — `8` persistent entities, frozen context invariant, and exact code state machines (with unused `CANCELLED` & rollback discrepancies).
- [Asynchronous Co-Signing Flow](./COSIGNING_FLOW.md) — End-to-end step-by-step execution trace across registration, freezing, multi-session signing, assembly, re-simulation, and submission.
- [Technical Decisions (ADRs)](./TECHNICAL_DECISIONS.md) — `ADR-001` through `ADR-007` (Drizzle ORM, modular monolith, host `ScVal` sorting, frozen context, WebAuthn origin/rpId checks, Phase 2 boundary, directory split).
- [Error Handling](./ERROR_HANDLING.md) — `QuorumError` class hierarchy, HTTP status mappings, RPC/Relayer/Worker failure modes, and known `500`/rollback edge cases.

---

## 4. Database and API

- [API Specification](./API_SPECIFICATION.md) — Exact specification of all `14` implemented Fastify endpoints (`/health`, `/ready`, `/v1/smart-accounts*`, `/v1/signing-requests*`), Zod schemas, DTOs, errors, and edge cases.
- [Database Design](./DATABASE_DESIGN.md) — Exact schema of all `8` domain tables + `_quorum_migrations` from `0000_initial.sql`, constraints, indexes, pool config, and migration runner behavior.

---

## 5. Security

- [Security Model](./SECURITY_MODEL.md) — Zero-custody guarantees, off-chain vs on-chain authorization boundary, WebAuthn off-chain checks, audit SHA-256 hash-chain formula (`actor`, sorted payload, `prevEventHash`), and implemented vs future controls.
- [Threat Model](./THREAT_MODEL.md) — Structured threat catalog (`TH-01`–`TH-14`) across trust boundaries with honest mitigation status.

---

## 6. UI/UX and Design

- [UI/UX Overview](./design/UI_UX_OVERVIEW.md) — Institutional design philosophy and gap audit between current `App.tsx` prototype and full Phase 1 console.
- [Information Architecture](./design/INFORMATION_ARCHITECTURE.md) — Site hierarchy, shareable deep-linked routes, modal/drawer rules, and auth boundaries.
- [Design System](./design/DESIGN_SYSTEM.md) — Colour palette, typography (`Inter` + monospace), `4px`/`8px` spacing, `12`-col grid, and standardized UI states.
- [Page Inventory (`17` Pages)](./design/PAGE_INVENTORY.md) — Full functional/data/validation/state/mobile/a11y specification for all `17` Phase 1 views.
- [Component Specification](./design/COMPONENT_SPECIFICATION.md) — Reusable Soroban Quorum domain components (`LedgerStatusBar`, `FrozenContextCard`, `SignerProgressList`, `AuditChainBanner`, etc.).
- [Interaction Specification](./design/INTERACTION_SPECIFICATION.md) — Pessimistic state updates, double-submit prevention, mutation/submit confirmation friction, WebAuthn prompts.
- [Responsive Design](./design/RESPONSIVE_DESIGN.md) — Desktop (`>=1280px`), tablet, and mobile (`390px`) WebAuthn passkey adaptations.
- [Accessibility](./design/ACCESSIBILITY.md) — WCAG 2.1 AA targets and verification methodology (explicitly noting current prototype is untested).
- [Wireframes & Navigation Map](./design/WIREFRAMES.md) — Embedded low-fidelity SVG wireframes (`01`–`08` in [`design/wireframes/`](./design/wireframes/01-dashboard-desktop.svg)) + app navigation map.
- **User Flows:** [Account Management](./design/user-flows/account-management.md) | [Request Creation](./design/user-flows/signing-request-creation.md) | [Async Co-Signing](./design/user-flows/asynchronous-cosigning.md) | [Wallet Signing](./design/user-flows/wallet-signing.md) | [WebAuthn Signing](./design/user-flows/webauthn-signing.md) | [Transaction Submission](./design/user-flows/transaction-submission.md).

---

## 7. Diagrams and Workflows

- [Engineering Diagrams Index (`8` Black & White PNGs)](./diagrams/README.md) — [Database ERD](./diagrams/png/erd-database.png), [Use-Case Diagram](./diagrams/png/use-case-diagram.png), [Domain Model](./diagrams/png/class-domain-model.png), [Backend Architecture](./diagrams/png/class-backend-architecture.png), and protocol sequences ([Async Co-Signing](./diagrams/png/sequence-async-cosigning.png), [Request Creation](./diagrams/png/sequence-signing-request-creation.png), [Signer Verification](./diagrams/png/sequence-signing-methods.png), [Assembly & Submission](./diagrams/png/sequence-assembly-resim-submit.png)).

---

## 8. Testing and Quality Assurance

- [Testing Strategy](./TESTING_STRATEGY.md) — Testing pyramid, exact breakdown of all `14` implemented backend/Testnet tests (`7` unit, `1` integration, `6` Testnet `TC-01`–`TC-07`), and unverified browser/Relayer plans.
- [Requirements Traceability Matrix](./REQUIREMENTS_TRACEABILITY.md) — Complete mapping from `FR/NFR/US` -> API -> DB -> Code -> UI Page -> Tests -> Verification Status + Phase 1 Release Checklist.

---

## 9. Deployment and Operations

- [Configuration & Environment](./CONFIGURATION_AND_ENVIRONMENT.md) — All `15` server env vars, `4` Compose Postgres vars (`5437`), client `VITE_API_BASE_URL`, and redaction rules.
- [Deployment Guide](./DEPLOYMENT_GUIDE.md) — Local & self-hosted Docker Compose (`infrastructure/docker-compose.yml`), DB migration, API/Worker/Client startup, HTTPS WebAuthn & reverse-proxy auth guidance.
- [CI & GitHub Actions](./CI_AND_GITHUB_ACTIONS.md) — Modular reusable `workflow_call` architecture (`ci.yml`, `server-ci.yml`, `client-ci.yml`, `docs-ci.yml`), `All checks passed` branch gate, PostgreSQL `16` setup, and manual Testnet separation.

---

## 10. Roadmap, Audits & Historical Reports

- [Implementation Roadmap](./IMPLEMENTATION_ROADMAP.md) — Phase 0 (Done), Phase 1A/1B (Remaining UI, fixes & release criteria), Phase 2 (Timelock high-level direction), Future Considerations.
- [Documentation Audit](./DOCUMENTATION_AUDIT.md) — Baseline comparison against Soroban Sentinel and source code.
- [Documentation Completeness Report](./DOCUMENTATION_COMPLETENESS_REPORT.md) — Final verification of all docs, links, PNG diagrams, and `.svg` wireframes.
- [Phase 1 Implementation Report](./PHASE_1_IMPLEMENTATION_REPORT.md) — Preserved historical implementation & Testnet proof (`91423ff`).
- [Structure Reorganisation Report](./STRUCTURE_REORGANISATION_REPORT.md) — Preserved structural split & post-cleanup verification record (`f72ac7a`).
