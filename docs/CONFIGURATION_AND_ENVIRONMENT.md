# Soroban Quorum — Configuration & Environment

**Last Updated:** 2026-11-30  
**Status:** Verified Against `src/config/index.ts`, `.env.example`, and `docker-compose.yml`  
**Scope:** Complete environment variable reference, Zod defaults, and log redaction rules

---

## 1. Purpose

This document enumerates every configuration variable parsed by `soroban-quorum-server/`, `soroban-quorum-client/`, and `infrastructure/docker-compose.yml`.

---

## 2. Backend Server Variables (`soroban-quorum-server/`)

Loaded by `dotenv` from `process.cwd()/.env` (or `soroban-quorum-server/.env`) and validated by `envSchema` (`src/config/index.ts`):

| Variable | Type / Validation | Default Value | Redacted in Logs? |
|---|---|---|---|
| `NODE_ENV` | `"development" \| "test" \| "production"` | `"development"` | No |
| `PORT` | Coerced int (`1..65535`) | `3001` | No |
| `HOST` | Non-empty string | `"0.0.0.0"` | No |
| `LOG_LEVEL` | `"fatal"\|"error"\|"warn"\|"info"\|"debug"\|"trace"` | `"info"` | No |
| `CORS_ORIGIN` | Non-empty string (single origin; [OPD-08](./OPEN_PRODUCT_DECISIONS.md#opd-08--multi-origin-cors-policy-vs-webauthn_allowed_origins)) | `"http://localhost:5173"` | No |
| `DATABASE_URL` | Non-empty Postgres URI | `"postgresql://quorum:quorum_dev_password@localhost:5437/soroban_quorum"` | **Yes** (`***` password or `[REDACTED_DB_URL]`) |
| `STELLAR_NETWORK_PASSPHRASE` | Non-empty string | `"Test SDF Network ; September 2015"` | No |
| `SOROBAN_RPC_URL` | Valid URL | `"https://soroban-testnet.stellar.org"` | No |
| `AUTH_EXPIRATION_MIN_BUFFER_LEDGERS` | Coerced int (`>= 1`) | `120` | No |
| `WEBAUTHN_RP_ID` | Non-empty string | `"localhost"` | No |
| `WEBAUTHN_ALLOWED_ORIGINS` | Comma-separated origin list | `"http://localhost:5173,http://localhost:3001"` | No |
| `RELAYER_URL` | Optional URL (blank -> `undefined`) | `undefined` (`null` in config) | No |
| `RELAYER_API_KEY` | Optional string (blank -> `undefined`) | `undefined` | **Yes** (`relayerApiKeyConfigured: boolean` only) |
| `WORKER_POLL_INTERVAL_MS` | Coerced int (`>= 500`) | `5000` | No |
| `WORKER_RUN_ONCE` | `"true" \| "false"` -> boolean | `false` | No |

---

## 3. Infrastructure PostgreSQL Variables (`infrastructure/docker-compose.yml`)

Also included in `soroban-quorum-server/.env.example` for container convenience (not parsed by Node `envSchema`):

| Variable | Default in Compose | Purpose |
|---|---|---|
| `POSTGRES_USER` | `quorum` | PostgreSQL role |
| `POSTGRES_PASSWORD` | `quorum_dev_password` | PostgreSQL password (rotate for non-local use!) |
| `POSTGRES_DB` | `soroban_quorum` | Database name |
| `POSTGRES_PORT` | `5437` | Host port mapped to container `5432` (avoids local `5432`–`5436` collisions) |

---

## 4. Frontend Client Variables (`soroban-quorum-client/.env.example`)

| Variable | Default Value | Purpose |
|---|---|---|
| `VITE_API_BASE_URL` | `"http://localhost:3001"` | Base URL for Fastify API calls in `src/services/api.ts` |

---

## 5. Security & WebAuthn Alignment Rules

1. `.gitignore` ignores `.env` files across subdirectories; never commit populated `.env` secrets.
2. In non-local deployments, `WEBAUTHN_RP_ID` must match the HTTPS domain serving `soroban-quorum-client`, and `WEBAUTHN_ALLOWED_ORIGINS` + `CORS_ORIGIN` must explicitly list that exact HTTPS origin.
3. Fastify Pino logs additionally redact HTTP headers `req.headers.authorization` and `res.headers.set-cookie`.
