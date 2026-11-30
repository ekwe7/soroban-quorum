# Soroban Quorum — Low-Fidelity UI Wireframes & Navigation Map

**Last Updated:** 2026-11-30  
**Status:** Design Specification (`8` SVG Wireframes + Navigation Map)  
**Scope:** Visual low-fidelity drawings for all Phase 1 desktop & mobile screens and key error/confirmation states

---

## 1. Purpose

This document indexes and explains every wireframe drawing created for `soroban-quorum-client/`. Every drawing aligns strictly with real Fastify endpoints (`14` routes) and DTO fields (`src/shared/types.ts`), and explicitly flags unbuilt/unverified browser flows (`OPD-*`).

Page specifications: [PAGE_INVENTORY.md](./PAGE_INVENTORY.md) | User flows: [`user-flows/`](./user-flows/asynchronous-cosigning.md).

---

## 2. Application Navigation Map

Related specification: [PAGE_INVENTORY.md](./PAGE_INVENTORY.md) & [UML Use-Case Diagram](../diagrams/png/use-case-diagram.png).

```mermaid
flowchart LR
    Boot["App Entry & /ready Probe"] -->|"ready 200"| Dash["Overview Dashboard /"]
    Boot -->|"503 Unavailable"| Err503["Error & Recovery Banner"]
    Dash --> Accounts["Smart Accounts /accounts"]
    Dash --> ReqList["Signing Requests /requests"]
    Dash --> NewReq["Create Request /requests/new"]
    Dash --> Settings["Settings & Network /settings"]
    Accounts -->|"+ Register Drawer"| RegDrawer["Register SmartAccount Drawer"]
    Accounts --> AccDetail["Account Details /accounts/:id"]
    ReqList --> ReqDetail["Request Workspace /requests/:id"]
    ReqDetail --> SignSession["Signing Session /requests/:id/sessions/:sessionId"]
    ReqDetail --> AuditView["Audit Chain /requests/:id/audit"]
    ReqDetail --> ExecView["Execute Console /requests/:id/execute"]
```

---

## 3. Wireframe Index & Screen Mappings

