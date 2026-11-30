# Phase 1 Implementation Report — Soroban Quorum

**Completion Date:** November 30, 2026  
**Milestone:** Independent Project Initialization & First Working Asynchronous Co-Signing Vertical Slice  
**Repository Location:** [`soroban-quorum/`](file:///home/ekwe/soroban-quorum/) (local Git initialized at branch `main`; **unpublished**, zero remote/GitHub repos created)

---

## 1. Executive Summary of Delivered Scope

Phase 1 implemented the narrowed MVP core (**Module A — Asynchronous Co-Signing Vertical Slice**) across a TypeScript/Node.js `pnpm` modular monolith backed by Docker PostgreSQL (`drizzle-orm`) and `@stellar/stellar-sdk@17.4.0`:

- **Implemented & Verified:**
  - Monorepo scaffold (`packages/{config,shared,stellar,database}`, `apps/{api,worker,web}`), strict TypeScript, ESLint, Prettier, Docker Compose Postgres 16, and SQL migrations.
  - Complete 8-table PostgreSQL schema with strict constraints and transactional SHA-256 hash-chained `audit_events`.
  - Canonical Soroban XDR engine: `CAP-71` `ADDRESS_V2` preimages, `preimage-v1` + `legacy-concat` dual digest resolution, host-order `compareScVal` `AuthPayload.signers` sorting, off-chain Ed25519 / Delegated `G...` nested `__check_auth` / WebAuthn P-256 verification (with off-chain `origin` + `rpIdHash` + low-S checks), `WALLET_MUTATION_FUNCTIONS` guardrails, and `resimulateAndAssemble`.
  - Complete 12-step vertical slice across Fastify REST endpoints, background expiration/WASM-drift worker, and a minimal React operator UI.
- **Explicitly Excluded / Deferred (Per Locked MVP Scope):**
  - **Module B (`TimelockController`):** Not implemented in Phase 1; boundary preserved in [docs/ARCHITECTURE.md](file:///home/ekwe/soroban-quorum/docs/ARCHITECTURE.md) and [docs/DOMAIN_MODEL.md](file:///home/ekwe/soroban-quorum/docs/DOMAIN_MODEL.md).
  - Global Schema-2 indexer, Mercury replacement, `SocialRecovery` watchdog, and private-key storage.

---

## 2. Installed & Verified Package Versions (From `pnpm-lock.yaml`)

- Runtime / Toolchain: Node `v22.22.2`, pnpm `9.15.4`, TypeScript `6.0.3`, Vitest `5.1.2`, ESLint `10.16.0`, Prettier `3.10.1`, `tsx` `4.23.15`
- Blockchain & Web: `@stellar/stellar-sdk` `17.4.0`, `fastify` `5.12.8`, `@fastify/cors` `11.4.3`, `zod` `4.6.7`, `drizzle-orm` `0.45.4`, `pg` `8.23.1`, `pino` `10.4.0`, `react` `19.3.1`, `react-dom` `19.3.1`, `vite` `8.4.0`

---

## 3. Verified Execution & Test Results (Actual Observed Outputs)

### A. Build, Typecheck, Lint & Unit Tests

- `pnpm build` (all 7 packages/apps including Vite React bundle): **PASSED** (`exit 0`)
- `pnpm typecheck` (`tsc --noEmit` across all workspaces): **PASSED** (`exit 0`)
- `pnpm lint` (`eslint .`): **PASSED** (`0` errors)
- `pnpm test:unit`: **PASSED** (`2` test files, `7 / 7` tests passed):
  - [`packages/stellar/src/stellar.test.ts`](file:///home/ekwe/soroban-quorum/packages/stellar/src/stellar.test.ts) (`6/6`): Host-order `compareScVal`, `preimage-v1` vs `legacy-concat` + Ed25519 verification, WebAuthn P-256 + `origin`/`rpIdHash` rejection, nested `Delegated G...` verification + expiry, `WALLET_MUTATION_FUNCTIONS` + `ADDRESS_WITH_DELEGATES` rejection, simulated tx extraction & `frozenContextHash` sensitivity.
  - [`packages/database/src/audit.test.ts`](file:///home/ekwe/soroban-quorum/packages/database/src/audit.test.ts) (`1/1`): SHA-256 audit hash-chain verification & tamper detection.

### B. PostgreSQL, Migrations, API & Worker Runtime Verification

- **Docker Compose Postgres 16:** Local port `5432` was already occupied on this host, so `.env` configured `POSTGRES_PORT=5437`; container `soroban-quorum-postgres` reached **Healthy** state (`docker compose up -d postgres --wait`).
- **Migrations (`pnpm db:migrate`):** Applied [`0000_initial.sql`](file:///home/ekwe/soroban-quorum/packages/database/migrations/0000_initial.sql) cleanly (`exit 0`), creating all 8 domain tables + `_quorum_migrations`.
- **PostgreSQL + API + Worker Integration Test (`pnpm test:integration`):** **PASSED** (`1/1` full end-to-end integration test in [`tests/integration/api-persistence.test.ts`](file:///home/ekwe/soroban-quorum/tests/integration/api-persistence.test.ts), `3208ms`):
  - Verified Smart Account registration, mutation blocking, frozen-hash enforcement, 3-session persistence across Ed25519 + WebAuthn + Delegated `G...`, canonical `AuthPayload` assembly (`2` auth entries), zero-trust detection of direct PostgreSQL `collected_signatures` row tampering (`422 AUTHORIZATION_INTEGRITY_ERROR`), idempotent worker expiration, and global audit hash-chain integrity.
- **API & Worker Startup Smoke Checks:**
  - `node apps/api/dist/server.js` -> `GET /health` returned `{"status":"ok","service":"soroban-quorum-api",...}` and `GET /ready` returned `{"status":"ready","database":"ok","rpcLatestLedger":6004467}`.
  - `WORKER_RUN_ONCE=true node apps/worker/dist/index.js` -> executed against live Testnet RPC (`"latestLedger": 6004453`, `"msg": "Worker tick complete"`, `exit 0`).

### C. Live Stellar Testnet Experiments (`pnpm test:testnet`, Protocol 30)

Executed [`tests/integration/testnet-experiments.test.ts`](file:///home/ekwe/soroban-quorum/tests/integration/testnet-experiments.test.ts) against live `https://soroban-testnet.stellar.org` + Friendbot using canonical OpenZeppelin WASMs and **ephemeral in-memory keys** (`6 / 6` Vitest tests, covering **`TC-01` through `TC-07`**, `Duration 95.14s`, `exit 0`):

- **Deployed `v0.8.0` SmartAccount (`c514d35e...`, `preimage-v1`, `SimpleThreshold=2`):**
  - Contract ID: `CCVB7HQHIQNTSZOEB4FWLDGXGMD3MRM5J22GX7IJK3QLK22FLZKV74S5`
  - Deploy Tx Hash: `eb55a5f0f9ab39d629bc56a9a11f0569e05b29f069c433b7bfdd201f904e6508` (Ledger `6004556`)

| Experiment | Scenario Verified Live on Testnet | Result | On-Chain Evidence / Observed Output |
|---|---|---|---|
| **TC-01** | Async `Ed25519` + `Ed25519` across separate sessions + `FeePayer` sequence advance (`+5`) mid-signing + `resimulateAndAssemble` | **PASS** | Fee-payer bump tx `027b4c2f043d6d7406c03565b2a54cbc70a8d5e4a47d1a7752778ba37bd1d2d3`; executed tx `3e915b653498efbb358dea854182864f818235861f59a937433aacff8045f354` (Ledger `6004560`) |
| **TC-02** | Mixed software **WebAuthn P-256** (`localhost` `rpId`) + **Delegated `G...`** across separate sessions + `resimulateAndAssemble` | **PASS** | Executed tx `2d5bde6f7a12b3b8c5b63d22602c7795bdae8eea507ae8b8eaeca4f847d1c453` (Ledger `6004562`) |
| **TC-03 & TC-07** | Mutated `signatureExpirationLedger` (`TC-03`) and mutated `context_rule_ids` (`TC-07`) after signing | **PASS** | Both rejected off-chain (`HTTP 422`); corrupted `[1]` rule payload rejected by live Testnet `simulateTransaction` |
| **TC-04** | Mid-proposal upgrade of `v0.7.3` (`203e2970...`, `legacy-concat`) SmartAccount -> `v0.8.0` (`c514d35e...`, `preimage-v1`) | **PASS** | Contract `CD6TMBZJLIQUC5S2QFL5R7NZAVHH2YBAEGQ7BDN3LKTC2Q2ETM2OVOYF`; upgrade tx `76e32709123ba29f7795a49b2184e799eee2656be3837a0c7c2d5bb008dfa3d0`; worker automatically transitioned pending request to `INVALIDATED` |
| **TC-05** | Expired `signatureExpirationLedger` enforced after live ledger progression | **PASS** | Expired at `6004569`, observed live at `6004570` (`HTTP 410`) |
| **TC-06** | Cross-origin WebAuthn assertion (`https://phishing.otherdomain.com` under `localhost` `rpId`) | **PASS (Server) / Browser `UNVERIFIED`** | Off-chain `verifyWebAuthnSignature` rejected with `HTTP 422`; real browser DOM `navigator.credentials.get` cross-origin UX remains `UNVERIFIED` in headless Node |

---

## 4. Constructor Discovery During Testnet Execution

Canonical deployed `multisig-account-example` WASM artifacts (`v0.7.3` `203e2970...` and `v0.8.0` `c514d35e...`) accept **two** constructor arguments (`signers: Vec<Signer>, policies: Map<Address, Val>`), whereas `OpenZeppelin/stellar-contracts` `main` later added a leading `name: String` parameter. Passing 3 arguments returned `HostError: Error(Context, InvalidAction)`; aligning [`tests/fixtures/testnet-smart-account.ts`](file:///home/ekwe/soroban-quorum/tests/fixtures/testnet-smart-account.ts) to the deployed 2-argument ABI resolved deployment cleanly.

---

## 5. Honest `UNVERIFIED` Boundaries & Open Technical Risks

1. **Real Browser WebAuthn & Freighter/Varial Extension Flows (`UNVERIFIED`):** `TC-02` and `TC-06` proved Testnet contract acceptance and server-side rejection using real P-256 software WebAuthn assertions and `authorizeEntry` `Ed25519` delegations, **not** an interactive Chromium DOM passkey ceremony or Varial wallet extension popup. Note also [`apps/web/src/App.tsx`](file:///home/ekwe/soroban-quorum/apps/web/src/App.tsx) currently implements read/inspect/re-simulate UI; browser-native WebAuthn `navigator.credentials.get` and Varial `signAuthEntry` button handlers should be completed in Playwright during Phase 1.5 / Phase 2.
2. **External OpenZeppelin Relayer Submission (`UNVERIFIED`):** `OpenZeppelinRelayerClient` is wired and configurable via `RELAYER_URL` + `RELAYER_API_KEY`, **but** was not executed against a live hosted Relayer Channels endpoint because no relayer API credentials were provisioned.
3. **Default Port 5432 vs Custom `POSTGRES_PORT`:** On machines with existing PostgreSQL services on `5432`, operators must configure `POSTGRES_PORT` and `DATABASE_URL` in `.env` (verified with `5437`).

---

## 6. Recommended Next Milestone

1. **Browser Wallet & Passkey Integration E2E:** Wire Freighter/Varial (`@stellar/varial-sdk` SEP-43 `signAuthEntry`) and browser WebAuthn `navigator.credentials.get` signing buttons directly in `apps/web` and verify with Playwright.
2. **Phase 2 — Timelock Operations Module (Module B):** Implement `timelock_controllers` & `timelock_operations` persistence, hybrid event + `TimelockStorageKey::OperationLedger` RPC reconciliation, `keccak256`-verified manual calldata import, `predecessor` dependency visualization, and `CustomAccountInterface::__check_auth` self-administration routed through `CoSigningService`.
