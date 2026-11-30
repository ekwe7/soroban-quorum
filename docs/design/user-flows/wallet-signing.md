# User Flow — Stellar Wallet Signing (`DELEGATED_G`)

**Last Updated:** 2026-11-30  
**Status:** Design Flow Specification (Wallet Extension DOM Execution Unverified in Phase 1)  
**Related Pages:** [Page 10](../PAGE_INVENTORY.md#page-10--wallet-signing-interface-delegated_g), [Page 09](../PAGE_INVENTORY.md#page-09--individual-signing-session-including-ed25519-external-interface)

---

## 1. Purpose

Covers how a co-signer holding a classic Stellar `G...` key (`DELEGATED_G`) signs a nested `SorobanAuthorizationEntry` invoking `smartAccount.__check_auth(delegatedAuthArgs)` across browser wallet extensions (`Freighter` / `Varial` SEP-43) or offline CLI tools.

---

## 2. Primary Path (Browser Wallet Extension — Planned Phase 1.5)

1. Co-signer opens `/requests/:requestId/sessions/:sessionId` and picks **Stellar Wallet (`DELEGATED_G`)**.
2. Co-signer selects their registered `G...` participant (or connects Freighter/Varial so UI matches connected public key automatically).
3. Client fetches `rpcLatestLedger` (`GET /ready`) and builds the unsigned nested `SorobanAuthorizationEntry`:
   - `credentials`: `sorobanCredentialsAddress(accountAddress, randomNonce, delegatedExpiration = latestLedger + 120+)`.
   - `rootInvocation`: `contractFn(smartAccountContractId, "__check_auth", args)` where `args` uses `legacy-concat` (`[scvBytes(authDigest)]`) or `preimage-v1` (`[AuthDigestPreimage]`) strictly per `smartAccount.authDigestScheme`.
4. Client invokes wallet extension SEP-43 `signAuthEntry(entryXdr)` (explicitly marked *Planned / Unverified* until Playwright/extension wiring lands).
5. Wallet signs with `buildAuthorizationEntryPreimage(..., networkPassphrase)` and returns base64 `signedAuthEntryXdr`.
6. Client submits `POST /v1/signing-requests/:id/signatures` with `{ signerType: "DELEGATED_G", accountAddress, signedAuthEntryXdr, expectedFrozenContextHash, sessionId }`.
7. Server executes `verifyDelegatedAuthEntry` (`src/integrations/stellar/delegated-auth.ts`) and returns updated `SigningRequestDetailDto`.

---

## 3. Fallback Path (CLI / Manual Signed XDR — Supported Today by Backend)

1. If no wallet extension is detected or the user prefers air-gapped/CLI signing, UI exposes the exact `delegatedAuthArgs` schema, `smartAccountContractId`, `accountAddress`, and minimum `delegatedExpiration` (`> latestLedger`).
2. Co-signer generates and signs the nested `SorobanAuthorizationEntry` externally, pastes base64 `signedAuthEntryXdr`, and submits directly to `POST .../signatures`.

---

## 4. Failure Modes

- **Delegated Entry Already Expired (`422`):** Nested `signatureExpirationLedger <= latestLedger` -> UI offers one-click re-prompt with fresh `latestLedger + 120`.
- **Wrong `delegatedAuthArgs` / Scheme Mismatch (`422`):** Explains whether SmartAccount requires `preimage-v1` `ScMap` vs `legacy-concat` `ScBytes`.
- **Unexpected Sub-Invocations (`422`):** `delegated-auth.ts` strictly enforces `0` sub-invocations on nested `__check_auth`.
