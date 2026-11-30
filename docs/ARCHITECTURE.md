# Soroban Quorum — System Architecture

## Topology: Independent Server, Client, and Infrastructure Applications

Soroban Quorum separates the backend runtime, frontend console, and containerised database infrastructure into independently installed and maintained directories, while preserving a clean TypeScript/Node.js modular monolith inside `soroban-quorum-server/`. No Redis, Kafka, RabbitMQ, Kubernetes, or microservice split is introduced in Phase 1.

```text
soroban-quorum/
├── soroban-quorum-server/
│   ├── src/
│   │   ├── config/          # Zod environment validation & secret-safe log redaction
│   │   ├── shared/          # Shared types, error hierarchy, Zod DTO schemas
│   │   ├── database/        # Drizzle ORM schema, PostgreSQL pool & SQL migrations
│   │   ├── integrations/    # Stellar XDR/RPC/verifier core & OpenZeppelin Relayer client
│   │   ├── modules/audit/   # Transactional SHA-256 hash-chained audit writer
│   │   ├── services/        # CoSigningService orchestration
│   │   ├── routes/          # Fastify REST API routes
│   │   ├── workers/         # Expiration & WASM scheme-drift monitor
│   │   ├── app.ts           # Fastify application factory
│   │   ├── server.ts        # API entrypoint
│   │   └── worker.ts        # Standalone worker entrypoint
│   └── tests/
│       ├── unit/            # Stellar XDR/verifier & audit hash-chain tests
│       ├── fixtures/        # Ephemeral Testnet deployment helpers (never imported by src/)
│       └── integration/     # API + PostgreSQL integration & live Testnet TC-01..TC-07 tests
├── soroban-quorum-client/
│   └── src/
│       ├── types/           # Backend API response/request types
│       ├── services/        # HTTP API client
│       ├── App.tsx          # React + Vite operator dashboard
│       └── main.tsx
├── infrastructure/
│   └── docker-compose.yml   # Standalone PostgreSQL 16 container config (host port 5437)
└── docs/
```

## Runtime Boundaries

1. **Zero-Trust Domain Core vs. Thin Adapters:**
   - `soroban-quorum-server/src/integrations/stellar/` contains pure Soroban XDR, `AuthDigestPreimage`, `compareScVal` host sorting, off-chain Ed25519 / WebAuthn / Delegated verification, and RPC `resimulateAndAssemble` wrappers. It never accesses PostgreSQL or HTTP state.
   - `soroban-quorum-server/src/database/` and `src/modules/audit/` own the schema, migrations, and hash-chained `audit_events` writer. They never import Stellar private keys or network transports.
   - `soroban-quorum-server/src/services/` and `src/routes/` coordinate DB transactions (`SELECT ... FOR UPDATE` on `signing_requests`), call the Stellar integration modules for cryptographic & RPC verification, and never rely on unverified client payloads.
   - `soroban-quorum-server/src/workers/` runs idempotent periodic checks against `getLatestLedger()` and registered `SmartAccount` live WASM hashes.
   - PostgreSQL is strictly backend-only; `soroban-quorum-client/` communicates exclusively over HTTP REST with `soroban-quorum-server/`.
2. **Prepared Phase 2 Timelock Boundary:**
   - Timelock tables, event pollers, and routes are **NOT** implemented in Phase 1.
   - `soroban-quorum-server/src/integrations/stellar/` exposes reusable `Invocation` / `resimulateAndAssemble` / `RPC` primitives so Phase 2 can layer a dedicated `timelock` service & routes cleanly beside `CoSigningService` without coupling.
3. **Zero Private-Key Custody:**
   - Neither PostgreSQL nor any production backend module stores user secret keys (`S...`), seed phrases, or WebAuthn private credentials.
   - Transaction fee-payer signing happens outside the persistent database (user-submitted signed fee-payer XDR or an external OpenZeppelin Relayer endpoint).
