# Soroban Quorum — Page Inventory & Screen Specifications

**Last Updated:** 2026-11-30  
**Status:** Complete Phase 1 Page Specification (`17` Screens Evaluated)  
**Scope:** Complete Phase 1 frontend routes, sub-views, modals, and drawers grounded strictly in implemented Fastify endpoints + [OPEN_PRODUCT_DECISIONS.md](../OPEN_PRODUCT_DECISIONS.md)

---

## 1. Purpose

Evaluates and specifies all `17` required Phase 1 screens and operational views, mapping each cleanly to real backend routes, components, validation rules, error recovery states, mobile behaviors, and unresolved decisions (`OPD-*`). No non-existent authentication or backend admin capabilities are invented.

Related artifacts: [INFORMATION_ARCHITECTURE.md](./INFORMATION_ARCHITECTURE.md), [COMPONENT_SPECIFICATION.md](./COMPONENT_SPECIFICATION.md), [WIREFRAMES.md](./WIREFRAMES.md).

---

## 2. Summary Inventory Table

| # | Page / Screen | Route / Presentation | Implementation Status | Wireframe Ref |
|---|---|---|---|---|
| **01** | Application Entry & Initial Loading | Root shell boot (`*`) | Partial (basic `Refresh` in `App.tsx`) | [WF-01](./wireframes/01-dashboard-desktop.svg) |
| **02** | Main Dashboard | `/` | Partial (flat combined view in `App.tsx`) | [WF-01](./wireframes/01-dashboard-desktop.svg) |
| **03** | SmartAccount Listing | `/accounts` | Partial (no filter/override UI) | [WF-02](./wireframes/02-smart-accounts-desktop.svg) |
| **04** | SmartAccount Details | `/accounts/:accountId` | Planned | [WF-02](./wireframes/02-smart-accounts-desktop.svg) |
| **05** | Signing Request Listing | `/requests` | Partial (basic flat list in `App.tsx`) | [WF-01](./wireframes/01-dashboard-desktop.svg) |
| **06** | Create Signing Request | `/requests/new` | Planned | [WF-03](./wireframes/03-create-signing-request-desktop.svg) |
| **07** | Signing Request Details | `/requests/:requestId` | Partial (`entries[0]` & participants only) | [WF-04](./wireframes/04-signing-request-detail-desktop.svg) |
| **08** | Signer & Participant Management | Section on `/requests/new` + `/requests/:requestId` | Planned / Read-Only post-freeze | [WF-03](./wireframes/03-create-signing-request-desktop.svg), [WF-04](./wireframes/04-signing-request-detail-desktop.svg) |
| **09** | Individual Signing Session | `/requests/:requestId/sessions/:sessionId` (+ Ed25519 helper) | Planned | [WF-05](./wireframes/05-signing-interfaces-desktop.svg) |
| **10** | Wallet Signing Interface (`DELEGATED_G`) | Tab / Drawer on `/requests/:requestId/sessions/:sessionId` | Planned (unverified SEP-43 wallet) | [WF-05](./wireframes/05-signing-interfaces-desktop.svg) |
| **11** | WebAuthn / Passkey Signing Interface | Tab / Modal on `/requests/:requestId/sessions/:sessionId` | Planned (unverified browser DOM) | [WF-05](./wireframes/05-signing-interfaces-desktop.svg), [WF-08](./wireframes/08-mobile-signing-session.svg) |
| **12** | Authorization Entry Inspection | Tab / Drawer on `/requests/:requestId` | Planned (`invocationSummary` only today) | [WF-04](./wireframes/04-signing-request-detail-desktop.svg) |
| **13** | Transaction Re-Simulation & Review | `/requests/:requestId/execute` (Step 1–2) | Partial (`POST /resimulate` wired in `App.tsx`) | [WF-06](./wireframes/06-resimulate-and-submit-desktop.svg) |
| **14** | Transaction Submission & Status | `/requests/:requestId/execute` (Step 3 + Attempts) | Planned | [WF-06](./wireframes/06-resimulate-and-submit-desktop.svg) |
| **15** | Audit Activity | `/requests/:requestId/audit` | Planned | [WF-07](./wireframes/07-audit-and-error-states-desktop.svg) |
| **16** | Error & Recovery Screens | Dedicated banners + `/error` fallback | Partial (basic top banner) | [WF-07](./wireframes/07-audit-and-error-states-desktop.svg), [WF-08](./wireframes/08-mobile-signing-session.svg) |
| **17** | Settings & Network Configuration | `/settings` | Planned (subject to [OPD-10](../OPEN_PRODUCT_DECISIONS.md#opd-10--frontend-settings--environment-switching-behaviour)) | [WF-01](./wireframes/01-dashboard-desktop.svg) *(status bar)* |

---

## 3. Detailed Page Specifications

### Page 01 — Application Entry and Initial Loading
- **Purpose:** Initialize SPA shell, probe backend API & Soroban RPC readiness, and preserve direct deep-linked route URLs (`/requests/:id`).
- **Intended User:** All roles (`P-01`–`P-05`).
- **Route:** Global wrapper around all routes.
- **Navigation Entry:** Any browser navigation or deep link.
- **Main Content:** Persistent App Shell (Left Navigation Rail + Top `LedgerStatusBar` + `<Outlet />`).
- **Layout:** Fixed left rail (`224px`) + `56px` top status bar + fluid content area.
- **Components:** `LedgerStatusBar`, `NavRail`, `AppBootSkeleton`, `FatalConnectionBanner`.
- **Actions:** Manual `Refresh`, navigate to primary sections.
- **Data Displayed:** `status` (`ready`/`not_ready`), `database: "ok"`, `rpcLatestLedger`.
- **API Dependencies:** `GET /health`, `GET /ready`.
- **Validation:** Verifies `VITE_API_BASE_URL` reachability; no user form inputs.
- **Loading State:** Top status pill shows `Checking node...`; route outlet displays layout-matched skeleton cards.
- **Empty State:** Not applicable (always resolves to target route or Connection Error state).
- **Error State:** If `GET /ready` fails or returns `503`, renders non-blocking/blocking banner showing `"Backend or Soroban RPC unreachable"` with `Retry` button; disables signing/submit mutations.
- **Success State:** Green `Ready • Ledger #<N>` indicator in header; renders matched child route.
- **Mobile Behaviour:** Left rail collapses to hamburger slide-over drawer; top bar compacts to Network badge + `#Ledger` + Refresh icon.
- **Accessibility Considerations:** Semantic `<header>`, `<nav aria-label="Primary">`, `<main>`; skip-to-content link; `503` banner uses `role="alert"`.

### Page 02 — Main Dashboard
- **Purpose:** Give operators and proposers immediate situational awareness of action-required signing requests, expiring windows, and registered accounts.
- **Intended User:** `P-02` Proposer, `P-03` Co-Signer, `P-04` Operator.
- **Route:** `/`
- **Navigation Entry:** Top item `Overview` in Left Rail; clicking brand title.
- **Main Content:** 3-row operational view: (1) Readiness & active queue counts strip (`Needs Signatures`, `Ready to Execute`, `Expiring < 120 Ledgers`), (2) `Action Required` signing requests table (`OPEN`/`READY`), (3) Recent `SmartAccounts` quick strip.
- **Layout:** `12`-column grid (full-width priority queue + 2 balanced lower panels).
- **Components:** `StatusBadge`, `CountdownLedgerChip`, `CopyableIdentifier`, `MutationWarningBanner` tag.
- **Actions:** Click `+ New Signing Request` (`/requests/new`), click `+ Register Smart Account`, click any request row -> `/requests/:id`.
- **Data Displayed:** Account count, requests sorted by urgency (`minExpirationLedger ASC` among `OPEN`/`READY`), quorum progress `verifiedSignatureCount / requiredThreshold`.
- **API Dependencies:** `GET /ready`, `GET /v1/smart-accounts`, `GET /v1/signing-requests`.
- **Validation:** Read-only view.
- **Loading / Empty / Error / Success States:** Skeleton rows -> `"No SmartAccounts registered yet"` CTA if zero accounts, or `"No open signing requests"` -> top error banner on fetch failure -> clean live list on `200`.
- **Mobile Behaviour:** Metrics stack horizontally (`grid-cols-2`); request table renders stacked cards with `Quorum` and `Expires` prominently displayed.
- **Accessibility Considerations:** Summary cards use clear `<dl>` semantics; clickable rows wrap link on title rather than `div onClick`.

### Page 03 — SmartAccount Listing
- **Purpose:** Browse registered Soroban `SmartAccount` contracts and register new contracts with digest-scheme verification.
- **Intended User:** `P-01` Owner, `P-02` Proposer, `P-05` Admin.
- **Route:** `/accounts` (with Slide-Over Drawer for registration).
- **Navigation Entry:** `Smart Accounts` in Left Rail.
- **Main Content:** Searchable table (client-side filter by label or `C...` contract ID) + `+ Register Smart Account` right Slide-Over Drawer.
- **Layout:** Full-width data table (`12` cols) + `540px` right registration drawer.
- **Components:** `CopyableIdentifier`, `StatusBadge` (`preimage-v1` vs `legacy-concat`), Register Form (`contractId`, `label`, optional `authDigestSchemeOverride`, read-only `networkPassphrase`).
- **Actions:** Filter list client-side; open/submit Registration Drawer; click row -> `/accounts/:accountId`.
- **Data Displayed:** `label`, `contractId`, `networkPassphrase`, `currentWasmHash`, `authDigestScheme`, `schemeOverride` badge, `createdAt`.
- **API Dependencies:** `GET /v1/smart-accounts`, `POST /v1/smart-accounts`.
- **Validation:** `contractId` matches `/^C[A-Z2-7]{55}$/`; `label` `1..120` chars; `authDigestSchemeOverride` selectable when unknown WASM error `400` occurs.
- **Loading / Empty / Error / Success States:** Table skeleton -> `"No SmartAccounts registered"` with primary CTA -> inline `400`/`409` feedback inside Drawer (`Already registered on this network`) -> appends new row, closes drawer, and navigates or highlights row.
- **Mobile Behaviour:** Table converts to cards showing Label, truncated `C...`, Scheme pill; Drawer expands full width (`100vw`).
- **Accessibility Considerations:** Drawer traps focus, binds `Esc`; `contractId` input includes helper pattern hint + `aria-describedby`.

### Page 04 — SmartAccount Details
- **Purpose:** Inspect a single registered `SmartAccount`'s WASM hash, digest scheme, override flag, and associated signing requests.
- **Intended User:** `P-01` Owner, `P-04` Operator.
- **Route:** `/accounts/:accountId`
- **Navigation Entry:** Clicking an account in `/accounts` or clicking the SmartAccount link inside a Signing Request.
- **Main Content:** Account metadata header (`contractId`, `networkPassphrase`, `currentWasmHash`, `authDigestScheme`, `schemeOverride`), filtered table of requests for this `smartAccountId`, and explicit note explaining Edit/Archive/Override update limits ([OPD-07](../OPEN_PRODUCT_DECISIONS.md#opd-07--smartaccount-wasm-upgrade--schemeoverride-handling), [OPD-12](../OPEN_PRODUCT_DECISIONS.md#opd-12--smartaccount-edit--archive--delete-lifecycle)).
- **Layout:** Top Summary Card + Associated Signing Requests Table.
- **Components:** `CopyableIdentifier`, `StatusBadge`, `XdrViewer` (for `currentWasmHash` hex), filtered Request Table.
- **Actions:** Copy contract ID / WASM hash, `+ New Request for Account` (`/requests/new?smartAccountId=...`), inspect any request. *(No Edit/Delete buttons in Phase 1 — `OPD-12`.)*
- **Data Displayed:** Full `SmartAccountDto` + filtered `SigningRequestSummaryDto[]`.
- **API Dependencies:** `GET /v1/smart-accounts/:id`, `GET /v1/signing-requests` (filtered client-side by `smartAccountId`).
- **Validation:** Read-only view; invalid UUIDs show clear client error state (mitigating server `500` until UUID validation lands).
- **Loading / Empty / Error / Success States:** Card skeleton -> `"No signing requests created for this SmartAccount yet"` -> `404 SmartAccount not found` recovery card -> populated view.
- **Mobile Behaviour:** Metadata renders as stacked `<dl>`; associated requests render as compact cards.
- **Accessibility Considerations:** Breadcrumb `Smart Accounts / <Label>`; semantic `<dl>` key-value pairs.

### Page 05 — Signing Request Listing
- **Purpose:** Search, filter, and triage all co-signing requests across lifecycle states.
- **Intended User:** All roles (`P-01`–`P-04`).
- **Route:** `/requests`
- **Navigation Entry:** `Signing Requests` in Left Rail.
- **Main Content:** Filter tabs (`All`, `Open`, `Ready`, `Submitted`, `Executed`, `Expired / Invalidated / Failed`), text filter (`title`, `contractId`, `frozenContextHash`), and main queue table. *(Client-side filtered in Phase 1; pagination open in [OPD-09](../OPEN_PRODUCT_DECISIONS.md#opd-09--audit-trail-verification-scaling-and-list-pagination).)*
- **Layout:** Filter bar + full-width table.
- **Components:** `StatusBadge`, `CountdownLedgerChip`, `CopyableIdentifier`, Mutation Guard icon pill.
- **Actions:** Filter tabs/search, click `+ New Signing Request`, click row -> `/requests/:requestId`.
- **Data Displayed:** `title`, `smartAccountContractId`, `status`, `verifiedSignatureCount / requiredThreshold`, `minExpirationLedger`, `isWalletMutation`, `frozenContextHash` prefix, `createdAt`.
- **API Dependencies:** `GET /v1/signing-requests`, `GET /ready`.
- **Validation:** Search/filter client-side only.
- **Loading / Empty / Error / Success States:** Skeleton rows -> `"No signing requests match this filter"` -> Retry banner on network failure -> sorted newest-first list.
- **Mobile Behaviour:** Filter tabs scroll horizontally; table transforms into cards with quorum progress bar and expiry chip.
- **Accessibility Considerations:** Filter tabs implement `role="tablist"` / `aria-selected`; numeric quorum announced cleanly (`"1 of 2 signatures"`).

### Page 06 — Create Signing Request
- **Purpose:** Build, inspect, and freeze a new Soroban co-signing request from simulated XDR or manual host function + auth entries.
- **Intended User:** `P-02` Transaction Proposer.
- **Route:** `/requests/new`
- **Navigation Entry:** `+ New Signing Request` CTA on Dashboard, SmartAccount Details, or Signing Request Listing.
- **Main Content:** Structured 4-section form:
  1. Target & Metadata (`smartAccountId` select, `title`, `description`).
  2. Authorization Source Toggle: `Simulated Transaction XDR` OR (`Host Function XDR` + `Auth Entry XDRs[]`), `contextRuleIds` (comma/tag u32 list), `signatureExpirationLedger` (with live buffer hint `>= rpcLatestLedger + 120`, plus optional dev/test `allowShortExpirationForTest` toggle clearly labeled *Non-Production / Testnet Testing*).
  3. Participants & Quorum (`requiredThreshold` `1..15`, dynamic participant rows for `ED25519_EXTERNAL`, `WEBAUTHN_EXTERNAL`, `DELEGATED_G` — see Page 08).
  4. Review & Submit (surfaces explicit Wallet Mutation confirmation checkbox modal if `400` mutation guard triggers).
- **Layout:** Two-column `8/4` form + live summary checklist rail on desktop.
- **Components:** `MutationConfirmModal`, `ParticipantRowBuilder`, `LedgerBufferHelper`.
- **Actions:** Select account, paste XDR, add/remove participants, submit (`POST /v1/signing-requests`), confirm wallet mutation (`allowWalletMutation: true`).
- **Data Displayed:** Registered accounts list, live `rpcLatestLedger`, minimum safe expiration ledger hint (`latestLedger + 120`). *(Open decision [OPD-05](../OPEN_PRODUCT_DECISIONS.md#opd-05--multi-entry-transactions-and-external-co-authorized-contracts) flagged inline if multi-entry tx has non-smart-account auth.)*
- **API Dependencies:** `GET /v1/smart-accounts`, `GET /ready`, `POST /v1/signing-requests`.
- **Validation:** Threshold `<= participants.length`, unique fingerprints, valid Strkeys/hex Lengths, XDR non-empty, mutation ack modal on `WALLET_MUTATION_FUNCTIONS` rejection.
- **Loading / Empty / Error / Success States:** Submitting spinner -> if no registered accounts, blocks form with CTA to Page 03 -> `400`/`422` inline banners (WASM drift `422` links to Account Details) -> `201 Created` navigates straight to `/requests/:requestId`.
- **Mobile Behaviour:** Single-column stacked sections; participant rows collapse cleanly; sticky footer submit bar.
- **Accessibility Considerations:** Radio group for XDR mode; explicit `<fieldset>`/`<legend>` per participant row; focus moves to Mutation Modal if triggered.

### Page 07 — Signing Request Details
- **Purpose:** Serve as the primary workspace for inspecting frozen authorization parameters, quorum completion, sub-navigation (`Sessions`, `Execute`, `Audit`), and triggering co-signing.
- **Intended User:** `P-02` Proposer, `P-03` Co-Signer, `P-04` Operator.
- **Route:** `/requests/:requestId`
- **Navigation Entry:** Row click in `/requests` or shared link.
- **Main Content:**
  - Header with `title`, `StatusBadge`, `CountdownLedgerChip`, and Sub-Nav Tabs (`Overview & Signers`, `Auth Entries`, `Assemble & Submit`, `Audit Trail`).
  - Top contextual alerts: `MutationWarningBanner` (if `isWalletMutation`), `Expiry/Invalidated Recovery Banner` (if terminal failure).
  - Left 8 cols: `AuthEntryInspector` (`invocationSummary`, `authDigestHex`, `signaturePayloadHex`, decoded args), `Sessions` history list, and Share Session/Link box.
  - Right 4 cols: `SignerProgressList` (`verifiedSignatureCount / requiredThreshold`), `FrozenContextCard`, primary CTA (`Sign in Session` if `OPEN`/`READY`, or `Proceed to Assemble & Execute` if `READY`).
- **Layout:** `8/4` asymmetric desktop workspace.
- **Components:** `StatusBadge`, `CountdownLedgerChip`, `MutationWarningBanner`, `SignerProgressList`, `FrozenContextCard`, `AuthEntryInspector`, `CopyableIdentifier`.
- **Actions:** Refresh, Copy shareable URL, Start/Open Signing Session (`POST /sessions`), jump to Signing (`Page 09–11`), Execute (`Page 13–14`), Audit (`Page 15`).
- **Data Displayed:** Complete `SigningRequestDetailDto` (all fields verified from `src/shared/types.ts`). *(Note: `Cancel Request` action is omitted pending [OPD-02](../OPEN_PRODUCT_DECISIONS.md#opd-02--signing-request-cancellation-workflow).)*
- **API Dependencies:** `GET /v1/signing-requests/:id`, `GET /ready`, `POST /v1/signing-requests/:id/sessions`.
- **Validation:** Disables signing/execution CTAs when `status` is `EXECUTED`, `FAILED`, `EXPIRED`, `CANCELLED`, `INVALIDATED`, or `rpcLatestLedger >= minExpirationLedger`.
- **Loading / Empty / Error / Success States:** Detail skeleton -> `"No signatures collected yet"` -> `404` / integrity error card (`Page 16`) -> live updated state.
- **Mobile Behaviour:** Right quorum/context sidebar promotes above detailed XDR inspector so mobile co-signers immediately see *What am I approving?* + *Sign* CTA.
- **Accessibility Considerations:** Tab panel ARIA roles; `MutationWarningBanner` uses `role="region"` + alert icon + plain text list.

### Page 08 — Signer and Participant Management (Creation + Post-Freeze Inspection)
- **Purpose:** Configure expected signers cleanly at request creation and inspect verified/pending signer proofs thereafter without allowing silent signer list tampering.
- **Intended User:** `P-02` Proposer (edit on `/requests/new`), `P-03` / `P-04` (read-only on `/requests/:id`).
- **Route:** Embedded section in `/requests/new` (mutable) and `/requests/:requestId` (strictly read-only).
- **Navigation Entry:** Step 3 of Page 06; Right/Main participant matrix on Page 07.
- **Main Content:** Type selector (`ED25519_EXTERNAL`, `WEBAUTHN_EXTERNAL`, `DELEGATED_G`), `verifierAddress` (`C...`), `publicKeyHex` / `accountAddress` (`G...`), optional `label`, computed deterministic `signerFingerprint` preview, and per-entry verified badges post-creation.
- **Layout:** Repeat card list (`new`) or structured status table (`details`).
- **Components:** `ParticipantRowBuilder` (editable), `SignerProgressList` (read-only).
- **Actions:** Add/remove/validate participants during creation; filter/copy fingerprints or see exact `verifiedAt` and `sessionId` post-creation. *(Participants cannot be edited after creation because backend schema/routes enforce immutable snapshot.)*
- **Data Displayed:** `signerType`, `label`, `signerFingerprint`, `verifierAddress`, `publicKeyHex`, `accountAddress`, verification state per `authorizationEntryId`.
- **API Dependencies:** Consumed by `POST /v1/signing-requests`; read via `GET /v1/signing-requests/:id`.
- **Validation:** Live regex check (`64` hex for Ed25519, `>=130` even hex starting `04` for WebAuthn, `G...` Strkey for Delegated); warns on duplicate fingerprint. *(Open decision [OPD-06](../OPEN_PRODUCT_DECISIONS.md#opd-06--webauthn-publickeyhex-storage-width-pubkey65--credentialid) noted on WebAuthn `credentialId` suffix truncation.)*
- **Loading / Empty / Error / Success States:** Inline validation errors; prevents form submit with `<1` participant or `threshold > count`.
- **Mobile Behaviour:** Participant cards stack vertically with full-width inputs and `44px` remove button.
- **Accessibility Considerations:** Dynamic row add/remove announces `"Participant 2 added"` via polite live region and manages focus cleanly.

### Page 09 — Individual Signing Session (Including Ed25519 External Interface)
- **Purpose:** Provide a dedicated session workspace where an individual co-signer resumes progress (`sessionId`), inspects frozen digests, chooses their credential method (`Ed25519 External`, `Delegated G... Wallet`, `WebAuthn Passkey`), and submits a verified signature.
- **Intended User:** `P-03` Required Co-Signer.
- **Route:** `/requests/:requestId/sessions/:sessionId`
- **Navigation Entry:** Clicking `Sign in Session` on Page 07 or opening a shared session URL.
- **Main Content:**
  - Compact Session Header (`sessionId`, `createdBy`, `status`, `SigningRequest` title, `MutationWarningBanner` if flagged, `CountdownLedgerChip`).
  - `AuthorizationEntry` selector (defaults to `entries[0]`; tabs/dropdown if `entries.length > 1`).
  - Method Switcher Tabs: (A) **Ed25519 External (CLI / Offline)**, (B) **Stellar Wallet (`DELEGATED_G` -> Page 10)**, (C) **Passkey (`WEBAUTHN_EXTERNAL` -> Page 11)**.
  - Tab A (**Ed25519**) displays copyable `authDigestHex`, sample Stellar/CLI verification context, `verifierAddress` + `publicKeyHex` selector (pre-filled from registered `ED25519_EXTERNAL` participants!), and `signatureHex` (`128`-hex) input.
- **Layout:** Centered `880px` focused workflow card (`2` columns on desktop: Context Summary left, Signing Method Panel right).
- **Components:** `MutationWarningBanner`, `FrozenContextCard` (compact), `CopyableIdentifier`, Ed25519 signature form.
- **Actions:** Select participant, copy `authDigestHex`, paste `128`-hex signature, submit (`POST /v1/signing-requests/:id/signatures`), return to Request Details.
- **Data Displayed:** `sessionId`, `frozenContextHash`, `authDigestHex`, `signaturePayloadHex`, registered participants, already-collected signatures.
- **API Dependencies:** `GET /v1/signing-requests/:id`, `POST /v1/signing-requests/:id/sessions` (if started from Page 07), `POST /v1/signing-requests/:id/signatures`.
- **Validation:** Client checks `signatureHex` matches `/^[0-9a-fA-F]{128}$/`, `expectedFrozenContextHash` attached automatically, signer hasn't already signed target entry. *(Note [OPD-04](../OPEN_PRODUCT_DECISIONS.md#opd-04--participant-discovery-invite-links-and-session-lifecycle) on session validation.)*
- **Loading / Empty / Error / Success States:** Inline verification spinner -> if `409` duplicate signer, shows `"Already signed this entry"`; `410`/`422` redirects/renders Page 16 recovery; `200` shows green `"Ed25519 signature cryptographically verified"` banner + live quorum update.
- **Mobile Behaviour:** Single column with sticky bottom submit button.
- **Accessibility Considerations:** Method tabs use semantic `role="tablist"`; error banner announces via `role="alert"`.

### Page 10 — Wallet Signing Interface (`DELEGATED_G`)
- **Purpose:** Enable a `G...` co-signer to authorize a nested `SorobanAuthorizationEntry` calling `smartAccount.__check_auth(delegatedAuthArgs)` using Freighter/Varial SEP-43 wallet extension OR an explicit CLI/offline XDR fallback.
- **Intended User:** `P-03` Co-Signer holding a `DELEGATED_G` key (`Freighter` / `Varial` / hardware wallet).
- **Route:** Method Tab `/ Drawer inside `/requests/:requestId/sessions/:sessionId` (`method=delegated`).
- **Navigation Entry:** Selecting `Stellar Wallet (Delegated G...)` tab on Page 09.
- **Main Content:**
  - Explanation card showing `smartAccountContractId.__check_auth(...)` args scheme (`preimage-v1` vs `legacy-concat`) and required `accountAddress` (`G...`).
  - Primary Path (**Planned Phase 1.5 — Unverified**): `Connect Wallet & Sign __check_auth Entry` (`@stellar/varial-sdk` / Freighter `signAuthEntry` constructing the nested entry with user-selected/default `delegatedExpirationLedger` > `latestLedger`).
  - Fallback Path (**Always Supported by Backend API**): Build/copy unsigned nested `__check_auth` invocation parameters, paste base64 `signedAuthEntryXdr` from CLI/external wallet, and submit.
- **Layout:** Clean sub-panel inside Page 09 (`480px–560px` form column).
- **Components:** `WalletExtensionStatusPill`, `XdrViewer`, `DelegatedSubmitForm`.
- **Actions:** Connect extension, pick participant `G...`, trigger wallet `signAuthEntry`, or paste `signedAuthEntryXdr` and submit (`POST .../signatures`).
- **Data Displayed:** Eligible `DELEGATED_G` participants, `smartAccountContractId`, `authDigestScheme`, `authDigestHex`, `rpcLatestLedger`.
- **API Dependencies:** `GET /v1/signing-requests/:id`, `GET /ready`, `POST /v1/signing-requests/:id/signatures` (`signerType: "DELEGATED_G"`).
- **Validation:** `accountAddress` matches registered `DELEGATED_G` participant; `signedAuthEntryXdr` non-empty base64. Backend enforces `signatureExpirationLedger > latestLedger`, 0 sub-invocations, `__check_auth`, and valid Ed25519 sig.
- **Loading / Empty / Error / Success States:** `"Waiting for wallet extension signature..."` -> if extension missing/rejected, shows non-destructive fallback prompt for CLI XDR paste -> `422` shows exact backend reason (`Expired delegated entry`, `Wrong args`) -> `200` marks participant `Verified`.
- **Mobile Behaviour:** Wallet extension prompt gracefully notes mobile wallet browser support or exposes CLI/copy XDR accordion directly.
- **Accessibility Considerations:** Never relies solely on popup notice; status text updates in `aria-live="polite"`.

### Page 11 — WebAuthn / Passkey Signing Interface (`WEBAUTHN_EXTERNAL`)
- **Purpose:** Guide a passkey co-signer cleanly through browser `navigator.credentials.get` authentication bound to the frozen 32-byte `authDigestHex` challenge, with strict origin/rpId transparency.
- **Intended User:** `P-03` Co-Signer holding a P-256 passkey (`TouchID`, `FaceID`, security key).
- **Route:** Method Tab + Modal Prompt inside `/requests/:requestId/sessions/:sessionId` (`method=webauthn`).
- **Navigation Entry:** Selecting `Passkey (WebAuthn)` tab on Page 09.
- **Main Content:**
  - Eligible `WEBAUTHN_EXTERNAL` participants list (`label`, `verifierAddress`, `publicKeyHex` prefix).
  - Security Transparency Box showing exact browser `origin` (`window.location.origin`) and expected RP domain notice (noting backend enforces `WEBAUTHN_RP_ID` & `WEBAUTHN_ALLOWED_ORIGINS`).
  - `Authenticate & Sign with Passkey` primary CTA (invoking `navigator.credentials.get({ publicKey: { challenge: authDigestBytes, userVerification: "required" } })` — **Planned Phase 1.5, currently unverified in browser DOM**).
  - Advanced toggle: inspect/submit raw base64url (`authenticatorDataBase64Url`, `clientDataJsonBase64Url`, `signatureBase64Url`) for hardware/debugging verification.
- **Layout:** Centered card inside Page 09 + focused confirmation modal during browser WebAuthn ceremony.
- **Components:** `WebAuthnEligibilityList`, `PasskeyCeremonyModal`, `StatusBadge`.
- **Actions:** Select passkey participant, initiate `navigator.credentials.get`, cancel/retry on browser timeout, submit (`POST .../signatures`).
- **Data Displayed:** `authDigestHex` (challenge), `origin`, participant `verifierAddress`, `publicKeyHex` (noting [OPD-06](../OPEN_PRODUCT_DECISIONS.md#opd-06--webauthn-publickeyhex-storage-width-pubkey65--credentialid)).
- **API Dependencies:** `POST /v1/signing-requests/:id/signatures` (`signerType: "WEBAUTHN_EXTERNAL"`).
- **Validation:** Browser checks HTTPS (except `localhost`); backend checks `type === "webauthn.get"`, `challenge`, `origin`, `rpIdHash`, `UP`/`UV`, backup bits, low-S ECDSA P-256.
- **Loading / Empty / Error / Success States:** `"Complete passkey verification in your browser prompt..."` -> if `NotAllowedError` / `422 origin mismatch`, shows actionable diagnostic (including hint on insecure HTTP vs HTTPS RP mismatch) -> `200` marks participant `Verified`.
- **Mobile Behaviour:** Primary target screen for mobile phones; large `48px` high `Approve with Passkey` button, minimal scrolling above the fold (`Wireframe 08`).
- **Accessibility Considerations:** Focus stays trapped inside ceremony modal until user cancels or browser resolves; all WebAuthn errors announced via `role="alert"`.

### Page 12 — Authorization Entry Inspection
- **Purpose:** Allow technical signers and operators to audit exact contract calls, nonces, rule IDs, expiration ledgers, and assembled vs. unsigned XDRs for every entry in a signing request.
- **Intended User:** `P-02` Proposer, `P-03` Co-Signer, `P-04` Operator.
- **Route:** Tab `Auth Entries` on `/requests/:requestId` + Slide-Over Detail Drawer.
- **Navigation Entry:** `Auth Entries` tab or clicking `Inspect Entry #N` on Page 07.
- **Main Content:** Entry selector (`entryIndex`, `entryRole: ROOT | SUB_INVOCATION`), `contractId`, `nonce`, `contextRuleIds`, `signatureExpirationLedger`, `signaturePayloadHex`, `authDigestHex`, decoded `invocationSummary`, `rootInvocationXdr`, `unsignedEntryXdr`, and post-assembly `lastAssembledAuthXdrs` preview (after `POST /assemble`).
- **Layout:** Vertical stack of structured key-value card + collapsible monospace XDR wells.
- **Components:** `AuthEntryInspector`, `XdrViewer`, `CopyableIdentifier`.
- **Actions:** Switch between entries, copy hashes/XDRs, trigger `Test Assemble AuthPayload` (`POST /assemble`) when threshold met.
- **Data Displayed:** All `AuthorizationEntryDto` fields + `invocationSummary` + `lastAssembledAuthXdrs`.
- **API Dependencies:** `GET /v1/signing-requests/:id`, optionally `POST /v1/signing-requests/:id/assemble`.
- **Validation:** Read-only inspection; `Assemble` button enabled only when `verifiedSignatureCount >= requiredThreshold` and request not expired (`409`/`410` handled cleanly).
- **Loading / Empty / Error / Success States:** Skeleton -> decoded & raw views -> `422` integrity alert if DB tampering detected during assembly -> green assembled XDR preview.
- **Mobile Behaviour:** XDR blocks collapse by default behind `<details>` toggle to prevent multi-screen vertical scrolling.
- **Accessibility Considerations:** Explicit `<summary>` toggles and descriptive `aria-label` on each XDR viewer.

### Page 13 — Transaction Re-Simulation and Review
- **Purpose:** Assemble verified signatures into canonical host-sorted `AuthPayload` + nested entries, re-simulate against live Soroban RPC with a fresh fee-payer sequence, and review exact resource fees before signing/submitting.
- **Intended User:** `P-04` Treasury / Security Operator.
- **Route:** `/requests/:requestId/execute` (Steps 1 & 2).
- **Navigation Entry:** `Assemble & Execute` tab or `Ready to Execute -> Proceed` CTA on Page 07.
- **Main Content:**
  - Quorum Readiness Verification check (`verifiedSignatureCount >= requiredThreshold`).
  - Step 1: Assemble Preview (`POST /assemble`) showing `assembledAuthEntryXdrs.length` (e.g., `1` root + `N` delegated nested entries).
  - Step 2: Re-Simulate Form (`feePayerAddress` `G...`, optional `feeStroops` default `"100000"`) + `Re-Simulate Outer Transaction` button.
  - Result Card: `attemptId`, `latestLedger`, `minResourceFee` (stroops + XLM readable display), and copyable `assembledTransactionXdr` ready for outer signing.
- **Layout:** Centered `920px` 2-step progressive panel + persistent `attempts` history table below.
- **Components:** `XdrViewer`, `CopyableIdentifier`, `StatusBadge` (`RESIMULATED`).
- **Actions:** Run `POST /assemble`, run `POST /resimulate`, copy `assembledTransactionXdr`, proceed to Submit (`Page 14`).
- **Data Displayed:** `feePayerAddress`, `feeStroops`, `minResourceFee`, `latestLedger`, `assembledTransactionXdr`, `assembledAuthEntryXdrs`, prior `RESIMULATED` `TransactionAttemptDto` rows.
- **API Dependencies:** `GET /v1/signing-requests/:id`, `POST .../assemble`, `POST .../resimulate`.
- **Validation:** `feePayerAddress` must match `/^G[A-Z2-7]{55}$/`; `feeStroops` digits only (`/^\d+$/`). Enabled only for `OPEN`/`READY` with threshold satisfied.
- **Loading / Empty / Error / Success States:** `"Re-simulating against Soroban RPC..."` -> `502 BLOCKCHAIN_SUBMISSION_ERROR` shows simulation failure message cleanly -> `200` displays `assembledTransactionXdr` and enables Page 14 submission.
- **Mobile Behaviour:** Form inputs stack full-width; XDR output sits inside scrollable container.
- **Accessibility Considerations:** Explicit step headings (`Step 1: Assemble`, `Step 2: Re-Simulate`); fee stroops formatted cleanly without ambiguous commas inside copy fields.

### Page 14 — Transaction Submission and Status
- **Purpose:** Broadcast the assembled Soroban authorization to the Stellar network via user-signed RPC envelope or optional OpenZeppelin Relayer, and track `TransactionAttempt` outcomes.
- **Intended User:** `P-04` Treasury / Security Operator.
- **Route:** `/requests/:requestId/execute` (Step 3 + Attempts History).
- **Navigation Entry:** Directly below Step 2 on `/requests/:requestId/execute`.
- **Main Content:**
  - Channel Toggle ([OPD-11](../OPEN_PRODUCT_DECISIONS.md#opd-11--primary-fee-payer-signing-ux-for-phase-15)):
    - **Channel `RPC`:** Wallet sign `assembledTransactionXdr` (`Freighter`/`Varial`, planned) OR paste signed outer envelope `signedTransactionXdr`, then `Verify XDR Match & Broadcast`.
    - **Channel `RELAYER`:** Optional trigger (`POST /submit` `{ channel: "RELAYER" }`), displaying note if `RELAYER_URL` is unconfigured (`400` from server unless advertised — `OPD-11`).
  - Outcome Banner (`EXECUTED` + `txHash` + `ledgerNumber` | `SUBMITTED` timeout/relayer notice | `FAILED` + error message).
  - Full `Transaction Attempts` table (`createdAt`, `submissionChannel`, `status`, `feePayerAddress`, `txHash`, `ledgerNumber`, `errorMessage`).
- **Layout:** Action Panel + Confirmation Modal + `TransactionAttempts` Table.
- **Components:** `SubmitConfirmModal`, `StatusBadge`, `CopyableIdentifier`, `XdrViewer`.
- **Actions:** Sign outer envelope with wallet or paste XDR, confirm & broadcast (`POST /submit`), refresh status, inspect failed error / `txHash`.
- **Data Displayed:** Channel, `txHash`, `ledgerNumber`, `errorMessage`, all historical `TransactionAttemptDto` rows.
- **API Dependencies:** `POST /v1/signing-requests/:id/submit`, `GET /v1/signing-requests/:id`.
- **Validation:** `signedTransactionXdr` non-empty base64 when `channel === "RPC"`; UI disables Submit button once in-flight (double-submit mitigation ahead of [OPD-03](../OPEN_PRODUCT_DECISIONS.md#opd-03--post-submission-submitted-reconciliation-and-failed-retry-policy)).
- **Loading / Empty / Error / Success States:** `"Broadcasting & polling Soroban ledger finality (up to 45s)..."` -> `422` warns outer XDR diverged from assembled `func`/`auth[]` -> `502` shows exact on-chain `FAILED` error & retains forensic `TransactionAttempt` row -> `200 EXECUTED` turns header badge green.
- **Mobile Behaviour:** Confirmation modal renders full-screen sheet on small viewports; attempt history uses stacked cards.
- **Accessibility Considerations:** Long `45s` polling state updates `aria-live="polite"`; confirmation modal focuses `Cancel` safely or waits for explicit click.

### Page 15 — Audit Activity
- **Purpose:** Let operators and auditors inspect every immutable lifecycle event for a Signing Request alongside real-time SHA-256 hash-chain integrity verification.
- **Intended User:** `P-04` Security Operator, `P-05` Admin.
- **Route:** `/requests/:requestId/audit`
- **Navigation Entry:** `Audit Trail` tab on `/requests/:requestId`.
- **Main Content:**
  - `AuditChainBanner`: Global chain integrity check (`chainIntegrity.valid` -> Green `"Audit Hash Chain Intact"` or Red `"Chain Tampering Detected at seq #<N>: <reason>"`).
  - Chronological Event Table (`seq`, `createdAt`, `eventType`, `entityType`, `actor`, expandable JSON `payload`, `prevEventHash`, `eventHash`).
- **Layout:** Full-width banner + compact scrollable ledger table (`12` cols).
- **Components:** `AuditChainBanner`, `AuditEventTable`, `CopyableIdentifier`.
- **Actions:** Expand/collapse JSON payload per row, copy `eventHash`, refresh verification.
- **Data Displayed:** Exact `GET /v1/signing-requests/:id/audit` response (`chainIntegrity` + `events[]`).
- **API Dependencies:** `GET /v1/signing-requests/:id/audit`.
- **Validation:** Read-only; UI warns if `events.length === 0` (also noting backend does not `404` nonexistent IDs on `/audit`).
- **Loading / Empty / Error / Success States:** Table skeleton -> `"No audit events recorded for this request"` -> API fetch error -> verified banner + rows.
- **Mobile Behaviour:** Table converts to timeline cards (`#seq • eventType • actor` + expandable hashes/JSON).
- **Accessibility Considerations:** Expandable payload uses accessible `<button aria-expanded>` controls; `chainIntegrity.valid === false` renders inside `role="alert"`.

### Page 16 — Error and Recovery Screens
- **Purpose:** Give clear, non-panicking operational recovery guidance when a request hits terminal states (`EXPIRED`, `INVALIDATED`, `FAILED`), integrity checks (`422`), or backend/RPC unavailability (`503`).
- **Intended User:** All roles (`P-01`–`P-05`).
- **Route:** Inline Recovery Banners on `/requests/:requestId*` + dedicated route-level fallback (`404 Request Not Found` / `503 Service Unavailable`).
- **Navigation Entry:** Triggered automatically by request state (`EXPIRED`, `INVALIDATED`, `FAILED`), HTTP `404`/`410`/`422`/`503` responses, or broken `chainIntegrity`.
- **Main Content:**
  - **`EXPIRED` (`410`):** Shows `minExpirationLedger` vs `rpcLatestLedger`, locks signing/execution, explains frozen entries cannot be extended, offers `Clone Parameters into New Request` client convenience helper (pre-filling `/requests/new` without old signatures).
  - **`INVALIDATED` (WASM Scheme Drift):** Explains SmartAccount contract WASM changed digest schemes mid-proposal, links to `/accounts/:accountId` and `/audit`, and locks old approvals.
  - **`422 AUTHORIZATION_INTEGRITY_ERROR`:** Differentiates `frozenContextHash` mismatch (prompting `Reload Authoritative Request`) vs stored signature tampering / outer XDR mismatch.
  - **`FAILED` / `SUBMITTED` (`TIMEOUT`):** Links to Page 14 `TransactionAttempts` (`txHash` / `errorMessage`) and explicitly discloses current manual-recreation requirement until [OPD-03](../OPEN_PRODUCT_DECISIONS.md#opd-03--post-submission-submitted-reconciliation-and-failed-retry-policy) is resolved.
- **Layout:** High-contrast alert container (`max-width: 720px`) with explicit facts + bounded recovery buttons.
- **Components:** `StatusBadge`, `RecoveryActionCard`, `CopyableIdentifier`.
- **Actions:** Reload Request, Inspect Audit Trail, Clone Inputs into New Request (client prefill only), Return to Queue.
- **Data Displayed:** Error `code`, `message`, `minExpirationLedger`, `rpcLatestLedger`, `txHash`.
- **API Dependencies:** Surfaced from `GET /ready`, `GET /v1/signing-requests/:id`, and `4xx`/`5xx` mutations.
- **Validation:** Read-only recovery guidance.
- **Loading / Empty / Error / Success States:** N/A (itself handles error recovery states cleanly).
- **Mobile Behaviour:** Full-width readable alert box with stacked full-width action buttons.
- **Accessibility Considerations:** Uses `role="alert"` and places keyboard focus on heading when transitioning to fatal error page.

### Page 17 — Settings and Network Configuration
- **Purpose:** Provide operators and co-signers transparent visibility into active network, RPC health, WebAuthn origin constraints, and frontend API endpoint configuration **without falsely implying server `.env` settings are editable from the browser**.
- **Intended User:** `P-04` Operator, `P-05` Technical Administrator.
- **Route:** `/settings`
- **Navigation Entry:** `Settings` item in Left Rail footer.
- **Main Content:**
  - **Client Connection Card:** Shows active `VITE_API_BASE_URL`, `GET /health` & `GET /ready` live probe timestamps, and (if approved per [OPD-10](../OPEN_PRODUCT_DECISIONS.md#opd-10--frontend-settings--environment-switching-behaviour)) an optional local browser API base URL override for developers.
  - **Read-Only Server Environment Diagnostics Notice:** Explicitly states server network (`STELLAR_NETWORK_PASSPHRASE`, `SOROBAN_RPC_URL`, `WEBAUTHN_RP_ID`, `WEBAUTHN_ALLOWED_ORIGINS`, `AUTH_EXPIRATION_MIN_BUFFER_LEDGERS`, `RELAYER_URL`) are controlled strictly via `soroban-quorum-server/.env` and **notes whether a future read-only `/v1/config` summary endpoint is desired (`OPD-10`)**.
- **Layout:** `2`-card diagnostics layout (`max-width: 840px`).
- **Components:** `LedgerStatusBar`, read-only `<dl>` diagnostics table, Re-test Connectivity button.
- **Actions:** Re-run `/health` & `/ready` check; copy API endpoint URL. *(No editable server config forms — prevented intentionally until/unless backend API exists.)*
- **Data Displayed:** `VITE_API_BASE_URL`, `window.location.origin`, `health.timestamp`, `ready.database`, `ready.rpcLatestLedger`.
- **API Dependencies:** `GET /health`, `GET /ready`.
- **Validation:** Optional URL check if `OPD-10` approves local endpoint override.
- **Loading / Empty / Error / Success States:** Connectivity check spinner -> error diagnostic with CORS/network troubleshooting hints -> green connected state.
- **Mobile Behaviour:** Single-column diagnostic cards.
- **Accessibility Considerations:** Clean `<dl>` rows with `Copy` icon button labels.
