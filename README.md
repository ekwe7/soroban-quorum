# Soroban Quorum

[![CI](https://github.com/ekwe7/soroban-quorum/actions/workflows/ci.yml/badge.svg)](https://github.com/ekwe7/soroban-quorum/actions/workflows/ci.yml)
[![Server CI](https://github.com/ekwe7/soroban-quorum/actions/workflows/server-ci.yml/badge.svg)](https://github.com/ekwe7/soroban-quorum/actions/workflows/server-ci.yml)
[![Client CI](https://github.com/ekwe7/soroban-quorum/actions/workflows/client-ci.yml/badge.svg)](https://github.com/ekwe7/soroban-quorum/actions/workflows/client-ci.yml)
[![Docs CI](https://github.com/ekwe7/soroban-quorum/actions/workflows/docs-ci.yml/badge.svg)](https://github.com/ekwe7/soroban-quorum/actions/workflows/docs-ci.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)
[![TypeScript](https://img.shields.io/badge/TypeScript-Strict-3178C6?logo=typescript&logoColor=white)](soroban-quorum-server/tsconfig.json)
[![Node.js](https://img.shields.io/badge/Node.js-%3E%3D22.12.0-339933?logo=node.js&logoColor=white)](.github/workflows/server-ci.yml)
[![PostgreSQL](https://img.shields.io/badge/PostgreSQL-16-4169E1?logo=postgresql&logoColor=white)](infrastructure/docker-compose.yml)
[![Stellar Soroban](https://img.shields.io/badge/Stellar-Soroban-7B61FF)](docs/ARCHITECTURE.md)

Self-hosted, zero-custody multi-party authorization and governance coordination platform for **Stellar Soroban smart accounts** (`OpenZeppelin stellar-accounts`).

> **Scope & Status:** Phase 1 Asynchronous Co-Signing Vertical Slice is implemented across `soroban-quorum-server/` (Fastify + PostgreSQL 16 + Drizzle ORM + Expiration/Reconciliation Worker) and `soroban-quorum-client/` (React 19 + Vite 8 + React Router), verified against Stellar Testnet (`Protocol 30`) and automated CI suites. **Phase 1.5** browser wallet extension adapters (Freighter / Varial SEP-43) and **Phase 2** Timelock Operations remain scheduled for upcoming milestones.

---

## Verification & Capabilities at a Glance

| Layer | Capabilities | Verification Gate |
|---|---|---|
| **Zero-Custody Coordination** | Stores **no** Stellar secret seeds (`S...`), mnemonics, or private WebAuthn credentials in PostgreSQL; fee-payer signing remains external (`RPC`) or via OpenZeppelin Relayer (`RELAYER`). | [Security Model](./docs/SECURITY_MODEL.md) |
| **Frozen Context & Digest Schemes** | SHA-256 `frozen_context_hash` commitment over `(networkPassphrase, contractId, rootInvocationXdr, nonce, signatureExpirationLedger, contextRuleIds, authDigestScheme)`; auto-detects `preimage-v1` (`v0.8.0+`) and `legacy-concat` (`v0.7.3`) via live WASM inspection. | [Server CI](./.github/workflows/server-ci.yml) |
| **Heterogeneous Co-Signing** | Supports **Ed25519 External**, **Delegated (`G...`) nested `__check_auth`**, and **WebAuthn (`secp256r1` P-256)** with `origin`, `rpIdHash`, UP/UV, and low-S verification. | [Co-Signing Flow](./docs/COSIGNING_FLOW.md) |
| **Safe Outer Re-Simulation & Audit** | Re-verifies every stored signature from PostgreSQL before `resimulateAndAssemble`, prevents double-submission with claim locks, and records sequential SHA-256 hash-chained `audit_events`. | [API Specification](./docs/API_SPECIFICATION.md) |
| **Operator Web Console** | Implements all `17` documented UI screens (`Dashboard`, `Smart Accounts`, `Create/Detail/Session/Execute/Audit`, `Settings`), Light/Dark theme toggle, mobile drawer & `48px` sticky Passkey CTA, and error recovery flows. | [Client CI](./.github/workflows/client-ci.yml) |

---

## Architecture

```mermaid
flowchart LR
    Client["soroban-quorum-client<br/>React 19 · Vite 8 · Router"] -->|"REST JSON (/v1/*)"| API["soroban-quorum-server<br/>Fastify API + Zod"]
    API -->|"Drizzle ORM + Advisory Locks"| PG[("PostgreSQL 16<br/>accounts · requests · sigs · audit")]
    Worker["Expiration & Reconciliation<br/>Worker"] --> PG
    API -->|"Simulate · Inspect WASM · Submit"| RPC["Soroban RPC"]
    Worker -->|"Reconcile Expiry & Relayer"| RPC
    API -->|"Optional Fee-Payer Channel"| Relayer["OpenZeppelin Relayer"]
    Worker -->|"Poll Relayer Status"| Relayer
```

---

## Repository Layout

```text
soroban-quorum/
├── .github/
│   └── workflows/               # Modular reusable GitHub Actions CI (workflow_call)
│       ├── ci.yml               # Orchestrator & branch-protection gate ("All checks passed")
│       ├── server-ci.yml        # Backend typecheck, lint, unit tests, build & Postgres 16 integration
│       ├── client-ci.yml        # Frontend typecheck, Prettier check, ESLint, Vitest/RTL & Vite build
│       └── docs-ci.yml          # Secret hygiene & relative Markdown link / anchor validation
├── soroban-quorum-server/       # Fastify API, Worker, Stellar XDR/RPC & Drizzle DB
│   ├── src/
│   │   ├── config/              # Zod env config & log redaction
│   │   ├── shared/              # Domain types, error hierarchy, Zod DTO schemas
│   │   ├── database/            # Drizzle ORM schema, SQL migrations & pg connection pool
│   │   ├── integrations/        # Stellar XDR/RPC adapters & OpenZeppelin Relayer client
│   │   ├── modules/audit/       # Hash-chained audit event writer
│   │   ├── services/            # Transactional CoSigningService orchestration
│   │   ├── routes/              # Health, config, smart-accounts, signing-requests, audit endpoints
│   │   ├── workers/             # Ledger expiration, WASM drift & relayer reconciliation worker
│   │   ├── app.ts               # Fastify app builder
│   │   ├── server.ts            # API HTTP entrypoint
│   │   └── worker.ts            # Standalone worker entrypoint
│   └── tests/
│       ├── unit/                # Offline Stellar XDR/verifiers & audit hash-chain tests
│       ├── integration/         # API+PostgreSQL integration & live Testnet TC-01..TC-07 tests
│       └── fixtures/            # Ephemeral Testnet smart-account deployment fixtures
├── soroban-quorum-client/       # React 19 + Vite 8 operator web console
│   ├── src/
│   │   ├── components/          # Layout shell, domain inspectors/signing panels, modals
│   │   ├── context/             # NodeStatusContext, OperatorAuthContext & ThemeContext
│   │   ├── hooks/               # useAsyncAction, useSigningRequest, useCloneRequestDraft
│   │   ├── pages/               # Dashboard, SmartAccounts, SigningRequests, Session, Execute, Audit, Settings
│   │   ├── services/            # Typed REST API client & normalized error mapper
│   │   ├── styles/              # Design system tokens (light & dark surface modes)
│   │   ├── types/               # Backend DTO & domain TypeScript types
│   │   ├── utils/               # Validation, formatting, ledger & signer fingerprint helpers
│   │   ├── App.tsx              # Application router & providers
│   │   └── main.tsx             # React entrypoint
│   └── tests/                   # Unit, component (Vitest + RTL) & Playwright E2E tests
├── infrastructure/
│   ├── docker-compose.yml       # Local PostgreSQL 16 service definition (host port 5437 -> 5432)
│   └── docker-compose.prod.yml  # Production deployment stack (API, Worker, Client, Caddy/Nginx)
├── docs/
│   ├── README.md                # Master Documentation Index
│   ├── design/                  # UI/UX specs, 17-page inventory, 6 user-flows/ & 8 SVG wireframes/
│   ├── diagrams/                # 8 engineering PNG diagrams (ERD, use-case, class & sequences)
│   └── *.md                     # PRD, Architecture, API, DB, Security, Testing, CI & Roadmap specs
├── .gitignore
└── README.md
```

---

## Prerequisites

- **Node.js** `>= 22.12.0` (CI runs Node 22 LTS)
- **pnpm** `>= 9.0.0` (CI pinned to `9.15.4`)
- **Docker & Docker Compose** (PostgreSQL 16)

---

## Quick Start

1. **Start PostgreSQL (infrastructure):**
   ```bash
   docker compose -f infrastructure/docker-compose.yml up -d postgres --wait
   ```
   > **Port note:** PostgreSQL defaults to host port `5437` (`POSTGRES_PORT=5437` -> container `5432`) so it does not collide with local `5432`–`5436` instances. Configure `POSTGRES_PORT` or `DATABASE_URL` in `soroban-quorum-server/.env` if needed.

2. **Install, migrate, and build the backend (`soroban-quorum-server`):**
   ```bash
   cd soroban-quorum-server
   cp .env.example .env
   pnpm install
   pnpm db:migrate
   pnpm build
   ```

3. **Install and build the frontend (`soroban-quorum-client`):**
   ```bash
   cd soroban-quorum-client
   cp .env.example .env
   pnpm install
   pnpm build
   ```

4. **Start services (separate terminals):**
   ```bash
   # Terminal 1 — API server (http://localhost:3001/health and /ready)
   cd soroban-quorum-server && pnpm dev:api

   # Terminal 2 — Background expiration & reconciliation worker
   cd soroban-quorum-server && pnpm dev:worker

   # Terminal 3 — Web console (http://localhost:5173)
   cd soroban-quorum-client && pnpm dev
   ```

---

## Testing & Verification Commands

### Backend (`soroban-quorum-server/`)
- **Typecheck, Lint, Format & Build:**
  ```bash
  pnpm typecheck && pnpm lint && pnpm format:check && pnpm build
  ```
- **Offline Unit Tests** (`tests/unit/` — Stellar XDR/verifiers & audit hash chain):
  ```bash
  pnpm test:unit
  ```
- **PostgreSQL + Fastify API + Worker Integration Tests** (requires running Postgres on port `5437`):
  ```bash
  pnpm test:integration
  ```
- **Live Stellar Testnet Experiments (`TC-01`–`TC-07`)** (requires running Postgres + Testnet RPC & Friendbot access; uses ephemeral in-memory keys only):
  ```bash
  pnpm test:testnet
  ```

### Frontend (`soroban-quorum-client/`)
- **Typecheck, Format Check, Lint, Unit/Component Tests & Build:**
  ```bash
  pnpm typecheck && pnpm format:check && pnpm lint && pnpm test && pnpm build
  ```
- **Playwright Browser E2E Tests** (requires Playwright browsers installed):
  ```bash
  pnpm test:e2e
  ```

---

## Documentation

Browse the full documentation, specifications, diagrams, and UI/UX wireframes starting at the **[Master Documentation Index](./docs/README.md)**:

- **Product & Scope:** [Product Vision](./docs/PRODUCT_VISION.md) · [PRD](./docs/PRD.md) · [MVP Scope](./docs/MVP_SCOPE.md) · [User Journeys](./docs/USER_JOURNEYS.md) · [Open Decisions](./docs/OPEN_PRODUCT_DECISIONS.md)
- **Engineering, API & Database:** [Architecture](./docs/ARCHITECTURE.md) · [Technical Design](./docs/TECHNICAL_DESIGN.md) · [API Specification](./docs/API_SPECIFICATION.md) · [Database Design](./docs/DATABASE_DESIGN.md) · [Security Model](./docs/SECURITY_MODEL.md)
- **UI/UX Design & Diagrams:** [Design Overview](./docs/design/UI_UX_OVERVIEW.md) · [Page Inventory](./docs/design/PAGE_INVENTORY.md) · [Wireframes](./docs/design/WIREFRAMES.md) · [Engineering Diagrams](./docs/diagrams/README.md)
- **Testing, CI & Roadmap:** [Testing Strategy](./docs/TESTING_STRATEGY.md) · [Traceability Matrix](./docs/REQUIREMENTS_TRACEABILITY.md) · [CI & GitHub Actions](./docs/CI_AND_GITHUB_ACTIONS.md) · [Implementation Roadmap](./docs/IMPLEMENTATION_ROADMAP.md) · [Deployment Guide](./docs/DEPLOYMENT_GUIDE.md)
- **MVP V1 Release Documentation:** [Verification Report](./docs/MVP_V1_VERIFICATION_REPORT.md) · [Security Review](./docs/MVP_V1_SECURITY_REVIEW.md) · [Release Readiness](./docs/MVP_V1_RELEASE_READINESS.md) · [Known Limitations](./docs/MVP_V1_KNOWN_LIMITATIONS.md)

---

## Contributing

Contributions are welcome! Please read [CONTRIBUTING.md](./CONTRIBUTING.md) for development setup, code standards, and the pull request process.

---

## Security

Never commit `.env` files, private keys, or Stellar secret seeds (`S...`). Please report security vulnerabilities privately — see [SECURITY.md](./SECURITY.md), [SECURITY_MODEL.md](./docs/SECURITY_MODEL.md), and [THREAT_MODEL.md](./docs/THREAT_MODEL.md).

---

## License

This project is licensed under the **MIT License** — see the [LICENSE](./LICENSE) file for details.
