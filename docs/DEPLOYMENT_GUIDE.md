# Soroban Quorum — Deployment Guide

**Last Updated:** 2026-11-30  
**Status:** Active Operational Guide  
**Scope:** Local development and self-hosted single-team deployment across `infrastructure/`, `soroban-quorum-server/`, and `soroban-quorum-client/`

---

## 1. Purpose

This guide explains how to deploy PostgreSQL, migrate the database, build and run the backend API + worker, build and serve the frontend console, and satisfy WebAuthn/security perimeter prerequisites.

Diagram overview: [Engineering Diagrams Index](./diagrams/README.md).

---

## 2. Prerequisites

- Node.js `>= 22.12.0` (verified on `v22.22.2`)
- `pnpm` `>= 9.0.0` (verified on `9.15.4`)
- Docker Engine + Docker Compose v2

---

## 3. Local / Self-Hosted Step-by-Step Deployment

### 3.1 Start PostgreSQL (`infrastructure/`)
```bash
docker compose -f infrastructure/docker-compose.yml up -d postgres --wait
```
PostgreSQL binds `127.0.0.1:${POSTGRES_PORT:-5437}:5432`, container name `soroban-quorum-postgres`, persistent volume `soroban_quorum_pgdata`.

### 3.2 Configure, Install, Migrate & Build Server (`soroban-quorum-server/`)
```bash
cd soroban-quorum-server
cp .env.example .env
# Edit .env: rotate POSTGRES_PASSWORD / DATABASE_URL password and set RPC/WebAuthn/Relayer vars
pnpm install
pnpm db:migrate
pnpm build
```
Run API & Worker (two separate OS processes / systemd services / containers):
```bash
pnpm start:api     # node dist/server.js -> listens on HOST:PORT (0.0.0.0:3001)
pnpm start:worker  # node dist/worker.js -> polls ledger/WASM every WORKER_POLL_INTERVAL_MS
```
Verify probes:
- Liveness: `curl -sf http://127.0.0.1:3001/health`
- Readiness: `curl -sf http://127.0.0.1:3001/ready` (`200` confirms DB `SELECT 1` + Soroban RPC reachability)

### 3.3 Configure & Build Client (`soroban-quorum-client/`)
```bash
cd soroban-quorum-client
cp .env.example .env
# Set VITE_API_BASE_URL to the operator-reachable API HTTPS URL
pnpm install
pnpm build
```
Output static bundle lands in `soroban-quorum-client/dist/` (`index.html` + `assets/*`) for Nginx/Caddy/reverse-proxy serving, or run `pnpm dev` / `pnpm preview` locally.

### 3.4 Production Containerized Deployment (`infrastructure/docker-compose.prod.yml`)
Production `Dockerfile`s (`infrastructure/Dockerfile.server`, `infrastructure/Dockerfile.client`), Caddy HTTPS reverse-proxy (`infrastructure/caddy/Caddyfile`), and nginx static client config (`infrastructure/nginx/client.conf`) are provided for single-host Compose deployments:
```bash
# Set POSTGRES_PASSWORD, OPERATOR_API_TOKEN (>=16 chars), QUORUM_DOMAIN, CORS_ORIGIN,
# WEBAUTHN_RP_ID, and WEBAUTHN_ALLOWED_ORIGINS in your environment or .env, then:
docker compose -f infrastructure/docker-compose.prod.yml up -d --build
```
- `migrate` acquires the PostgreSQL migration advisory lock (`pg_advisory_lock`) and exits `0` before `api` and `worker` start.
- `caddy` terminates HTTPS/TLS and proxies `/v1/*`, `/health`, and `/ready` to `api:3001` with `TRUST_PROXY=1`.
- `client` runs `nginx:1.27-alpine` as the non-root `nginx` user on unprivileged port `8080` with `cap_drop: ALL` and `no-new-privileges:true`.
- `worker` writes an atomic heartbeat to `/tmp/soroban-quorum-worker.heartbeat` verified by its Docker `HEALTHCHECK` and uses Pino log redaction (`LOG_REDACT_PATHS`) matching the API logger.
- All production Dockerfiles and Compose files pin base images by verified SHA256 digest (`node:22-alpine`, `nginx:1.27-alpine`, `postgres:16-alpine`, `caddy:2.9-alpine`).

