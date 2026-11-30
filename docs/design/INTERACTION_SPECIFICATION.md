# Soroban Quorum — Interaction Specification

**Last Updated:** 2026-11-30  
**Status:** Design Specification  
**Scope:** Form validation, pessimistic state transitions, clipboard/XDR ergonomics, polling, and confirmation friction

---

## 1. Purpose

Defines interaction patterns across `soroban-quorum-client/` to prevent accidental signatures, double broadcasts, or silent context confusion.

---

## 2. Core Interaction Principles

1. **Strictly Pessimistic State Mutations:** Cryptographic submissions (`POST /signatures`, `POST /assemble`, `POST /resimulate`, `POST /submit`) NEVER apply optimistic UI updates. Buttons show an inline spinner + disabled state while awaiting Fastify's authoritative JSON response.
2. **Idempotent Client Guarding (Double-Submit Prevention):** Every submit CTA disables immediately on first click until resolution/error, mitigating client-side accidental double-clicks ahead of server concurrency resolution ([OPD-03](../OPEN_PRODUCT_DECISIONS.md#opd-03--post-submission-submitted-reconciliation-and-failed-retry-policy)).
3. **Always Carry `expectedFrozenContextHash`:** Every signature form automatically attaches the currently rendered `request.frozenContextHash`. If a `422 AUTHORIZATION_INTEGRITY_ERROR` returns, the UI locks the signing form and displays a "Context Mismatch / Integrity Alert — Reload Request" recovery banner.

---

## 3. Specific Interaction Patterns

- **Validation Timing:** Client mirrors server Zod rules (`/^C[A-Z2-7]{55}$/`, `/^G[A-Z2-7]{55}$/`, hex lengths, `1 <= requiredThreshold <= participants.length`) `onBlur` and on submit attempt; server error payloads (`400`) map back to banner/field feedback.
- **High-Consequence Friction (`allowWalletMutation` & Submission):**
  - If `createSigningRequest` returns `400` citing `WALLET_MUTATION_FUNCTIONS` (or client pre-inspects function names), a modal highlights every detected mutation function (`upgrade`, `add_signer`, etc.) requiring an explicit checkbox acknowledgement before resending with `allowWalletMutation: true`.
  - Before `POST /submit`, a summary modal reiterates `smartAccountContractId`, `verifiedSignatureCount / requiredThreshold`, `channel` (`RPC` vs `RELAYER`), and fee-payer address.
- **Polling & Refresh:**
  - Persistent top bar exposes manual `Refresh` plus optional `Auto-refresh (15s)` toggle on active `OPEN`/`READY` requests (`GET /v1/signing-requests/:id` + `GET /ready`). Pause background polling while typing in forms.
- **Clipboard & XDR Ergonomics:**
  - All copyable identifiers show transient `Copied!` badge (`2s`). Large XDR textareas validate base64 trimming whitespace automatically on paste.
- **Browser WebAuthn & Wallet Focus Transitions:**
  - Clicking **Sign with Passkey** disables background polling, triggers `navigator.credentials.get`, clearly states `"Waiting for browser/device passkey prompt..."`, and handles `NotAllowedError` (user cancelled or timed out) as a clean recoverable notice without losing page state.
  - Clicking **Sign with Stellar Wallet** checks Freighter / Varial SEP-43 extension presence; if unavailable, immediately offers the CLI/manual signed XDR fallback tab cleanly.
