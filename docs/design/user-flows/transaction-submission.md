# User Flow — Assembly, Re-Simulation & Transaction Submission

**Last Updated:** 2026-11-30  
**Status:** Design Flow Specification (`resimulate` Implemented; `assemble` & `submit` Planned in UI; Relayer Unverified)  
**Related Pages:** [Page 12](../PAGE_INVENTORY.md#page-12--authorization-entry-inspection), [Page 13](../PAGE_INVENTORY.md#page-13--transaction-re-simulation-and-review), [Page 14](../PAGE_INVENTORY.md#page-14--transaction-submission-and-status)

---

## 1. Happy Path: RPC Outer Re-Simulation & Signed Submission

1. Operator opens `/requests/:requestId/execute` (`status === "READY"`, threshold satisfied).
2. **Step 1 — Assemble (`POST /assemble`, optional pre-check):** Server re-verifies every DB signature from raw bytes and returns canonical host-sorted `assembledAuthEntryXdrs[]` (root + any nested `DELEGATED_G` entries).
3. **Step 2 — Outer Fee-Payer Re-Simulation (`POST /resimulate`):** Operator enters `feePayerAddress` (`G...`) and optional `feeStroops` (`100000`). Server queries fresh sequence via RPC, re-simulates, stores `RESIMULATED` `transaction_attempts` row, and returns `assembledTransactionXdr` + `minResourceFee` + `latestLedger`.
4. **Step 3 — Fee-Payer Signing & Broadcast (`POST /submit`, `channel: "RPC"`):**
   - **Planned Wallet Signer:** Freighter/Varial signs `assembledTransactionXdr` as outer fee payer.
   - **Manual Fallback:** Operator signs `assembledTransactionXdr` offline/CLI and pastes `signedTransactionXdr`.
   - Operator confirms inside `SubmitConfirmModal`. Client disables Submit CTA and calls `POST /submit`.
5. Server re-assembles expected XDR, verifies submitted envelope contains **exact 1 `invokeHostFunction`** op whose `func` and `auth[]` match byte-for-byte (`422` otherwise), submits to RPC, and polls up to `45s`.
6. **Success (`200`):** Banner displays green `EXECUTED` badge, `txHash`, and `ledgerNumber`; `TransactionAttempts` row updates to `SUCCESS`.

---

## 2. Optional Path: OpenZeppelin Relayer (`channel: "RELAYER"`)

- Requires `RELAYER_URL` configured on `soroban-quorum-server` *(live endpoint unverified in Phase 1; [OPD-11](../../OPEN_PRODUCT_DECISIONS.md#opd-11--primary-fee-payer-signing-ux-for-phase-15))*.
- Client sends `{ channel: "RELAYER", sessionId }`. Server posts `{ func, auth }` to Relayer, records `SUBMITTED` attempt, sets request `SUBMITTED` (`200`), or returns `400` if Relayer unconfigured / `502` on Relayer error.

---

## 3. Failure & Recovery Flows

- **RPC `FAILED` (`502 BLOCKCHAIN_SUBMISSION_ERROR`):** Database commits `FAILED` attempt & request status before throwing `502`. UI displays full on-chain error reason (`TransactionAttempts` table) cleanly. *(Retry policy tracked in [OPD-03](../../OPEN_PRODUCT_DECISIONS.md#opd-03--post-submission-submitted-reconciliation-and-failed-retry-policy).)*
- **RPC `TIMEOUT` or `RELAYER` `SUBMITTED`:** Request stays `SUBMITTED`; UI displays `txHash` copy link to Stellar Explorer and explains manual status verification until worker polling (`OPD-03`) is added.
- **Outer XDR Tampered (`422`):** Signed envelope modified `func` or `auth[]`; submission rejected before hitting Soroban RPC.
