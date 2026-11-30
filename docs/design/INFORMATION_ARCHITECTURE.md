# Soroban Quorum — Information Architecture

**Last Updated:** 2026-11-30  
**Status:** Design Specification  
**Scope:** Application navigation structure, URL taxonomy, deep-linking, and backend API boundaries

---

## 1. Purpose

This document defines how pages, sub-views, drawers, and modals are organized inside `soroban-quorum-client` so proposers, distributed co-signers, and operators can jump directly to any active task with minimal clicks.

Navigation map source: [PAGE_INVENTORY.md](./PAGE_INVENTORY.md) & [UML Use-Case Diagram](../diagrams/png/use-case-diagram.png).

---

## 2. Primary Navigation Hierarchy

Because Soroban Quorum is a focused coordination tool (not a broad block explorer), primary navigation uses a slim **4-item top/left structure** paired with a persistent **Network & Ledger Status Strip**:

1. **Overview (`/`)** — Actionable operational dashboard: RPC readiness/latest ledger, requests awaiting action (`OPEN`/`READY`), expiring soonest, and recent outcomes.
2. **Smart Accounts (`/accounts`)** — Registered `C...` contracts (`GET /v1/smart-accounts`), WASM hash & digest scheme (`preimage-v1` vs `legacy-concat`), plus `+ Register Smart Account` trigger.
3. **Signing Requests (`/requests`)** — Primary operational queue (`OPEN`, `READY`, `SUBMITTED`, `EXECUTED`, `FAILED`, `EXPIRED`, `INVALIDATED`) plus `+ New Signing Request` CTA.
4. **Settings & Network (`/settings`)** — Read-only node/environment diagnostics (backed by `/ready`, client `VITE_API_BASE_URL` display, and any future safe config endpoint per [OPD-10](../OPEN_PRODUCT_DECISIONS.md#opd-10--frontend-settings--environment-switching-behaviour)).

> **Unbuilt Authentication Boundary:** There is **no Login / Account Switcher / Team Admin** route because Phase 1 has no auth/RBAC ([OPD-01](../OPEN_PRODUCT_DECISIONS.md#opd-01--authentication-access-control-and-audit-attribution)). If reverse-proxy SSO is used in production, the proxy supplies the outer session before the SPA loads.

---

## 3. URL Structure & Deep-Linking for Async Co-Signers

Every operational entity has a canonical shareable route (critical for co-signers joining asynchronously across timezones):

| Route | View Type | Backing API Endpoint(s) |
|---|---|---|
| `/` | App Entry / Main Dashboard | `GET /ready`, `GET /v1/smart-accounts`, `GET /v1/signing-requests` |
| `/accounts` | SmartAccount Listing (+ Register drawer) | `GET /v1/smart-accounts`, `POST /v1/smart-accounts` |
| `/accounts/:accountId` | SmartAccount Details & Filtered Requests | `GET /v1/smart-accounts/:id`, `GET /v1/signing-requests` |
| `/requests` | Signing Request Listing (client-side filters in Phase 1; [OPD-09](../OPEN_PRODUCT_DECISIONS.md#opd-09--audit-trail-verification-scaling-and-list-pagination)) | `GET /v1/signing-requests` |
| `/requests/new` | Create Signing Request Builder | `GET /v1/smart-accounts`, `POST /v1/signing-requests` |
| `/requests/:requestId` | Signing Request Workspace (Overview, Frozen Context, Auth Entries, Participants) | `GET /v1/signing-requests/:id`, `GET /ready` |
| `/requests/:requestId/sessions/:sessionId` | Deep-linked Signing Session View (Ed25519 / Wallet / WebAuthn actions) | `GET /v1/signing-requests/:id`, `POST .../sessions`, `POST .../signatures` |
| `/requests/:requestId/execute` | Assemble, Re-Simulate & Submit Console | `POST .../assemble`, `POST .../resimulate`, `POST .../submit` |
| `/requests/:requestId/audit` | Audit Trail & Hash-Chain Verifier | `GET /v1/signing-requests/:id`, `GET .../audit` |
| `/settings` | Network & Client Diagnostics (read-only) | `GET /ready`, `VITE_API_BASE_URL` *(Note: [OPD-10](../OPEN_PRODUCT_DECISIONS.md#opd-10--frontend-settings--environment-switching-behaviour))* |

Modal / Drawer sub-contexts inside `/requests/:requestId` (preserving context without losing scroll state):
- **Wallet Signing Drawer (`DELEGATED_G`)**
- **WebAuthn Passkey Signing Modal (`WEBAUTHN_EXTERNAL`)**
- **Ed25519 Digest & CLI Helper Drawer (`ED25519_EXTERNAL`)**
- **Auth Entry XDR & Decoded Invocation Drawer**

---

## 4. Client State & Navigation Rules

- **No local source of truth:** URL + PostgreSQL via Fastify API remain authoritative; hard reload at `/requests/:requestId` or `/requests/:requestId/sessions/:sessionId` reconstructs full state from `GET /v1/signing-requests/:id`.
- **Session Resume Rule:** Navigating directly to `/requests/:id` allows viewing and clicking **"Start / Resume Signing Session"** (`POST .../sessions`), which transitions cleanly to `/requests/:id/sessions/:sessionId`. *(See [OPD-04](../OPEN_PRODUCT_DECISIONS.md#opd-04--participant-discovery-invite-links-and-session-lifecycle) regarding session reuse vs new row creation.)*
- **Client-side Tab Filtering:** Status tabs (`Needs Signatures`, `Ready to Execute`, `Submitted / Final`, `Expired / Invalidated`) filter the array returned by `GET /v1/signing-requests` client-side until server pagination (`OPD-09`) is added.
