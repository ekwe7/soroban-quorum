# Soroban Quorum — System Architecture

**Last Updated:** 2026-11-30  
**Status:** Active Architecture Specification  
**Scope:** Independent Server, Client, and Infrastructure Topology for Phase 1; Phase 2 Boundary Only

---

## 1. Purpose

This document describes the runtime topology, workspace layout, module responsibility boundaries, and dependency rules of **Soroban Quorum**.

Related diagrams: [Backend Class & Component Architecture](./diagrams/png/class-backend-architecture.png), [UML Use-Case Diagram](./diagrams/png/use-case-diagram.png), [Engineering Diagrams Index](./diagrams/README.md).

---

## 2. Topology: Independent Server, Client, and Infrastructure Applications

Soroban Quorum separates the backend runtime, frontend console, and containerised database infrastructure into independently installed and maintained directories, while preserving a cohesive TypeScript/Node.js modular monolith inside `soroban-quorum-server/`. No Redis, Kafka, RabbitMQ, Kubernetes, or microservice split is introduced in Phase 1.

```text
soroban-quorum/
├── soroban-quorum-server/       # Independent Fastify API, Worker, Stellar XDR/RPC & Drizzle DB
│   ├── src/
│   │   ├── config/              # Zod env validation & secret-safe log redaction
│   │   ├── shared/              # Domain types, QuorumError hierarchy, Zod DTO schemas
│   │   ├── database/            # Drizzle ORM schema, pg pool (max: 10) & SQL migrations
│   │   ├── integrations/
│   │   │   ├── stellar/         # XDR preimages, AuthPayload, verifiers, delegated auth, RPC
│   │   │   └── openzeppelin/    # Optional OpenZeppelin Relayer HTTP adapter
│   │   ├── modules/audit/       # Transactional SHA-256 hash-chained audit writer
│   │   ├── services/            # CoSigningService transactional orchestration
│   │   ├── routes/              # Fastify REST routes (health, smart-accounts, signing-requests)
│   │   ├── workers/             # Expiration sweep & WASM scheme-drift monitor
│   │   ├── app.ts               # Fastify app builder & error handler
│   │   ├── server.ts            # API HTTP entrypoint (port 3001)
│   │   └── worker.ts            # Standalone worker entrypoint (WORKER_RUN_ONCE support)
│   └── tests/
│       ├── unit/                # Offline Stellar crypto & audit hash-chain tests
│       ├── fixtures/            # Ephemeral Testnet smart-account deployment fixtures
│       └── integration/         # Postgres + Fastify integration & live Testnet TC-01..TC-07
├── soroban-quorum-client/       # Independent React 19 + Vite 8 operator dashboard (port 5173)
│   └── src/
│       ├── types/api.ts         # Backend API response/request types
│       ├── services/api.ts      # Fetch-based REST client
│       ├── App.tsx              # Current single-view Phase 1 prototype (see docs/design/)
│       └── main.tsx
├── infrastructure/
│   └── docker-compose.yml       # Standalone PostgreSQL 16 service (host port 5437 -> 5432)
└── docs/                        # Specifications, UI/UX design, B&W PNG diagrams & reports
```

---

## 3. Module Responsibility & Dependency Matrix

| Module | Location | Primary Responsibility | Allowed Dependencies | Forbidden Dependencies |
|---|---|---|---|---|
| **Config & Shared** | `soroban-quorum-server/src/{config,shared}` | Env parsing, redaction, DTO types, Zod schemas, `QuorumError` | `dotenv`, `zod` | DB pool, RPC network, HTTP frameworks |
| **Stellar Integration** | `soroban-quorum-server/src/integrations/stellar` | `CAP-71` digests, `compareScVal`, off-chain Ed25519/WebAuthn/Delegated verification, RPC adapter | `@stellar/stellar-sdk`, Node `crypto`, `shared` | PostgreSQL, Drizzle, Fastify HTTP |
| **OpenZeppelin Adapter** | `soroban-quorum-server/src/integrations/openzeppelin` | Optional HTTP forwarding of `{ func, auth }` to Relayer Channels | `fetch`, `shared` | PostgreSQL, private keys |
| **Database & Audit** | `soroban-quorum-server/src/{database,modules/audit}` | Postgres pool, Drizzle schema, SQL migrations, `audit_events` SHA-256 chain & advisory lock | `drizzle-orm`, `pg`, `config`, `shared`, Node `crypto` | Fastify routes, Stellar RPC, secret keys |
| **Service Layer** | `soroban-quorum-server/src/services` | Transactional `CoSigningService` workflows (`FOR UPDATE`), frozen context & verification orchestration | `database`, `modules/audit`, `integrations/*`, `config`, `shared` | UI rendering, direct DOM/wallet APIs |
| **HTTP Routes & App** | `soroban-quorum-server/src/{routes,app.ts,server.ts}` | Request parsing, Zod validation, `@fastify/cors`, error serialization | `fastify`, `@fastify/cors`, `services`, `database`, `integrations/stellar` | Direct SQL without service/health boundary |
| **Background Worker** | `soroban-quorum-server/src/{workers,worker.ts}` | Periodic `EXPIRED` request sweeps (`SKIP LOCKED`) & WASM scheme-drift `INVALIDATED` sweeps | `database`, `modules/audit`, `integrations/stellar`, `config` | HTTP listeners, private keys |
| **Web Client** | `soroban-quorum-client/src/` | Operator inspection UI, future browser WebAuthn & Freighter/Varial SEP-43 signing | `react`, `react-dom`, browser APIs, HTTP REST (`VITE_API_BASE_URL`) | PostgreSQL direct access, backend secrets |

---

## 4. Runtime Boundaries & Phase 2 Readiness

1. **PostgreSQL Backend-Only Isolation:** Only `soroban-quorum-server` processes (API + Worker) connect to PostgreSQL (`127.0.0.1:5437` default). `soroban-quorum-client` interacts exclusively with the Fastify HTTP API.
2. **Zero Private-Key Custody:** Neither PostgreSQL nor any backend module holds `S...` seeds, mnemonics, or WebAuthn private credentials. Fee-payer signing remains external (user-signed XDR or optional external Relayer).
3. **Prepared Phase 2 Timelock Boundary:** Phase 1 implements **zero** Timelock tables, workers, or HTTP routes. Pure XDR, simulation, and RPC primitives in `src/integrations/stellar/` remain contract-agnostic so Phase 2 can add dedicated `timelock` tables/services/routes without rewriting Phase 1. See [UML Use-Case Diagram](./diagrams/png/use-case-diagram.png).
