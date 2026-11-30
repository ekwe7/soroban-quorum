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
PostgreSQL binds host port `5437` (`POSTGRES_PORT:-5437` -> `5432`), container name `soroban-quorum-postgres`, persistent volume `soroban_quorum_pgdata`.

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
Output static bundle lands in `soroban-quorum-client/dist/` (`index.html` + `assets/*`) for Nginx/Caddy/reverse-proxy serving, or run `pnpm dev` / `pnpm preview` locally. *(Note: No Dockerfiles exist yet for server or client containers in Phase 1.)*

---

## 4. Production Hardening Requirements (Mandatory Self-Hosting Checklist)

1. **Network Access Control ([OPD-01](./OPEN_PRODUCT_DECISIONS.md#opd-01--authentication-access-control-and-audit-attribution)):** Because Phase 1 API routes have **zero built-in authentication**, NEVER expose port `3001` directly to the public internet without an authenticating VPN, private LAN, or OIDC/mTLS reverse proxy in front of `soroban-quorum-server`.
2. **HTTPS / TLS Termination for WebAuthn:** Browser `navigator.credentials.get` requires a secure context (`https://`, or `http://localhost` during local testing). Set `WEBAUTHN_RP_ID`, `WEBAUTHN_ALLOWED_ORIGINS`, and `CORS_ORIGIN` to the exact TLS origin.
3. **Database Isolation:** Bind PostgreSQL port `5437` strictly to `127.0.0.1` or an internal bridge network; rotate default `quorum_dev_password`.
4. **Backup & External Audit Anchoring:** Back up `soroban_quorum_pgdata` regularly and periodically archive the latest `audit_events` `event_hash` off-host so retroactive Postgres superuser tampering is detectable.
