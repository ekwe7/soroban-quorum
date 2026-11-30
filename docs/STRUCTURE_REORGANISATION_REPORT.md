# Soroban Quorum — Safe Structure Reorganisation Report

## 1. Objective & Outcome

Reorganised `soroban-quorum/` from a `pnpm` workspace monorepo (`apps/*`, `packages/*`, root `tests/`, root `docker-compose.yml`) into independently installable and maintainable backend, frontend, and infrastructure directories without removing Phase 1 functionality or introducing unrequested Phase 2 features.

## 2. Before & After Repository Layout

### Before (Monorepo)
- `apps/api/` — Fastify REST API & `CoSigningService`
- `apps/worker/` — Ledger expiration & WASM drift monitor
- `apps/web/` — React + Vite dashboard
- `packages/{config,shared,stellar,database}/` — Shared internal `@soroban-quorum/*` packages
- `tests/{fixtures,integration}/` — Integration & live Testnet tests
- `docker-compose.yml`, `package.json`, `pnpm-workspace.yaml`, `pnpm-lock.yaml`, `tsconfig.base.json`, `.env`, `.env.example`

### After (Independent Sub-Projects)
```text
soroban-quorum/
├── soroban-quorum-server/       # Independent Node.js/TypeScript backend & tests
│   ├── src/
│   │   ├── config/              # from packages/config
│   │   ├── shared/              # from packages/shared
│   │   ├── database/            # from packages/database (schema, connection, migrations)
│   │   ├── modules/audit/       # from packages/database/src/audit.ts
│   │   ├── integrations/
│   │   │   ├── stellar/         # from packages/stellar (auth-digest, auth-payload, delegated, verifier, rpc)
│   │   │   └── openzeppelin/    # from packages/stellar/src/relayer-client.ts
│   │   ├── services/            # CoSigningService (from apps/api)
│   │   ├── routes/              # health, smart-accounts, signing-requests (from apps/api)
│   │   ├── workers/             # expiration-worker (from apps/worker)
│   │   ├── app.ts               # from apps/api
│   │   ├── server.ts            # from apps/api
│   │   └── worker.ts            # from apps/worker
│   ├── tests/
│   │   ├── unit/                # stellar.test.ts, audit.test.ts
│   │   ├── fixtures/            # testnet-smart-account.ts
│   │   └── integration/         # api-persistence.test.ts, testnet-experiments.test.ts
│   ├── package.json             # independent dependencies & scripts
│   ├── pnpm-lock.yaml           # independent lockfile (--ignore-workspace)
│   └── tsconfig.json / tsconfig.typecheck.json / eslint.config.mjs / vitest.config.ts / .env.example
├── soroban-quorum-client/       # Independent React + Vite frontend (HTTP REST only)
│   ├── src/
│   │   ├── types/api.ts
│   │   ├── services/api.ts
│   │   ├── App.tsx
│   │   └── main.tsx
│   ├── package.json             # independent React + Vite dependencies & scripts
│   ├── pnpm-lock.yaml           # independent lockfile (--ignore-workspace)
│   └── index.html / tsconfig.json / vite.config.ts / eslint.config.mjs / .env.example
├── infrastructure/
│   └── docker-compose.yml       # PostgreSQL 16 container (default host port 5437 -> 5432)
├── docs/                        # Updated Architecture, Project Overview, ADRs (ADR-007) & this report
├── .gitignore
└── README.md
```

## 3. Preserved Behaviour & Only Source Adjustment

- All Phase 1 domain logic, cryptography (`CAP-71` `ADDRESS_V2` preimages, `preimage-v1` / `legacy-concat` schemes, host-order `compareScVal`, off-chain Ed25519 / WebAuthn / Delegated verifiers, safe `resimulateAndAssemble`), Drizzle schema & SQL migrations (`0000_initial.sql`), SHA-256 hash-chained `audit_events`, worker checks, and React dashboard were migrated intact.
- PostgreSQL remains strictly backend-only on preserved host port `5437` (`soroban-quorum-postgres`).
- Internal `@soroban-quorum/*` package imports were converted to clean relative module imports (`src/` and `tests/`).
- **Single Type-Guard Adjustment:** Including `tests/` under `soroban-quorum-server/tsconfig.typecheck.json` surfaced an un-narrowed union access on `rawEntry.credentials.addressV2` in `soroban-quorum-server/tests/integration/testnet-experiments.test.ts` (line 508). Added an explicit `if (rawEntry.credentials.type !== "sorobanCredentialsAddressV2")` runtime/type guard without changing test behaviour.

