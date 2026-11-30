# Soroban Quorum — API Specification

**Last Updated:** 2026-11-30  
**Status:** Verified Against `soroban-quorum-server/src/routes/` (14 Routes)  
**Scope:** Exact HTTP endpoints, Zod request schemas, response DTOs, error codes, and route edge cases

---

## 1. Purpose

This specification documents the exact HTTP REST API exposed by `soroban-quorum-server/` (`src/app.ts` and `src/routes/*.ts`). Every endpoint, field, status code, and edge case reflects implemented source code without invented routes or parameters.

---

## 2. Transport, Auth, CORS & Error Envelope

- **Base URL (Default):** `http://localhost:3001`
- **Authentication / Authorization:** **None.** All 14 endpoints are unauthenticated in Phase 1 ([OPD-01](./OPEN_PRODUCT_DECISIONS.md#opd-01--authentication-access-control-and-audit-attribution)). Self-hosted deployments must enforce perimeter/proxy access control.
- **CORS:** Single `origin` string from `CORS_ORIGIN` (`http://localhost:5173` default; [OPD-08](./OPEN_PRODUCT_DECISIONS.md#opd-08--multi-origin-cors-policy-vs-webauthn_allowed_origins)).
- **Standard Error Response Envelope (`src/app.ts:32-52`):**
  ```json
  {
    "error": {
      "code": "VALIDATION_ERROR",
      "message": "Human-readable message",
      "details": {}
    }
  }
  ```
  Mapped `QuorumError` codes: `VALIDATION_ERROR` (`400`), `NOT_FOUND` (`404`), `CONFLICT` (`409`), `EXPIRED_AUTHORIZATION` (`410`), `AUTHORIZATION_INTEGRITY_ERROR` (`422`), `BLOCKCHAIN_SUBMISSION_ERROR` (`502`). Unhandled exceptions return `INTERNAL_ERROR` (`500`).

---

## 3. Health & Readiness Endpoints (`src/routes/health.ts`)

### 3.1 `GET /health`
- **Response `200`:** `{ "status": "ok", "service": "soroban-quorum-api", "timestamp": "2026-11-30T14:24:54.289Z" }`

### 3.2 `GET /ready`
Runs `SELECT 1` against PostgreSQL and queries Soroban RPC `getLatestLedgerSequence()`.
- **Response `200`:** `{ "status": "ready", "database": "ok", "rpcLatestLedger": 6005010 }`
- **Response `503`:** `{ "status": "not_ready", "error": "<reason>" }`

---

## 4. Smart Account Endpoints (`src/routes/smart-accounts.ts`)

### 4.1 `POST /v1/smart-accounts`
Registers an existing deployed Soroban `SmartAccount` contract after verifying network passphrase and inspecting live WASM digest scheme.
- **Request Body (`registerSmartAccountSchema`):**
  ```json
  {
    "contractId": "C...",          // required, /^C[A-Z2-7]{55}$/
    "label": "Treasury Wallet",    // required, string 1..120 chars
    "networkPassphrase": "Test SDF Network ; September 2015", // optional, defaults to server config
    "authDigestSchemeOverride": "preimage-v1" // optional: "legacy-concat" | "preimage-v1"
  }
  ```
- **Response `201` (`SmartAccountDto`):**
  ```json
  {
    "id": "uuid",
    "networkPassphrase": "Test SDF Network ; September 2015",
    "contractId": "C...",
    "label": "Treasury Wallet",
    "currentWasmHash": "c514d35e...",
    "authDigestScheme": "preimage-v1",
    "schemeOverride": false,
    "createdAt": "2026-11-30T...",
    "updatedAt": "2026-11-30T..."
  }
  ```
- **Errors:** `400 VALIDATION_ERROR` (schema, network mismatch, unknown WASM without override), `409 CONFLICT` (duplicate `(networkPassphrase, contractId)`).

### 4.2 `GET /v1/smart-accounts`
- **Query Params:** None (no pagination/filtering). Ordered by `createdAt DESC`.
- **Response `200`:** `{ "accounts": SmartAccountDto[] }`

### 4.3 `GET /v1/smart-accounts/:id`
- **Path Param:** `id` (UUID; *not Zod-validated in route*, so malformed UUID throws Postgres syntax error `500`).
- **Response `200`:** `SmartAccountDto` | **Errors:** `404 NOT_FOUND`.

---

## 5. Signing Request Endpoints (`src/routes/signing-requests.ts`)

### 5.1 `POST /v1/signing-requests`
Creates a signing request, extracts smart-account auth entries, enforces mutation & expiration guards, computes frozen hashes, and opens initial `ACTIVE` session.
- **Request Body (`createSigningRequestSchema`):**
  - `smartAccountId`: UUID string *(required)*
  - `title`: string (`1..160`, *required*)
  - `description`: string (`<= 2000`, *optional*)
  - `requiredThreshold`: coerced int (`1..15`, *required*; must be `<= participants.length`)
  - `contextRuleIds`: coerced int `>= 0` array (`min 1`, *required*)
  - `signatureExpirationLedger`: coerced int `>= 1` *(optional; overrides raw entry expiration if provided)*
  - **XDR Input (Zod `.refine`):** EITHER `simulatedTransactionXdr` OR (`hostFunctionXdr` AND non-empty `authEntryXdrs`)
  - `participants`: non-empty array of:
    - `{ signerType: "ED25519_EXTERNAL", verifierAddress: C-addr, publicKeyHex: 64 hex, label?: string }`
    - `{ signerType: "WEBAUTHN_EXTERNAL", verifierAddress: C-addr, publicKeyHex: >=130 even hex, label?: string }`
    - `{ signerType: "DELEGATED_G", accountAddress: G-addr, label?: string }`
  - `allowWalletMutation`: boolean *(default `false`)*
  - `allowShortExpirationForTest`: boolean *(default `false`)*
- **Response `201`:** `SigningRequestDetailDto` (`id, smartAccountId, smartAccountContractId, title, description, status: "OPEN", requiredThreshold, verifiedSignatureCount: 0, minExpirationLedger, isWalletMutation, walletMutationFunctions, frozenContextHash, hostFunctionXdr, invocationSummary, frozenContextJson, entries, participants, collectedSignatures, sessions, attempts, createdAt, updatedAt`).
- **Errors:** `400 VALIDATION_ERROR` (bad XDR, `ADDRESS_WITH_DELEGATES`, threshold mismatch, buffer too short, unacknowledged wallet mutation, duplicate participant fingerprint), `404 NOT_FOUND` (`smartAccountId` missing), `422 AUTHORIZATION_INTEGRITY_ERROR` (live WASM drifted), `500` (unhandled PG `23505` if exact `frozenContextHash` already exists on account).

### 5.2 `GET /v1/signing-requests`
- **Query Params:** None (unbounded scan ordered by `createdAt DESC`).
- **Response `200`:** `{ "requests": SigningRequestSummaryDto[] }` (`id, smartAccountId, smartAccountContractId, title, status, requiredThreshold, verifiedSignatureCount, minExpirationLedger, isWalletMutation, frozenContextHash, createdAt, updatedAt`).

### 5.3 `GET /v1/signing-requests/:id`
- **Path Param:** `id` (not UUID-validated before DB query).
- **Response `200`:** `SigningRequestDetailDto` | **Errors:** `404 NOT_FOUND`. *(Note: `CollectedSignatureDto` omits stored `webauthn_auth_data_b64u` and `webauthn_client_data_b64u` columns.)*

### 5.4 `POST /v1/signing-requests/:id/sessions`
Inserts a new `ACTIVE` session row (`createOrGetSigningSession` always inserts rather than reusing).
- **Request Body (`createSigningSessionSchema`, defaults `{}`):** `{ "createdBy": "alice" }` (`<= 120`, optional, defaults `"participant"`).
- **Response `201`:** `{ "sessionId": "uuid", "request": SigningRequestDetailDto }`
- **Errors:** `404 NOT_FOUND`, `409 CONFLICT` (status not `OPEN`/`READY`).

### 5.5 `POST /v1/signing-requests/:id/signatures`
Verifies and persists one partial signature inside `SELECT ... FOR UPDATE`.
- **Request Body (`submitSignatureSchema`):**
  - Shared: `expectedFrozenContextHash` (64-hex, *required*), `authorizationEntryId` (UUID, *optional*, defaults `entries[0]`), `sessionId` (UUID, *optional*).
  - Variant `ED25519_EXTERNAL`: `verifierAddress`, `publicKeyHex` (64-hex), `signatureHex` (128-hex).
  - Variant `WEBAUTHN_EXTERNAL`: `verifierAddress`, `publicKeyHex` (`>=130` even hex), `authenticatorDataBase64Url`, `clientDataJsonBase64Url`, `signatureBase64Url`.
  - Variant `DELEGATED_G`: `accountAddress` (`G...`), `signedAuthEntryXdr` (base64 `SorobanAuthorizationEntry`).
- **Response `200`:** Updated `SigningRequestDetailDto`.
- **Errors:** `400`, `404`, `409` (non-`OPEN`/`READY` status or already signed this entry), `410 EXPIRED_AUTHORIZATION`, `422 AUTHORIZATION_INTEGRITY_ERROR` (hash mismatch, corrupted context, unknown participant, digest mismatch, crypto verification failure).

### 5.6 `POST /v1/signing-requests/:id/assemble`
Zero-trust re-verifies every persisted signature and builds canonical `AuthPayload` + nested `DELEGATED_G` auth entries.
- **Request Body (`assembleRequestSchema`, defaults `{}`):** `{ "sessionId": "uuid" }` (optional).
- **Response `200`:** `{ "hostFunctionXdr": "...", "assembledAuthEntryXdrs": ["..."], "frozenContextHash": "..." }`
- **Errors:** `400`, `404`, `409` (non-`OPEN`/`READY` or `< requiredThreshold`), `410 EXPIRED_AUTHORIZATION`, `422 AUTHORIZATION_INTEGRITY_ERROR`.

### 5.7 `POST /v1/signing-requests/:id/resimulate`
Calls `assembleAuthorization` then runs RPC `simulateTransaction` + `assembleTransaction` with fresh fee-payer sequence.
- **Request Body (`resimulateRequestSchema`):** `{ "sessionId": "uuid", "feePayerAddress": "G...", "feeStroops": "100000" }` (`sessionId` & `feeStroops` optional).
- **Response `200`:** `{ "attemptId": "uuid", "assembledTransactionXdr": "...", "minResourceFee": "12345", "latestLedger": 6005036, "assembledAuthEntryXdrs": ["..."] }`
- **Errors:** Same as `/assemble` + `502 BLOCKCHAIN_SUBMISSION_ERROR`.

### 5.8 `POST /v1/signing-requests/:id/submit`
Calls `assembleAuthorization`, submits via `RPC` or `RELAYER`, persists `transaction_attempts`, updates request status.
- **Request Body (`submitRequestSchema`):**
  - `{ "channel": "RPC", "sessionId": "uuid"?, "signedTransactionXdr": "AAAA..." }`
  - OR `{ "channel": "RELAYER", "sessionId": "uuid"? }`
- **Response `200` (`RPC` `SUCCESS`/`TIMEOUT`):** `{ "attemptId": "uuid", "txHash": "...", "status": "SUCCESS" | "TIMEOUT", "ledgerNumber": 6005036 | null, "errorMessage"?: string }`
- **Response `200` (`RELAYER`):** `{ "attemptId": "uuid", "txHash": "...", "status": "SUBMITTED", "ledgerNumber": null }`
- **Errors:** `400` (`RELAYER_URL` unconfigured), `422` (`RPC` `func`/`auth[]` byte-mismatch or >1 op), `502` (`RPC` on-chain `FAILED` — committed to DB before throwing — or Relayer HTTP failure).

### 5.9 `GET /v1/signing-requests/:id/audit`
Loads **all** rows in `audit_events`, runs full `verifyAuditChain`, and filters to `entityId === :id`. Does **not** return `404` for unknown IDs.
- **Response `200`:**
  ```json
  {
    "signingRequestId": "uuid",
    "chainIntegrity": { "valid": true },
    "events": [
      {
        "id": "uuid",
        "seq": 1,
        "entityType": "SIGNING_REQUEST",
        "entityId": "uuid",
        "eventType": "SIGNING_REQUEST_CREATED",
        "actor": "initiator",
        "payload": {},
        "prevEventHash": "0000...0000",
        "eventHash": "...",
        "createdAt": "2026-11-30T..."
      }
    ]
  }
  ```
