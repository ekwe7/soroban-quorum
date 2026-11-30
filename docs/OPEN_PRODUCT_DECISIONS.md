# Soroban Quorum — Open Product Decisions

**Last Updated:** 2026-11-30  
**Status:** Active Decision Register  
**Scope:** Unresolved product, UX, security, and operational decisions identified during code inspection prior to completing Phase 1 UI/release and starting Phase 2

---

## 1. Purpose

Source inspection of `soroban-quorum-server/`, `soroban-quorum-client/`, and `infrastructure/docker-compose.yml` uncovered behaviours where the codebase either leaves lifecycle branches unimplemented or lacks an explicit product rule. Rather than guessing or inventing unbuilt features in the specification or UI wireframes, this register captures each open decision (`OPD-01` through `OPD-12`) so stakeholders can resolve them explicitly before Phase 1 release hardening and Phase 2 Timelock work.

---

## 2. Decision Register

### OPD-01 — Authentication, Access Control, and Audit Attribution
- **Observed Code State:** All 14 endpoints in `soroban-quorum-server/src/routes/` have **no** authentication middleware, session tokens, API keys, or RBAC. `actor` in `audit_events` defaults to static strings (`"operator"`, `"initiator"`, `"participant"`, `"system"`, `"relayer"`) or submitted public signer fingerprints / fee-payer addresses (`co-signing-service.ts`).
- **Missing Decision:**
  1. For self-hosted single-team deployments, should Soroban Quorum rely purely on network/reverse-proxy authentication (e.g., VPN / OIDC proxy), or implement application-level operator API keys / wallet signature login (SEP-10 or signed challenge)?
  2. Should public co-signer links allow submitting signatures without full operator privileges, while restricting `POST /v1/smart-accounts`, `POST /v1/signing-requests`, and `POST /submit` to authenticated proposers/operators?
- **Impacted Artifacts:** [SECURITY_MODEL.md](./SECURITY_MODEL.md), [THREAT_MODEL.md](./THREAT_MODEL.md), [API_SPECIFICATION.md](./API_SPECIFICATION.md), [UI Page Inventory](./design/PAGE_INVENTORY.md).

### OPD-02 — Signing Request Cancellation Workflow
- **Observed Code State:** `"CANCELLED"` is present in `SIGNING_REQUEST_STATUSES` (`shared/types.ts`) and Postgres `CHECK` constraint (`0000_initial.sql`), and described in `DOMAIN_MODEL.md`, **but no route or `CoSigningService` method transitions a request to `CANCELLED`**.
- **Missing Decision:**
  1. Should `POST /v1/signing-requests/:id/cancel` be added for Phase 1 release?
  2. Who is authorized to cancel (`OPEN` vs `READY` requests), and should a cancellation require an explicit reason or threshold confirmation?
- **Impacted Artifacts:** [DOMAIN_MODEL.md](./DOMAIN_MODEL.md), [Domain Model Class Diagram](./diagrams/png/class-domain-model.png), [PAGE_INVENTORY.md](./design/PAGE_INVENTORY.md).

### OPD-03 — Post-Submission `SUBMITTED` Reconciliation and `FAILED` Retry Policy
- **Observed Code State:**
  - `POST /v1/signing-requests/:id/submit` with `channel: "RELAYER"` or RPC `"TIMEOUT"` leaves `signing_requests.status = "SUBMITTED"` with **no background worker poller** to resolve `SUBMITTED` → `EXECUTED` or `FAILED`.
  - When RPC returns `"FAILED"` (e.g., transient fee bump / outer fee-payer sequence race while inner smart-account signatures remain valid and unexpired), `signing_requests.status` becomes `"FAILED"`, which **blocks** calling `/assemble`, `/resimulate`, or `/submit` again (`require status IN ('OPEN', 'READY')`).
- **Missing Decision:**
  1. Should `expiration-worker.ts` poll `transaction_attempts` in `SUBMITTED` / `TIMEOUT` state via Soroban RPC `getTransaction` (and optional Relayer status polling)?
  2. Should a `FAILED` outer submission allow re-simulation and retry from a new fee-payer envelope so long as `minExpirationLedger > latestLedger` and signatures remain valid, or force creating a new signing request?
- **Impacted Artifacts:** [COSIGNING_FLOW.md](./COSIGNING_FLOW.md), [ERROR_HANDLING.md](./ERROR_HANDLING.md), [Transaction Submission Flow](./design/user-flows/transaction-submission.md).

