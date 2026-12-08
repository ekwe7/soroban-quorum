# Stage 2.6 — Infrastructure and Operational Hardening Report

**Baseline Commit:** `b3df0c4278e0ae3e5400e2693e65d34d1afdd06e` (`origin/main` after PR #49)  
**Branch:** `feat/stage-2-6-ops-hardening` (uncommitted working tree in `/tmp/soroban-quorum-stage-2-ops`)  
**Date:** 2026-12-07

---

## 1. Original Audit Findings

Stage 2.5 (`STAGE_2_5_INTEGRATION_GAP_AUDIT.md`, `STAGE_2_5_REMAINING_WORK_REGISTER.md`, `STAGE_2_5_PRODUCTION_READINESS_MATRIX.md`) identified the following infrastructure and operational hardening gaps:
1. `infrastructure/Dockerfile.client` ran `nginx:1.27-alpine` as `root` (no `USER` directive).
2. All production Dockerfiles and Compose files used mutable floating tags (`node:22-alpine`, `nginx:1.27-alpine`, `postgres:16-alpine`, `caddy:2.9-alpine`) instead of SHA256 digest pins.
3. `infrastructure/docker-compose.yml` bound local dev PostgreSQL to `0.0.0.0:${POSTGRES_PORT:-5437}:5432` instead of `127.0.0.1`.
4. `infrastructure/scripts/restore-postgres.sh` silently skipped SHA-256 verification when `<backup.dump>.sha256` was absent, did not validate malformed/mismatched checksums, and had no explicit overwrite safeguard before `pg_restore --clean --if-exists`.
5. `infrastructure/scripts/backup-postgres.sh` wrote non-portable directory-prefixed checksums, lacked atomic temp-file writes, and had no retention or off-host copy hooks.
6. `soroban-quorum-server/src/worker.ts` initialized `pino({ level: config.logLevel })` without `redact` rules.

---

## 2. Implemented Fixes

- **Non-root Nginx (`infrastructure/Dockerfile.client`, `infrastructure/nginx/client.conf`, `infrastructure/docker-compose.prod.yml`):**
  - Configured `nginx:1.27-alpine` to run as `USER nginx` (`uid=101`) on unprivileged port `8080`, moved PID file to `/tmp/nginx.pid`, removed `user nginx;` from `/etc/nginx/nginx.conf`, and `chown`ed `/var/cache/nginx`, `/var/log/nginx`, `/etc/nginx/conf.d`, `/usr/share/nginx/html`, and `/tmp/nginx.pid`.
  - Added `server_tokens off;` in `infrastructure/nginx/client.conf` while preserving SPA routing (`try_files $uri $uri/ /index.html;`), `/assets/` caching, and security headers.
  - Added `cap_drop: [ALL]` and `security_opt: [no-new-privileges:true]` to `client` in `infrastructure/docker-compose.prod.yml`.
- **SHA256 Digest Pinning (`infrastructure/Dockerfile.client`, `Dockerfile.server`, `docker-compose.prod.yml`, `docker-compose.yml`):**
  - Pinned all four base images to verified `docker.io/library/` manifest list SHA256 digests (`skopeo inspect --raw`).
- **Local Dev Port Binding (`infrastructure/docker-compose.yml`):**
  - Restricted dev PostgreSQL binding to `127.0.0.1:${POSTGRES_PORT:-5437}:5432`.
- **Fail-Closed Restore & Hardened Backup (`infrastructure/scripts/restore-postgres.sh`, `backup-postgres.sh`):**
  - `restore-postgres.sh` now fails closed if the backup file is missing/empty, if `.sha256` is missing/empty/multi-line/malformed, if the recorded filename mismatches or contains `..`, or if SHA-256 verification fails. Requires `--confirm-overwrite` or `CONFIRM_RESTORE=true` before invoking `pg_restore --clean --if-exists`.
  - `backup-postgres.sh` writes atomically via temp file, refuses to overwrite existing backup targets, records portable basename `.sha256` checksums, and adds optional `BACKUP_OFFSITE_DIR` (copy + checksum verify) and `BACKUP_RETENTION_DAYS` (validated positive integer).
- **Worker & API Pino Log Redaction (`soroban-quorum-server/src/worker.ts`, `src/app.ts`):**
  - Exported shared `LOG_REDACT_PATHS` and `createWorkerLogger()` in `src/worker.ts` covering auth headers, cookies, bearer tokens, API keys, `relayerApiKey`, `relayerAuth`, `databaseUrl`, private/secret keys, passwords, and wallet signature/XDR payloads; wired into both `worker.ts` and `app.ts`.
- **Regression Tests & Documentation:**
  - Added `infrastructure/scripts/test-backup-restore.sh` and `soroban-quorum-server/tests/unit/worker-logger.test.ts`.
  - Updated `docs/DEPLOYMENT_GUIDE.md` with backup retention, fail-closed restore, and step-by-step Disaster Recovery instructions.

---

## 3. Files Changed

- `infrastructure/Dockerfile.client` — Non-root `USER nginx`, writable temp/PID paths, digest-pinned `node:22-alpine` & `nginx:1.27-alpine`.
- `infrastructure/Dockerfile.server` — Digest-pinned `node:22-alpine`.
- `infrastructure/nginx/client.conf` — Added `server_tokens off;`.
- `infrastructure/docker-compose.prod.yml` — Digest-pinned `postgres:16-alpine` & `caddy:2.9-alpine`; `cap_drop: ALL` and `no-new-privileges:true` on `client`.
- `infrastructure/docker-compose.yml` — Digest-pinned `postgres:16-alpine`; bound port to `127.0.0.1`.
- `infrastructure/scripts/backup-postgres.sh` — Atomic write, overwrite guard, portable `.sha256`, `BACKUP_OFFSITE_DIR`, `BACKUP_RETENTION_DAYS`.
- `infrastructure/scripts/restore-postgres.sh` — Fail-closed `.sha256` verification + `--confirm-overwrite` / `CONFIRM_RESTORE=true` guard.
- `infrastructure/scripts/test-backup-restore.sh` — Automated backup/restore regression suite (9 test scenarios).
- `soroban-quorum-server/src/worker.ts` — `LOG_REDACT_PATHS` and `createWorkerLogger()`.
- `soroban-quorum-server/src/app.ts` — Reuses shared `LOG_REDACT_PATHS`.
- `soroban-quorum-server/tests/unit/worker-logger.test.ts` — Unit tests for Pino secret/payload redaction.
- `docs/DEPLOYMENT_GUIDE.md` — Documented non-root Nginx, digest pins, fail-closed restore, and DR procedure.
- `docs/production-readiness/STAGE_2_6_INFRASTRUCTURE_HARDENING_REPORT.md` — This report.

---

## 4. Security Implications

- **Container Privilege Reduction:** Client Nginx container now executes as UID `101` (`nginx`) with `ALL` capabilities dropped and `no-new-privileges:true`, preventing root escalation inside the static frontend container.
- **Supply-Chain Integrity:** Base image SHA256 digest pins prevent silent tag mutation (`:22-alpine`, `:1.27-alpine`, `:16-alpine`, `:2.9-alpine`).
- **Restore Integrity & Data Loss Prevention:** Corrupt, missing, tampered, or mismatched `.sha256` files abort restore before `pg_restore` executes; accidental overwrites are blocked unless explicitly confirmed.
- **Log Confidentiality:** Worker and API Pino loggers share `LOG_REDACT_PATHS` (`[Redacted]`) for credentials, database URLs, relayer keys, and signed XDR/hex payloads.

---

## 5. Tests Executed and Exact Results

| Check / Suite | Classification | Result |
|---|---|---|
| `soroban-quorum-client`: `format:check`, `typecheck`, `lint`, `build`, `test` | Locally tested | **PASSED** (`19/19` test files, `204/204` tests) |
| `soroban-quorum-server`: `format:check`, `typecheck`, `lint`, `build`, `test:unit` | Locally tested | **PASSED** (`4/4` test files, `29/29` tests, including `worker-logger.test.ts`) |
| `soroban-quorum-server`: `db:migrate` + `test:integration` on fresh `postgres:16-alpine` container | Container-tested | **PASSED** (`4/4` test files, `44/44` tests; note: running against a dirty host Postgres `:5432` with leftover audit rows failed `6/44` on stale `seq 9093` checkpoint anchor, confirming clean DB isolation requirement) |
| `bash -n` on all 3 `.sh` scripts + `infrastructure/scripts/test-backup-restore.sh` | Locally tested | **PASSED** (`9/9` scenarios passed; stubbed `pg_dump`/`pg_restore` verified never called on failure) |
| `docker compose -f infrastructure/docker-compose.prod.yml config -q` & `docker-compose.yml config -q` | Locally tested | **PASSED** |
| `docker build` (`Dockerfile.client` & `Dockerfile.server`) | Container-tested | **PASSED** |
| Live `soroban-quorum-client` container (`--cap-drop ALL --security-opt no-new-privileges:true`) | Container-tested | **PASSED** (`id -u` = `101`, `ps -eo user,comm` = `nginx`, `wget` healthcheck `0`, security headers present, SPA `/requests/nonexistent` `200`) |
| `soroban-quorum-client` `test:e2e` / `test:testnet` | Not re-run in Stage 2.6 | Verified in PR #49; unchanged by Stage 2.6 infra edits |
| Real VPS deployment / Caddy ACME / Freighter / OpenZeppelin Relayer staging | Not yet verified | Requires external staging infrastructure |

---

## 6. Docker Image Digest Verification Evidence

Verified on 2026-12-07 via `skopeo inspect --raw docker://docker.io/library/<image> | sha256sum`:
- `docker.io/library/node:22-alpine@sha256:4e5e4d771c83a7427bf92fa7706b43a3bb0e0374ff2583319a4af2e46e05e694`
- `docker.io/library/nginx:1.27-alpine@sha256:65645c7bb6a0661892a8b03b89d0743208a18dd2f3f17a54ef4b76fb8e2f2a10`
- `docker.io/library/postgres:16-alpine@sha256:f2f98726820d0342055351c6e9d36e705f5bfffb3dd53ff556325114b08afb6d`
- `docker.io/library/caddy:2.9-alpine@sha256:b4e3952384eb9524a887633ce65c752dd7c71314d2c2acf98cd5c715aaa534f0`

---

## 7. Backup and Restore Validation Evidence

- `infrastructure/scripts/test-backup-restore.sh` executed with stub `pg_dump`/`pg_restore` recording all invocations:
  1. Valid backup + portable `.sha256` + `BACKUP_OFFSITE_DIR` checksum verification: **passed**.
  2. Restore without `--confirm-overwrite`: **failed closed**, `pg_restore` not called.
  3. Restore with `--confirm-overwrite` and `CONFIRM_RESTORE=true`: **passed**.
  4. Missing `.sha256`: **failed closed**, `pg_restore` not called.
  5. Incorrect `.sha256` hash: **failed closed**, `pg_restore` not called.
  6. Malformed `.sha256` (empty, invalid hex, wrong filename, `..` traversal, multi-line): **failed closed**, `pg_restore` not called.
  7. Missing backup file: **failed closed**, `pg_restore` not called.
  8. Non-numeric `BACKUP_RETENTION_DAYS`: **failed closed**.
- **Limitation:** Real `pg_dump` / `pg_restore` against a live `docker-compose.prod.yml` volume has not yet been exercised in a staging DR drill.

---

## 8. Remaining External Operational Dependencies

- Cloud/off-host backup destination (S3/B2/Restic/rclone credentials + client-side encryption).
- DNS A/AAAA records and TLS ACME validation via Caddy for `QUORUM_DOMAIN`.
- External monitoring/alerting for worker heartbeat staleness, `/ready` `503`s, and stuck `SUBMITTED` attempts.
- OpenZeppelin Relayer / Channels staging URL + API key.

---

## 9. Known Limitations

- `test-backup-restore.sh` uses stub `pg_dump`/`pg_restore` binaries rather than a full Compose volume DR drill.
- `Caddyfile` TLS issuance (`QUORUM_DOMAIN`) was validated by Compose config syntax only, not against live ACME/DNS.
- `Dockerfile.server` runs as `USER node` cleanly, but does not yet set `cap_drop: ALL` in `docker-compose.prod.yml` (kept conservative for `worker`/`api` until verified in staging Compose).

---

## 10. Staging Deployment Checklist

1. Provision Linux host with Docker Engine & Compose v2; point DNS for `QUORUM_DOMAIN` to host.
2. Create `.env` with strong `POSTGRES_PASSWORD`, `OPERATOR_API_TOKEN` (`>=16` chars), `QUORUM_DOMAIN`, `CORS_ORIGIN`, `WEBAUTHN_RP_ID`, `WEBAUTHN_ALLOWED_ORIGINS`, `TRUST_PROXY=1`.
3. Run `docker compose -f infrastructure/docker-compose.prod.yml up -d --build`.
4. Verify `GET https://<domain>/health` (`200`), `GET https://<domain>/ready` (`200`), `worker` healthcheck (`healthy`), and `client` non-root UID (`101`).
5. Execute one live `backup-postgres.sh` + `restore-postgres.sh --confirm-overwrite` drill on staging and verify `/v1/audit/verify`.

---

## 11. Production Deployment Blockers

1. **OpenZeppelin Relayer Staging Contract & Retry Safety (`WR-01`–`WR-03`):** Relayer adapter is unverified against live staging, discards `transactionId` when `hash` is returned, and lacks idempotency keys.
2. **Freighter / SEP-43 Wallet Integration (`WR-04`–`WR-06`):** Not yet implemented in `soroban-quorum-client`.
3. **Real Staging Deployment, Off-Host Backup Encryption & Monitoring (`WR-08`, `WR-09`, `WR-11`):** No live DR drill, off-host encrypted storage, or alerting is operational yet.

---

## 12. Security Review Remediation Addendum (All 6 Findings Resolved)

All 6 findings from `STAGE_2_6_PRE_PR_SECURITY_REVIEW.md` (`2` Medium, `4` Low) were resolved and re-verified:
- **MED-S26-01 (Pino redaction):** Expanded `LOG_REDACT_PATHS` (`soroban-quorum-server/src/worker.ts`) to cover 1–3 level nested keys, array elements (`*.[*].<key>`, `[*].<key>`), `err.response.headers.*` / `err.response.config.headers.*`, and WebAuthn assertion fields (`webauthn.signature`, `clientDataJSON`, `authenticatorData`, `attestationObject`) without blanket-redacting unrelated `signature` fields. Verified in `tests/unit/worker-logger.test.ts` (including Fastify logger init).
- **MED-S26-02 (Atomic off-site backup copy):** `infrastructure/scripts/backup-postgres.sh` now stages off-site dumps to `.tmp.$$`, verifies SHA-256 against the source checksum, atomically `mv -n`s to final targets (same-filesystem guarantee), refuses to overwrite existing targets, and cleans up temp files on failure. Verified in `test-backup-restore.sh` (scenarios 1, 11).
- **LOW-S26-01 (Restore symlink rejection):** `infrastructure/scripts/restore-postgres.sh` rejects symlinks (`-L`) for both backup and checksum files. Verified in `test-backup-restore.sh` (scenario 9).
- **LOW-S26-02 (Early retention validation):** `backup-postgres.sh` validates `BACKUP_RETENTION_DAYS` at startup before running `pg_dump`. Verified in `test-backup-restore.sh` (scenario 12).
- **LOW-S26-03 (`PGPASSFILE` credential handling):** `backup-postgres.sh` and `restore-postgres.sh` extract credentials from `DATABASE_URL` into a `chmod 0600` temporary `PGPASSFILE` cleaned up on `EXIT` (with `set +x` disabled), keeping passwords out of `pg_dump`/`pg_restore` `argv`. Verified in `test-backup-restore.sh` (scenarios 1, 3).
- **LOW-S26-04 (API/worker `cap_drop: ALL`):** Added `cap_drop: [ALL]` and `security_opt: [no-new-privileges:true]` to `api` and `worker` in `infrastructure/docker-compose.prod.yml`. Verified live containers run as UID `1000` with `CapPrm=0000000000000000`, `CapEff=0000000000000000`, `/health` OK, and worker heartbeat OK.
