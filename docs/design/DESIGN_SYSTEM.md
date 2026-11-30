# Soroban Quorum — Design System

**Last Updated:** 2026-11-30  
**Status:** Design Specification  
**Scope:** Visual tokens, typography, spacing, layout grid, and standardized UI component styling

---

## 1. Purpose

This design system defines concrete visual tokens and UI conventions tailored for an institutional Soroban operations console—high contrast, scannable hexadecimal/XDR presentation, unmistakable security alerts, and zero ornamental noise.

---

## 2. Colour Palette

Light-first neutral workspace palette (`Zinc`/`Slate` anchors) designed for long technical reading and crisp daytime contrast:

| Token | Hex | Usage | Rationale |
|---|---|---|---|
| `--bg-canvas` | `#F8FAFC` | Application background | Reduces glare while cleanly framing white cards |
| `--bg-surface` | `#FFFFFF` | Cards, panels, tables, drawers | Clear hierarchy against canvas |
| `--bg-subtle` | `#F1F5F9` | Monospace code/XDR wells, table headers | Visually separates raw payloads from prose |
| `--border-default` | `#E2E8F0` | Card/table hairline `1px` borders | Definition without heavy drop shadows |
| `--border-strong` | `#CBD5E1` | Input borders, dividers | Clear form affordances |
| `--text-primary` | `#0F172A` | Headings, body values, table data | High contrast (`>15:1` on white) |
| `--text-secondary` | `#475569` | Labels, metadata, helper text | Clear secondary hierarchy (`>7:1` on white) |
| `--brand-primary` | `#1D4ED8` | Primary CTAs (`Create Request`, `Verify`, `Submit`) | Classic enterprise trust blue |
| `--brand-hover` | `#1E40AF` | Primary CTA hover | Clear interactive feedback |
| `--status-ready-bg / fg` | `#ECFDF5` / `#065F46` | `READY`, `EXECUTED`, `SUCCESS`, `Chain Valid` | Unambiguous completion/pass state |
| `--status-open-bg / fg` | `#EFF6FF` / `#1E40AF` | `OPEN`, `ACTIVE`, `RESIMULATED` | Active / in-progress state |
| `--status-warn-bg / fg` | `#FFFBEB` / `#92400E` | `SUBMITTED`, `TIMEOUT`, Expiring `< 240 ledgers` | Attention required / pending finality |
| `--status-danger-bg / fg` | `#FEF2F2` / `#991B1B` | `MUTATION GUARD`, `FAILED`, `INVALIDATED`, `422` Integrity Error | High-severity stop/caution signal |
| `--status-muted-bg / fg` | `#F1F5F9` / `#475569` | `EXPIRED`, `CLOSED`, `CANCELLED` | Inactive terminal states |

---

## 3. Typography

- **UI Sans:** `'Inter', -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif` — neutral legibility at compact table sizes.
- **Technical Monospace:** `'JetBrains Mono', 'SFMono-Regular', Consolas, monospace` — mandatory for all Stellar addresses (`C...`, `G...`), SHA-256 hashes (`frozenContextHash`, `authDigestHex`, `eventHash`), XDR blobs, ledger numbers, and JSON payloads (`font-variant-numeric: tabular-nums`).

| Scale | Size / Line-Height | Weight | Usage |
|---|---|---|---|
| `text-page-title` | `20px / 28px` | `600` | Page title (`h1`) |
| `text-section-title` | `15px / 22px` | `600` | Panel / card headings (`h2`) |
| `text-body` | `14px / 20px` | `400` | Standard descriptions & table cells |
| `text-meta` | `12px / 16px` | `500` | Field labels, timestamps, badges |
| `text-mono-code` | `12.5px / 18px` | `400` | Addresses, hashes, XDR snippets |

---

## 4. Spacing, Radius & Layout Grid

- **Base Unit:** `4px` (`4, 8, 12, 16, 20, 24, 32, 48px`).
- **Border Radius:** `6px` inputs/buttons, `8px` cards/drawers, `9999px` status pills only.
- **Desktop Shell Grid (`>= 1280px`):**
  - Left Rail: Fixed `224px` (`#FFFFFF` + right `1px solid #E2E8F0`).
  - Top Status Bar: `56px` height showing network passphrase pill, RPC Latest Ledger (`GET /ready`), Database health, and manual Refresh button.
  - Main Work Area: Max width `1240px`, `24px` padding, **12-column CSS Grid** (`16px`–`24px` gutters). Detail workspaces split **8 columns** (primary workflow) + **4 columns** (sticky quorum progress & frozen context sidebar).

---

## 5. Standardized UI Primitives & State Rules

- **Buttons:** Primary (`--brand-primary`), Secondary (outline `--border-strong`), Danger (`#B91C1C` — used only for irreversible destructive/override confirms like `allowWalletMutation`), Ghost (icon/copy). All async actions show inline spinner + disabled state to prevent double submissions.
- **Inputs:** Label strictly above input; inline Zod-aligned error message below in `#991B1B`; monospace font applied automatically to Strkey/hex/XDR textareas.
- **Tables:** Single-line compact rows (`44px` min height), right-aligned numeric counts (`verified/threshold`, `ledger`), sticky header on long audit tables, keyboard focusable row action links.
- **Status Indicators:** Always pair **colour + icon + text label** (never colour alone) so status remains accessible to colour-vision deficiency.
- **Notifications / Banners:** Top-of-card contextual banners (`MutationWarningBanner`, `ExpiryWarningBanner`, `IntegrityErrorBanner`); transient bottom-right toast (`4s`) only for non-critical feedback (`Copied to clipboard`).
- **Modals vs. Drawers:** Centered Modal (`480px`–`560px`) exclusively for high-consequence confirmations (`Mutation Guard Confirmation`, `WebAuthn Passkey Prompt`, `Transaction Submit Confirm`). Right Slide-Over Drawer (`540px`) for inspection/forms (`Register SmartAccount`, `Inspect Auth Entry XDR`, `Ed25519 Digest Helper`).
- **Standard Empty, Loading, Error & Confirmation States:**
  - *Loading:* Structural skeleton matching table/card dimensions (no blocking full-screen spinner after boot).
  - *Empty:* Explains *why* nothing is shown + one clear primary CTA (`Register first SmartAccount` or `Create Signing Request`).
  - *Error:* Displays exact backend `error.code` + `error.message` (when safe) + explicit next step (`Reload Context`, `Inspect Audit Log`, `Retry`).
  - *Confirmation:* Summarizes exact target contract, `frozenContextHash` prefix, and ledger margin before executing irreversible signing or broadcast.
