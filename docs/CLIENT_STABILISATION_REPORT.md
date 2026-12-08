# Soroban Quorum — Client-Side Stabilisation, API Reconciliation & Wireframe Audit Report

**Date:** 2026-12-08  
**Worktree:** `/tmp/soroban-quorum-wireframe-audit` (branch `audit/wireframe-reconciliation-cleanup`, based on `origin/main` `3069513`)  
**Primary Working Tree:** `/home/ekwe/soroban-quorum` (untouched)  
**Scope:** Client-side completion, API contract audit, smart-account pagination fix, responsive & accessibility verification, and live local backend + Firefox browser verification. (`PR-R4` and backend relayer recovery enhancements remain deferred.)

---

## 1. Client Health Assessment

- **Overall Health:** Production-ready for Phase 1 Asynchronous Co-Signing across all `17` documented UI screens.
- **Static & Automated Gates:** Prettier formatting, strict TypeScript (`tsc --noEmit`), ESLint, Vitest/RTL unit & component tests, Vite production build, and `docs-ci.yml` Markdown link validation all pass after final edits.
- **Live Integration:** Verified in headless Firefox (`@playwright/test`) against the running local Fastify API (`http://localhost:3001`) and PostgreSQL 16 (`soroban-quorum-postgres` on port `5437`).

---

## 2. Existing Wireframe Inventory

All `8` SVG wireframes and supporting design specs were located and inspected in `docs/design/`:

| ID | File | Screens & Flows | Status |
|---|---|---|---|
| **WF-01** | `docs/design/wireframes/01-dashboard-desktop.svg` | Pages 01, 02, 05, 17 (`/`) | Complete |
| **WF-02** | `docs/design/wireframes/02-smart-accounts-desktop.svg` | Pages 03, 04 (`/accounts`, `/accounts/:id`, Register Drawer) | Complete (now includes `inspectWasm` & `PATCH` update) |
| **WF-03** | `docs/design/wireframes/03-create-signing-request-desktop.svg` | Pages 06, 08 (`/requests/new`, `MutationConfirmModal`) | Complete |
| **WF-04** | `docs/design/wireframes/04-signing-request-detail-desktop.svg` | Pages 07, 12 (`/requests/:id`) | Complete |
| **WF-05** | `docs/design/wireframes/05-signing-interfaces-desktop.svg` | Pages 09, 10, 11 (`/requests/:id/sessions/:sessionId`) | Complete (SEP-43 extension noted as Planned Phase 1.5) |
| **WF-06** | `docs/design/wireframes/06-resimulate-and-submit-desktop.svg` | Pages 13, 14 (`/requests/:id/execute`) | Complete |
| **WF-07** | `docs/design/wireframes/07-audit-and-error-states-desktop.svg` | Pages 15, 16 (`/requests/:id/audit`, error/recovery banners) | Complete |
| **WF-08** | `docs/design/wireframes/08-mobile-signing-session.svg` | Mobile `390px` Pages 05, 07, 11, 16 | Complete |

---

## 3. Wireframe-to-Screen Reconciliation

All `17` screens in `docs/design/PAGE_INVENTORY.md` are implemented and routed in `soroban-quorum-client/src/App.tsx`:

