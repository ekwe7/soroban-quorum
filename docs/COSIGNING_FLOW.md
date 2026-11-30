# Soroban Quorum — Asynchronous Co-Signing Flow

## End-to-End 12-Step Vertical Slice

1. **Register Smart Account (`POST /v1/smart-accounts`):** Operator supplies `(networkPassphrase, contractId, label, optional initial participants)`. API validates `StrKey.isValidContract(contractId)`, queries Soroban RPC `getContractData(LedgerKeyContractInstance)` to fetch the live WASM hash, resolves `authDigestScheme` (`preimage-v1` vs `legacy-concat`), and verifies the passphrase against RPC `getNetwork()`.
2. **Simulate Transaction Client/Initiator-Side:** Initiator constructs a Soroban contract invocation (e.g., `SAC.transfer` or smart account call) and simulates it with Soroban RPC to get simulated `SorobanAuthorizationEntry[]`.
3. **Create Signing Request (`POST /v1/signing-requests`):**
   - Server parses `hostFunctionXdr` and `authEntryXdrs` (or extracts them from an unsigned simulated transaction envelope).
   - Rejects `sorobanCredentialsAddressWithDelegates` (`CAP-71-01` unsupported upstream).
   - Inspects every invocation node for the 11 `WALLET_MUTATION_FUNCTIONS` (`execute`, `upgrade`, `add_signer`, `add_context_rule`, etc.) and blocks creation unless `allowWalletMutation: true` is explicitly acknowledged.
   - Enforces `signatureExpirationLedger >= latestLedger + AUTH_EXPIRATION_MIN_BUFFER_LEDGERS` (unless test/override configured transparently).
   - Computes host-exact `signature_payload` (`buildAuthorizationEntryPreimage`, `CAP-71` `ADDRESS_V2`) and `authDigest` (`preimage-v1` or `legacy-concat`).
   - Computes `frozen_context_hash` and persists atomically inside a PostgreSQL transaction.
4. **Open / Reload Signing Session (`POST /v1/signing-requests/:id/sessions`):** Creates or fetches a persistent `SigningSession` backed by PostgreSQL so signers on different machines/timezones can resume hours later.
5. **Independent Signing (Ed25519 / Delegated `G...` / Same-`rpId` WebAuthn):**
   - Initiator/co-signer fetches `authDigestHex`, `signaturePayloadHex`, and human-readable decoded summary.
   - **Ed25519 External:** Signs `Buffer.from(authDigestHex, "hex")` locally (CLI/hardware/keypair) and sends 64-byte public signature.
   - **Same-`rpId` WebAuthn Passkey:** Browser under configured `rpId` triggers `navigator.credentials.get({ challenge: authDigestBytes })` and submits `(authenticatorData, clientDataJSON, rawSignature)`.
   - **Delegated `G...`:** Co-signer constructs/receives the nested `SorobanAuthorizationEntry` invoking `contractId.__check_auth(delegatedAuthArgs)` (with its own `delegatedNonce` & `delegatedExpiration`), signs it with `authorizeEntry` / Freighter / Varial SEP-43, and submits the signed nested `SorobanAuthorizationEntry` XDR.
6. **Server-Side Cryptographic Verification (`POST /v1/signing-requests/:id/signatures`):** Inside `db.transaction` with `SELECT ... FOR UPDATE`:
   - Re-checks `frozen_context_hash` and `status IN ('OPEN', 'READY')`.
   - Checks `latestLedger < signatureExpirationLedger`.
   - Verifies signature cryptographically (Ed25519 / P-256 + `origin` + `rpIdHash` + `challenge` / nested `Delegated` `authorizeEntry` check) **before** persisting `CollectedSignature`.
   - Prevents duplicate/substituted signer entries and advances request status to `READY` when `collected >= requiredThreshold`.
7. **Reload & Assemble (`POST /v1/signing-requests/:id/assemble`):**
   - Reloads all records from PostgreSQL.
   - **Zero-trust re-verification:** Re-verifies every persisted signature against the frozen `authDigest` before trusting DB state.
   - Writes canonical host-sorted `AuthPayload { context_rule_ids, signers }` (putting `Buffer.alloc(0)` for Delegated signers) onto the root `SorobanAuthorizationEntry` and appends any signed nested `Delegated` auth entries in deterministic order.
8. **Re-Simulate Outer Transaction (`POST /v1/signing-requests/:id/resimulate`):**
   - Builds a fresh `TransactionBuilder` using the fee-payer's **current** ledger sequence number (which may have incremented dozens of times while co-signing!).
   - Calls `rpc.simulateTransaction` + `rpc.assembleTransaction`, which preserves `existingAuth` verbatim while refreshing `SorobanTransactionData` (footprint, CPU/mem instructions, resource fee).
   - Persists `TransactionAttempt` (`RESIMULATED`) and returns the ready envelope XDR for fee-payer outer signing (or `{ func, auth }` for OpenZeppelin Relayer).
9. **Submit & Confirm (`POST /v1/signing-requests/:id/submit`):**
   - Verifies request state & expiry, submits signed envelope via Soroban RPC (or OpenZeppelin Relayer `{ func, auth }`), polls transaction confirmation, transitions `SigningRequest` to `EXECUTED` or `FAILED`, and appends hash-chained `AuditEvent`.
