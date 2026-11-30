# User Flow — Signing Request Creation

**Last Updated:** 2026-11-30  
**Status:** Design Flow Specification  
**Related Pages:** [Page 06](../PAGE_INVENTORY.md#page-06--create-signing-request), [Page 08](../PAGE_INVENTORY.md#page-08--signer-and-participant-management-creation--post-freeze-inspection)

---

## 1. Happy Path: Proposer Freezes Authorization Request

1. Proposer clicks **+ New Signing Request** (`/requests/new`).
2. Client loads `GET /v1/smart-accounts` and `GET /ready` (`rpcLatestLedger`).
3. Proposer selects `smartAccountId`, enters `title` and optional `description`.
4. Proposer selects input mode:
   - **Simulated Transaction XDR** (`simulatedTransactionXdr`), OR
   - **Manual Split** (`hostFunctionXdr` + one or more base64 `authEntryXdrs`).
5. Proposer specifies `contextRuleIds` (`>= 1` non-negative integer) and `signatureExpirationLedger` (helper shows minimum safe target `rpcLatestLedger + 120`, e.g., `#6005130`, with optional Testnet-only `allowShortExpirationForTest`).
6. Proposer adds `participants[]` (`ED25519_EXTERNAL`, `WEBAUTHN_EXTERNAL`, `DELEGATED_G`) and sets `requiredThreshold` (`1..participants.length`).
7. Client sends `POST /v1/signing-requests` (`allowWalletMutation: false`).
8. **Success (`201`):** Navigates to `/requests/:requestId` (`Page 07`) showing immutable `frozenContextHash`, `authDigestHex`, and initial `ACTIVE` session ready for sharing.

---

## 2. Error & Edge-Case Flows

- **Privileged Wallet Mutation Guard (`400 VALIDATION_ERROR`):** Server detects one of 11 `WALLET_MUTATION_FUNCTIONS` (`add_signer`, `upgrade`, etc.). UI opens `MutationConfirmModal` listing each detected function cleanly and requires explicit checkbox confirmation before resending with `allowWalletMutation: true`.
- **WASM Drift Detected (`422 AUTHORIZATION_INTEGRITY_ERROR`):** Live contract WASM differs from `smart_accounts.currentWasmHash`. UI warns proposer cleanly and links to SmartAccount Details (`OPD-07`).
- **Unsupported `ADDRESS_WITH_DELEGATES` (`400`):** Informs proposer that `CAP-71-01` delegate-list credentials are unsupported; standard `ADDRESS` / `ADDRESS_V2` entries are required.
- **Duplicate `frozenContextHash` (`23505` / `500` gap):** Until backend maps `23505 -> 409`, UI warns user to check existing open requests if an identical context was already submitted.
- **Non-SmartAccount Entries ([OPD-05](../../OPEN_PRODUCT_DECISIONS.md#opd-05--multi-entry-transactions-and-external-co-authorized-contracts)):** Inline informational notice informs proposer that current backend extracts and freezes only auth entries matching `smartAccount.contractId`.