- **Pages 01–02 (`AppShell`, `LedgerStatusBar`, `DashboardPage`):** Left rail, top ledger/network bar, KPI strip (`fetchAllSmartAccounts` paginated), Action Required table, SmartAccounts strip.
- **Pages 03–04 (`SmartAccountsPage`, `SmartAccountDetailPage`):** Directory search over full paginated account list (`fetchAllSmartAccounts`), `RegisterAccountDrawer`, account metadata `<dl>`, `Inspect Live WASM` (`?inspectWasm=true`), `Update Account Label & Scheme Override` (`PATCH`), associated requests.
- **Pages 05–08 (`SigningRequestsPage`, `CreateSigningRequestPage`, `SigningRequestDetailPage`, `ParticipantRowBuilder`):** Queue filtering, request creation with `SimulatedTransactionXdr` vs `HostFunction + AuthEntry`, `MutationConfirmModal`, `ExternalAuth` modal, `Cancel`/`Retry`/`Close Session`/`Clone`.
- **Pages 09–12 (`SigningSessionPage`, `Ed25519SigningPanel`, `DelegatedSigningPanel`, `WebAuthnSigningPanel`, `AuthEntryInspector`):** All 3 signer types and decoded auth entry inspection.
- **Pages 13–14 (`RequestExecutePage`):** 3-step Assemble -> Re-Simulate -> Submit (`RPC` / `RELAYER`) pipeline + `TransactionAttempts` table.
- **Pages 15–17 (`AuditTrailPage`, error/recovery cards, `SettingsPage`):** Hash-chain verification (`chainValid`), pagination, `404`/`410`/`422`/`503` recovery, read-only `GET /v1/config` + in-memory `OperatorAuthContext`.

---

## 4. API Contract Reconciliation Matrix

| Endpoint | Method | Auth Hook | Backend Query / Body Contract | Client Implementation (`services/api.ts`) | Match |
|---|---|---|---|---|---|
| `/health` | `GET` | No | `{ status, service, timestamp }` | `getHealth()` | Exact |
| `/ready` | `GET` | No | `{ status, database, rpcLatestLedger }` / `503` | `getReady()` | Exact |
| `/v1/config` | `GET` | No | `PublicRuntimeConfigDto` | `getPublicConfig()` | Exact |
| `/v1/smart-accounts` | `GET` | No | `limit: 1..100` (default `50`), `offset >= 0`, `search` | `listSmartAccounts()` (`assertValidPagination(..., 100)`) | Fixed (`limit=200` -> `100` + offset loop) |
| `/v1/smart-accounts` | `POST` | Yes | `RegisterSmartAccountPayload` -> `201 SmartAccountDto` | `registerSmartAccount()` | Exact |
| `/v1/smart-accounts/:id` | `GET` | No | UUID param, `inspectWasm?: boolean` -> `SmartAccountDetailDto` | `getSmartAccount()` | Exact |
| `/v1/smart-accounts/:id` | `PATCH` | Yes | UUID param, `UpdateSmartAccountPayload` -> `SmartAccountDto` | `updateSmartAccount()` | Exact |
| `/v1/signing-requests` | `GET` | No | `limit: 1..100`, `offset >= 0`, `status`, `smartAccountId`, `search` | `listSigningRequests()` (`assertValidPagination(..., 100)`) | Exact |
| `/v1/signing-requests` | `POST` | Yes | `CreateSigningRequestPayload` -> `201 SigningRequestDetailDto` | `createSigningRequest()` | Exact |
| `/v1/signing-requests/:id` | `GET` | No | UUID param -> `SigningRequestDetailDto` | `getSigningRequest()` | Exact |
| `/v1/signing-requests/:id/sessions` | `POST` | Yes | UUID param, `{ createdBy? }` -> `201 SigningSessionDto` | `createSigningSession()` | Exact |
| `/v1/signing-requests/:id/sessions/:sessionId/close` | `POST` | Yes | UUID params, `{ reason? }` -> `SigningSessionDto` | `closeSigningSession()` | Exact |
| `/v1/signing-requests/:id/signatures` | `POST` | No (crypto sig) | `SubmitSignaturePayload` -> `SigningRequestDetailDto` | `submitSignature()` | Exact |
| `/v1/signing-requests/:id/assemble` | `POST` | Yes | `{ sessionId? }` -> `AssembleAuthorizationResponse` | `assembleAuthorization()` | Exact |
| `/v1/signing-requests/:id/resimulate` | `POST` | Yes | `{ feePayerAddress, feeStroops?, sessionId? }` | `resimulateTransaction()` | Exact |
| `/v1/signing-requests/:id/submit` | `POST` | Yes | `RPC` (`signedTransactionXdr`) or `RELAYER` -> `SubmitTransactionResponse` | `submitTransaction()` (added `relayerTransactionId`) | Exact |
| `/v1/signing-requests/:id/cancel` | `POST` | Yes | `{ reason? }` -> `SigningRequestDetailDto` | `cancelSigningRequest()` | Exact |
| `/v1/signing-requests/:id/retry` | `POST` | Yes | `{ reason? }` -> `SigningRequestDetailDto` | `retrySigningRequest()` | Exact |
| `/v1/signing-requests/:id/audit` | `GET` | No | `limit: 1..200`, `offset >= 0`, `fullVerify` | `getAuditTrail()` (`assertValidPagination(..., 200)` + optional `fullVerify`) | Exact |
| `/v1/audit` | `GET` | No | `limit: 1..200`, `offset >= 0`, filters, `fullVerify` | `listAuditEvents()` (`assertValidPagination(..., 200)` + optional `fullVerify`) | Exact |

