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
├── apps/
│   ├── api/                 # Fastify REST API + CoSigningService
│   ├── worker/              # Ledger expiration & WASM scheme-drift monitor
│   └── web/                 # React + Vite operator dashboard
├── packages/
│   ├── config/              # Zod env config & log redaction
│   ├── shared/              # Domain types, error hierarchy, Zod DTO schemas
│   ├── stellar/             # Soroban XDR, AuthPayload, Verifiers, RPC & Relayer adapters
│   └── database/            # Drizzle ORM schema, migrations, hash-chained audit helper
├── tests/
│   ├── fixtures/            # Ephemeral Testnet smart-account deployment fixtures
│   └── integration/         # API + PostgreSQL integration & Testnet TC-01..TC-07 tests
└── docs/                    # Architecture, Domain Model, Security Model, ADRs & Phase 1 Report
```

---

## Prerequisites

- **Node.js** `>= 22.12.0` (verified on `v22.22.2`)
- **pnpm** `>= 9.0.0` (verified on `9.15.4`)
- **Docker & Docker Compose** (PostgreSQL 16)

---

## Quick Start

1. **Install dependencies and configure environment:**
   ```bash
   cp .env.example .env
   pnpm install
   ```
   > **Port note:** If port `5432` is already bound on your host, set `POSTGRES_PORT=5437` and update `DATABASE_URL` in `.env` accordingly before starting Docker Compose.

2. **Start PostgreSQL and run migrations:**
   ```bash
   docker compose up -d postgres --wait
   pnpm db:migrate
   ```

3. **Build all workspaces:**
   ```bash
   pnpm build
   ```

4. **Start services (separate terminals):**
   ```bash
   pnpm dev:api
   pnpm dev:worker
   pnpm dev:web
   ```
   - API health: `http://localhost:3001/health` and `http://localhost:3001/ready`
   - Web Console: `http://localhost:5173`

---

## Testing Commands

- **Typecheck & Lint:**
  ```bash
  pnpm typecheck
  pnpm lint
  ```
- **Offline Unit Tests** (`packages/stellar` & `packages/database`):
  ```bash
  pnpm test:unit
  ```
- **PostgreSQL + Fastify API + Worker Integration Tests** (requires running Postgres):
  ```bash
  pnpm test:integration
  ```
- **Live Stellar Testnet Experiments (`TC-01`–`TC-07`)** (requires running Postgres + Testnet RPC & Friendbot access; uses ephemeral in-memory keys only):
  ```bash
  pnpm test:testnet
  ```
