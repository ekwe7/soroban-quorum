# User Flow — Account Management

**Last Updated:** 2026-11-30  
**Status:** Design Flow Specification  
**Related Pages:** [Page 03 & Page 04](../PAGE_INVENTORY.md#page-03--smartaccount-listing)

---

## 1. Happy Path: Register & Inspect SmartAccount

1. User clicks **Smart Accounts** in the left rail (`/accounts`), triggering `GET /v1/smart-accounts`.
2. User clicks **+ Register Smart Account** (`Page 03` drawer opens).
3. User enters:
   - `contractId` (`C...`, validated `/^C[A-Z2-7]{55}$/`).
   - `label` (`1..120` chars, e.g., `"DAO Treasury v0.8"`).
4. Client leaves `networkPassphrase` synced to server config or optionally passes explicit passphrase.
5. Client sends `POST /v1/smart-accounts`.
6. **Success (`201`):** Server inspects live WASM via RPC, resolves `authDigestScheme` (`preimage-v1` or `legacy-concat`), stores account, logs `SMART_ACCOUNT_REGISTERED`. Drawer closes and account detail (`/accounts/:id`, `Page 04`) displays `currentWasmHash`, `authDigestScheme`, and associated signing requests.

---

## 2. Alternate & Error Paths

- **Unknown WASM Hash (`400 VALIDATION_ERROR`):** Server indicates live WASM hash is not in `KNOWN_AUTH_DIGEST_SCHEMES`. Drawer surfaces explicit radio selector (`preimage-v1` vs `legacy-concat`) mapping to `authDigestSchemeOverride` (`schemeOverride = true`) and resubmits cleanly.
- **Duplicate Contract (`409 CONFLICT`):** Drawer displays inline message `"This contract is already registered on the active network"` with direct link to `/accounts/:existingId`.
- **Network Mismatch (`400 VALIDATION_ERROR`):** Displays server-configured passphrase requirement.
- **Limitation ([OPD-12](../../OPEN_PRODUCT_DECISIONS.md#opd-12--smartaccount-edit--archive--delete-lifecycle), [OPD-07](../../OPEN_PRODUCT_DECISIONS.md#opd-07--smartaccount-wasm-upgrade--schemeoverride-handling)):** Renaming, deleting, or updating `authDigestSchemeOverride` after WASM upgrade is not exposed via backend API yet.
