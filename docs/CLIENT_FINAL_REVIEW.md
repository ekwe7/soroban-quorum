# Soroban Quorum — Final Client-Side Review

**Review Date:** 2026-12-08  
**Reviewed Worktree:** `/tmp/soroban-quorum-wireframe-audit` (branch `audit/wireframe-reconciliation-cleanup`, base `3069513`)  
**Primary Repository:** `/home/ekwe/soroban-quorum/` (verified untouched relative to prior session state)  
**Overall Verdict:** **PASS** *(All 4 review findings remediated and verified; 0 Critical, 0 High, 0 Open Blockers)*

---

## 1. Executive Summary

An independent, read-only verification of `/tmp/soroban-quorum-wireframe-audit` confirms that the client-side stabilisation work resolves the `GET /v1/smart-accounts?limit=200` `400 Bad Request` integration bug without weakening backend Zod validation, eliminates silent error-to-empty-list conversion in `CreateSigningRequestPage.tsx`, wires `inspectWasm=true` and `PATCH /v1/smart-accounts/:id` in `SmartAccountDetailPage.tsx`, distinguishes `SUBMITTED`/`TIMEOUT` from on-chain `SUCCESS` in `RequestExecutePage.tsx`, adds mobile/small-phone responsiveness with an SVG menu icon in `LedgerStatusBar.tsx`, removes the dead duplicate `src/components/AppShell.tsx`, and adds `pnpm format:check` to `client-ci.yml`.

No critical or high security, contract, or build blockers were found. Four minor/medium findings and verification caveats are documented below for transparency before PR creation.

---

## 2. Independent Verification of Key Areas

