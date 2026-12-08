# Soroban Quorum — Smart Account Pagination vs. Original Wireframes

**Comparison Date:** 2026-12-08  
**Original Wireframes Inspected:** `/home/ekwe/soroban-quorum/docs/design/wireframes/` (`01-dashboard-desktop.svg`, `02-smart-accounts-desktop.svg`, `03-create-signing-request-desktop.svg`)  
**Implementation Inspected:** `/tmp/soroban-quorum-wireframe-audit/soroban-quorum-client/` (`src/services/api.ts`, `src/types/api.ts`, `src/pages/DashboardPage.tsx`, `src/pages/SmartAccountsPage.tsx`, `src/pages/CreateSigningRequestPage.tsx`)  
**Overall Verdict:** **MATCH**

---

## 1. Shared Pagination Mechanism (`services/api.ts` & `types/api.ts`)

- Backend `GET /v1/smart-accounts` (`listSmartAccountsQuerySchema`) enforces `limit: 1..100` (default `50`) and `offset >= 0`.
- `soroban-quorum-client/src/services/api.ts` enforces `assertValidPagination(query.limit, query.offset, 100)` in `listSmartAccounts()` and provides `fetchAllSmartAccounts(fetchPage, pageLimit = 100)` (`services/api.ts:455-479`).
- `fetchAllSmartAccounts()` requests `limit: 100, offset: 0` and loops `offset += pageAccounts.length` only when `total > collectedAccounts.length` and a full page of `100` records was returned. For `<= 100` accounts it issues a single request; for `> 100` accounts it transparently fetches all pages without exposing page numbers or "Load More" controls in the UI.

---

## 2. Screen 1 — Dashboard (`01-dashboard-desktop.svg` vs `DashboardPage.tsx`)

| Requirement | Original Wireframe (`01-dashboard-desktop.svg`) | Current Implementation (`DashboardPage.tsx`) | Match? |
|---|---|---|---|
| **Visible pagination** | None. No page numbers, Previous/Next, Load More, or infinite scroll. | None. No visible pagination controls for SmartAccounts. | **MATCH** |
| **All records in one list?** | No. Shows `5. Registered SmartAccounts Strip (Quick Jump to /accounts/:id)` with 2 sample cards (`Main DAO Treasury`, `Legacy Operations Vault`). | Shows up to `MAX_RECENT_ACCOUNTS_DISPLAYED` recently registered SmartAccount cards + `View All Accounts` link (`/accounts`). | **MATCH** |
| **Counts, totals & summaries** | KPI cards show request counts (`OPEN`, `READY TO EXECUTE`, `EXPIRING < 120 LEDGERS`); no SmartAccount total count shown. | KPI cards show request counts (`Needs Signatures`, `Ready to Execute`, `Expiring Soon`); `fetchAllSmartAccounts()` ensures `isZeroAccounts` and recent sorting reflect all accounts. | **MATCH** |
| **Search, filter & sorting** | Signing Requests Queue shows `Filter title / contract / hash...` and `All \| Open \| Ready \| Final`; SmartAccounts Strip has no search/filter. | SmartAccounts Strip has no search/filter; `selectRecentSmartAccounts()` selects most recent accounts from the full fetched list. | **MATCH** |
| **Loading, empty & error states** | Not visually drawn in the SVG (specified in `PAGE_INVENTORY.md` Page 02). | Loading skeletons (`aria-busy`), empty state (`Register a SmartAccount to begin`), and `role="alert"` error banner with `Retry` are implemented. | **WIREFRAME DOES NOT SPECIFY** *(implemented per `PAGE_INVENTORY.md`)* |
| **Page size / list limit** | Not specified in the SVG. | Background fetch uses `limit: 100` + `offset` loop via `fetchAllSmartAccounts()`, capping displayed strip items to `MAX_RECENT_ACCOUNTS_DISPLAYED`. | **WIREFRAME DOES NOT SPECIFY** |

---

## 3. Screen 2 — Smart Accounts (`02-smart-accounts-desktop.svg` vs `SmartAccountsPage.tsx`)

