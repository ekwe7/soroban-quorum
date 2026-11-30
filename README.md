# Soroban Quorum

Self-hosted, zero-custody multi-party authorization and governance coordination platform for **Stellar Soroban smart accounts** (`OpenZeppelin stellar-accounts`).

> **Phase 1 Status:** Asynchronous Co-Signing Vertical Slice implemented and verified against Docker PostgreSQL (`drizzle-orm`) and live Stellar Testnet (`Protocol 30`). **Phase 2 (Timelock Operations)** is architecturally isolated and scheduled for the next milestone.

---

## Key Properties (Source-Validated Architecture)

- **Zero Private-Key Custody:** PostgreSQL stores **no** secret seeds (`S...`), mnemonics, or private WebAuthn credentials. Fee-payer signing stays external (user-signed envelope or optional OpenZeppelin Relayer Channels endpoint).
- **Frozen Authorization Context:** Commits `(networkPassphrase, contractId, rootInvocationXdr, nonce, signatureExpirationLedger, contextRuleIds, authDigestScheme)` into a SHA-256 `frozen_context_hash` and refuses mutation after partial signatures exist.
- **Canonical Soroban Cryptography:**
  - Protocol 27 `CAP-71` `ADDRESS_V2` preimages (`buildAuthorizationEntryPreimage`).
  - Dual digest scheme resolution (`preimage-v1` for `v0.8.0+`, `legacy-concat` for `v0.7.3` & earlier) checked live via `getContractData(LedgerKeyContractInstance)`.
  - Soroban host-order `ScMap` sorting (`compareScVal`) for `AuthPayload.signers`.
  - Heterogeneous signers: **Ed25519 External**, **Delegated (`G...`) nested `__check_auth` entries**, and **same-`rpId` WebAuthn (`secp256r1`)** with off-chain `origin`, `rpIdHash`, and low-S enforcement.
- **Safe Outer Re-Simulation:** Reloads persisted signatures from PostgreSQL, re-verifies every signature mathematically (never trusting cached DB booleans), and runs `resimulateAndAssemble` with a fresh fee-payer sequence without invalidating signatures.
- **Tamper-Evident Audit Log:** Sequential SHA-256 hash-chained `audit_events` written inside transactional advisory locks.

---

## Repository Layout

```text
soroban-quorum/
├── .github/
│   └── workflows/               # Modular reusable GitHub Actions CI (workflow_call)
│       ├── ci.yml               # Orchestrator & branch-protection gate ("All checks passed")
│       ├── server-ci.yml        # Backend build, typecheck, lint, unit & PostgreSQL 16 integration tests
│       ├── client-ci.yml        # Frontend typecheck, lint & Vite production build
│       └── docs-ci.yml          # Secret hygiene, Markdown link & heading anchor validation
├── soroban-quorum-server/       # Independent Fastify API, Worker, Stellar XDR/RPC & Drizzle DB
│   ├── src/
│   │   ├── config/              # Zod env config & log redaction
│   │   ├── shared/              # Domain types, error hierarchy, Zod DTO schemas
│   │   ├── database/            # Drizzle ORM schema, migrations & pg connection pool
│   │   ├── integrations/        # Stellar XDR/RPC adapters & OpenZeppelin Relayer client
│   │   ├── modules/audit/       # Hash-chained audit event writer
│   │   ├── services/            # Transactional CoSigningService orchestration
│   │   ├── routes/              # Health, smart-accounts, signing-requests endpoints
│   │   ├── workers/             # Ledger expiration & WASM scheme-drift worker
│   │   ├── app.ts               # Fastify app builder
│   │   ├── server.ts            # API HTTP entrypoint
│   │   └── worker.ts            # Standalone worker entrypoint
│   └── tests/
│       ├── unit/                # Offline Stellar XDR/verifiers & audit hash-chain tests
│       ├── integration/         # API+PostgreSQL integration & live Testnet TC-01..TC-07 tests
│       └── fixtures/            # Ephemeral Testnet smart-account deployment fixtures
├── soroban-quorum-client/       # Independent React 19 + Vite 8 operator dashboard
│   └── src/
│       ├── services/            # Typed REST API client
│       ├── types/               # Backend DTO TypeScript types
│       ├── App.tsx              # Phase 1 console prototype
│       └── main.tsx             # React entrypoint
├── infrastructure/
│   └── docker-compose.yml       # PostgreSQL 16 service definition (host port 5437 -> 5432)
├── docs/
│   ├── README.md                # Master Documentation Index
│   ├── design/                  # UI/UX specs, 17-page inventory, 6 user-flows/ & 8 SVG wireframes/
│   ├── diagrams/
│   │   ├── README.md            # Engineering Diagrams Index
│   │   └── png/                 # 8 black-and-white PNG diagrams (ERD, use-case, class & sequences)
│   └── *.md                     # PRD, Architecture, API, DB, Security, Testing, CI & Roadmap specs
├── .gitignore
└── README.md
```

---

## Prerequisites

- **Node.js** `>= 22.12.0` (verified on `v22.22.2`)
- **pnpm** `>= 9.0.0` (verified on `9.15.4`)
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

   # Terminal 2 — Background expiration & scheme-drift worker
   cd soroban-quorum-server && pnpm dev:worker

   # Terminal 3 — Web console (http://localhost:5173)
   cd soroban-quorum-client && pnpm dev
   ```

---

## Testing & Verification Commands

Run inside **`soroban-quorum-server/`**:
- **Build, Typecheck & Lint:**
  ```bash
  pnpm build && pnpm typecheck && pnpm lint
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

Run inside **`soroban-quorum-client/`**:
- **Build, Typecheck & Lint:**
  ```bash
  pnpm build && pnpm typecheck && pnpm lint
  ```

---

## Documentation

Browse the full documentation, specifications, diagrams, and UI/UX wireframes starting at the **[Master Documentation Index](./docs/README.md)**:

- **Product & Scope:** [Product Vision](./docs/PRODUCT_VISION.md) · [PRD](./docs/PRD.md) · [MVP Scope](./docs/MVP_SCOPE.md) · [User Journeys](./docs/USER_JOURNEYS.md) · [Open Decisions](./docs/OPEN_PRODUCT_DECISIONS.md)
- **Engineering, API & Database:** [Architecture](./docs/ARCHITECTURE.md) · [Technical Design](./docs/TECHNICAL_DESIGN.md) · [API Specification](./docs/API_SPECIFICATION.md) · [Database Design](./docs/DATABASE_DESIGN.md) · [Security Model](./docs/SECURITY_MODEL.md)
- **UI/UX Design & Diagrams:** [Design Overview](./docs/design/UI_UX_OVERVIEW.md) · [Page Inventory](./docs/design/PAGE_INVENTORY.md) · [Wireframes](./docs/design/WIREFRAMES.md) · [Engineering Diagrams](./docs/diagrams/README.md)
- **Testing, CI & Roadmap:** [Testing Strategy](./docs/TESTING_STRATEGY.md) · [Traceability Matrix](./docs/REQUIREMENTS_TRACEABILITY.md) · [CI & GitHub Actions](./docs/CI_AND_GITHUB_ACTIONS.md) · [Implementation Roadmap](./docs/IMPLEMENTATION_ROADMAP.md) · [Deployment Guide](./docs/DEPLOYMENT_GUIDE.md)

