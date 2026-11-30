# Soroban Quorum — Responsive Design

**Last Updated:** 2026-11-30  
**Status:** Design Specification  
**Scope:** Breakpoints, mobile WebAuthn co-signer ergonomics, and table-to-card adaptations

---

## 1. Purpose

Many co-signers approve Soroban SmartAccount proposals using a **mobile phone WebAuthn passkey** (`FaceID` / `TouchID` / Android passkey) after opening a shared `/requests/:id` link. Responsive design is therefore a functional requirement, not a cosmetic bonus.

---

## 2. Breakpoint System

| Breakpoint | Width | Shell & Grid Behavior |
|---|---|---|
| **Desktop Wide** | `>= 1280px` | Persistent `224px` left rail + `12`-column main canvas (`8/4` split on Request Details). |
| **Desktop / Laptop** | `1024px – 1279px` | Collapsible `200px` left rail + `12`-column grid (`7/5` split on Request Details). |
| **Tablet** | `768px – 1023px` | Top hamburger drawer replaces left rail; Request Detail stacks (`Context Summary` card above `Signer List` and `Action Tabs`). |
| **Mobile** | `375px – 767px` | Single-column (`16px` horizontal padding); top status bar compacts to Network tag + `#Ledger`; bottom sticky primary CTA bar for active signing session. |

---

## 3. Component Adaptation Rules

- **Tables -> Stacked Summary Cards (`< 768px`):** Request & Audit tables transform into structured key-value cards showing `Title`, `StatusBadge`, `Quorum (X/Y)`, and `CountdownLedgerChip` first; raw hashes collapse behind an expandable `Technical Details` accordion.
- **Monospace Overflow Safety:** Strkeys (`56` chars), SHA-256 hex (`64` chars), and multi-KB XDRs NEVER force horizontal page scrolling (`overflow-x: hidden` on layout shell; `word-break: break-all` or contained `overflow-x: auto` inside `.xdr-well`).
- **Mobile Touch Ergonomics:** Minimum `44x44px` touch targets for copy buttons, tab switches, and primary `Approve with Passkey` buttons.
- **Mobile Creation/Admin Notice:** Heavy XDR pasting workflows (`Create Signing Request`, CLI `Ed25519` hex paste) remain fully usable on mobile via scrollable textareas, while noting desktop is primary for proposers/operators and mobile is first-class for **co-signer inspection + passkey approval**.
