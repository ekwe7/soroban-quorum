# Soroban Quorum — MVP V1 Verification Report

**Date:** 2026-12-10  
**Repository:** `/home/ekwe/soroban-quorum`  
**Baseline Commit:** `bb62d738dee9b3184dddfa56a67a0f0a262a353f` (`main` == `origin/main`, PR #65)  
**Verification Scope:** Local dependencies, builds, static checks, isolated disposable PostgreSQL 16 migrations & integration suite, Chromium WebAuthn CDP E2E, backup/restore scripts, and Docker Compose validation.

---

## 1. Summary Verdict

All local, database, integration, E2E, security-regression, and operational-script verification gates **passed** after final edits. Live Stellar Testnet and live hosted OpenZeppelin Relayer execution were **not executed** in this programme and remain explicitly deferred.

---

## 2. Exact Commands & Outcomes

### Backend (`soroban-quorum-server/`)
| Gate | Exact Command | Outcome | Notes |
|---|---|---|---|
| Frozen-lockfile install | `pnpm install --frozen-lockfile` | **PASS** | Lockfile up to date |
| Typecheck | `pnpm typecheck` | **PASS** | `tsc -p tsconfig.typecheck.json --noEmit` |
| Lint | `pnpm lint` | **PASS** | `eslint .` |
| Formatting | `pnpm format:check` | **PASS** | `prettier --check .` |
| Production build | `pnpm build` | **PASS** | `tsc -p tsconfig.json` |
| Unit tests | `pnpm test:unit` | **PASS** | **6 files, 47/47 tests** (`auth-and-config`, `stellar`, `relayer-client`, `testnet-safety-gate`, `worker-logger`, `audit`) |
| DB migrations (disposable PG 16) | `DATABASE_URL=... pnpm db:migrate` (run twice) | **PASS** | Applied `0000_initial.sql` through `0005_relayer_retry_scheduling_and_metrics.sql`; second run reported `Migrations up to date.` |
| Integration tests (disposable PG 16) | `NODE_ENV=test DATABASE_URL=... pnpm test:integration` | **PASS** | **5 files, 66/66 tests** (`api-persistence`, `api-contracts`, `api-day3-operations`, `api-day4-resilience`, `relayer-persistence`) |
| Live Stellar Testnet tests | `pnpm test:testnet` | **NOT RUN** | Deferred (no live Testnet transactions executed) |
| Live Hosted Relayer tests | `relayer-hosted-testnet.test.ts` | **NOT RUN** | Deferred (`RUN_LIVE_RELAYER_TESTS=1` not enabled) |

### Frontend (`soroban-quorum-client/`)
| Gate | Exact Command | Outcome | Notes |
|---|---|---|---|
| Frozen-lockfile install | `pnpm install --frozen-lockfile` | **PASS** | Restored `@playwright/test@1.65.2` from `pnpm-lock.yaml` |
| Typecheck | `pnpm typecheck` | **PASS** | `tsc -p tsconfig.json --noEmit` |
| Lint | `pnpm lint` | **PASS** | `eslint .` |
| Formatting | `pnpm format:check` | **PASS** | `prettier --check .` |
| Unit & Component tests | `pnpm test` | **PASS** | **22 files, 235/235 tests** (Vitest + React Testing Library + jsdom) |
| Production build | `pnpm build` | **PASS** | `tsc -p tsconfig.json --noEmit && vite build` |
| Playwright WebAuthn CDP E2E | `DATABASE_URL=... pnpm test:e2e` | **PASS** | **1 file, 1/1 test** (`webauthn-e2e.spec.ts`, real Chromium CDP virtual authenticator against Fastify API + disposable PG 16) |

### Infrastructure & Operations (`infrastructure/`)
| Gate | Exact Command | Outcome | Notes |
|---|---|---|---|
| Compose config validation | `docker compose -f infrastructure/docker-compose.yml config --quiet && docker compose -f infrastructure/docker-compose.prod.yml config --quiet` | **PASS** | Both dev and prod Compose manifests valid |
| Backup & restore regression | `./infrastructure/scripts/test-backup-restore.sh` | **PASS** | **12/12 assertions passed** (atomic staging, checksum fail-closed, `--confirm-overwrite`, `PGPASSFILE` 0600) |

---

## 3. Defects Resolved During Programme

1. **`soroban-quorum-client/playwright.config.ts` Vite 8 Command Lock Conflict:** Added `--bypass-lock` to the E2E `webServer` `vite --port 5174 --strictPort` command so `pnpm test:e2e` can run cleanly even when a developer has `pnpm dev` active on port `5173`.
2. **Operator Read Endpoint Perimeter Hardening (`soroban-quorum-server/src/routes/`):** Added `operatorAuthHook` to `GET /v1/smart-accounts`, `GET /v1/smart-accounts/:id`, `GET /v1/signing-requests`, `GET /v1/signing-requests/:id/audit`, and `GET /v1/audit` when `OPERATOR_API_TOKEN` is configured, with regression coverage in `tests/integration/api-contracts.test.ts` and updated authenticated test calls in `tests/integration/api-day3-operations.test.ts`.
