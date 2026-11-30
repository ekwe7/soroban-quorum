# Soroban Quorum — Threat Model

**Last Updated:** 2026-11-30  
**Status:** Active Threat Analysis (Verified Against Codebase)  
**Scope:** Phase 1 Trust Boundaries, Threat Vectors (`TH-01`–`TH-14`), Implemented Mitigations & Known Gaps

---

## 1. Purpose

This document identifies realistic threats across Soroban Quorum's trust boundaries (Browser UI -> Fastify API -> PostgreSQL -> Worker -> Soroban RPC / OpenZeppelin Relayer -> Stellar Network), strictly separating **implemented defenses** from **gaps / recommended mitigations**.

Related references: [SECURITY_MODEL.md](./SECURITY_MODEL.md), [ERROR_HANDLING.md](./ERROR_HANDLING.md), [OPEN_PRODUCT_DECISIONS.md](./OPEN_PRODUCT_DECISIONS.md).

---

## 2. Trust Boundaries

1. **TB-1 (Browser / Co-Signer Clients <-> Fastify API):** Untrusted HTTP input. **Currently unauthenticated**; CORS defaults to `http://localhost:5173`.
2. **TB-2 (API / Worker <-> PostgreSQL):** Internal trusted SQL network, treated defensively as *zero-trust* during signature assembly (`frozenContextHash` + cryptographic re-verification).
3. **TB-3 (API / Worker <-> Soroban RPC):** External network boundary returning `latestLedger`, WASM hashes, account sequences, and simulation results.
4. **TB-4 (API <-> OpenZeppelin Relayer):** External HTTP API authenticated by optional `RELAYER_API_KEY` bearer token.

---

## 3. Threat Catalog

| ID | Threat Vector | Boundary | Impact | Current Mitigation Status | Recommended Remediation / Reference |
|---|---|---|---|---|---|
| **TH-01** | Unauthenticated SmartAccount registration, request creation, or Relayer fee-sponsor drainage | `TB-1` | High (DoS / fee drainage if Relayer configured) | **GAP — No API Auth/RBAC** | Isolate API behind VPN/OIDC reverse proxy now; implement auth model per [OPD-01](./OPEN_PRODUCT_DECISIONS.md#opd-01--authentication-access-control-and-audit-attribution) |
| **TH-02** | Silent parameter substitution (`nonce`, `expiration`, `contextRuleIds`, `invocation`) mid-signing | `TB-1`, `TB-2` | Critical | **IMPLEMENTED:** 7-field `frozenContextHash` verified on every `/signatures`, `/assemble`, `/resimulate`, `/submit` (`422`) | None (proven by `TC-03`, `TC-07`) |
| **TH-03** | Social-engineered SmartAccount takeover (`add_signer`, `upgrade`, `add_context_rule`) disguised as normal tx | `TB-1` | Critical | **IMPLEMENTED:** Recursive `WALLET_MUTATION_FUNCTIONS` check requires `allowWalletMutation=true` (`400`) | Add explicit typed-confirmation modal in finished UI |
| **TH-04** | Database tampering (editing `collected_signatures` or `verified_offchain = true`) | `TB-2` | Critical | **IMPLEMENTED:** `assembleAuthorization` cryptographically re-verifies every signature from raw bytes | Proven by integration tampering test |
| **TH-05** | WebAuthn cross-origin phishing / spoofed RP (`webauthn.rs` omits checks on-chain) | `TB-1` | High | **IMPLEMENTED:** Off-chain `origin ∈ WEBAUTHN_ALLOWED_ORIGINS`, `rpIdHash === sha256(WEBAUTHN_RP_ID)`, `challenge === authDigest`, `UP`/`UV`, low-S | Complete Playwright Chromium WebAuthn E2E tests |
| **TH-06** | Outer fee-payer XDR substitution on `POST /submit` (`channel: "RPC"`) | `TB-1` | Critical | **IMPLEMENTED:** Decodes envelope, enforces 1 `invokeHostFunction` op with byte-for-byte `func` & `auth[]` equality (`422`) | — |
| **TH-07** | Concurrent `POST /submit` racing two identical/competing broadcasts | `TB-1`, `TB-3` | Medium-High | **GAP:** `assembleAuthorization` lock releases before external RPC/Relayer call | Add transitional DB submission lock/idempotency key ([OPD-03](./OPEN_PRODUCT_DECISIONS.md#opd-03--post-submission-submitted-reconciliation-and-failed-retry-policy)) |
| **TH-08** | SmartAccount contract upgrade changes digest scheme while requests are `OPEN` | `TB-3` | Medium-High | **PARTIALLY IMPLEMENTED:** Worker marks `INVALIDATED` across known hashes; **Gap:** ignores `schemeOverride` & unknown WASM hashes | Resolve `inferredScheme === null` & `schemeOverride` ([OPD-07](./OPEN_PRODUCT_DECISIONS.md#opd-07--smartaccount-wasm-upgrade--schemeoverride-handling)) |
| **TH-09** | `audit_events` silent deletion, payload edit, or reordering | `TB-2` | High | **IMPLEMENTED:** `pg_advisory_xact_lock(99887766)` + SHA-256 chain + `verifyAuditChain` | Anchor head `event_hash` externally to WORM storage for root-compromise defense |
| **TH-10** | Full-table O(N) DoS via `GET /audit` and `GET /v1/signing-requests` | `TB-1`, `TB-2` | Medium | **GAP:** Unbounded queries scan all `audit_events` / `collected_signatures` in Node memory | Implement pagination & checkpointed audit verification ([OPD-09](./OPEN_PRODUCT_DECISIONS.md#opd-09--audit-trail-verification-scaling-and-list-pagination)) |
| **TH-11** | Secret leakage (`DATABASE_URL`, `RELAYER_API_KEY`, auth headers) | Runtime / Logs | High | **IMPLEMENTED:** `redactConfigForLogs` + Pino header redaction + `.gitignore` excludes `.env` | Keep `.env` out of git commits |
| **TH-12** | Malicious / stale Soroban RPC returning false `latestLedger` or spoofed simulation | `TB-3` | Medium | **PARTIAL:** Network passphrase checked on registration; external RPC is trusted for `latestLedger` & WASM bytes | Run team-controlled Soroban RPC node in production |
| **TH-13** | Non-UUID `:id` or duplicate `frozenContextHash` leaking raw DB errors (`500`) | `TB-1` | Low | **GAP:** Missing route `:id` UUID Zod schema & PG `23505` -> `409` mapping | Add param Zod schemas and `23505` handler |
| **TH-14** | Cross-user session hijacking (`sessionId` not bound to parent request or auth identity) | `TB-1` | Medium | **GAP:** `sessionId` accepted without verifying `signingRequestId` ownership or `ACTIVE` status | Validate session ownership and status before persisting signature/assembly ([OPD-04](./OPEN_PRODUCT_DECISIONS.md#opd-04--participant-discovery-invite-links-and-session-lifecycle)) |
