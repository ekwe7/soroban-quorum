# Soroban Quorum — System Architecture

## Topology: Modular Monolith

Soroban Quorum uses a **TypeScript/Node.js modular monolith** packaged as a `pnpm` workspace and deployed with Docker Compose + PostgreSQL. No Redis, Kafka, RabbitMQ, Kubernetes, or microservice split is introduced in Phase 1.

```text
soroban-quorum/
├── apps/
│   ├── api/        # Fastify HTTP REST API & transactional co-signing orchestration
│   ├── worker/     # Background ledger monitor (expiration sweeps, WASM scheme drift checks)
│   └── web/        # React + Vite operator dashboard
├── packages/
│   ├── config/     # Zod environment validation & secret-safe log redaction
│   ├── shared/     # Shared types, error hierarchy, Zod DTO schemas
│   ├── stellar/    # Stellar SDK / Soroban XDR, AuthPayload, Verifiers, RPC & Relayer adapters
│   └── database/   # Drizzle ORM schema, PostgreSQL pool, SQL migrations, hash-chained audit helper
└── tests/
    ├── fixtures/   # Ephemeral Testnet deployment helpers (never imported by production code)
    └── integration/# API + PostgreSQL integration & live Testnet TC-01..TC-07 tests
```

## Runtime Boundaries

1. **Zero-Trust Domain Core vs. Thin Adapters:**
   - `packages/stellar` contains pure Soroban XDR, `AuthDigestPreimage`, `compareScVal` host sorting, off-chain Ed25519 / WebAuthn / Delegated verification, and RPC `resimulateAndAssemble` wrappers. It never accesses PostgreSQL or HTTP state.
   - `packages/database` owns the schema, migrations, and hash-chained `audit_events` writer. It never imports Stellar private keys or network transports.
   - `apps/api` coordinates DB transactions (`SELECT ... FOR UPDATE` on `signing_requests`), calls `packages/stellar` for cryptographic & RPC verification, and never relies on unverified client payloads.
   - `apps/worker` runs idempotent periodic checks against `getLatestLedger()` and registered `SmartAccount` live WASM hashes.
2. **Prepared Phase 2 Timelock Boundary:**
   - Timelock tables, event pollers, and routes are **NOT** implemented in Phase 1.
   - `packages/stellar` exposes reusable `Invocation` / `resimulateAndAssemble` / `RPC` clients so Phase 2 can layer a dedicated `timelock` service & routes cleanly beside `CoSigningService` without coupling.
3. **Zero Private-Key Custody:**
   - Neither PostgreSQL nor any production backend module stores user secret keys (`S...`), seed phrases, or WebAuthn private credentials.
   - Transaction fee-payer signing happens outside the persistent database (user-submitted signed fee-payer XDR or an external OpenZeppelin Relayer endpoint).