| Requirement | Original Wireframe (`02-smart-accounts-desktop.svg`) | Current Implementation (`SmartAccountsPage.tsx`) | Match? |
|---|---|---|---|
| **Visible pagination** | None. No page numbers, Previous/Next, Load More, or infinite scroll. | None. No visible pagination controls. | **MATCH** |
| **All records in one list?** | Yes. `1. Smart Accounts (/accounts)` renders a single table (`LABEL / CONTRACT ID`, `DIGEST SCHEME`). | Yes. Renders a single table (`data-table accounts-data-table`) populated by `fetchAllSmartAccounts()`. | **MATCH** |
| **Counts, totals & summaries** | Not shown in the SVG. | Displays `{filteredSmartAccounts.length} of {smartAccounts.length} shown`, where `smartAccounts.length` represents all registered accounts fetched across pages. | **PARTIAL MATCH** *(count label added per `PAGE_INVENTORY.md`)* |
| **Search, filter & sorting** | Not shown in the SVG (client-side filter specified in `PAGE_INVENTORY.md` Page 03). | Client-side search (`Filter by label or C... contract ID`) filters across **all** fetched accounts (`smartAccounts`), not just the first 50. | **PARTIAL MATCH** *(search bar omitted in SVG, specified in `PAGE_INVENTORY.md`)* |
| **Loading, empty & error states** | Not visually drawn in the SVG (specified in `PAGE_INVENTORY.md` Page 03). | Loading skeleton, empty state (`No SmartAccounts registered`), no-search-match state, and `role="alert"` error banner with `Retry` are implemented. | **WIREFRAME DOES NOT SPECIFY** *(implemented per `PAGE_INVENTORY.md`)* |
| **Page size / list limit** | Not specified in the SVG. | Background fetch uses `limit: 100` + `offset` loop via `fetchAllSmartAccounts()` so no backend-default `50`-record truncation occurs. | **WIREFRAME DOES NOT SPECIFY** |

---

## 4. Screen 3 — Create Signing Request (`03-create-signing-request-desktop.svg` vs `CreateSigningRequestPage.tsx`)

| Requirement | Original Wireframe (`03-create-signing-request-desktop.svg`) | Current Implementation (`CreateSigningRequestPage.tsx`) | Match? |
|---|---|---|---|
| **Visible pagination** | None. No page numbers, Previous/Next, Load More, or infinite scroll. | None. No visible pagination controls. | **MATCH** |
| **All records in one list?** | Yes. `1. Target SmartAccount & Title` shows a single `<select>` dropdown (`Main DAO Treasury (CDDCWY...PLVXQU • preimage-v1) ▾`). | Yes. Single `<select>` (`— Select a SmartAccount —`) populated with all registered accounts via `fetchAllSmartAccounts()`. | **MATCH** |
| **Counts, totals & summaries** | None shown for SmartAccounts. | None shown for SmartAccounts. | **MATCH** |
| **Search, filter & sorting** | None shown on the SmartAccount dropdown. | Standard `<select>` without custom search/filter. | **MATCH** |
| **Loading, empty & error states** | Not visually drawn in the SVG (specified in `PAGE_INVENTORY.md` Page 06). | Loading guard (`isLoadingAccounts`), empty-account blocker (`Register SmartAccount`), and `role="alert"` error card (`Unable to Load SmartAccounts`) with `Retry` are implemented. | **WIREFRAME DOES NOT SPECIFY** *(implemented per `PAGE_INVENTORY.md`)* |
| **Page size / list limit** | Not specified in the SVG. | Background fetch uses `SMART_ACCOUNTS_PAGE_LIMIT = 100` + `offset` loop via `fetchAllSmartAccounts()`. | **WIREFRAME DOES NOT SPECIFY** |

---

## 5. Mismatch & Design Notes

- **Visual Pagination vs. API Pagination:** None of the three original wireframes (`01`, `02`, `03`) depict visible pagination controls for SmartAccounts; all three assume either a recent strip (`01`) or a single complete list/dropdown (`02`, `03`). Using `fetchAllSmartAccounts()` (`limit: 100` + `offset` loop) reconciles the backend's `max(100)` API constraint with the wireframes' single-list UX without inventing unrequested pagination buttons.
- **Minor SVG-vs-Text-Spec Difference:** `02-smart-accounts-desktop.svg` does not draw the search input or `{N} of {M} shown` counter, whereas `docs/design/PAGE_INVENTORY.md` (Page 03) explicitly specifies a client-side filter by label or `C...` contract ID. Both are satisfied cleanly because `fetchAllSmartAccounts()` ensures client-side filtering operates over all accounts.
