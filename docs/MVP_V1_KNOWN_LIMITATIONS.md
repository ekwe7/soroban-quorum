# Soroban Quorum — MVP V1 Known Limitations

**Last Updated:** 2026-12-10  
**Scope:** Documented operational, cryptographic, and UX boundaries of Soroban Quorum MVP v1.

---

## 1. Deferred External Validation
- **Live Stellar Testnet (`test:testnet`):** Local verification uses mocked Soroban RPC responses. Live Testnet smart-account deployment, `resimulateAndAssemble`, and on-chain `__check_auth` execution are not re-verified in the v1 release gate and must be validated before production Mainnet use.
- **Live Hosted OpenZeppelin Relayer (`relayer-hosted-testnet.test.ts`):** Relayer client, idempotency, worker leases, retry scheduling, and metrics are verified against mocked HTTP providers and PostgreSQL 16; live `channels.openzeppelin.com/testnet` submission requires operator API credentials (`RUN_LIVE_RELAYER_TESTS=1`).

## 2. Deployment & Security Boundaries
- **Single-Tenant Operator Model:** Authentication uses a single shared `OPERATOR_API_TOKEN` (with self-asserted `x-quorum-actor`) or `ALLOW_UNAUTHENTICATED_PROXY_MODE=true` behind a VPN/OIDC reverse proxy. There is no multi-user registration, RBAC, or tenant isolation.
- **Co-Signer Capability Links:** `GET /v1/signing-requests/:id` and `POST /v1/signing-requests/:id/signatures` remain accessible without `OPERATOR_API_TOKEN` so distributed co-signers can view and sign via session URLs.
- **Single-Process Rate Limiter:** `rate-limit.ts` uses an in-memory per-process `Map`; deploy a single `api` replica or enforce rate limiting at the reverse proxy.
- **Same-`rpId` WebAuthn Passkeys:** Passkey assertions are strictly bound to `WEBAUTHN_RP_ID` and `WEBAUTHN_ALLOWED_ORIGINS` (HTTPS required outside `localhost`).

## 3. Deferred Product & UX Scope (Post-V1)
- **Manual XDR/Hex Copy-Paste for Non-Passkey Flows:** `Delegated (G...)` signing, `Ed25519` signing, and `RPC` fee-payer envelope signing use manual XDR/hex copy-paste in the UI (no direct Freighter/SEP-43 browser extension bridge in v1).
- **Phase 2 Governance & Social Recovery:** `TimelockController` operations and `SocialRecovery` monitoring are excluded from v1.
- **`CAP-71-01` `ADDRESS_WITH_DELEGATES`:** Explicitly rejected at request creation (`400 VALIDATION_ERROR`).
