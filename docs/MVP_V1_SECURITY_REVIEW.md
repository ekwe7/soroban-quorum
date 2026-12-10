# Soroban Quorum — MVP V1 Security Review

**Date:** 2026-12-10  
**Scope:** Authentication, route authorization, input/XDR validation, WebAuthn enforcement, logging redaction, rate limiting, SQL safety, and container/proxy configuration.

---

## 1. Verified Security Controls

- **Zero Private-Key Custody:** PostgreSQL schema ([schema/index.ts](../soroban-quorum-server/src/database/schema/index.ts)) and Zod DTOs ([schemas.ts](../soroban-quorum-server/src/shared/schemas.ts)) store zero `S...` secret seeds, mnemonics, or private WebAuthn keys.
- **Constant-Time Operator Auth:** [auth.ts](../soroban-quorum-server/src/middleware/auth.ts) hashes both expected and provided `OPERATOR_API_TOKEN` values with SHA-256 and compares with `crypto.timingSafeEqual`. `NODE_ENV=production` fails closed unless `OPERATOR_API_TOKEN` (>= 16 chars) or explicit `ALLOW_UNAUTHENTICATED_PROXY_MODE=true` is configured ([config/index.ts](../soroban-quorum-server/src/config/index.ts)).
- **Cryptographic & WebAuthn Verification:** [signature-verifier.ts](../soroban-quorum-server/src/integrations/stellar/signature-verifier.ts) enforces `Ed25519` digest verification, `Delegated (G...)` nested `__check_auth` validation, and `WebAuthn P-256` `type === "webauthn.get"`, `challenge === base64url(authDigest)`, `origin ∈ WEBAUTHN_ALLOWED_ORIGINS`, `rpIdHash === sha256(WEBAUTHN_RP_ID)`, `UP`/`UV` flags, `!(!BE && BS)`, and low-S normalization.
- **SQL & Log Safety:** All database queries use Drizzle parameterized builders; Pino redacts `authorization`, `x-api-key`, `token`, `apiKey`, `set-cookie`, and WebAuthn signature fields (`LOG_REDACT_PATHS`).
- **Container & HTTP Headers:** `docker-compose.prod.yml` runs non-root `node`/`nginx` users with `cap_drop: [ALL]` and `no-new-privileges:true`; API and Caddy/Nginx set `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`, `Referrer-Policy: no-referrer`, and `Cache-Control: no-store` on `/v1/*`.

---

## 2. Findings & Dispositions

### SEC-V1-01 (MEDIUM -> RESOLVED): Unauthenticated Operator Read Endpoints
- **Finding:** `GET /v1/smart-accounts`, `GET /v1/smart-accounts/:id`, `GET /v1/signing-requests`, `GET /v1/signing-requests/:id/audit`, and `GET /v1/audit` did not enforce `operatorAuthHook` when `OPERATOR_API_TOKEN` was configured, exposing contract IDs, signing request metadata, participant public keys, and audit logs without Bearer authentication.
- **Remediation:** Applied `operatorAuthHook` to all five operator read routes ([smart-accounts.ts](../soroban-quorum-server/src/routes/smart-accounts.ts), [signing-requests.ts](../soroban-quorum-server/src/routes/signing-requests.ts), [audit.ts](../soroban-quorum-server/src/routes/audit.ts)) and added `401 UNAUTHORIZED` regression tests in [api-contracts.test.ts](../soroban-quorum-server/tests/integration/api-contracts.test.ts).
- **Preserved Co-Signer Access:** `GET /v1/signing-requests/:id` (128-bit UUIDv4 capability URL) and `POST /v1/signing-requests/:id/signatures` remain accessible without `OPERATOR_API_TOKEN` so external co-signers can load a shared session link and submit cryptographic signatures.

### SEC-V1-02 (LOW -> DOCUMENTED): Unauthenticated Signature Submission Endpoint
- **Endpoint:** `POST /v1/signing-requests/:id/signatures`.
- **Threat Model & Mitigation:** Intentionally open to co-signers who do not hold `OPERATOR_API_TOKEN`. Mitigated by strict `signing_participants` membership check, full off-chain cryptographic signature verification against `frozen_context_hash`/`authDigest`, `409` duplicate-signature rejection, `410` ledger expiration enforcement, `BODY_LIMIT_BYTES` (`1 MiB`), and per-IP rate limiting.

### SEC-V1-03 (MEDIUM -> DOCUMENTED): Single-Process In-Memory Rate Limiter
- **Finding:** [rate-limit.ts](../soroban-quorum-server/src/middleware/rate-limit.ts) tracks fixed-window per-IP buckets in a process-local `Map` (`MAX_TRACKED_CLIENT_BUCKETS = 10_000`).
- **Disposition:** Acceptable for the declared single-tenant, single-API-replica MVP v1 deployment model (`docker-compose.prod.yml`). Multi-replica horizontal scaling requires an external reverse-proxy or shared rate-limit store post-v1.

### SEC-V1-04 (LOW -> DOCUMENTED): Shared `OPERATOR_API_TOKEN` & Self-Asserted `x-quorum-actor`
- **Finding:** Operators share a single `OPERATOR_API_TOKEN` and self-assert `x-quorum-actor` for audit attribution.
- **Disposition:** Matches the single-tenant MVP v1 model. Multi-user RBAC / OIDC attribution is deferred post-v1 (`OPD-01`).
