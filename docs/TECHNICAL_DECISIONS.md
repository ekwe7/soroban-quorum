# Soroban Quorum — Technical Decisions (ADRs)

**Last Updated:** 2026-11-30  
**Status:** Active ADR Log  
**Scope:** Architecture Decision Records (`ADR-001`–`ADR-007`)

> **Path Note:** `ADR-001` through `ADR-005` retain their original Phase 1 initialization paths (`packages/*`, `apps/*`). As recorded in [`ADR-007`](#adr-007-separation-into-independent-server-client-and-infrastructure-directories), those modules now reside inside `soroban-quorum-server/src/`, `soroban-quorum-client/src/`, and `infrastructure/`.

## ADR-001: ORM Selection — Drizzle ORM (`drizzle-orm` + `pg`) + Deterministic SQL Migrations

- **Context:** The stack mandates PostgreSQL + TypeScript/Node.js with strict transactional locking (`SELECT ... FOR UPDATE`), JSONB/text snapshots, and zero hidden abstraction leakage.
- **Options:** Prisma ORM vs. Drizzle ORM.
- **Decision:** Use **Drizzle ORM + `node-postgres` (`pg`)** paired with explicit SQL migration files (`packages/database/migrations/*.sql`) applied by a lightweight idempotent runner (`packages/database/src/migrate.ts`).
- **Justification:**
  1. Zero native Rust/C query-engine binary downloads or Docker multi-arch friction.
  2. First-class SQL control for `SELECT ... FOR UPDATE` row-level concurrency locks during concurrent partial-signature submission and sequential `audit_events` hash-chain inserts.
  3. Direct 1:1 transparency between TypeScript schema definitions and audited PostgreSQL tables.

## ADR-002: Modular Monolith Over Microservices or Multi-Language Split

- **Context:** Solo-maintainable MVP built around TypeScript/Node/Fastify/PostgreSQL/React.
- **Decision:** Single `pnpm` workspace modular monolith (`apps/api`, `apps/worker`, `apps/web`, `packages/{config,shared,stellar,database}`). No Redis, Kafka, RabbitMQ, or Rust off-chain services.
- **Justification:** Node.js `crypto` supports Ed25519 and P-256 (`secp256r1`) natively, and `@stellar/stellar-sdk@17.4.0` owns canonical Soroban XDR + `CAP-71` preimages + `assembleTransaction`. Splitting into microservices adds operational overhead with zero Phase 1 throughput need.

## ADR-003: Exact Soroban Host-Order Sorting for `AuthPayload.signers`

- **Context:** Soroban host `metered_map::from_map` compares map keys element-wise (`ScValType` discriminant then raw content bytes), whereas naive `ScVal.toXdr()` sorting prefixes variable-length `Bytes` with 4-byte length.
- **Decision:** Implement `compareScVal()` mirroring Soroban host ordering (`smart-account-kit/src/kit/auth-payload.ts:476-534`) inside `packages/stellar`.
- **Justification:** Prevents `InvalidInput` host traps when combining `External` signers with differing key lengths (e.g., 32-byte Ed25519 + 65-byte P-256 WebAuthn).

## ADR-004: Explicit Frozen Authorization Context Snapshot

- **Context:** Changing `signatureExpirationLedger`, `contextRuleIds`, `nonce`, `rootInvocation`, `contractId`, `networkPassphrase`, or `authDigestScheme` silently invalidates prior signatures.
- **Decision:** Hash all 7 fields into `frozen_context_hash` on creation, store read-only `authorization_entries`, and validate hash equality on every signature and assembly operation.

## ADR-005: Off-Chain WebAuthn Origin & `rpIdHash` Enforcement

- **Context:** OpenZeppelin's `webauthn.rs:6-25` does not verify `origin` or `rpIdHash` on-chain.
- **Decision:** Enforce `allowedOrigins` and `sha256(rpId)` off-chain in `packages/stellar` (`verifyWebAuthnSignature`) before storing any WebAuthn proof.

## ADR-006: Clean Phase 2 Timelock Boundary

- **Decision:** Phase 1 implements **zero** Timelock tables, workers, or HTTP routes, while keeping `soroban-quorum-server/src/integrations/stellar/` XDR/simulation/submission primitives contract-agnostic so Phase 2 attaches cleanly alongside `CoSigningService`.

## ADR-007: Separation into Independent Server, Client, and Infrastructure Directories

- **Context:** After completing and verifying Phase 1 inside the initial `pnpm` workspace (`apps/*`, `packages/*`), independent deployment lifecycles, dependency isolation, and clearer layered backend ownership were needed without altering runtime semantics.
- **Decision:** Split the repository into independent `soroban-quorum-server/`, `soroban-quorum-client/`, and `infrastructure/` directories (replacing ADR-002's workspace monorepo packaging while preserving its single-backend modular monolith architecture, zero-custody guarantees, PostgreSQL-only backend boundary, and Phase 1 behavior).
- **Consequences:**
  1. `soroban-quorum-server/` and `soroban-quorum-client/` each own independent `package.json`, `pnpm-lock.yaml`, `node_modules/`, `tsconfig.json`, and `.env` configurations.
  2. Internal `@soroban-quorum/*` workspace package imports inside the backend are replaced with direct modular directory imports (`src/config/`, `src/shared/`, `src/database/`, `src/integrations/`, `src/modules/`, `src/services/`, `src/routes/`, `src/workers/`).
  3. PostgreSQL stays containerised via `infrastructure/docker-compose.yml` (default host port `5437`) and is accessed solely by `soroban-quorum-server/`.
