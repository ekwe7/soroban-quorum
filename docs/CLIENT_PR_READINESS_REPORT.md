# Soroban Quorum — Final Client PR Readiness Report

**Audit Date:** 2026-12-08  
**Worktree:** `/tmp/soroban-quorum-wireframe-audit`  
**Branch:** `audit/wireframe-reconciliation-cleanup`  
**Base Commit:** `3069513` (`origin/main`)  
**Target PR Base:** `main`

---

## 1. Overall Verdict

**READY FOR PR** *(0 blocking findings; 0 backend or wireframe modifications; all static, unit/component, live HTTP, and Firefox mobile checks verified after final code edits).*

---

## 2. Shared Smart Account Pagination Verification

Inspected `fetchAllSmartAccounts()` in [api.ts](file:///tmp/soroban-quorum-wireframe-audit/soroban-quorum-client/src/services/api.ts#L455-L482):

- **Zero accounts:** `pageAccounts` is `[]`; `pageAccounts.length === 0` triggers `break`, returning `[]` after `1` call.
- **Exactly 100 accounts:** `totalAccounts = 100`, `collectedAccounts.length = 100`; `while (100 < 100)` evaluates `false` and terminates after `1` call.
- **101 accounts:** Page 1 (`limit: 100, offset: 0`) returns `100` records (`100 < 101`), `currentOffset` becomes `100`; Page 2 (`limit: 100, offset: 100`) returns `1` record (`1 < 100`), breaks and returns all `101` records.
- **Multiple pages:** `currentOffset += pageAccounts.length` advances monotonically by exact page length with no overlap or duplicate fetches.
- **Malformed responses & API failures:** Missing/non-array `accounts` defaults to `[]` and breaks immediately (preventing infinite loops); non-numeric `total` falls back to `collectedAccounts.length` and terminates; rejected `fetchPage` promises propagate cleanly to callers.
- **Consuming screens & stale-response protection:**
  - [DashboardPage.tsx](file:///tmp/soroban-quorum-wireframe-audit/soroban-quorum-client/src/pages/DashboardPage.tsx): uses `fetchAllSmartAccounts()` inside `loadDashboardData` with `isCancelled` cleanup + `isMountedRef` + `Retry`.
  - [SmartAccountsPage.tsx](file:///tmp/soroban-quorum-wireframe-audit/soroban-quorum-client/src/pages/SmartAccountsPage.tsx): uses `fetchAllSmartAccounts()` inside `loadSmartAccounts` with `isCancelled` cleanup + `isMountedRef` + `Retry`.
  - [CreateSigningRequestPage.tsx](file:///tmp/soroban-quorum-wireframe-audit/soroban-quorum-client/src/pages/CreateSigningRequestPage.tsx): uses `fetchAllSmartAccounts(..., 100)` inside `loadInitialData` with `isCancelled` cleanup + `isMountedRef` + `accountsLoadError` `role="alert"` + `Retry`.

---

## 3. Wireframe Compliance

Verified against [SMART_ACCOUNT_PAGINATION_WIREFRAME_COMPARISON.md](file:///tmp/soroban-quorum-wireframe-audit/docs/SMART_ACCOUNT_PAGINATION_WIREFRAME_COMPARISON.md) and the original SVGs in `/home/ekwe/soroban-quorum/docs/design/wireframes/`:

- **Dashboard (`01-dashboard-desktop.svg`):** **MATCH** — no visible SmartAccount pagination controls; renders recent strip + `View All Accounts`, backed by full account retrieval.
- **Smart Accounts (`02-smart-accounts-desktop.svg`):** **MATCH** — single table without visible pagination; search and `{N} of {M} shown` operate over all fetched accounts.
- **Create Signing Request (`03-create-signing-request-desktop.svg`):** **MATCH** — single `<select>` populated with all registered accounts.
- **Original wireframes:** `0` modifications to `docs/design/wireframes/`.

---

## 4. API Contract Verification

- **`fullVerify` query support:** `AuditTrailQuery` and `GlobalAuditFeedQuery` in [types/api.ts](file:///tmp/soroban-quorum-wireframe-audit/soroban-quorum-client/src/types/api.ts#L376-L394) and `getAuditTrail()` / `listAuditEvents()` in [api.ts](file:///tmp/soroban-quorum-wireframe-audit/soroban-quorum-client/src/services/api.ts#L423-L450) optionally serialize `fullVerify` while keeping default omission unchanged.
- **Four paginated endpoints:** `assertValidPagination(limit, offset, maxLimit)` enforces `1..100` on `listSmartAccounts` & `listSigningRequests` and `1..200` on `getAuditTrail` & `listAuditEvents`, matching `soroban-quorum-server/src/shared/schemas.ts`.
- **SmartAccount inspection & update:** [SmartAccountDetailPage.tsx](file:///tmp/soroban-quorum-wireframe-audit/soroban-quorum-client/src/pages/SmartAccountDetailPage.tsx) wires `getSmartAccount(id, { inspectWasm: true })` and `updateSmartAccount(id, payload)` (`PATCH /v1/smart-accounts/:id`).
- **Execution & transaction status semantics:** [types/api.ts](file:///tmp/soroban-quorum-wireframe-audit/soroban-quorum-client/src/types/api.ts#L251-L258) includes `relayerTransactionId?: string | null` on `SubmitTransactionResponse`; [RequestExecutePage.tsx](file:///tmp/soroban-quorum-wireframe-audit/soroban-quorum-client/src/pages/RequestExecutePage.tsx#L782-L845) renders distinct banners for `SUBMITTED`/`TIMEOUT` (*awaiting on-chain confirmation*) vs `SUCCESS` (*confirmed on-chain*) vs `FAILED`.

---

## 5. Security Review

- Zero private keys (`S...`), mnemonics, or secrets stored or exposed in client code.
- Zero backend files modified (`soroban-quorum-server/` untouched); authorization hooks, Zod schemas, cryptographic signature verification, and outer transaction XDR validation remain intact.
- `SUBMITTED` and `TIMEOUT` states are never presented as confirmed `SUCCESS`.
- Freighter / Varial SEP-43 browser wallet extension support remains accurately documented as Planned Phase 1.5 (`OPD-11`).

---

## 6. Full Changed-File Inventory (`git diff --name-status 3069513` + Docs)

`git diff --check 3069513` passed with zero whitespace or conflict errors.

- `M .github/workflows/client-ci.yml` — added `pnpm format:check` gate.
- `M README.md` — overhauled structure, verified CI/tech badges, architecture diagram, and client/server commands.
- `D soroban-quorum-client/src/components/AppShell.tsx` — removed dead duplicate file.
- `M soroban-quorum-client/src/components/layout/AppShell.tsx` — phone-safe wrapping, `85vw` drawer cap, `<= 479px` padding/button rules.
- `M soroban-quorum-client/src/components/layout/LedgerStatusBar.tsx` — SVG hamburger/close icon replacing `"Menu"` text + responsive wrapping.
- `M soroban-quorum-client/src/pages/CreateSigningRequestPage.tsx` — `fetchAllSmartAccounts(..., 100)`, `isCancelled` cleanup, explicit error/retry card.
- `M soroban-quorum-client/src/pages/DashboardPage.tsx` — `fetchAllSmartAccounts()`, `isCancelled` cleanup, `<= 479px` 1-column KPIs.
- `M soroban-quorum-client/src/pages/RequestExecutePage.tsx` — `SUBMITTED`/`TIMEOUT` vs `SUCCESS` vs `FAILED` banners + `relayerTransactionId` display.
- `M soroban-quorum-client/src/pages/SmartAccountDetailPage.tsx` — `Inspect Live WASM` (`?inspectWasm=true`) and `Update Account Label & Scheme Override` (`PATCH`).
- `M soroban-quorum-client/src/pages/SmartAccountsPage.tsx` — `fetchAllSmartAccounts()` + `isCancelled` cleanup.
- `M soroban-quorum-client/src/services/api.ts` — `assertValidPagination`, `fullVerify` forwarding, and `fetchAllSmartAccounts()`.
- `M soroban-quorum-client/src/types/api.ts` — `relayerTransactionId` on `SubmitTransactionResponse`; `fullVerify` on audit query types.
- `M soroban-quorum-client/tests/components/CreateSigningRequestPage.test.tsx` — pagination & error/retry regression tests.
- `M soroban-quorum-client/tests/components/SmartAccounts.test.tsx` — live WASM drift & account update tests.
- `M soroban-quorum-client/tests/unit/apiClient.test.ts` — pagination bounds, `400` parsing, `fullVerify`, and `fetchAllSmartAccounts` tests.
- `?? docs/CLIENT_STABILISATION_REPORT.md`
- `?? docs/CLIENT_FINAL_REVIEW.md`
- `?? docs/SMART_ACCOUNT_PAGINATION_WIREFRAME_COMPARISON.md`
- `?? docs/CLIENT_PR_READINESS_REPORT.md`

---

## 7. Test & Browser Verification Evidence

| Layer | Scope | Result |
|---|---|---|
| **Static & Build Gates** (`soroban-quorum-client/`) | `pnpm format:check`, `pnpm typecheck`, `pnpm lint`, `pnpm build` | **Passed** (`dist/` built in `1.63s`) |
| **Mocked Unit & Component Tests** (`pnpm test`) | Vitest + RTL + JSDOM (mocked API clients, incl. `> 100` pagination) | **19 files / 211 tests passed** |
| **Live Local Backend HTTP** (`curl` -> `http://localhost:3001`) | Real Fastify + PostgreSQL 16 (`total: 2` accounts) | `200` (`limit=100`), `400` (`limit=200`), `200` (`/v1/config`) |
| **Real Firefox Browser vs Live Backend** (Playwright Firefox `1.65.2`) | `dist/` at `http://localhost:5173` -> live `http://localhost:3001` | `/requests/new` `200` (`0` `400`s); `390x844` element check `0` violations across `78` elements (`/`, `/accounts`, `/requests`, `/settings`) |
| **Chromium WebAuthn CDP E2E** (`pnpm test:e2e`) | Real Chromium CDP WebAuthn ceremony | **Outstanding (Not Executed)** |

---

## 8. Outstanding Issues

1. **Chromium WebAuthn CDP E2E (`pnpm test:e2e`):** Not executed locally (only Firefox Playwright binary is cached).
2. **Root `LICENSE` File:** No root `LICENSE` exists (`soroban-quorum-client/package.json` declares `Apache-2.0`); requires owner decision.
3. **Phase 1.5 Wallet Extensions (`OPD-11`):** Freighter / Varial SEP-43 adapters remain planned.
4. **Global Audit Feed UI (`/audit`):** Backend `GET /v1/audit` is typed in `api.ts`; no wireframe/route currently exposes it.

---

## 9. Proposed PR Title & Description

**Title:**
```text
feat(client): stabilise API pagination, complete wireframe screens, and harden mobile UX
```

**Description:**
```markdown
## Summary
- Fix `GET /v1/smart-accounts?limit=200` `400 Bad Request` by aligning client pagination bounds (`1..100` for accounts/requests, `1..200` for audit) and adding a shared `fetchAllSmartAccounts()` offset-pagination helper across `DashboardPage`, `SmartAccountsPage`, and `CreateSigningRequestPage` with `<StrictMode>` cancellation safety and explicit error/`Retry` states.
- Complete `SmartAccountDetailPage` (`?inspectWasm=true` live WASM drift inspection + `PATCH /v1/smart-accounts/:id` label/scheme override), add `relayerTransactionId` and distinct pending-vs-confirmed banners in `RequestExecutePage`, and forward optional `fullVerify` on audit API queries.
- Replace `"Menu"` text with an accessible SVG icon button in `LedgerStatusBar`, harden `<= 479px` phone responsiveness, remove dead duplicate `src/components/AppShell.tsx`, add `pnpm format:check` to `client-ci.yml`, and update `README.md` + client audit reports.

## Verification
- `pnpm format:check && pnpm typecheck && pnpm lint && pnpm build`: passed
- `pnpm test` (Vitest + RTL, mocked API clients): `19` files, `211` tests passed
- Live local Fastify + PostgreSQL (`http://localhost:3001`): verified `200` on `limit=100&offset=0`, `400` (`VALIDATION_ERROR`) on `limit=200`, and `0` bounding-box violations across `78` visible elements at `390x844` in Playwright Firefox
- `pnpm test:e2e` (Chromium WebAuthn CDP): not run in this environment
```

---

## 10. Pre-PR Findings Requiring Resolution

- **None.** No blocking findings remain before opening the PR.
