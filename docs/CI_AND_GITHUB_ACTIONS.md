# Soroban Quorum — CI & GitHub Actions Architecture

**Last Updated:** 2026-11-30  
**Status:** Modular Reusable Workflow Architecture (`workflow_call`)  
**Workflows:** [`.github/workflows/ci.yml`](../.github/workflows/ci.yml) · [`server-ci.yml`](../.github/workflows/server-ci.yml) · [`client-ci.yml`](../.github/workflows/client-ci.yml) · [`docs-ci.yml`](../.github/workflows/docs-ci.yml)

---

## 1. Purpose

This document explains Soroban Quorum's modular GitHub Actions CI architecture, how the central coordinator delegates to reusable `workflow_call` pipelines, PostgreSQL integration testing setup, local equivalent commands, troubleshooting, and recommended GitHub branch protection settings.

Related files: [Architecture](./ARCHITECTURE.md) · [Structure Reorganisation Report](./STRUCTURE_REORGANISATION_REPORT.md) · [Infrastructure Docker Compose](../infrastructure/docker-compose.yml)

---

## 2. Four Workflow Responsibilities

```text
push / pull_request / workflow_dispatch ──▶ ci.yml (Central Orchestrator)
                                              ├── server-ci.yml (workflow_call) ──▶ backend-checks & postgres-integration
                                              ├── client-ci.yml (workflow_call) ──▶ frontend-checks
                                              └── docs-ci.yml   (workflow_call) ──▶ docs-and-hygiene
                                                                                         │
                                              All checks passed (needs all 3, if: always()) ◀──┘
```

| Workflow File | Trigger | Working Scope | Responsibility |
|---|---|---|---|
| [`.github/workflows/ci.yml`](../.github/workflows/ci.yml) | `push` (`main`), `pull_request` (`main`), `workflow_dispatch` | Repository | Central orchestrator: runs `server-ci`, `client-ci`, and `docs-ci` in parallel and enforces the final `All checks passed` aggregator job |
| [`.github/workflows/server-ci.yml`](../.github/workflows/server-ci.yml) | `workflow_call` | `soroban-quorum-server/` | `backend-checks` (`pnpm typecheck`, `pnpm lint`, `pnpm test:unit`, `pnpm build`) and `postgres-integration` (`postgres:16-alpine`, `pnpm db:migrate`, `pnpm test:integration`) |
| [`.github/workflows/client-ci.yml`](../.github/workflows/client-ci.yml) | `workflow_call` | `soroban-quorum-client/` | `frontend-checks` (`pnpm typecheck`, `pnpm lint`, `pnpm build` — notes no client `test` script exists yet) |
| [`.github/workflows/docs-ci.yml`](../.github/workflows/docs-ci.yml) | `workflow_call` | Repo root & `docs/` | `docs-and-hygiene`: verifies no tracked secret files or hardcoded `S...` seeds in `src/`, and checks local relative Markdown links/anchors without installing npm packages |

---

## 3. How Reusable Workflows Communicate & Central Orchestration

1. **Zero Command Duplication:** `ci.yml` never repeats `pnpm` build/lint/test commands; it invokes `./.github/workflows/server-ci.yml`, `./.github/workflows/client-ci.yml`, and `./.github/workflows/docs-ci.yml` concurrently via `workflow_call`.
2. **Scoped Permissions & Clean Isolation:** Both `ci.yml` and all three reusable workflows declare `permissions: { contents: read }`. Pull requests run zero untrusted scripts with write tokens, no secrets are printed, and zero `continue-on-error` flags suppress failures.
3. **Concurrency Cancellation:** `concurrency.cancel-in-progress: true` cancels superseded CI runs when new commits arrive on the same branch/PR.
4. **Final Gate (`All checks passed`):** The `all-checks-passed` job (`name: All checks passed`) uses `needs: [server-ci, client-ci, docs-ci]` and `if: always()`, then explicitly verifies `needs.*.result == 'success'` so cancellations, skips, or failures in any reusable workflow cause `All checks passed` to fail.

---

## 4. PostgreSQL Integration Configuration (`server-ci.yml`)

