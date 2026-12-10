# Soroban Quorum — MVP V1 Release Readiness

**Date:** 2026-12-10  
**Release Decision:** **`MVP V1 READY WITH DOCUMENTED LIMITATIONS`**

---

## 1. Readiness Gate Summary

| Gate | Status | Evidence |
|---|---|---|
| Backend Build, Typecheck, Lint, Format | **PASS** | `pnpm typecheck`, `pnpm lint`, `pnpm format:check`, `pnpm build` |
| Backend Unit Tests | **PASS** | `pnpm test:unit` — 6 files, 47/47 passed |
| Database Migrations & Integration Tests | **PASS** | 6 migrations (`0000`–`0005`) idempotent; `pnpm test:integration` — 5 files, 66/66 passed on isolated PG 16 |
| Frontend Build, Typecheck, Lint, Format | **PASS** | `pnpm install --frozen-lockfile`, `pnpm typecheck`, `pnpm lint`, `pnpm format:check`, `pnpm build` |
| Frontend Unit & Component Tests | **PASS** | `pnpm test` — 22 files, 235/235 passed |
| Playwright Chromium WebAuthn CDP E2E | **PASS** | `pnpm test:e2e` — 1/1 passed against live Fastify API + Vite + disposable PG 16 |
| Security Hardening | **PASS** | `OPERATOR_API_TOKEN` enforced on operator mutations, metrics, and operator read routes (`SEC-V1-01`) |
| Deployment & Backup/Restore Config | **PASS** | `docker compose config` valid for dev & prod; `test-backup-restore.sh` 12/12 passed |
| Live Stellar Testnet & Hosted Relayer | **DEFERRED** | Excluded from this local verification pass; must be run by operator before live network use |

---

## 2. Why `MVP V1 READY WITH DOCUMENTED LIMITATIONS`

- All local software, persistence, API contract, security-perimeter, browser WebAuthn E2E, and container/backup verification gates pass on `main` (`bb62d738dee9b3184dddfa56a67a0f0a262a353f` + narrow v1 hardening).
- The remaining limitations (single-tenant shared operator token, manual XDR/hex signing for `Delegated G...`/`Ed25519`/RPC fee-payer, single-replica in-memory rate limiter, and deferred live Testnet/hosted Relayer execution) are non-blocking within the declared single-tenant self-hosted MVP scope and are explicitly documented in [MVP_V1_KNOWN_LIMITATIONS.md](./MVP_V1_KNOWN_LIMITATIONS.md).
