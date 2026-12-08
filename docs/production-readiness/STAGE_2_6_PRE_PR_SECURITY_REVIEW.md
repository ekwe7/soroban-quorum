# Stage 2.6 — Independent Pre-PR Security Review

**Repository:** `/tmp/soroban-quorum-stage-2-ops`  
**Branch:** `feat/stage-2-6-ops-hardening`  
**Baseline Commit:** `b3df0c4278e0ae3e5400e2693e65d34d1afdd06e` (`origin/main` after PR #49)  
**Review Date:** 2026-12-08  
**Mode:** Strict Read-Only Independent Adversarial Review

---

## 1. Executive Verdict

**VERDICT: PASS WITH FINDINGS**

Stage 2.6 delivers genuine security improvements (non-root Nginx UID `101` with `cap_drop: ALL`, verified multi-arch SHA256 digest pinning, localhost dev DB binding, fail-closed restore checksum verification with `--confirm-overwrite`, and Pino log redaction on `worker.ts` + `app.ts`) with **0 Critical** and **0 High** findings. Two **Medium** defense-in-depth findings and four **Low** findings were identified and are documented below for follow-up or pre-merge polish; none block PR submission.

---

## 2. Scope Verification

- **Git status:** Branch `feat/stage-2-6-ops-hardening` tracking `origin/main` (`b3df0c4278e0ae3e5400e2693e65d34d1afdd06e`).
- **Changed file count:** `10` modified files (`+254 / -29` lines) and `3` untracked additions (`docs/production-readiness/`, `infrastructure/scripts/test-backup-restore.sh`, `soroban-quorum-server/tests/unit/worker-logger.test.ts`), plus this review report.
- **Scope check:** All changes belong strictly to Stage 2.6 infrastructure/operational hardening. Zero wallet, Relayer, signing, or migration/schema files were modified. Zero existing tests were removed or weakened. Zero secrets or credentials were introduced. Primary working tree `/home/ekwe/soroban-quorum` was not touched.

---

## 3. Critical Findings

None (`0`).

---

## 4. High Findings

None (`0`).

---

## 5. Medium Findings

### MED-S26-01 — Pino `LOG_REDACT_PATHS` misses 2+ level nested objects, `err.response.headers.*`, and WebAuthn assertion fields
- **Severity:** Medium
- **Location:** `soroban-quorum-server/src/worker.ts` (`L11–L60`), `soroban-quorum-server/src/app.ts` (`L30`)
- **Technical Explanation:** `fast-redact` wildcards such as `*.token` match only one nesting level. Deeply nested fields (`deep.nested.token`), HTTP client error responses (`err.response.headers.authorization`), and WebAuthn assertion fields (`signature`, `clientDataJSON`, `authenticatorData`) are not matched by `LOG_REDACT_PATHS`. Currently `worker.ts` and `expiration-worker.ts` log only `redactConfigForLogs(config)`, `{ expiredCount, invalidatedCount, reconciledCount }`, `err.message`, and `{ requestId, status }`, so no active leak occurs today, but future error/debug logging would leak those shapes.
- **Evidence:** Empirical `node --input-type=module` test against `dist/worker.js` `createWorkerLogger` showed `deep.nested.token`, `deep.nested.apiKey`, `err.response.headers.authorization`, `webauthn.signature`, and `webauthn.clientDataJSON` appeared unredacted in serialized JSON, while `req.headers["x-api-key"]` and `nestedCookie["set-cookie"]` were redacted.
- **Recommended Correction:** Add `*.*.token`, `*.*.apiKey`, `err.response.headers.authorization`, `err.response.config.headers.authorization`, and WebAuthn assertion fields (`signature`, `*.signature`, `clientDataJSON`, `*.clientDataJSON`, `authenticatorData`, `*.authenticatorData`) to `LOG_REDACT_PATHS` (and cover them in `worker-logger.test.ts`).

### MED-S26-02 — Non-atomic off-site backup copy in `backup-postgres.sh`
- **Severity:** Medium
- **Location:** `infrastructure/scripts/backup-postgres.sh` (`L67–L76`)
- **Technical Explanation:** While local `pg_dump` writes atomically to `TMP_BACKUP_FILE` and `mv`s to `BACKUP_FILE`, the optional `BACKUP_OFFSITE_DIR` branch executes `cp -p "${BACKUP_FILE}" "${BACKUP_OFFSITE_DIR}/${BACKUP_NAME}"` directly to the final destination before `sha256sum -c`. If the copy is interrupted or disk fills up, a truncated/corrupt `.dump` file remains at the final off-site path.
- **Evidence:** Adversarial test setting `BACKUP_OFFSITE_DIR` to an invalid path confirmed failure exited non-zero without corrupting local backups, while direct inspection of `L69–L75` confirms no `.tmp.$$` staging + `mv` is used in `BACKUP_OFFSITE_DIR`.
- **Recommended Correction:** Copy to `"${BACKUP_OFFSITE_DIR}/${BACKUP_NAME}.tmp.$$"`, verify checksum, and atomically `mv` to `"${BACKUP_OFFSITE_DIR}/${BACKUP_NAME}"` (with trap cleanup on failure).

---

## 6. Low Findings

### LOW-S26-01 — `restore-postgres.sh` follows symlinks for backup and checksum files
- **Location:** `infrastructure/scripts/restore-postgres.sh` (`L50–L65`)
- **Explanation:** `-f` follows symlinks. Verified empirically by restoring from `sym.dump -> my backup 1.dump` with matching `sym.dump.sha256`.
- **Recommendation:** Reject symlinks (`[[ -L "${BACKUP_FILE}" || -L "${CHECKSUM_FILE}" ]]`) unless explicitly desired.

### LOW-S26-02 — `BACKUP_RETENTION_DAYS` validated after `pg_dump` and off-site copy
- **Location:** `infrastructure/scripts/backup-postgres.sh` (`L78–L83`)
- **Explanation:** An invalid `BACKUP_RETENTION_DAYS="abc"` fails only after running `pg_dump` and copying to `BACKUP_OFFSITE_DIR`.
- **Recommendation:** Validate `BACKUP_RETENTION_DAYS` at script startup before `pg_dump`.

### LOW-S26-03 — `DATABASE_URL` passed via CLI arguments to `pg_dump` / `pg_restore`
- **Location:** `infrastructure/scripts/backup-postgres.sh` (`L43`), `infrastructure/scripts/restore-postgres.sh` (`L108`)
- **Explanation:** Pre-existing pattern passing `DATABASE_URL` in `argv` exposes credentials to local `ps` during execution.
- **Recommendation:** Document `PGPASSFILE` / `PGPASSWORD` env usage for multi-tenant hosts.

### LOW-S26-04 — `api` and `worker` services in `docker-compose.prod.yml` lack `cap_drop: [ALL]`
- **Location:** `infrastructure/docker-compose.prod.yml` (`L34–L108`, vs `client` at `L117–L120`)
- **Explanation:** `api` and `worker` run as `USER node`, but `cap_drop: [ALL]` and `security_opt: [no-new-privileges:true]` were added only to `client`.
- **Recommendation:** Add `cap_drop: [ALL]` and `no-new-privileges:true` to `api` and `worker` after staging verification.

---

## 7. Backup / Restore Security Assessment

- **Verified fail-closed controls:** Missing backup, empty backup, missing `.sha256`, empty `.sha256`, multi-line `.sha256`, malformed hex, filename mismatch, `..` traversal, incorrect hash, and missing `--confirm-overwrite` / `CONFIRM_RESTORE=true` all abort **before** `pg_restore` is invoked.
- **Quoting & spaces:** Adversarial test confirmed `"my backup 1.dump"` with spaces succeeds cleanly with all variables quoted.
- **Overwrite protection:** `--confirm-overwrite` or `CONFIRM_RESTORE=true` is strictly enforced before `pg_restore --clean --if-exists`.

---

## 8. Logging Redaction Assessment

- Both `soroban-quorum-server/src/worker.ts` (`createWorkerLogger`) and `soroban-quorum-server/src/app.ts` (`Fastify` logger) use the same `LOG_REDACT_PATHS` constant.
- `worker-logger.test.ts` serializes actual Pino JSON via `PassThrough` and verifies `[Redacted]` replacement while preserving diagnostic counters.
- See `MED-S26-01` for 2+ level deep nested objects, `err.response.headers.*`, and WebAuthn fields.

---

## 9. Docker / Nginx Security Assessment

- **Non-root Nginx:** Verified in `Dockerfile.client` (`USER nginx`, `/tmp/nginx.pid`, writable `/var/cache/nginx`, `/var/log/nginx`, `/etc/nginx/conf.d`, `/usr/share/nginx/html`) and runtime (`id -u` = `101`, `ps -eo user,comm` = `nginx`, `--cap-drop ALL --security-opt no-new-privileges:true`, `wget` healthcheck `0`, `server_tokens off`, security headers, SPA fallback `200`).
- **Digest verification:** Verified via `skopeo inspect --raw` that all 4 pinned digests are `application/vnd.oci.image.index.v1+json` multi-arch manifest lists supporting both `linux/amd64` and `linux/arm64`.
- **Dev DB binding:** `infrastructure/docker-compose.yml` binds `127.0.0.1:${POSTGRES_PORT:-5437}:5432`, preserving local access while preventing external LAN exposure.

---

## 10. Regression Assessment

- `test-backup-restore.sh` genuinely exercises failure paths with a stub `pg_restore` call-logger proving `pg_restore` is never called on validation failure.
- `worker-logger.test.ts` genuinely inspects serialized Pino output.
- Existing client (`204/204`) and server unit (`29/29`) + Postgres integration (`44/44` on isolated `postgres:16-alpine` container) suites remain intact and passing.

---

## 11. Documentation Accuracy Assessment

- `docs/DEPLOYMENT_GUIDE.md` and `docs/production-readiness/STAGE_2_6_INFRASTRUCTURE_HARDENING_REPORT.md` accurately distinguish `BACKUP_OFFSITE_DIR` (local/mounted off-host directory copy) from cloud object storage (S3/B2/Restic/rclone requiring external credentials), avoid claiming production readiness, and clearly list remaining blockers (`WR-01`–`WR-06`, staging DR drill).

---

## 12. Exact Commands and Tests Executed During Review

1. `git -C /tmp/soroban-quorum-stage-2-ops status -sb && git -C /tmp/soroban-quorum-stage-2-ops diff --stat b3df0c4278e0ae3e5400e2693e65d34d1afdd06e` — verified exact `10` modified + `3` untracked items.
2. `git -C /tmp/soroban-quorum-stage-2-ops diff b3df0c4278e0ae3e5400e2693e65d34d1afdd06e` — full line-by-line diff inspection.
3. `node --input-type=module` against `dist/worker.js` and `fastify` — empirical Pino redaction edge-case test (`MED-S26-01`).
4. Adversarial shell fixture test on `restore-postgres.sh` & `backup-postgres.sh` (filenames with spaces, symlinks, interrupted `BACKUP_OFFSITE_DIR` copy).
5. `skopeo inspect --raw` on all 4 pinned `@sha256:...` digests — verified `application/vnd.oci.image.index.v1+json` (`linux/amd64`, `linux/arm64`).

---

## 13. Final Recommendation

**Safe to submit for PR review** (`PASS WITH FINDINGS`: 0 Critical, 0 High, 2 Medium, 4 Low). The two Medium findings (`MED-S26-01` deep/WebAuthn Pino redact paths and `MED-S26-02` atomic off-site copy) are low-risk improvements that can either be addressed in a quick pre-merge follow-up or tracked cleanly after PR #50.

---

## 14. Post-Review Security Remediation (2026-12-08)

All six findings above were remediated on `feat/stage-2-6-ops-hardening` after the independent review:

| Finding ID | Fix Implemented | Files Changed | Regression Test | Actual Result |
|---|---|---|---|---|
| **MED-S26-01** | Expanded `LOG_REDACT_PATHS` with 1–3 level nested, array, `err.response.headers.*`, and WebAuthn assertion paths (`webauthn.signature`, `clientDataJSON`, `authenticatorData`) without blanket-redacting unrelated `signature` fields. | `soroban-quorum-server/src/worker.ts`, `soroban-quorum-server/tests/unit/worker-logger.test.ts` | `pnpm test:unit` (`worker-logger.test.ts`, 2 tests) | **PASSED** (`4/4` unit files, `29/29` tests) |
| **MED-S26-02** | Staged off-site copies in `BACKUP_OFFSITE_DIR` to `.tmp.$$`, verified SHA-256 against source hash, added existing-target guard, and atomically `mv -n`ed with `EXIT` cleanup. | `infrastructure/scripts/backup-postgres.sh`, `infrastructure/scripts/test-backup-restore.sh` | `test-backup-restore.sh` (scenarios 1, 10, 11) | **PASSED** (`12/12` scenarios) |
| **LOW-S26-01** | Added explicit symlink rejection (`-L`) for backup and checksum inputs before `-f` checks. | `infrastructure/scripts/restore-postgres.sh`, `infrastructure/scripts/test-backup-restore.sh` | `test-backup-restore.sh` (scenario 9) | **PASSED** (`12/12` scenarios) |
| **LOW-S26-02** | Moved `BACKUP_RETENTION_DAYS` regex validation to top of script before `pg_dump`. | `infrastructure/scripts/backup-postgres.sh`, `infrastructure/scripts/test-backup-restore.sh` | `test-backup-restore.sh` (scenario 12) | **PASSED** (`12/12` scenarios) |
| **LOW-S26-03** | Added `prepare_pgpass_from_database_url` using `chmod 0600` temp `PGPASSFILE` with `EXIT` cleanup and `set +x` disabled; stripped password from `pg_dump`/`pg_restore` `argv`. | `infrastructure/scripts/backup-postgres.sh`, `infrastructure/scripts/restore-postgres.sh`, `infrastructure/scripts/test-backup-restore.sh` | `test-backup-restore.sh` (scenarios 1, 3) | **PASSED** (`12/12` scenarios) |
| **LOW-S26-04** | Added `cap_drop: [ALL]` and `security_opt: [no-new-privileges:true]` to `api` and `worker` in `docker-compose.prod.yml`. | `infrastructure/docker-compose.prod.yml` | Live Docker container run (`migrate`, `api`, `worker`, `client`) | **PASSED** (`CapPrm=0`, `CapEff=0`, `/health` OK, heartbeat OK) |
