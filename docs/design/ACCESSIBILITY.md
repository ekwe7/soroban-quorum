# Soroban Quorum — Accessibility Specification

**Last Updated:** 2026-11-30  
**Status:** Design Specification (Compliance Unverified — Prototype Only Exists Today)  
**Scope:** Target WCAG 2.1 Level AA requirements and mandatory verification methodology

---

## 1. Purpose

Defines concrete accessibility requirements for `soroban-quorum-client/` and the verification tests required before claiming conformance.

> [!IMPORTANT]
> The current `soroban-quorum-client/src/App.tsx` prototype has **not** undergone automated or manual accessibility testing. This document states target requirements and verification methods—**no WCAG compliance claim is made for the current codebase**.

---

## 2. Target Accessibility Requirements (WCAG 2.1 AA)

1. **Keyboard Navigation & Focus Management:**
   - Every navigation link, table row link, copy button, drawer close button, and signing tab must be reachable via `Tab` / `Shift+Tab` with visible `2px` `#1D4ED8` focus rings (`:focus-visible`).
   - Modals (`Mutation Confirm`, `WebAuthn Passkey`, `Submit Confirm`) and Slide-Over Drawers must trap focus cleanly, support `Escape` dismissal (except during active WebAuthn ceremony wait), and restore focus to the triggering element upon close.
2. **Color-Independent Semantic Status:**
   - Status pills (`OPEN`, `READY`, `EXPIRED`, `INVALIDATED`, `MUTATION GUARD`) must combine **distinct text + icon + contrast >= 4.5:1** (`--status-*-fg` on `--status-*-bg`), never relying on colour alone.
3. **Monospace Identifiers & Screen Readers:**
   - Truncated addresses (`CDDCWY...PLVXQU`) must expose full address text via `aria-label` or `sr-only` text alongside visual truncation so assistive technologies can verify the full contract/account identifier.
   - Collapsible XDR `<pre>` blocks should have descriptive `aria-label`s so screen-reader users can bypass multi-kilobyte base64 blobs easily.
4. **Form Labels & Error Announcements:**
   - Every form field uses explicit `<label for>` + `aria-describedby` linking inline Zod validation errors and `aria-invalid="true"`.
   - Error banners and `410`/`422` integrity alerts render inside `role="alert"` (`aria-live="assertive"`); ledger counter refreshes use polite updates (`aria-live="polite"`) or static updates to avoid interrupting reading.
5. **Contrast & Text Scaling:**
   - Minimum `4.5:1` contrast for body/meta text, `3:1` for UI borders/icons, and clean layout up to `200%` browser zoom.

---

## 3. Verification Methods (Required Before Phase 1 Release)

- **Automated:** Run `@axe-core/playwright` across all `17` views (desktop `1280x800` and mobile `390x844`) with zero critical/serious violations.
- **Manual Keyboard Audit:** Complete J-01 through J-11 using keyboard only (`Tab`, `Enter`, `Space`, `Escape`).
- **Screen Reader Smoke Check:** Verify SmartAccount inspection, Wallet Mutation warning announcement, Passkey prompt flow, and Audit Chain banner on NVDA/VoiceOver/Orca.
