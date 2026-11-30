# User Flow — Asynchronous Co-Signing & Session Resumption

**Last Updated:** 2026-11-30  
**Status:** Design Flow Specification  
**Related Pages:** [Page 07](../PAGE_INVENTORY.md#page-07--signing-request-details), [Page 09](../PAGE_INVENTORY.md#page-09--individual-signing-session-including-ed25519-external-interface), [Page 16](../PAGE_INVENTORY.md#page-16--error-and-recovery-screens)

---

## 1. Happy Path: Multi-Session Asynchronous Co-Signing

1. **Signer 1** opens `/requests/:requestId`, inspects decoded `invocationSummary`, `MutationWarningBanner` (if `isWalletMutation === true`), `CountdownLedgerChip`, and `frozenContextHash`.
2. Signer 1 signs inside initial session (or clicks **Open Signing Session**, invoking `POST /v1/signing-requests/:id/sessions` -> `/requests/:id/sessions/:sessionId1`).
3. Signer 1 submits signature via `POST .../signatures` (`expectedFrozenContextHash` attached automatically). Backend verifies off-chain, persists `collected_signatures`, keeps `status = "OPEN"` (e.g., `1/2` signatures).
4. **Hours Later — Signer 2** opens shared link `/requests/:requestId` on a different device (desktop or mobile phone).
5. `GET /v1/signing-requests/:id` loads Signer 1's verified proof and shows `1/2 Verified`.
6. Signer 2 opens a new session (`POST .../sessions` -> `sessionId2`) and submits their heterogeneous signature (e.g., WebAuthn P-256 or Delegated `G...`).
7. Backend locks row (`FOR UPDATE`), verifies proof, sees all entries now meet `requiredThreshold`, transitions `OPEN -> READY`, and records `SIGNING_REQUEST_READY`.
8. UI updates status pill to green `READY` and enables **Proceed to Assemble & Execute** (`Page 13`).

---

## 2. Recovery & Conflict Flows

- **Already Signed (`409 CONFLICT`):** Signer attempts duplicate signature for the same fingerprint & entry; UI highlights their existing green verified timestamp cleanly.
- **Expired Mid-Round (`410` or `EXPIRED` status):** UI locks signature panel and shows `Page 16` recovery card (`Clone Parameters into New Request` client convenience helper).
- **WASM Scheme Drift (`INVALIDATED`):** Worker detected on-chain upgrade across digest schemes; UI blocks further signing and explains why prior proofs are invalid (`TC-04`).
- **Session Gap Note ([OPD-04](../../OPEN_PRODUCT_DECISIONS.md#opd-04--participant-discovery-invite-links-and-session-lifecycle)):** `POST /sessions` creates a new `ACTIVE` row every time; prior `ACTIVE` sessions remain `ACTIVE` until expiry/invalidation unless `OPD-04` introduces session revocation.