---

## 5. Smart-Account Pagination Root Cause & Fix

- **Root Cause:** `CreateSigningRequestPage.tsx` called `resolvedClient.listSmartAccounts({ limit: 200 })`. Backend `listSmartAccountsQuerySchema` (`soroban-quorum-server/src/shared/schemas.ts`) enforces `limit <= 100` (`max(100)`), returning `400 Bad Request` (`VALIDATION_ERROR`: `"Too big: expected number to be <=100"`). Additionally, `Promise.allSettled` ignored rejected `listSmartAccounts` promises, silently converting API errors into an empty account list.
- **Fix:**
  - `CreateSigningRequestPage.tsx` now fetches with `SMART_ACCOUNTS_PAGE_LIMIT = 100` and `offset` pagination when `total > accounts.length`, adds `isCancelled` cleanup for `<StrictMode>`, and renders an explicit `role="alert"` error card with a `Retry` button on failure.
  - `services/api.ts` validates pagination bounds client-side via `assertValidPagination(limit, offset, maxLimit)` (`100` for smart-accounts/signing-requests, `200` for audit endpoints).

---

## 6. Bugs Found & Corrected

1. `GET /v1/smart-accounts?limit=200` exceeding backend `max(100)` limit (`CreateSigningRequestPage.tsx`, `services/api.ts`).
2. Silent error-to-empty-list conversion on `CreateSigningRequestPage` account fetch failure.
3. Missing `relayerTransactionId?: string | null` on `SubmitTransactionResponse` and missing explicit confirmation-vs-pending banner in `RequestExecutePage.tsx`.
4. Unwired `GET /v1/smart-accounts/:id?inspectWasm=true` and `PATCH /v1/smart-accounts/:id` in `SmartAccountDetailPage.tsx`.
5. Non-wrapping mobile top bar / `"Menu"` text button in `LedgerStatusBar.tsx`, and 2-column KPI crowding on `<= 479px` phones in `DashboardPage.tsx`.

---

## 7. Screens Completed

- `SmartAccountDetailPage.tsx` (Live WASM inspection + Label/Scheme Override editor)
- `RequestExecutePage.tsx` (Distinct `SUBMITTED`/`TIMEOUT` pending banner + `relayerTransactionId` display vs `SUCCESS` on-chain confirmation)
- `CreateSigningRequestPage.tsx` (Compliant pagination + error/retry recovery)
- `LedgerStatusBar.tsx` / `AppShell.tsx` / `DashboardPage.tsx` (Icon-only mobile menu button + small-phone responsiveness)

---

## 8. Signing & Wallet Integration Status

