# Soroban Quorum — UI/UX Design Overview

**Last Updated:** 2026-11-30  
**Status:** Complete Phase 1 Target Design Specification  
**Scope:** Product design direction, current `App.tsx` gap audit, and target operator console architecture

---

## 1. Purpose

This document establishes the design direction for the complete **Soroban Quorum Web Console** (`soroban-quorum-client/`). It bridges the verified backend API (`14` Fastify endpoints in `soroban-quorum-server`) and the current `208`-line single-screen React prototype (`soroban-quorum-client/src/App.tsx`).

---

## 2. Design Philosophy: Institutional Clarity Without Crypto Theatre

Soroban Quorum coordinates high-stakes treasury approvals, contract upgrades, and multi-party smart-account authorizations. The interface must communicate **cryptographic precision, immutability, and calm operational control**:

- **Trustworthy & Calm:** Neutral slate/zinc surfaces with crisp `1px` borders, subtle depth via contrast rather than heavy shadows or glowing gradients.
- **Technical Without Intimidation:** Monospace presentation with copy buttons and truncation tooltips for Stellar Strkeys (`C...`, `G...`), SHA-256 `frozenContextHash` digests, and base64 XDRs—paired with decoded plain-language invocation summaries (`contractId`, `functionName`, `walletMutationFunctions`).
- **Safety-First Framing:** Privileged mutations (`WALLET_MUTATION_FUNCTIONS`), expiring ledger windows, frozen context hashes, and DB/WASM integrity errors (`410`/`422`) stand out unmistakably through high-contrast semantic banners and deliberate confirmation friction.
- **Responsive for Multi-Device Signing:** Desktop-first multi-column density for proposers/operators, paired with focused single-column mobile views specifically optimized for co-signers approving via phone WebAuthn passkeys.

**Explicit Aesthetic Exclusions:** Zero hero marketing gradients, zero neon tokens, zero animated background meshes, zero decorative fake-analytics KPI cards.

---

## 3. Baseline Audit: Current Prototype (`src/App.tsx`) vs. Target Phase 1 UI

| Capability Area | Current Prototype (`src/App.tsx`, 208 lines) | Target Phase 1 Console (`17` Pages/Views in [PAGE_INVENTORY.md](./PAGE_INVENTORY.md)) |
|---|---|---|
| **Navigation & Routing** | Single scrollable page with manual Refresh | App shell with persistent Ledger Readiness header, left rail (`Dashboard`, `Accounts`, `Requests`), and deep-linkable URLs (`/requests/:id`) |
| **SmartAccount Registry** | Inline form (`contractId`, `label`) + flat list | Filterable listing, scheme/WASM detail inspector, and optional `authDigestSchemeOverride` registration drawer |
| **Signing Request Creation** | Missing | Structured builder from `simulatedTransactionXdr` or `(hostFunctionXdr, authEntryXdrs)`, threshold/rules, expiration margin preview, participant builder, and explicit mutation ack |
| **Signer & Session Coordination** | Read-only participant status list *(with count bug at `App.tsx:175`: uses `collectedSignatures.length` instead of `verifiedSignatureCount`)* | Live quorum matrix per `AuthorizationEntry`, session creation/copy-link drawer (`POST /sessions`), per-signer status badges |
| **Signing Execution** | Missing *(API helper has unused `submitEd25519Signature`)* | Dedicated workflows for **Ed25519 External** (digest export/signature import), **Delegated `G...`** (Freighter/Varial SEP-43 + CLI fallback), and **WebAuthn Passkey** (`navigator.credentials.get`) |
| **Assembly, Re-Sim & Submit** | Re-simulate only (`POST /resimulate`) displaying raw `<pre>` XDR | Inspect assembled entries, outer fee-payer re-simulation, Freighter/Varial or CLI signed submission (`RPC`) + optional `RELAYER` channel + attempt history |
| **Audit & Error Recovery** | Global top error string only | Dedicated `Audit Activity` view (`chainIntegrity.valid` badge + hash table) and explicit recovery views for `EXPIRED` (`410`), `INVALIDATED` (`WASM drift`), and `422` integrity errors |

---

## 4. Document Map for `docs/design/`

- [INFORMATION_ARCHITECTURE.md](./INFORMATION_ARCHITECTURE.md) — Site map, routes, deep-linking, state preservation.
- [DESIGN_SYSTEM.md](./DESIGN_SYSTEM.md) — Colour palette, typography, spacing, grid, and core UI primitives.
- [PAGE_INVENTORY.md](./PAGE_INVENTORY.md) — Exhaustive specification of all `17` screens and states.
- [COMPONENT_SPECIFICATION.md](./COMPONENT_SPECIFICATION.md) — Props and behavior of reusable Soroban Quorum components.
- [INTERACTION_SPECIFICATION.md](./INTERACTION_SPECIFICATION.md) — Pessimistic locking feedback, validation, copy/import, polling.
- [RESPONSIVE_DESIGN.md](./RESPONSIVE_DESIGN.md) — Desktop (`>=1280px`), tablet, and mobile passkey layouts.
- [ACCESSIBILITY.md](./ACCESSIBILITY.md) — WCAG 2.1 AA requirements and testable verification plan.
- [WIREFRAMES.md](./WIREFRAMES.md) & [`wireframes/*.svg`](./wireframes/01-dashboard-desktop.svg) — `8` low-fidelity desktop/mobile wireframes + navigation diagram.
- [`user-flows/`](./user-flows/asynchronous-cosigning.md) & [`diagrams/README.md`](../diagrams/README.md) — `6` task flows and `8` black-and-white PNG engineering diagrams.
