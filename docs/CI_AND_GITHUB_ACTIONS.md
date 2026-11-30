# Soroban Quorum — CI & GitHub Actions Guide

**Last Updated:** 2026-11-30  
**Status:** Active CI Specification  
**Workflow File:** [`.github/workflows/ci.yml`](../.github/workflows/ci.yml)

---

## 1. Purpose

This guide explains Soroban Quorum's automated GitHub Actions Continuous Integration pipeline, PostgreSQL test container setup, secret posture, local reproduction commands, and why live Stellar Testnet tests stay separate from default CI.

See also: [Architecture](./ARCHITECTURE.md) · [Structure Reorganisation Report](./STRUCTURE_REORGANISATION_REPORT.md) · [Docker Compose](../infrastructure/docker-compose.yml)

---

## 2. Workflow Triggers

Defined in [`.github/workflows/ci.yml`](../.github/workflows/ci.yml):
- **`push`** targeting branch `main`.
- **`pull_request`** targeting branch `main`.
- **`workflow_dispatch`** for manual runs from the GitHub Actions tab or `gh workflow run ci.yml`.

Top-level safeguards:
- `permissions: { contents: read }` (least-privilege read-only `GITHUB_TOKEN`).
- `concurrency` cancels obsolete in-progress runs on the same branch/PR ref.
- Strict fail-fast behavior across every step (zero `continue-on-error`).

---

## 3. CI Jobs & Checks

Both `soroban-quorum-server/` (`engines.node >= 22.12.0`, `pnpm >= 9.0.0`) and `soroban-quorum-client/` use Node.js `22` LTS and `pnpm` `9.15.4` with lockfile-cached installs (`pnpm install --frozen-lockfile`).

| Job ID | Timeout | Working Directory | Checks Executed |
|---|---|---|---|
| `repository-checks` | `5m` | Repo root | Verifies non-empty `pnpm-lock.yaml` in server & client; blocks tracked `.env`/key files or hardcoded `S...` seeds in `src/`; validates relative Markdown links & heading anchors |
| `backend` | `10m` | `soroban-quorum-server/` | `pnpm install --frozen-lockfile`, `pnpm typecheck`, `pnpm lint`, `pnpm test:unit` (`2` files, `7` tests), `pnpm build` |
| `postgres-integration` | `15m` | `soroban-quorum-server/` | `postgres:16-alpine` service (`soroban_quorum_test`), `pnpm install --frozen-lockfile`, `pnpm db:migrate`, `pnpm test:integration` (`tests/integration/api-persistence.test.ts`) |
| `frontend` | `10m` | `soroban-quorum-client/` | `pnpm install --frozen-lockfile`, `pnpm typecheck`, `pnpm lint`, `pnpm build` *(no client `test` script exists yet)* |

---

## 4. PostgreSQL Integration Test Setup in CI

The `postgres-integration` job spins up an ephemeral `postgres:16-alpine` service container with health checks (`pg_isready -U postgres -d soroban_quorum_test`):
- **Host/Port:** `localhost:5432` (isolated CI container—never touches a developer's local port `5437` database)
- **Database:** `soroban_quorum_test`
- **Username / Password:** `postgres` / `postgres`
- **Explicit Environment Variables:**
  ```text
  NODE_ENV=test
  DATABASE_URL=postgresql://postgres:postgres@localhost:5432/soroban_quorum_test
  STELLAR_NETWORK_PASSPHRASE=Test SDF Network ; September 2015
  SOROBAN_RPC_URL=https://soroban-testnet.stellar.org
  WEBAUTHN_RP_ID=localhost
  WEBAUTHN_ALLOWED_ORIGINS=http://localhost:5173,http://localhost:3001
  ```
Because `soroban-quorum-server/src/config/index.ts` loads `.env` without `override: true`, the CI `DATABASE_URL` environment variable takes precedence even if an `.env` file were ever present locally, and `api-persistence.test.ts` runs against a mocked `StellarRpcClient` so CI requires zero external network RPC calls.

---

## 5. Required GitHub Secrets

**None required for default CI.** Default CI runs completely offline from Testnet, wallets, passkeys, and OpenZeppelin Relayer:
- Private keys (`S...`), Freighter/Varial browser extensions, browser WebAuthn ceremonies, and OpenZeppelin Relayer credentials are **not** used in `ci.yml`.
- Future manual workflows (optional staging Relayer or scheduled Testnet sweeps) should store credentials strictly inside **GitHub Environments** or **Repository Secrets** (e.g., `RELAYER_API_KEY`) and never print config secrets to logs.

---

## 6. Running Equivalent Checks Locally

Start the local Docker PostgreSQL container (`5437`) via [`infrastructure/docker-compose.yml`](../infrastructure/docker-compose.yml):

```bash
# 1. Start PostgreSQL (host port 5437)
docker compose -f infrastructure/docker-compose.yml up -d postgres --wait

# 2. Backend static, unit, build & integration checks
cd soroban-quorum-server
pnpm install --frozen-lockfile
pnpm typecheck && pnpm lint && pnpm test:unit && pnpm build
pnpm db:migrate && pnpm test:integration

# 3. Frontend checks (no test script yet)
cd ../soroban-quorum-client
pnpm install --frozen-lockfile
pnpm typecheck && pnpm lint && pnpm build
```

---

## 7. Inspecting Failed Workflow Runs

1. **GitHub Actions Web UI:** Open the repository **Actions** tab, select the failed **CI** run, inspect the failing job (`repository-checks`, `backend`, `postgres-integration`, or `frontend`), and expand the step marked `✕`. For `postgres-integration`, inspect container initialization logs under **Initialize containers** if PostgreSQL fails health checks.
2. **GitHub CLI (`gh`):**
   ```bash
   gh run list --workflow=ci.yml --limit 5
   gh run view <run-id> --log-failed
   ```

---

## 8. Handling Live Stellar Testnet Verification Separately

Live Testnet experiments (`cd soroban-quorum-server && pnpm test:testnet`, running `TC-01`–`TC-07` in `tests/integration/testnet-experiments.test.ts`) deploy real Soroban smart contracts (`v0.7.3` & `v0.8.0`), request Friendbot funding, and poll `https://soroban-testnet.stellar.org` (`~90s`). They are **intentionally excluded** from `ci.yml` so flaky external RPC/Friendbot rate limits never block routine PRs or pushes.

Recommended pattern for future **manual** Testnet CI (once needed):
- Create a separate workflow (e.g. `.github/workflows/testnet-manual.yml`) triggered **only** on `workflow_dispatch` (or protected nightly schedule), reusing the `postgres:16-alpine` service container and running `pnpm test:testnet` (`RUN_TESTNET_TESTS=1`).
- Keep ephemeral keypair generation inside tests (`Keypair.random()` + Friendbot) rather than storing long-lived `S...` keys in repository secrets.