### WF-01: Main Dashboard & Signing Requests Queue (Desktop)
![WF-01 Desktop Dashboard](./wireframes/01-dashboard-desktop.svg)
- **Sections:** (1) Left navigation rail (`4` primary items, zero auth chrome), (2) Top `LedgerStatusBar` showing network + `GET /ready` ledger sequence, (3) Priority queue counters (`OPEN`, `READY`, `Expiring < 120 ledgers`), (4) Filterable `Signing Requests Queue` highlighting `MUTATION GUARD` warnings and `verifiedSignatureCount / requiredThreshold`, (5) Registered SmartAccounts strip with detected `authDigestScheme`.
- **Page Specs:** [Page 01](./PAGE_INVENTORY.md#page-01--application-entry-and-initial-loading), [Page 02](./PAGE_INVENTORY.md#page-02--main-dashboard), [Page 05](./PAGE_INVENTORY.md#page-05--signing-request-listing), [Page 17](./PAGE_INVENTORY.md#page-17--settings-and-network-configuration).

### WF-02: SmartAccounts Listing, Registration Drawer & Details (Desktop)
![WF-02 SmartAccounts Desktop](./wireframes/02-smart-accounts-desktop.svg)
- **Sections:** (1) Filterable SmartAccounts table, (2) Account Detail card showing live `currentWasmHash`, `schemeOverride`, and associated signing requests (noting edit/archive deferral per `OPD-12`), (3) Right Slide-Over Registration Drawer with `contractId`, `label`, locked server `networkPassphrase`, (4) Optional `authDigestSchemeOverride` selector (`preimage-v1` vs `legacy-concat`) for unknown WASM hashes.
- **Page Specs:** [Page 03](./PAGE_INVENTORY.md#page-03--smartaccount-listing), [Page 04](./PAGE_INVENTORY.md#page-04--smartaccount-details).

### WF-03: Create Signing Request & Wallet Mutation Confirmation Modal (Desktop)
![WF-03 Create Signing Request Desktop](./wireframes/03-create-signing-request-desktop.svg)
- **Sections:** (1) Target SmartAccount + title/description, (2) Toggleable `Simulated Transaction XDR` vs `HostFunction + AuthEntry XDRs` input + `contextRuleIds` + ledger expiration buffer check (`>= +120`), (3) Dynamic participant builder (`ED25519_EXTERNAL`, `WEBAUTHN_EXTERNAL`, `DELEGATED_G`) + `requiredThreshold`, (4) Pre-freeze checklist rail (noting `OPD-05` single-account filtering), (5) High-contrast `Wallet Mutation Confirm Modal` when `WALLET_MUTATION_FUNCTIONS` trigger (`allowWalletMutation: true`).
- **Page Specs:** [Page 06](./PAGE_INVENTORY.md#page-06--create-signing-request), [Page 08](./PAGE_INVENTORY.md#page-08--signer-and-participant-management-creation--post-freeze-inspection).

### WF-04: Signing Request Workspace & Authorization Entry Inspection (Desktop)
![WF-04 Request Details Desktop](./wireframes/04-signing-request-detail-desktop.svg)
- **Sections:** (1) Request header, status pill, ledger countdown & sub-nav tabs (`Overview & Signers`, `Auth Entries`, `Assemble & Execute`, `Audit Trail`), (2) `WALLET MUTATION GUARD` red warning banner, (3) `AuthEntryInspector` (`authDigestHex`, `signaturePayloadHex`, decoded `invocationSummary`, expandable raw XDRs), (4) Active `SigningSessions` list + shareable link copy bar, (5) Sticky `Quorum Progress` sidebar (`verifiedSignatureCount / requiredThreshold`) with verified timestamps, (6) `FrozenContextCard` SHA-256 commitment.
- **Page Specs:** [Page 07](./PAGE_INVENTORY.md#page-07--signing-request-details), [Page 12](./PAGE_INVENTORY.md#page-12--authorization-entry-inspection).

### WF-05: Individual Signing Session Interfaces (`Ed25519`, `Delegated G...`, `WebAuthn`)
![WF-05 Signing Interfaces Desktop](./wireframes/05-signing-interfaces-desktop.svg)
- **Sections:** Three parallel views of the Signing Session method tabs: (1) **Tab A — Ed25519 External** (`authDigestHex` copy + `128`-hex signature submission), (2) **Tab B — Stellar Wallet `DELEGATED_G`** (Planned Phase 1.5 Freighter/Varial SEP-43 prompt + immediate CLI `signedAuthEntryXdr` fallback), (3) **Tab C — WebAuthn Passkey** (explicit HTTPS/origin check + `navigator.credentials.get` ceremony trigger + collapsible raw assertion fields).
- **Page Specs:** [Page 09](./PAGE_INVENTORY.md#page-09--individual-signing-session-including-ed25519-external-interface), [Page 10](./PAGE_INVENTORY.md#page-10--wallet-signing-interface-delegated_g), [Page 11](./PAGE_INVENTORY.md#page-11--webauthn--passkey-signing-interface-webauthn_external).

### WF-06: Assemble, Outer Re-Simulation, Submission & Attempt History (Desktop)
![WF-06 Resimulate and Submit Desktop](./wireframes/06-resimulate-and-submit-desktop.svg)
- **Sections:** (1) Step 1–2 Assemble & `POST /resimulate` with `feePayerAddress` and `feeStroops`, (2) Live `minResourceFee` & copyable `assembledTransactionXdr` explaining outer sequence independence (`TC-01`), (3) Step 3 Channel Selector (`RPC` signed XDR / Freighter vs optional `RELAYER` clearly tagged unverified) + `EXECUTED` outcome card, (4) Chronological `TransactionAttempts` history (`SUCCESS`, `RESIMULATED`, `TIMEOUT`).
- **Page Specs:** [Page 13](./PAGE_INVENTORY.md#page-13--transaction-re-simulation-and-review), [Page 14](./PAGE_INVENTORY.md#page-14--transaction-submission-and-status).

### WF-07: Audit Trail Hash-Chain Verification & Error/Recovery States (Desktop)
![WF-07 Audit and Recovery Desktop](./wireframes/07-audit-and-error-states-desktop.svg)
- **Sections:** (1) `GET .../audit` hash-chain status banner (`chainIntegrity.valid`) + chronological `seq`, `eventType`, `actor`, `prevEventHash -> eventHash` table with expandable payloads, (2) Recovery banners for `410 EXPIRED` (with `Clone Parameters to New Request` helper), `INVALIDATED` (WASM scheme drift), and `422 AUTHORIZATION_INTEGRITY_ERROR` / broken audit chain.
- **Page Specs:** [Page 15](./PAGE_INVENTORY.md#page-15--audit-activity), [Page 16](./PAGE_INVENTORY.md#page-16--error-and-recovery-screens).

### WF-08: Mobile Signing Session & Passkey Approval (`390px` Frames)
![WF-08 Mobile Signing Session](./wireframes/08-mobile-signing-session.svg)
- **Sections:** (1) Mobile stacked queue cards (`OPEN` with `MUTATION GUARD` vs `READY`), (2) Focused mobile WebAuthn passkey screen placing mutation alert, frozen digest, origin, and sticky bottom `48px` `Approve with Passkey` CTA above the fold, (3) Mobile verification success (`READY 2/2`) and `422` origin-mismatch recovery state.
- **Page Specs:** [Page 05](./PAGE_INVENTORY.md#page-05--signing-request-listing), [Page 11](./PAGE_INVENTORY.md#page-11--webauthn--passkey-signing-interface-webauthn_external), [Page 16](./PAGE_INVENTORY.md#page-16--error-and-recovery-screens), [RESPONSIVE_DESIGN.md](./RESPONSIVE_DESIGN.md).