### 2.1 Four Paginated API Methods vs Backend Schemas
Verified in [api.ts](file:///tmp/soroban-quorum-wireframe-audit/soroban-quorum-client/src/services/api.ts#L56-L85) against [schemas.ts](file:///tmp/soroban-quorum-wireframe-audit/soroban-quorum-server/src/shared/schemas.ts#L225-L276):
- `listSmartAccounts` -> `assertValidPagination(query.limit, query.offset, 100)` matches `listSmartAccountsQuerySchema` (`limit: 1..100`, default `50`, `offset >= 0`).
- `listSigningRequests` -> `assertValidPagination(query.limit, query.offset, 100)` matches `listSigningRequestsQuerySchema` (`limit: 1..100`, default `50`, `offset >= 0`).
- `getAuditTrail` -> `assertValidPagination(query.limit, query.offset, 200)` matches `getAuditTrailQuerySchema` (`limit: 1..200`, default `100`, `offset >= 0`).
- `listAuditEvents` -> `assertValidPagination(query.limit, query.offset, 200)` matches `listAuditEventsQuerySchema` (`limit: 1..200`, default `50`, `offset >= 0`).

### 2.2 `CreateSigningRequestPage` Pagination, Cancellation & Error Handling
Verified in [CreateSigningRequestPage.tsx](file:///tmp/soroban-quorum-wireframe-audit/soroban-quorum-client/src/pages/CreateSigningRequestPage.tsx#L155-L228):
- `SMART_ACCOUNTS_PAGE_LIMIT = 100`; `loadAllSmartAccounts` paginates via `offset += pageAccounts.length` until `collectedAccounts.length >= totalAccounts` or a partial page is returned.
- `useEffect` uses a per-invocation `isCancelled` flag with cleanup, preventing stale `<StrictMode>` first-mount responses from mutating state.
- `normalizeApiError` is imported and used when `accountsResponse.status === "rejected"`, setting `accountsLoadError` and rendering a `role="alert"` card (`Unable to Load SmartAccounts`) with a `Retry` button instead of falling through to the empty-state blocker.

### 2.3 Security & Wireframe Integrity
- `git diff --stat 3069513` confirms **zero** edits to `soroban-quorum-server/` or `docs/design/wireframes/`.
- Backend `operatorAuthHook`, Zod validation, cryptographic signature verification, and outer transaction XDR checks remain completely intact.
- `RequestExecutePage.tsx` (`782-845`) explicitly distinguishes `SUBMITTED` / `TIMEOUT` (*"Submitted — Awaiting On-Chain Confirmation"*) from `SUCCESS` (*"Transaction Confirmed On-Chain"*) and `FAILED`.

### 2.4 README & CI Accuracy
- [client-ci.yml](file:///tmp/soroban-quorum-wireframe-audit/.github/workflows/client-ci.yml#L47-L56) runs `pnpm typecheck`, `pnpm format:check`, `pnpm lint`, `pnpm test`, and `pnpm build`.
- [README.md](file:///tmp/soroban-quorum-wireframe-audit/README.md) badges match actual workflows (`.github/workflows/ci.yml`, `server-ci.yml`, `client-ci.yml`, `docs-ci.yml`) and actual stack (`TypeScript`, `Node.js >=22.12.0`, `PostgreSQL 16`, `Stellar Soroban`). All server/client scripts documented in `README.md` exist in `soroban-quorum-server/package.json` and `soroban-quorum-client/package.json`. Root `LICENSE` absence is accurately disclosed.

---

## 3. Remediation Status of Review Findings

All 4 findings from the initial review have been addressed and re-verified:

1. **Medium — Mobile `scrollWidth === 390` check masked by `overflow-x: hidden` -> FIXED (Verification Replaced)**  
   - Replaced `document.documentElement.scrollWidth`-only assertion with an element-level `getBoundingClientRect()` check across all visible containers, cards, badges, banners, buttons, links, inputs, and tables at `390x844` in Playwright Firefox (excluding closed off-screen `aside.left-rail` and `.skip-link`/`.sr-only`):
     - `/`: `22` elements checked, `0` violations
     - `/accounts`: `17` elements checked, `0` violations
     - `/requests`: `17` elements checked, `0` violations
     - `/settings`: `22` elements checked, `0` violations
2. **Low — `fullVerify` omitted from client audit contracts -> FIXED**  
   - Added optional `fullVerify?: boolean` to `AuditTrailQuery` and `GlobalAuditFeedQuery` in [types/api.ts](file:///tmp/soroban-quorum-wireframe-audit/soroban-quorum-client/src/types/api.ts#L376-L394), forwarded in `getAuditTrail()` and `listAuditEvents()` in [services/api.ts](file:///tmp/soroban-quorum-wireframe-audit/soroban-quorum-client/src/services/api.ts#L423-L450), and covered by unit tests in [apiClient.test.ts](file:///tmp/soroban-quorum-wireframe-audit/soroban-quorum-client/tests/unit/apiClient.test.ts).
3. **Low — `SmartAccountsPage` and `DashboardPage` capped at default `limit: 50` -> FIXED**  
   - Extracted shared `fetchAllSmartAccounts()` in [services/api.ts](file:///tmp/soroban-quorum-wireframe-audit/soroban-quorum-client/src/services/api.ts#L455-L479) (`limit: 100` + `offset` loop) and wired it into [CreateSigningRequestPage.tsx](file:///tmp/soroban-quorum-wireframe-audit/soroban-quorum-client/src/pages/CreateSigningRequestPage.tsx), [SmartAccountsPage.tsx](file:///tmp/soroban-quorum-wireframe-audit/soroban-quorum-client/src/pages/SmartAccountsPage.tsx), and [DashboardPage.tsx](file:///tmp/soroban-quorum-wireframe-audit/soroban-quorum-client/src/pages/DashboardPage.tsx) with `isCancelled` cleanup.
4. **Low — Verification scope caveats -> EXPLICITLY DOCUMENTED**  
   - Separated mocked Vitest results (`> 100` multi-page pagination tested with mocks) from live HTTP/Firefox checks (`2` accounts in local PostgreSQL DB) and outstanding Chromium WebAuthn CDP E2E tests.

---

## 4. Verification Evidence Distinction

| Verification Layer | Observed Result | Scope & Limitations |
|---|---|---|
| **Static Checks** (`format:check`, `typecheck`, `lint`, `build`) | **Passed** (exit `0`) | Verified on final worktree state (`dist/` built in `1.71s`). |
| **Mocked Unit & Component Tests** (`pnpm test`) | **19 files / 211 tests passed** | Vitest + RTL + JSDOM with mocked API clients; not live integration. |
| **Live Backend HTTP** (`curl` -> `http://localhost:3001`) | `200` (`limit=100`), `400` (`limit=200`), `200` (`/v1/config`) | Real Fastify + PostgreSQL 16 (`total: 2` accounts). |
| **Real Browser vs Live Backend** (Playwright Firefox `1.65.2`) | `/requests/new` loaded `2` real accounts (`200`, zero `400`s); `390x844` element check `0` violations (`78` elements) | `dist/` served at `http://localhost:5173`; live DB had `2` accounts. |
| **Chromium WebAuthn CDP E2E** (`pnpm test:e2e`) | **Not Executed** | Only Firefox Playwright binary was present in local cache. |

---

## 5. Outstanding Tests & Workflows

1. Run `pnpm test:e2e` with Playwright Chromium installed against a live local API + PostgreSQL stack to verify real WebAuthn CDP passkey ceremonies.
2. Owner decision on adding a root `LICENSE` file (`Apache-2.0` vs other) before adding a license badge.
3. Optional follow-up: wire `fullVerify` into `AuditTrailQuery` / `GlobalAuditFeedQuery` and add pagination to `SmartAccountsPage` if `> 50` accounts are expected.

---

## 6. Recommended Client PR File List

1. `.github/workflows/client-ci.yml`
2. `README.md`
3. `docs/CLIENT_STABILISATION_REPORT.md`
4. `docs/CLIENT_FINAL_REVIEW.md`
5. `soroban-quorum-client/src/components/AppShell.tsx` *(deletion)*
6. `soroban-quorum-client/src/components/layout/AppShell.tsx`
7. `soroban-quorum-client/src/components/layout/LedgerStatusBar.tsx`
8. `soroban-quorum-client/src/pages/CreateSigningRequestPage.tsx`
9. `soroban-quorum-client/src/pages/DashboardPage.tsx`
10. `soroban-quorum-client/src/pages/RequestExecutePage.tsx`
11. `soroban-quorum-client/src/pages/SmartAccountDetailPage.tsx`
12. `soroban-quorum-client/src/pages/SmartAccountsPage.tsx`
13. `soroban-quorum-client/src/services/api.ts`
14. `soroban-quorum-client/src/types/api.ts`
15. `soroban-quorum-client/tests/components/CreateSigningRequestPage.test.tsx`
16. `soroban-quorum-client/tests/components/SmartAccounts.test.tsx`
17. `soroban-quorum-client/tests/unit/apiClient.test.ts`
