# Branch Synchronization Readiness Report

**Repository:** `/home/ekwe/soroban-quorum`  
**Current Branch:** `feat/implement-settings-page` (`4bee826`)  
**Merge Base with `origin/main`:** `44de8be` (`44de8be254fbb684650bf77aaabfbb155ea535ea`)  
**Target Upstream:** `origin/main` (`8cb77b7`, 25 commits ahead of `44de8be`)  
**Local Commits Ahead of Merge Base:** 6 commits (`906b098`..`4bee826`)  
**Investigation Mode:** Strictly read-only (no merges, rebases, stashes, commits, pushes, or application edits performed)

---

## Executive Summary

`feat/implement-settings-page` is **25 commits behind** `origin/main` and **6 local commits ahead** of their common merge base (`44de8be`). Crucially, all 6 local commits (`906b098`..`4bee826`) have **already been squash-merged into `origin/main`** as PRs `#37`–`#42`, and `origin/main` subsequently received:

- **PR `#43`** (`49f0382`): Duplicate `/requests/:requestId/audit` route removal
- **PR `#44`** (`3a0c284`): Prettier formatting across client/server + `.prettierignore` (`pnpm-lock.yaml`, `test-results/`, `playwright-report/`)
- **PR `#45`** (`f86758d`): `authDigestHex` WebAuthn challenge fix
- **PR `#54`** (`518462e`): Wireframe-aligned client stabilisation (`AppShell` deduplication, `fetchAllSmartAccounts`, `SmartAccountDetailPage` `?inspectWasm=true` + `PATCH`, `RequestExecutePage` `relayerTransactionId`, `CreateSigningRequestPage` pagination)
- **PR `#56`** (`4ce4076`): MIT `LICENSE`, `CONTRIBUTING.md`, `SECURITY.md`, `.editorconfig`, `.gitignore`

Because of this history, a simulated 3-way merge (`git merge-tree --write-tree HEAD origin/main`) produces **11 committed-level conflicts** (10 `add/add` conflicts on files added in `#38`–`#42` and reformatted in `#44`, plus 1 content conflict in `soroban-quorum-client/src/services/api.ts`), **on top of** 20 modified tracked files and 6 untracked items in the working tree.

**Recommended Strategy:** Do **not** `git rebase` `feat/implement-settings-page` onto `origin/main`. Instead, **preserve all uncommitted work**, branch cleanly from `origin/main` (`8cb77b7`) (or perform a controlled synchronization after committing/backing up the working tree), accept `origin/main` for all already-landed PRs (`#37`–`#45`, `#54`), and layer **only the net-new local delta** on top:
1. Theme customization (`ThemeContext.tsx`, `ThemeCustomization.test.tsx`, `tokens.css`, `App.tsx`, `LedgerStatusBar.tsx` theme toggle)
2. Stage 1–5 net-new additions not in `origin/main` (`RequestExecutePage.tsx` `TIMEOUT` state, `SmartAccountDetailPage.tsx` / `api.ts` `fullVerify` + pagination guards, `WebAuthnSigningPanel.tsx` `48px` mobile sticky Passkey CTA, `client-ci.yml` `pnpm format:check`, and `README.md` sync)
3. Preserved local documentation (`WIREFRAME_IMPLEMENTATION_GAP_REPORT.md`, `docs/production-readiness/`, `docs/README.md`)

---

## 1. Current Working Tree Inventory (Must Preserve)

### 1.1 Modified Tracked Files (20 files)