### OPD-04 — Participant Discovery, Invite Links, and Session Lifecycle
- **Observed Code State:**
  - `POST /v1/signing-requests/:id/sessions` always inserts a new `ACTIVE` session row (`createOrGetSigningSession` despite the name).
  - Neither `POST /signatures`, `/assemble`, `/resimulate`, nor `/submit` verifies that an optional `sessionId` belongs to `signingRequestId` or is `ACTIVE`.
  - Only the single passed `sessionId` transitions to `COMPLETED` on RPC `SUCCESS`; other concurrent `ACTIVE` sessions remain `ACTIVE` indefinitely until request expiration/invalidation. No manual session close/revoke endpoint exists.
- **Missing Decision:**
  1. How should a proposer share a signing request with co-signers (plain URL `/requests/:id`, per-session URL `/requests/:id/sessions/:sessionId`, or signed capability token)?
  2. Should closing one session on `SUCCESS` mark all remaining `ACTIVE` sessions on that request `CLOSED`, and should operators be able to revoke/close an `ACTIVE` session manually?
- **Impacted Artifacts:** [Async Co-Signing Sequence](./diagrams/png/sequence-async-cosigning.png), [Asynchronous Co-Signing Flow](./design/user-flows/asynchronous-cosigning.md).

### OPD-05 — Multi-Entry Transactions and External Co-Authorized Contracts
- **Observed Code State:**
  - `createSigningRequest` (`co-signing-service.ts`) filters `extracted.authEntries` down to entries matching `account.contractId` and silently ignores auth entries for any other contract or external address (`sourceAccount`/contract).
  - The API accepts a single flat `contextRuleIds: number[]` and single optional `signatureExpirationLedger` applied identically to every retained smart-account entry.
- **Missing Decision:**
  1. If a Soroban transaction invokes multiple contracts requiring distinct non-smart-account auth entries (or separate `contextRuleIds` / expirations per sub-invocation), should `POST /v1/signing-requests` preserve external non-smart-account auth entries or fail fast when non-smart-account entries exist?
  2. Should `contextRuleIds` and `signatureExpirationLedger` be configurable per `entryIndex` in the create request DTO and UI?
- **Impacted Artifacts:** [API_SPECIFICATION.md](./API_SPECIFICATION.md), [FUNCTIONAL_REQUIREMENTS.md](./FUNCTIONAL_REQUIREMENTS.md), [Signing Request Creation Flow](./design/user-flows/signing-request-creation.md).

### OPD-06 — WebAuthn `publicKeyHex` Storage Width (`pubKey65 || credentialId`)
- **Observed Code State:** `participantInputSchema` and `submitSignatureSchema` accept `publicKeyHex` of `>= 130` hex chars (`>= 65` bytes), while `buildSignerFingerprint`, `signing_participants`, and `assembleAuthorization` truncate to `.slice(0, 130)` (`65` bytes `0x04 || x || y`). Some OpenZeppelin `stellar-accounts` WebAuthn verifier deployments include `credentialId` bytes after the 65-byte uncompressed P-256 key inside signer registration.
- **Missing Decision:** Must UI registration/participant input preserve full `pubKey65 || credentialId` bytes alongside the 65-byte cryptographic key for `AuthPayload.signers` key construction during browser WebAuthn end-to-end tests, or does `webauthn_verifier` key strictly on 65 bytes?
- **Impacted Artifacts:** [TECHNICAL_DESIGN.md](./TECHNICAL_DESIGN.md), [WebAuthn Signing Flow](./design/user-flows/webauthn-signing.md), [TESTING_STRATEGY.md](./TESTING_STRATEGY.md).

### OPD-07 — SmartAccount WASM Upgrade & `schemeOverride` Handling
- **Observed Code State:**
  - `smart_accounts` stores `scheme_override: boolean`, and `POST /v1/smart-accounts` accepts `authDigestSchemeOverride` for unknown WASM hashes.
  - However, `expiration-worker.ts` updates `current_wasm_hash` automatically when `live.wasmHashHex !== acc.currentWasmHash`, ignoring `scheme_override` and **not invalidating** open requests if the contract upgraded to an unrecognized WASM hash (`live.inferredScheme === null`). There is also no API endpoint to update a SmartAccount's `authDigestScheme` override after an on-chain upgrade.
- **Missing Decision:**
  1. When a registered SmartAccount upgrades to an unrecognized WASM hash, should the worker mark open requests `INVALIDATED` conservatively (or mark the account `SCHEME_UNKNOWN` pending operator review)?
  2. Should an operator endpoint (`PATCH /v1/smart-accounts/:id`) allow updating `label` and `authDigestSchemeOverride`?