### 3.5 PostgreSQL Backup, Retention & Fail-Closed Restore
```bash
# Create atomic, portable checksummed custom-format backup:
POSTGRES_CONTAINER=soroban-quorum-postgres ./infrastructure/scripts/backup-postgres.sh ./backups

# Optional local retention pruning and mounted off-host copy (e.g., NFS/encrypted mount):
POSTGRES_CONTAINER=soroban-quorum-postgres \
  BACKUP_RETENTION_DAYS=14 \
  BACKUP_OFFSITE_DIR=/mnt/offsite-backups \
  ./infrastructure/scripts/backup-postgres.sh ./backups

# Verify SHA-256 (fail-closed) and restore (requires explicit overwrite confirmation):
POSTGRES_CONTAINER=soroban-quorum-postgres \
  ./infrastructure/scripts/restore-postgres.sh --confirm-overwrite ./backups/soroban_quorum_<timestamp>.dump
```
- **Fail-closed checksum verification:** `restore-postgres.sh` refuses to run `pg_restore` if `<backup.dump>.sha256` is missing, empty, malformed, mismatched in filename, or fails SHA-256 verification.
- **Overwrite safeguard:** Because `pg_restore --clean --if-exists` drops and recreates database objects, `restore-postgres.sh` requires `--confirm-overwrite` (or `CONFIRM_RESTORE=true`).
- **Off-host storage:** Local backups alone do not protect against host/disk loss. `BACKUP_OFFSITE_DIR` supports copying and verifying backups to an already-mounted off-host volume; cloud object storage (S3, B2, Restic, `rclone`) requires configuring external provider credentials and encryption outside this repository.

### 3.6 Disaster Recovery Procedure (Database Loss)
1. **Quiesce writers:** Stop `api` and `worker` (`docker compose -f infrastructure/docker-compose.prod.yml stop api worker`) to prevent partial writes during recovery.
2. **Provision healthy PostgreSQL:** Ensure `postgres` is running and healthy (`docker compose -f infrastructure/docker-compose.prod.yml up -d postgres --wait`).
3. **Restore verified dump:** Run `./infrastructure/scripts/restore-postgres.sh --confirm-overwrite <backup.dump>` (this enforces SHA-256 verification before executing `pg_restore`).
4. **Verify schema & audit integrity:** Run `migrate` (`docker compose -f infrastructure/docker-compose.prod.yml run --rm migrate`), start `api` and `worker`, verify `GET /ready` returns `200`, check worker heartbeat health, and run audit-chain verification (`GET /v1/audit/verify`) against your off-host anchored `event_hash`.

---

## 4. Production Hardening Requirements (Mandatory Self-Hosting Checklist)

1. **Network Access Control ([OPD-01](./OPEN_PRODUCT_DECISIONS.md#opd-01--authentication-access-control-and-audit-attribution)):** Always configure `OPERATOR_API_TOKEN` (`>=16` characters) in `NODE_ENV=production` (or explicitly opt into `ALLOW_UNAUTHENTICATED_PROXY_MODE=true` only behind an authenticating VPN/OIDC/mTLS proxy that strips/sets `x-quorum-actor`), and set `TRUST_PROXY` to your trusted proxy hop count or CIDR (`1` behind Caddy).
2. **HTTPS / TLS Termination for WebAuthn:** Browser `navigator.credentials.get` requires a secure context (`https://`, or `http://localhost` during local testing). Set `WEBAUTHN_RP_ID`, `WEBAUTHN_ALLOWED_ORIGINS`, and `CORS_ORIGIN` to the exact TLS origin.
3. **Database Isolation:** Bind PostgreSQL port `5437` strictly to `127.0.0.1` or an internal bridge network; rotate default `quorum_dev_password`.
4. **Backup & External Audit Anchoring:** Back up `soroban_quorum_pgdata` regularly and periodically archive the latest `audit_events` `event_hash` off-host so retroactive Postgres superuser tampering is detectable.