| File | Origin of Local Changes | Must Preserve? |
|---|---|---|
| `.github/workflows/client-ci.yml` | Stage 5 (`pnpm format:check` + `pnpm test` before `pnpm build`) | Yes (merge with PR #54) |
| `README.md` | Stage 5 synchronization + local features | Yes (merge with PR #56 links) |
| `docs/README.md` | Local Section 11 Production Readiness Audit index | Yes |
| `soroban-quorum-client/src/App.tsx` | Theme (`ThemeProvider`), `+ New Signing Request` route, PR #43 audit route fix | Yes (ThemeProvider) |
| `soroban-quorum-client/src/components/AppShell.tsx` | Deleted duplicate `AppShell.tsx` (also deleted in PR #54) | Yes (stays deleted) |
| `soroban-quorum-client/src/components/domain/WebAuthnSigningPanel.tsx` | PR #45 (`authDigestHex`) + Stage 4 (`48px` mobile sticky Passkey CTA) | Yes (Stage 4 CTA) |
| `soroban-quorum-client/src/components/layout/AppShell.tsx` | Responsive navigation / mobile UX | Compare with PR #54 |
| `soroban-quorum-client/src/components/layout/LedgerStatusBar.tsx` | Top-right Light/Dark & accent theme customization control + mobile responsiveness | Yes (Theme UI) |
| `soroban-quorum-client/src/pages/CreateSigningRequestPage.tsx` | `+ New Signing Request` fix + pagination fix | Compare with PR #54 |
| `soroban-quorum-client/src/pages/DashboardPage.tsx` | Stage 3 `fetchAllSmartAccounts()` (also in PR #54) | Overlap with PR #54 |
| `soroban-quorum-client/src/pages/RequestExecutePage.tsx` | Stage 1 (`relayerTransactionId`, `SUBMITTED`/`TIMEOUT`/`SUCCESS`/`FAILED`) | Yes (`TIMEOUT` + banners) |
| `soroban-quorum-client/src/pages/SmartAccountDetailPage.tsx` | Stage 2 (`?inspectWasm=true`, `PATCH /v1/smart-accounts/:id`) (also in PR #54) | Overlap with PR #54 |
| `soroban-quorum-client/src/pages/SmartAccountsPage.tsx` | Stage 3 `fetchAllSmartAccounts()` (also in PR #54) | Overlap with PR #54 |
| `soroban-quorum-client/src/services/api.ts` | Stage 3 (`assertValidPagination`, `fullVerify`, `fetchAllSmartAccounts`) | Yes (`assertValidPagination` + `fullVerify`) |
| `soroban-quorum-client/src/styles/tokens.css` | Light/Dark & dynamic accent CSS variables | Yes (Theme tokens) |
| `soroban-quorum-client/src/types/api.ts` | Stage 1 (`relayerTransactionId`) + Stage 3 (`fullVerify`) | Yes (`fullVerify`) |
| `soroban-quorum-client/tests/components/RequestExecutePage.test.tsx` | Stage 1 `SUBMITTED`/`TIMEOUT`/`SUCCESS` tests | Yes |
| `soroban-quorum-client/tests/components/SmartAccounts.test.tsx` | Stage 2 WASM/PATCH tests (also in PR #54) | Merge with PR #54 |
| `soroban-quorum-client/tests/components/WebAuthnSigningPanel.test.tsx` | PR #45 + Stage 4 mobile sticky CTA tests | Yes |
| `soroban-quorum-client/tests/unit/apiClient.test.ts` | Stage 3 pagination & `fullVerify` tests (also in PR #54) | Merge with PR #54 |

### 1.2 Untracked Files & Directories (6 entries)

| Path | Purpose | Action During Sync |
|---|---|---|
| `docs/design/WIREFRAME_IMPLEMENTATION_GAP_REPORT.md` | Approved Stage 0 wireframe gap report | Preserve |
| `docs/production-readiness/` (24 `.md` files) | Historical production-readiness audit snapshots (`2026-12-07`) | Preserve alongside `origin/main`'s 6 `STAGE_2_6`/`2_7` files |
| `soroban-quorum-client/src/context/ThemeContext.tsx` | Light/Dark mode + dynamic accent color provider | Preserve |
| `soroban-quorum-client/tests/components/ThemeCustomization.test.tsx` | Unit tests for `ThemeContext` & toggle | Preserve & Prettier-format |
| `soroban-quorum-client/.prettierignore` | Local 3-line ignore (`dist/`, `coverage/`, `node_modules/`) | Replace with `origin/main`'s 6-line version |
| `soroban-quorum-server/.prettierignore` | Local untracked server ignore | Replace with `origin/main`'s committed version |

---

## 2. All 25 Incoming Commits on `origin/main` (`44de8be..8cb77b7`)

| # | Commit | PR | Summary | Client Impact |
|---|---|---|---|---|
| 1 | `7c21d6a` | #37 | `feat(client): wire Day 4 smart account inspection and global audit endpoints` | Already in local `906b098` |
| 2 | `63d45ab` | #38 | `feat(client): implement WebAuthn passkey signing panel in SigningSessionPage` | Already in local `baff29e` |
| 3 | `e88cf62` | #41 | `feat(client): implement AuditTrailPage with hash-chain verification and pagination` | Already in local `86732ad` |
| 4 | `c1768d4` | #39 | `feat(client): implement DelegatedSigningPanel in SigningSessionPage` | Already in local `6dfada8` |
| 5 | `a4f6abb` | #40 | `feat(client): implement RequestExecutePage for assemble, resimulate, and submit` | Already in local `5c2da46` |
| 6 | `e19bc44` | #42 | `feat(client): implement read-only SettingsPage and network diagnostics` | Already in local `4bee826` |
| 7 | `49f0382` | #43 | `fix(client): remove duplicate /requests/:requestId/audit placeholder route` | Already applied in local `App.tsx` |
| 8 | `3a0c284` | #44 | `chore: enforce prettier hygiene and run frontend vitest suite in client CI` | Adds `.prettierignore` + formats 47 files + CI updates |
| 9 | `f86758d` | #45 | `fix(client): use authDigestHex challenge for preimage-v1 WebAuthn signing` | Already applied in local `WebAuthnSigningPanel.tsx` |
| 10 | `5beff4f` | #46 | `feat(server): add TRUST_PROXY config, migration advisory lock, and worker heartbeat` | Server only |
| 11 | `efb02af` | #47 | `feat(server): add checkpointed batched audit-chain verification` | Server only |
| 12 | `2681723` | #48 | `chore(infra): add production Dockerfiles, Caddy HTTPS proxy, and Postgres backup scripts` | Infra only |
| 13 | `b3df0c4` | #49 | `test(e2e): add Playwright WebAuthn CDP E2E harness and verification (PR-S2-4)` | Client E2E harness (`test:e2e`) |
| 14 | `d6f6c65` | #50 | `feat(infra): harden production containers and backup operations` | Infra only |
| 15 | `0b893f9` | #51 | `feat(relayer): persist transaction identifiers and recovery state` | Server only |
| 16 | `d22bcd2` | #52 | `feat(relayer): align relayer API contract and status mapping` | Server / relayer DTO alignment |
| 17 | `3069513` | #53 | `feat(relayer): add idempotency, reconcile-before-retry, and crash recovery` | Server only |
| 18 | `518462e` | #54 | `feat(client): stabilise API pagination, complete wireframe screens, and harden mobile UX` | Overlaps heavily with local Stages 1–3 & 5 |
| 19 | `ca748fe` | #55 | `docs: add post-merge Chromium WebAuthn CDP E2E report` | Docs only |
| 20 | `4ce4076` | #56 | `chore: add MIT license and align open-source repository metadata` | `LICENSE`, `CONTRIBUTING.md`, `SECURITY.md`, `README.md`, `package.json` |
| 21 | `c57e34d` | #57 | `fix(relayer): guard terminal transitions and persist recovery XDR` | Server only |
| 22 | `4892fac` | #58 | `feat(relayer): add durable multi-worker submission leases` | Server only |
| 23 | `0436b90` | #59 | `fix(relayer): correct provider idempotency recovery` | Server only |
| 24 | `38267d4` | #60 | `feat(relayer): add persistent retry scheduling and metrics` | Server only |
| 25 | `8cb77b7` | #61 | `feat(relayer): add hosted Testnet safety gate` | Server only |

---

## 3. PR `#54` (`518462e`) Verification vs Local Changes

PR `#54` already landed the following items on `origin/main`:
- Removed duplicate `soroban-quorum-client/src/components/AppShell.tsx` (`652` lines)
- Updated `src/components/layout/AppShell.tsx` and `src/components/layout/LedgerStatusBar.tsx` for mobile responsiveness
- Updated `src/pages/CreateSigningRequestPage.tsx` (`fetchAllSmartAccounts`, error/retry state)
- Updated `src/pages/DashboardPage.tsx` and `src/pages/SmartAccountsPage.tsx` (`fetchAllSmartAccounts()`)
- Updated `src/pages/SmartAccountDetailPage.tsx` (`?inspectWasm=true` + `PATCH /v1/smart-accounts/:id`)
- Updated `src/pages/RequestExecutePage.tsx` (`relayerTransactionId`) and `src/types/api.ts`
- Added `docs/CLIENT_STABILISATION_REPORT.md`, `docs/CLIENT_FINAL_REVIEW.md`, `docs/CLIENT_PR_READINESS_REPORT.md`, `docs/SMART_ACCOUNT_PAGINATION_WIREFRAME_COMPARISON.md`
- Updated `.github/workflows/client-ci.yml` and `README.md`

### Net-New Local Work NOT Yet on `origin/main`

1. **Theme Customization:** `ThemeContext.tsx`, `ThemeCustomization.test.tsx`, `tokens.css` theme variables, `App.tsx` `<ThemeProvider>` + `+ New Signing Request` navigation check, `LedgerStatusBar.tsx` top-right theme/accent switcher.
2. **Stage 1 (`RequestExecutePage.tsx`):** Explicit `TIMEOUT` status banner + awaiting-confirmation copy distinguishing `SUBMITTED` / `TIMEOUT` from on-chain `SUCCESS`, plus corresponding `RequestExecutePage.test.tsx` coverage.
3. **Stage 3 (`api.ts` / `types/api.ts` / `apiClient.test.ts`):** `assertValidPagination` on `listSigningRequests`, `getAuditTrail`, `listAuditEvents`, and `fullVerify` support on `AuditTrailQuery` / `GlobalAuditFeedQuery`.
4. **Stage 4 (`WebAuthnSigningPanel.tsx` / `WebAuthnSigningPanel.test.tsx`):** `48px` minimum-height mobile sticky Passkey action bar with `env(safe-area-inset-bottom, 0px)` at `<= 767px`.
5. **Stage 5 (`.github/workflows/client-ci.yml` / `README.md`):** `pnpm format:check` step in CI and synchronized `README.md` (which, once synced with `origin/main`, can also retain PR `#56`'s `LICENSE` / `CONTRIBUTING.md` / `SECURITY.md` links).
6. **Local Documentation:** `docs/design/WIREFRAME_IMPLEMENTATION_GAP_REPORT.md`, `docs/production-readiness/` (24 files), and `docs/README.md` Section 11.

---

## 4. `.prettierignore` & `pnpm-lock.yaml` Comparison

- **Local (`soroban-quorum-client/.prettierignore`, untracked):**
  ```text
  dist/
  coverage/
  node_modules/
  ```
- **`origin/main` (`soroban-quorum-client/.prettierignore`, committed in PR `#44` `3a0c284`):**
  ```text
  dist/
  coverage/
  node_modules/
  pnpm-lock.yaml
  test-results/
  playwright-report/
  ```

Because the local branch lacks `pnpm-lock.yaml` in `.prettierignore`, Prettier attempts to check `pnpm-lock.yaml` and fails on it. Adopting `origin/main`'s `.prettierignore` resolves `pnpm-lock.yaml`, `test-results/`, and `playwright-report/` cleanly without modifying `pnpm-lock.yaml`.

---

## 5. The 24 Prettier Violations on `feat/implement-settings-page`

Running `pnpm format:check` in `soroban-quorum-client` currently flags **24 files**:

1. `pnpm-lock.yaml` — ignored in `origin/main` `.prettierignore` (PR `#44`)
2. `tests/components/ThemeCustomization.test.tsx` — **new untracked local file** (needs Prettier formatting locally)
3. `src/pages/CreateSigningRequestPage.tsx` — modified locally; formatted on `origin/main` (PR `#44` + PR `#54`)
4. **21 pre-existing client files** already formatted on `origin/main` in PR `#44` (`3a0c284`):
   - `src/components/domain/AuthEntryInspector.tsx`
   - `src/components/domain/DelegatedSigningPanel.tsx`
   - `src/components/domain/FrozenContextCard.tsx`
   - `src/components/domain/ParticipantRowBuilder.tsx`
   - `src/components/domain/SignerProgressList.tsx`
   - `src/components/modals/MutationConfirmModal.tsx`
   - `src/hooks/useCloneRequestDraft.tsx`
   - `src/hooks/useSigningRequest.ts`
   - `src/pages/AuditTrailPage.tsx`
   - `src/pages/SettingsPage.tsx`
   - `src/pages/SigningRequestDetailPage.tsx`
   - `src/pages/SigningSessionPage.tsx`
   - `tests/components/AuditTrailPage.test.tsx`
   - `tests/components/AuthEntryInspector.test.tsx`
   - `tests/components/CreateSigningRequestPage.test.tsx`
   - `tests/components/DelegatedSigningPanel.test.tsx`
   - `tests/components/Participants.test.tsx`
   - `tests/components/SettingsPage.test.tsx`
   - `tests/components/SigningRequestDetailPage.test.tsx`
   - `tests/components/SigningSessionPage.test.tsx`
   - `tests/unit/signerFingerprint.test.ts`

---

## 6. Conflict Analysis (`git merge-tree HEAD origin/main` + Working Tree)

A dry-run `git merge-tree --write-tree HEAD origin/main` reports **11 committed conflicts** before even accounting for the dirty working tree:

- **10 `add/add` conflicts** (files committed in `baff29e`..`4bee826` locally and squash-merged into `origin/main` as PRs `#38`–`#42`, then reformatted in PR `#44` and updated in PR `#45`/`#54`):
  - `src/components/domain/DelegatedSigningPanel.tsx`
  - `src/components/domain/WebAuthnSigningPanel.tsx` *(also modified in working tree for Stage 4)*
  - `src/pages/AuditTrailPage.tsx`
  - `src/pages/RequestExecutePage.tsx` *(also modified in working tree for Stage 1)*
  - `src/pages/SettingsPage.tsx`
  - `tests/components/AuditTrailPage.test.tsx`
  - `tests/components/DelegatedSigningPanel.test.tsx`
  - `tests/components/RequestExecutePage.test.tsx` *(also modified in working tree for Stage 1)*
  - `tests/components/SettingsPage.test.tsx`
  - `tests/components/WebAuthnSigningPanel.test.tsx` *(also modified in working tree for Stage 4)*
- **1 `content` conflict**:
  - `soroban-quorum-client/src/services/api.ts` *(also modified in working tree for Stage 3)*
- **Additional working-tree overlaps with PR `#54` / `#56` / `#44`**:
  - `.github/workflows/client-ci.yml`, `README.md`, `src/components/AppShell.tsx` (deleted both sides), `src/components/layout/AppShell.tsx`, `src/components/layout/LedgerStatusBar.tsx`, `src/pages/CreateSigningRequestPage.tsx`, `src/pages/DashboardPage.tsx`, `src/pages/SmartAccountDetailPage.tsx`, `src/pages/SmartAccountsPage.tsx`, `src/types/api.ts`, `tests/components/SmartAccounts.test.tsx`, `tests/unit/apiClient.test.ts`, `soroban-quorum-client/.prettierignore`, `soroban-quorum-server/.prettierignore`.

---

## 7. Merge vs Rebase Safety Assessment

| Approach | Assessment | Why |
|---|---|---|
| **`git rebase origin/main`** | **UNSAFE / HIGH FRICTION** | Replays 6 local commits (`906b098`..`4bee826`) that were already squash-merged into `origin/main` (`#37`–`#42`), forcing manual conflict resolution across 6 sequential commits against PRs `#44`, `#45`, and `#54`, plus requiring a separate step to save/reapply 20 modified + 6 untracked working-tree files. |
| **Direct `git merge origin/main` on dirty tree** | **BLOCKED / RISKY** | Git refuses to merge over 18+ overlapping uncommitted files; resolving 11 `add/add` + content conflicts simultaneously with theme + Stage 1–5 edits risks accidentally overwriting PR `#44` formatting or PR `#54` fixes. |
| **Clean Sync Branch from `origin/main` (Recommended)** | **SAFEST** | Start a fresh branch (or `git worktree`) from `origin/main` (`8cb77b7`), where `#37`–`#61` (including `#44` Prettier hygiene and `#54` stabilisation) are already cleanly applied. Then port **only** the verified net-new local patches (Theme customization, Stage 1 `TIMEOUT`, Stage 3 `assertValidPagination`/`fullVerify`, Stage 4 mobile sticky CTA, Stage 5 `client-ci.yml` `format:check` + `README.md` merge, and `docs/`). Zero `add/add` conflicts, zero duplicate PR `#37`–`#45`/`#54` reapplication. |

---

## 8. File-by-File Synchronization Plan

| Category / Files | Resolution Plan |
|---|---|
| `DelegatedSigningPanel.tsx`, `AuditTrailPage.tsx`, `SettingsPage.tsx` + their `.test.tsx` files; `soroban-quorum-client/.prettierignore`; `soroban-quorum-server/.prettierignore` | **Take `origin/main` (`8cb77b7`) as-is** (already formatted via PR `#44`). |
| `DashboardPage.tsx`, `SmartAccountsPage.tsx`, `SmartAccountDetailPage.tsx`, `CreateSigningRequestPage.tsx`, `src/components/AppShell.tsx` (deleted), `src/components/layout/AppShell.tsx` | **Start from `origin/main` (PR `#54`)**; verify `CreateSigningRequestPage.tsx` and `App.tsx` retain the `+ New Signing Request` navigation fix without duplicating PR `#54` pagination. |
| `src/context/ThemeContext.tsx`, `tests/components/ThemeCustomization.test.tsx`, `src/styles/tokens.css`, `src/App.tsx`, `src/components/layout/LedgerStatusBar.tsx` | **Preserve & port** `ThemeProvider`, dynamic color/light-dark tokens, top-right theme selector in `LedgerStatusBar.tsx`, and format `ThemeCustomization.test.tsx`. |
| `src/pages/RequestExecutePage.tsx`, `tests/components/RequestExecutePage.test.tsx` | **Start from `origin/main`** (has `relayerTransactionId`) and apply **only** Stage 1 `TIMEOUT` state + awaiting-confirmation banner & tests. |
| `src/services/api.ts`, `src/types/api.ts`, `tests/unit/apiClient.test.ts` | **Start from `origin/main`** (has `fetchAllSmartAccounts` + `relayerTransactionId`) and apply **only** Stage 3 `assertValidPagination` (on `listSigningRequests`, `getAuditTrail`, `listAuditEvents`) + `fullVerify` query fields & tests. |
| `src/components/domain/WebAuthnSigningPanel.tsx`, `tests/components/WebAuthnSigningPanel.test.tsx` | **Start from `origin/main`** (already has PR `#45` `authDigestHex` + PR `#44` formatting) and apply **only** Stage 4 `48px` mobile sticky Passkey bar & tests. |
| `.github/workflows/client-ci.yml` | **Start from `origin/main`** (already has `pnpm test` + Playwright/E2E) and insert `pnpm format:check` before `pnpm build`. |
| `README.md` | **Start from `origin/main`** (has PR `#56` `LICENSE`/`CONTRIBUTING.md`/`SECURITY.md` links) and merge in `ThemeContext.tsx` + `48px` mobile CTA documentation. |
| `docs/design/WIREFRAME_IMPLEMENTATION_GAP_REPORT.md`, `docs/production-readiness/*`, `docs/README.md` | **Preserve** local audit reports alongside `origin/main`'s `STAGE_2_6`/`STAGE_2_7` reports; verify `docs-ci.yml` links. |

---

## 9. Duplicate Changes That Must NOT Be Applied Twice

- **PRs `#37`–`#42` (`906b098`..`4bee826`):** Already squashed on `origin/main`; do not replay via `rebase` or `cherry-pick`.
- **PR `#43` (`49f0382`):** Duplicate `/requests/:requestId/audit` route removal is already on `origin/main` and in local `App.tsx`.
- **PR `#45` (`f86758d`):** `authDigestHex` WebAuthn challenge fix is already on `origin/main` and in local `WebAuthnSigningPanel.tsx`.
- **PR `#54` (`518462e`):** `AppShell.tsx` deletion, `fetchAllSmartAccounts()` in `DashboardPage`/`SmartAccountsPage`/`CreateSigningRequestPage`, `SmartAccountDetailPage` `?inspectWasm=true` & `PATCH`, and `relayerTransactionId` in `RequestExecutePage` are already on `origin/main`.

---

## 10. Passing Full `pnpm format:check` Without Unnecessary Churn

1. **21 pre-existing files + `pnpm-lock.yaml`:** Automatically become clean as soon as the branch uses `origin/main`'s `.prettierignore` and PR `#44`-formatted files — **zero manual formatting edits needed** on unrelated files.
2. **`CreateSigningRequestPage.tsx`:** Starting from `origin/main` already gives the PR `#44`/`#54`-formatted base.
3. **`ThemeCustomization.test.tsx` (and any ported Stage 1–5 files):** Run `pnpm exec prettier --write` **only** on the net-new/ported files.
4. Full `pnpm format:check` will then pass cleanly (`exit 0`) with zero unrelated file churn.