- **Impacted Artifacts:** [Backend Architecture Class Diagram](./diagrams/png/class-backend-architecture.png), [OPD-12](#opd-12--smartaccount-edit--archive--delete-lifecycle).

### OPD-08 — Multi-Origin CORS Policy vs. `WEBAUTHN_ALLOWED_ORIGINS`
- **Observed Code State:** `WEBAUTHN_ALLOWED_ORIGINS` parses a comma-separated list (`src/config/index.ts`), whereas `CORS_ORIGIN` is passed verbatim as a single string to `@fastify/cors`.
- **Missing Decision:** Should `CORS_ORIGIN` accept comma-separated origins (matching `WEBAUTHN_ALLOWED_ORIGINS`) when multiple browser origins (e.g., localhost + staging domain) access one self-hosted coordinator?
- **Impacted Artifacts:** [CONFIGURATION_AND_ENVIRONMENT.md](./CONFIGURATION_AND_ENVIRONMENT.md), [DEPLOYMENT_GUIDE.md](./DEPLOYMENT_GUIDE.md).

### OPD-09 — Audit Trail Verification Scaling and List Pagination
- **Observed Code State:**
  - `GET /v1/signing-requests/:id/audit` queries **every** row in `audit_events`, validates the full chain in Node.js memory (`verifyAuditChain`), and filters `entityId` in memory; it also returns `200` with empty `events: []` for nonexistent request IDs.
  - `GET /v1/smart-accounts` and `GET /v1/signing-requests` have no pagination, filtering, or search parameters and fetch all `collected_signatures` rows across all requests.
- **Missing Decision:** What pagination limits (`limit`, `cursor`/`offset`), status filters, and periodic audit chain checkpointing rules should be introduced before production multi-month usage?
- **Impacted Artifacts:** [NON_FUNCTIONAL_REQUIREMENTS.md](./NON_FUNCTIONAL_REQUIREMENTS.md), [API_SPECIFICATION.md](./API_SPECIFICATION.md), [DATABASE_DESIGN.md](./DATABASE_DESIGN.md).

### OPD-10 — Frontend Settings & Environment Switching Behaviour
- **Observed Code State:** All network (`STELLAR_NETWORK_PASSPHRASE`, `SOROBAN_RPC_URL`), security (`WEBAUTHN_RP_ID`, `AUTH_EXPIRATION_MIN_BUFFER_LEDGERS`), and relayer (`RELAYER_URL`) settings live exclusively in server `.env` variables; the client only reads build-time `VITE_API_BASE_URL` and `GET /ready`.
- **Missing Decision:** Should the UI "Settings & Network Configuration" page be **read-only operational diagnostics** (backed by a future safe server `/v1/config` summary endpoint) plus local client API endpoint preference, or omit editable server settings completely to avoid false mutability?
- **Impacted Artifacts:** [PAGE_INVENTORY.md](./design/PAGE_INVENTORY.md#page-17--settings-and-network-configuration).

### OPD-11 — Primary Fee-Payer Signing UX for Phase 1.5
- **Observed Code State:** Backend supports both `channel: "RPC"` (caller supplies outer fee-payer-signed XDR via Freighter/Varial or Stellar CLI) and `channel: "RELAYER"` (`POST` `{ func, auth }` to OpenZeppelin Relayer Channels), while `soroban-quorum-client` currently only exposes `resimulate`.
- **Missing Decision:** In the finished Phase 1 Web Console, should browser wallet outer-transaction signing (`Freighter` / `Varial` SEP-43) be primary with CLI copy/paste XDR fallback, and how should Relayer availability be advertised to the frontend before submission?
- **Impacted Artifacts:** [PAGE_INVENTORY.md](./design/PAGE_INVENTORY.md#page-14--transaction-submission-and-status), [Transaction Submission Flow](./design/user-flows/transaction-submission.md).

### OPD-12 — SmartAccount Edit / Archive / Delete Lifecycle
- **Observed Code State:** Only `POST /v1/smart-accounts`, `GET /v1/smart-accounts`, and `GET /v1/smart-accounts/:id` exist. Registered SmartAccounts cannot be renamed, archived, or deleted (though schema has `ON DELETE CASCADE` on `signing_requests`).
- **Missing Decision:** Should SmartAccounts support archival/soft-hide vs deletion, and how should `audit_events` (which reference `entity_id` without a foreign key) behave if an account is archived?
- **Impacted Artifacts:** [DATABASE_DESIGN.md](./DATABASE_DESIGN.md), [Account Management Flow](./design/user-flows/account-management.md).