- **Ed25519 External:** Complete (`128`-hex signature submission + `expectedFrozenContextHash`).
- **WebAuthn Passkey (`WEBAUTHN_EXTERNAL`):** Complete (`navigator.credentials.get` + challenge binding + raw base64url fallback).
- **Delegated Stellar Account (`DELEGATED_G`):** Manual `signedAuthEntryXdr` submission complete. Direct browser extension SEP-43 signing (`Freighter` / `Varial`) is **not** bundled and remains Planned Phase 1.5 (`OPD-11`).
- **Transaction States:** `SUBMITTED` / `TIMEOUT` is explicitly displayed as pending confirmation and never represented as `SUCCESS`.

---

## 9. Responsive Design & 10. Accessibility Findings

- Mobile navigation uses an inline SVG hamburger/close icon button (`aria-label="Toggle navigation menu"`, `aria-expanded`, `aria-controls`).
- Verified `390x844` mobile viewport in real Firefox using element-level `getBoundingClientRect()` checks across visible headers, sections, navs, cards, badges, banners, buttons, links, inputs, and tables (excluding intentionally off-screen closed drawer and `.skip-link`/`.sr-only`): `0` bounding-box violations across `/`, `/accounts`, `/requests`, and `/settings`.
- Semantic `<header>`, `<nav>`, `<main>`, `<dl>`, `role="alert"`, `aria-live="polite"`, and focus-trapped modals (`useDialogFocus.ts`) are preserved.

---

## 11. Cleanup Performed

- Removed dead duplicate `soroban-quorum-client/src/components/AppShell.tsx` (verified `0` references across `src/` and `tests/`).
- Verified `0` other unused `.ts`/`.tsx` modules in `soroban-quorum-client/src/`.
- Added `pnpm format:check` to `.github/workflows/client-ci.yml` and updated root `README.md` (`412` local Markdown links verified).

---

## 12. Test & Build Results & 13. Real Browser/Backend Verification

- **Client Format Check / Typecheck / Lint / Build:** Verified in `/tmp/soroban-quorum-wireframe-audit/soroban-quorum-client` (`pnpm format:check`, `pnpm typecheck`, `pnpm lint`, `pnpm build`).
- **Mocked Unit & Component Suite (`pnpm test` — Vitest + RTL + JSDOM):** `19` test files passed, `211` tests passed (uses mocked API clients; multi-page `> 100` pagination verified here, not against live DB).
- **Live Local Backend (`http://localhost:3001` + Docker PostgreSQL 16 on `5437`):**
  - `GET /v1/smart-accounts?limit=100&offset=0` -> HTTP `200`, `total: 2`, `limit: 100`, `offset: 0`.
  - `GET /v1/smart-accounts?limit=200` -> HTTP `400`, `VALIDATION_ERROR`.
  - `GET /v1/config` -> HTTP `200`, Testnet config (`relayerConfigured: false`, `authRequired: false`).
- **Real Browser Verification (Playwright Firefox `1.65.2` against live `localhost:3001`):**
  - `/requests/new` issued `GET /v1/config` (`200`) and `GET /v1/smart-accounts?limit=100&offset=0` (`200`) with zero `400` errors and populated `<select>` options (`Checkpoint Account 2`, `Checkpoint Account 1`).
  - `390x844` mobile viewport verified `scrollWidth === 390` across `/`, `/accounts`, `/requests`, `/settings`.
- **Not Executed:** `pnpm test:e2e` (WebAuthn CDP Chromium suite) was not run (only Firefox Playwright binary is installed in cache).

---

## 14. Remaining Frontend Issues & 15. Backend Dependencies Deferred

1. **Root `LICENSE` File:** Owner decision required (no root `LICENSE` file exists; `soroban-quorum-client/package.json` lists `Apache-2.0`).
2. **Browser Wallet Extension (`OPD-11`, Phase 1.5):** Freighter / Varial SEP-43 wallet extension integration for `DELEGATED_G` and outer `RPC` signing.
3. **Global Audit Feed UI (`/audit`):** Backend `GET /v1/audit` is ready and typed in `api.ts`; no wireframe/route currently exposes it.
4. **PR-R4 & Backend Relayer Recovery:** Explicitly deferred per project scope.