## 4. Verification Summary (All Run From New Layout)

### Infrastructure & Database (`infrastructure/docker-compose.yml`)
- `docker compose -f infrastructure/docker-compose.yml up -d postgres --wait`: exited `0` (`Container soroban-quorum-postgres Healthy`, host port `5437`).
- `cd soroban-quorum-server && pnpm db:migrate`: exited `0` (`Migrations up to date.`).

### Backend (`soroban-quorum-server/`) — Verified Again After Legacy Removal
- `pnpm build` (`tsc -p tsconfig.json`): **PASSED** (`exit 0`).
- `pnpm typecheck` (`tsc -p tsconfig.typecheck.json --noEmit`): **PASSED** (`exit 0`).
- `pnpm lint` (`eslint .`): **PASSED** (`exit 0`).
- `pnpm test:unit` (`vitest run tests/unit`): **PASSED** (`2` test files, `7/7` tests passed — `tests/unit/stellar.test.ts` `6/6`, `tests/unit/audit.test.ts` `1/1`).
- `pnpm test:integration` (`vitest run tests/integration/api-persistence.test.ts`): **PASSED** (`1` test file, `1/1` test passed against Docker PostgreSQL on port `5437`).

### Runtime Smoke & Live Testnet Checks (New Structure)
- API HTTP startup (`node dist/server.js`): `GET http://127.0.0.1:3001/health` returned `200` (`{"status":"ok","service":"soroban-quorum-api",...}`) and `GET http://127.0.0.1:3001/ready` returned `200` (`{"status":"ready","database":"ok","rpcLatestLedger":6005010}`).
- Worker single tick (`WORKER_RUN_ONCE=true node dist/worker.js`): exited `0` (`"msg":"Worker tick complete"`, `"latestLedger":6005020`).
- Live Stellar Testnet (`pnpm test:testnet`): **PASSED** (`1` test file, `6/6` tests passed in `91.2s`):
  - Ephemeral `v0.8.0` SmartAccount deployed: `CDDCWYSGFWLYOB6YWNUUKT6RW7T6KKPTC6UIYDKRGCFBOJ3GM6PLVXQU` (tx `8125522069e22801081da00a755867e8b9599e32f26322c4d810e591e1d82960`, ledger `6005032`).
  - `TC-01` (Async Ed25519 + Ed25519 + FeePayer seq bump): `f355738a7dff7b12fa1cad400382afff0f12d327691af3217102c04e31651631` (ledger `6005036`).
  - `TC-02` (Mixed WebAuthn P-256 + Delegated `G...`): `312c1fa46bfb0a56c34aceb1373432b65c5dcc908cee30a169d946630cb3d83c` (ledger `6005038`).
  - `TC-03` & `TC-07`: Mutated `signatureExpirationLedger` and `context_rule_ids` rejected off-chain and in simulation.
  - `TC-04`: Upgrade drift detection (`v0.7.3` -> `v0.8.0`) on `CAJIBDPKE66IIFNEKRXLTZMKS42JDCVPADTFTT5Y5O4LOUU4T227VFXJ` (upgrade tx `8b0f0614ed432a35a508a291312de7a6a1f4a76e274f4592fcdea6f811862cd2`).
  - `TC-05`: Expired `signatureExpirationLedger` (`6005045` vs `6005046`) blocked.
  - `TC-06`: Mismatched `rpId`/origin WebAuthn assertion rejected off-chain.

### Frontend (`soroban-quorum-client/`) — Verified Again After Legacy Removal
- `pnpm build` (`tsc -p tsconfig.json --noEmit && vite build`): **PASSED** (`dist/index.html`, `dist/assets/index-Lm8Ey7cH.js`, `0` errors).
- `pnpm typecheck`: **PASSED** (`exit 0`).
- `pnpm lint`: **PASSED** (`exit 0`).
- Vite dev startup check: `pnpm exec vite --host 127.0.0.1 --port 5179 --strictPort` served HTTP `200` (`<!doctype html>`); explicit test port `5179` was used because default port `5173` was already bound on the host during verification.

## 5. Unverified / Out-of-Scope Boundaries (Unchanged from Phase 1)

- Interactive Chromium browser DOM `navigator.credentials.get` WebAuthn prompt and browser wallet extension flows (`Freighter` / `Varial`) remain **UNVERIFIED** (no browser E2E runner in Phase 1).
- Live external OpenZeppelin Relayer Channels HTTP submission remains **UNVERIFIED** (`relayerUrl: null` in local `.env`).
