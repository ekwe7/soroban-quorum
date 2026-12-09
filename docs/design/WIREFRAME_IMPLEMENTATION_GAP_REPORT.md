# Soroban Quorum — Wireframe Implementation Gap Report

**Date:** 2026-12-09  
**Audited Workspace:** `/home/ekwe/soroban-quorum`  
**Current Branch:** `feat/implement-settings-page` (`4bee826`)  
**Remote `origin/main`:** `8cb77b7` (`feat/implement-settings-page` is `25` commits behind and `6` commits ahead of `origin/main`; **PR #54 `518462e` is not yet merged into this branch**)

---

## 1. Executive Summary

A read-only audit of `/home/ekwe/soroban-quorum/soroban-quorum-client` against all `8` SVG wireframes (`WF-01`–`WF-08`) in `docs/design/wireframes/` confirms that the core 17-screen Phase 1 architecture, routing, and Light/Dark theme customization work are in place. However, because `feat/implement-settings-page` has not yet integrated **PR #54 (`518462e`)** from `origin/main`, several verified client fixes and wireframe capabilities exist on `origin/main` but are **missing** in `/home/ekwe/soroban-quorum`:

- **1 P0 Finding:** Ambiguous transaction confirmation vs pending submission state in `RequestExecutePage.tsx` (`SubmitTransactionResponse` lacks `relayerTransactionId` and distinct `SUBMITTED`/`TIMEOUT` vs `SUCCESS` banners).
- **2 P1 Findings:** Missing live WASM drift inspection & `PATCH` update UI in `SmartAccountDetailPage.tsx` (`WF-02`), and incomplete pagination/contract guards across `DashboardPage.tsx`, `SmartAccountsPage.tsx`, `services/api.ts`, and `types/api.ts` (`WF-01`, `WF-02`, `WF-07`).
- **3 P2 Findings:** Mobile sticky `48px` Passkey CTA polish (`WF-08`), intentional route split vs side-by-side `WF-02` diagram, and intentional Phase 1.5 deferral of Freighter/Varial SEP-43 wallet extensions (`WF-05`, `WF-06`).
- **1 P3 Finding:** Missing `pnpm format:check` in `.github/workflows/client-ci.yml` and behind-`main` `README.md` on this branch.

### Preserved Uncommitted Work in `/home/ekwe/soroban-quorum`
The following local changes MUST be preserved during any remediation/rebase:
- **Light/Dark Theme Toggle:** `soroban-quorum-client/src/context/ThemeContext.tsx`, `tests/components/ThemeCustomization.test.tsx`, `src/App.tsx`, `src/styles/tokens.css`, `src/components/layout/LedgerStatusBar.tsx` (top-right Sun/Moon icon).
- **Responsive & Cleanup Updates:** `src/components/layout/AppShell.tsx`, deletion of dead `src/components/AppShell.tsx`, `src/pages/DashboardPage.tsx`, `.prettierignore` files.
- **Recent Pagination Hotfix:** `src/services/api.ts` (`fetchAllSmartAccounts`, `assertValidPagination` on `listSmartAccounts`) and `src/pages/CreateSigningRequestPage.tsx`.
- **Other Local Edits:** `src/components/domain/WebAuthnSigningPanel.tsx`, `tests/components/WebAuthnSigningPanel.test.tsx`, `docs/README.md`, `docs/production-readiness/`.

---

## 2. Per-Wireframe Comparison (`WF-01` through `WF-08`)

### WF-01 — Main Dashboard (`01-dashboard-desktop.svg`)
- **Expected:** Left navigation rail (`4` items), `LedgerStatusBar` (network + `Ready • Ledger #...` + `Refresh`), KPI counters (`OPEN`, `READY`, `Expiring < 120`), filterable `Action Required` queue with `MUTATION GUARD` and quorum ratio, and `Registered SmartAccounts Strip` with `authDigestScheme`.
- **Current Implementation (`DashboardPage.tsx`, `AppShell.tsx`, `LedgerStatusBar.tsx`):** Layout, KPI cards, urgency sorting, and SmartAccounts strip match `WF-01` (plus preserved top-right Sun/Moon theme icon).
- **Differences / Missing:** `DashboardPage.tsx` still calls `client.listSmartAccounts()` with backend default `limit: 50` instead of `fetchAllSmartAccounts()`, risking inaccurate `isZeroAccounts` / recent sorting above `50` accounts.
- **Files:** `soroban-quorum-client/src/pages/DashboardPage.tsx`.

### WF-02 — SmartAccounts Listing, Details & Drawer (`02-smart-accounts-desktop.svg`)
- **Expected:** Filterable `/accounts` table, `+ Register SmartAccount` slide-over drawer (`contractId`, `label`, locked `networkPassphrase`, optional `authDigestSchemeOverride`), and Account Details showing `Contract ID`, `Live WASM Hash`, `Scheme Override`, associated requests, and `+ New Request for This Account`.
- **Current Implementation (`SmartAccountsPage.tsx`, `RegisterAccountDrawer.tsx`, `SmartAccountDetailPage.tsx`):** Listing, search filter, and registration drawer match `WF-02`. Account Details is routed separately at `/accounts/:accountId` per `PAGE_INVENTORY.md` (rather than side-by-side in one viewport).
- **Differences / Missing:**
  1. `SmartAccountDetailPage.tsx` does **not** wire `GET /v1/smart-accounts/:id?inspectWasm=true` (`Inspect Live WASM` + `driftDetected`) or `PATCH /v1/smart-accounts/:id` (`Update Account Label & Scheme Override`), and still renders an outdated `"Phase 1 Read-Only Account Metadata"` notice.
  2. `SmartAccountsPage.tsx` calls `listSmartAccounts()` without `fetchAllSmartAccounts()`, capping the client-side search table at `50` accounts.
- **Backend Support:** Both `GET /v1/smart-accounts/:id?inspectWasm=true` and `PATCH /v1/smart-accounts/:id` already exist in `soroban-quorum-server/src/routes/smart-accounts.ts`.
- **Files:** `soroban-quorum-client/src/pages/SmartAccountDetailPage.tsx`, `soroban-quorum-client/src/pages/SmartAccountsPage.tsx`, `soroban-quorum-client/tests/components/SmartAccounts.test.tsx`.

### WF-03 — Create Signing Request (`03-create-signing-request-desktop.svg`)
- **Expected:** Target SmartAccount `<select>`, title/description, `Simulated Transaction XDR` vs `HostFunction + AuthEntry XDRs` toggle, `contextRuleIds`, expiration buffer check (`>= +120`), dynamic `ParticipantRowBuilder` (`ED25519_EXTERNAL`, `WEBAUTHN_EXTERNAL`, `DELEGATED_G`), `Pre-Freeze Checklist`, and `MutationConfirmModal`.
- **Current Implementation (`CreateSigningRequestPage.tsx`):** Fully aligned, including the `fetchAllSmartAccounts(..., 100)` fix and `Unable to Load SmartAccounts` error/retry state.
- **Differences / Missing:** None.

### WF-04 — Signing Request Details (`04-signing-request-detail-desktop.svg`)
- **Expected:** Header + status pill + ledger countdown, sub-nav tabs (`Overview & Signers`, `Auth Entries`, `Assemble & Execute`, `Audit Trail`), `WALLET MUTATION GUARD` banner, `AuthEntryInspector` (`authDigestHex`, `signaturePayloadHex`, decoded `invocationSummary`, collapsible XDRs), `SigningSessions` + share link, sticky `Quorum Progress` sidebar, and `FrozenContextCard`.
- **Current Implementation (`SigningRequestDetailPage.tsx`, `AuthEntryInspector.tsx`, `FrozenContextCard.tsx`, `SignerProgressList.tsx`):** Fully aligned, plus `Close Session`, `Cancel`, `Retry`, and `Clone`.
- **Differences / Missing:** None.

### WF-05 — Individual Signing Session Interfaces (`05-signing-interfaces-desktop.svg`)
- **Expected:** Tab A (`Ed25519 External` `128`-hex), Tab B (`Delegated G...` planned Phase 1.5 SEP-43 + CLI `signedAuthEntryXdr` fallback), Tab C (`WebAuthn Passkey` origin check + `navigator.credentials.get` + collapsible raw assertion fields).
- **Current Implementation (`SigningSessionPage.tsx`, `Ed25519SigningPanel.tsx`, `DelegatedSigningPanel.tsx`, `WebAuthnSigningPanel.tsx`):** Fully aligned. Tab B (`DELEGATED_G`) implements the manual `signedAuthEntryXdr` path; Freighter/Varial SEP-43 extension signing is intentionally deferred to Phase 1.5 (`OPD-11`).
- **Differences / Missing:** None for Phase 1.

### WF-06 — Assemble, Re-Simulate & Submit (`06-resimulate-and-submit-desktop.svg`)
- **Expected:** Step 1–2 Assemble & `POST /resimulate` (`feePayerAddress`, `feeStroops`, `minResourceFee`, `assembledTransactionXdr`), Step 3 channel selector (`RPC` vs `RELAYER`) + outcome card (`EXECUTED` vs `SUBMITTED` pending), and `TransactionAttempts` table.
- **Current Implementation (`RequestExecutePage.tsx`, `types/api.ts`):** Steps 1–3 and Attempts table work, **but** Step 3 `submitResult` lacks `relayerTransactionId` and does not render a distinct semantic banner distinguishing `SUBMITTED`/`TIMEOUT` (*awaiting on-chain confirmation*) from `SUCCESS` (*confirmed on-chain*).
- **Backend Support:** `SubmitTransactionResponse` in `soroban-quorum-server/src/services/co-signing-service.ts` returns `relayerTransactionId?: string | null` and `status: "SUCCESS" | "FAILED" | "TIMEOUT" | "SUBMITTED"`.
- **Files:** `soroban-quorum-client/src/pages/RequestExecutePage.tsx`, `soroban-quorum-client/src/types/api.ts`.

### WF-07 — Audit Trail & Error/Recovery States (`07-audit-and-error-states-desktop.svg`)
- **Expected:** `chainIntegrity.valid` banner, chronological `seq` / `eventType` / `actor` / `prevEventHash -> eventHash` table with expandable JSON payloads, and `410 EXPIRED` (`Clone`), `INVALIDATED` (WASM drift), and `422` recovery banners.
- **Current Implementation (`AuditTrailPage.tsx`, `SigningRequestDetailPage.tsx`):** Audit table, hash-chain banner, pagination, and recovery cards match `WF-07`.
- **Differences / Missing:** `AuditTrailQuery` and `GlobalAuditFeedQuery` in `types/api.ts` / `services/api.ts` omit optional `fullVerify?: boolean` supported by `getAuditTrailQuerySchema` and `listAuditEventsQuerySchema`, and `assertValidPagination` is not yet applied to `listSigningRequests`, `getAuditTrail`, or `listAuditEvents`.
- **Files:** `soroban-quorum-client/src/types/api.ts`, `soroban-quorum-client/src/services/api.ts`.

### WF-08 — Mobile Signing Session (`08-mobile-signing-session.svg`)
- **Expected:** Mobile `390px` header with hamburger SVG icon + `#Ledger`, stacked queue cards, focused mobile Passkey screen with mutation alert, frozen context summary, origin, prominent `48px` `Approve with Passkey` CTA (sticky at bottom), and `422` origin-mismatch recovery.
- **Current Implementation (`LedgerStatusBar.tsx`, `AppShell.tsx`, `SigningSessionPage.tsx`, `WebAuthnSigningPanel.tsx`):** SVG hamburger/close icon, drawer, `390px` stacked cards, and `44px` mobile touch targets are present.
- **Differences / Missing (Minor):** On `<= 767px`, `WebAuthnSigningPanel`'s primary Passkey button is `44px` inline rather than a `48px` sticky bottom bar.

---

## 3. Prioritized Findings

| ID | Severity | Area | Finding |
|---|---|---|---|
| **F-01** | **P0** | `WF-06` (`RequestExecutePage.tsx`, `types/api.ts`) | `SubmitTransactionResponse` lacks `relayerTransactionId` and Step 3 does not render distinct banners separating `SUBMITTED`/`TIMEOUT` (*awaiting confirmation*) from `SUCCESS` (*confirmed on-chain*). |
| **F-02** | **P1** | `WF-02` (`SmartAccountDetailPage.tsx`) | Missing `Inspect Live WASM` (`?inspectWasm=true`) and `Update Account Label & Scheme Override` (`PATCH /v1/smart-accounts/:id`); outdated read-only banner. |
| **F-03** | **P1** | `WF-01`, `WF-02`, `WF-07` (`DashboardPage.tsx`, `SmartAccountsPage.tsx`, `services/api.ts`, `types/api.ts`) | `DashboardPage` and `SmartAccountsPage` still use default `limit: 50` instead of `fetchAllSmartAccounts()`; `services/api.ts` lacks `assertValidPagination` on `listSigningRequests`/`getAuditTrail`/`listAuditEvents` and lacks `fullVerify` support. |
| **F-04** | **P2** | `WF-08` (`WebAuthnSigningPanel.tsx`) | Mobile Passkey CTA is `44px` inline rather than a `48px` sticky bottom bar on `<= 767px`. |
| **F-05** | **P2** | `WF-02`, `WF-05`, `WF-06` | Intentional Phase 1 / Phase 1.5 boundaries: `/accounts` + `/accounts/:id` separate routes per `PAGE_INVENTORY.md`; Freighter/Varial SEP-43 wallet extension deferred to Phase 1.5 (`OPD-11`). |
| **F-06** | **P3** | CI & Docs (`.github/workflows/client-ci.yml`, `README.md`) | Branch lacks `pnpm format:check` in `client-ci.yml` and updated `README.md` from `origin/main`. |

---

## 4. Recommended Implementation Sequence & Acceptance Criteria

1. **Sync `F-01` (`RequestExecutePage.tsx`, `types/api.ts`):** Add `relayerTransactionId?: string | null` and explicit `SUBMITTED`/`TIMEOUT` vs `SUCCESS` vs `FAILED` status banners. *AC:* `SUBMITTED` renders `"Submitted — Awaiting On-Chain Confirmation"` (never `"Confirmed"`).
2. **Sync `F-02` (`SmartAccountDetailPage.tsx`, `SmartAccounts.test.tsx`):** Wire `Inspect Live WASM` and `PATCH` label/scheme-override form while keeping `OPD-12` archive/delete note. *AC:* Drift banner renders when `driftDetected: true`; `PATCH` updates label/scheme.
3. **Sync `F-03` (`DashboardPage.tsx`, `SmartAccountsPage.tsx`, `services/api.ts`, `types/api.ts`, `apiClient.test.ts`):** Use `fetchAllSmartAccounts()` on `/` and `/accounts`, apply `assertValidPagination` to all `4` paginated methods, and forward optional `fullVerify`. *AC:* Unit tests pass for `limit: 100`/`200` bounds and `fullVerify=true` serialization.
4. **Optional `F-04` (`WebAuthnSigningPanel.tsx`):** Add `<= 767px` sticky bottom `48px` container for `.webauthn-submit-row` if desired, preserving all existing WebAuthn tests.
5. **Verification Gate:** Run `pnpm format:check && pnpm typecheck && pnpm lint && pnpm test && pnpm build` in `soroban-quorum-client/` with `0` errors while preserving `ThemeContext` and the top-right Sun/Moon toggle.