The `postgres-integration` job spins up an isolated `postgres:16-alpine` service container with health checks (`pg_isready -U postgres -d soroban_quorum_test`):
- **Host / Port:** `localhost:5432` (never touches any developer's local port `5437` database)
- **Database / User / Password:** `soroban_quorum_test` / `postgres` / `postgres`
- **Explicit Environment Variables:**
  ```text
  NODE_ENV=test
  DATABASE_URL=postgresql://postgres:postgres@localhost:5432/soroban_quorum_test
  STELLAR_NETWORK_PASSPHRASE=Test SDF Network ; September 2015
  SOROBAN_RPC_URL=https://soroban-testnet.stellar.org
  WEBAUTHN_RP_ID=localhost
  WEBAUTHN_ALLOWED_ORIGINS=http://localhost:5173,http://localhost:3001
  ```
Because `soroban-quorum-server/src/config/index.ts` loads `.env` without `override: true`, CI's `DATABASE_URL` takes precedence cleanly, and `tests/integration/api-persistence.test.ts` mocks `StellarRpcClient` so CI requires zero external network calls.

---

## 5. Required GitHub Secrets

**None required.** Default CI runs offline from Stellar Testnet, Freighter/Varial extensions, browser WebAuthn prompts, and external OpenZeppelin Relayer credentials.

---

## 6. Equivalent Local Verification Commands

Run inside clean environments to mirror all four CI workflows:

```bash
# 1. Documentation links & secret hygiene (mirrors docs-ci.yml)
secret_files=$(git ls-files | grep -E '(^|/)(\.env(\..+)?|id_rsa.*|.*\.(pem|key|p12))$' | grep -vE '\.env\.example$' || true)
test -z "$secret_files"

# 2. Backend static checks, unit tests & build (mirrors server-ci.yml -> backend-checks)
cd soroban-quorum-server
pnpm install --frozen-lockfile
pnpm typecheck && pnpm lint && pnpm test:unit && pnpm build

# 3. Backend PostgreSQL migrations & integration tests (mirrors server-ci.yml -> postgres-integration)
docker compose -f ../infrastructure/docker-compose.yml up -d postgres --wait
pnpm db:migrate && pnpm test:integration

# 4. Frontend typecheck, lint & Vite build (mirrors client-ci.yml -> frontend-checks)
cd ../soroban-quorum-client
pnpm install --frozen-lockfile
pnpm typecheck && pnpm lint && pnpm build
```

---

## 7. Troubleshooting Failed Workflow Runs

1. **In GitHub Web UI:** Open **Actions -> CI**, click the failed run, check which called workflow (`Server CI`, `Client CI`, `Documentation CI`) failed before reviewing `All checks passed`.
   - **`backend-checks` failed:** Re-run `pnpm typecheck`, `pnpm lint`, `pnpm test:unit`, or `pnpm build` inside `soroban-quorum-server/`.
   - **`postgres-integration` failed:** Check **Initialize containers** for `pg_isready` failures or inspect `db:migrate` / `api-persistence.test.ts` output.
   - **`frontend-checks` failed:** Re-run `pnpm typecheck`, `pnpm lint`, or `pnpm build` inside `soroban-quorum-client/`.
   - **`docs-and-hygiene` failed:** Inspect `::error file=...::` annotations for broken relative paths, invalid Markdown `#anchor` slugs, tracked `.env` files, or literal `S...` keys.
2. **With GitHub CLI:**
   ```bash
   gh run list --workflow=ci.yml --limit 5
   gh run view <run-id> --log-failed
   ```

---

## 8. GitHub Branch Protection Configuration

Because individual reusable job check names include prefixes across called workflows, `ci.yml` exposes one stable aggregator check:
- **Recommended Required Status Check:** **`All checks passed`**
- **Recommended `Settings -> Branches -> main` Rules:**
  - Require a pull request before merging.
  - Require status checks to pass before merging -> add **`All checks passed`**.
  - Require branches to be up to date before merging.

---

## 9. Why Live Stellar Testnet Experiments Stay Excluded From Standard CI

Live Testnet experiments (`cd soroban-quorum-server && pnpm test:testnet`, executing `TC-01`–`TC-07`) deploy WASM contracts (`v0.7.3` & `v0.8.0`), request Friendbot funding, and poll live Stellar Testnet RPC (`~90s`). They are excluded from standard CI because external Testnet resets, RPC outages, or Friendbot rate-limits would falsely fail unrelated PRs. When automated Testnet CI is needed later, add a separate `workflow_dispatch`-triggered workflow (e.g., `testnet-manual.yml`) rather than coupling it to PR gates.
