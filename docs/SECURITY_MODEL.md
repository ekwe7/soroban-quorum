# Soroban Quorum — Security Model

## 1. Security Invariants

1. **Zero Private-Key Custody:**
   - The PostgreSQL schema has **no columns** for secret keys, mnemonic phrases, encrypted keystores, or passkey private keys.
   - Signing endpoints accept **only** public keys, public contract/account addresses, public XDRs, and public cryptographic signatures.
   - Redacted logging helpers strip `RELAYER_API_KEY` and `DATABASE_URL` credentials from structured logs.
2. **Strict Separation: Cryptographic Verification vs. On-Chain Authorization:**
   - **Off-chain cryptographic verification (`packages/stellar`):** Proves mathematically that public key `K` signed the frozen 32-byte `authDigest` (or nested `Delegated` payload) under the configured `networkPassphrase`. It does **not** prove current on-chain policy state (`SimpleThreshold`, `WeightedThreshold`, `SpendingLimit` quotas, or active `ContextRule.valid_until`).
   - **On-chain authorization validation (`rpc.simulateTransaction` / ledger execution):** Authoritatively evaluates `__check_auth` and external policy contracts against current ledger state immediately prior to submission.
3. **WebAuthn Origin & `rpIdHash` Enforcement (`webauthn.rs` Gap Mitigation):**
   - OpenZeppelin's on-chain `packages/accounts/src/verifiers/webauthn.rs:6-25` deliberately **omits** `origin` and `rpIdHash` checks.
   - Therefore, Soroban Quorum **strictly validates** `clientDataJSON.type === "webauthn.get"`, `challenge === base64url(authDigest)`, `clientDataJSON.origin ∈ WEBAUTHN_ALLOWED_ORIGINS`, `sha256(WEBAUTHN_RP_ID) === authenticatorData[0..32]`, `UP`/`UV` flags, valid `BE`/`BS` backup-bit semantics, and P-256 signature verification off-chain before accepting any WebAuthn proof.
4. **Database Tampering Defense-in-Depth:**
   - Re-assembly (`POST /assemble`) never blindly trusts a stored `verified = true` flag: it re-computes `frozen_context_hash`, re-computes `authDigest` from raw XDR, and re-verifies every persisted signature cryptographically before producing `AuthPayload`.
5. **Protocol 27 `CAP-71` Address-Bound Preimages:**
   - Only `buildAuthorizationEntryPreimage` from `@stellar/stellar-sdk@17.4.0` is used so `SOROBAN_CREDENTIALS_ADDRESS_V2` binds the contract address into `signature_payload`.
6. **Wallet Mutation Protection:**
   - All 11 `WALLET_MUTATION_FUNCTIONS` are flagged during extraction and rejected unless explicitly acknowledged (`allowWalletMutation: true`).

## 2. Tamper-Evident Audit Log Guarantees & Honest Limits

- **Mechanism:** `audit_events` maintains a sequential `seq` column (`BIGSERIAL`) and computes:
  ```text
  event_hash = sha256(prev_event_hash || seq || entity_type || entity_id || event_type || canonical_payload_json || created_at_iso)
  ```
- **What it guarantees:** Any post-hoc modification, deletion, or reordering of historical audit rows inside PostgreSQL breaks `verifyAuditChain()` deterministically (verified by unit & integration tests).
- **Honest limitations:** If an attacker obtains both superuser PostgreSQL write access *and* application-host memory, they can truncate and re-compute the entire hash chain from `seq = 1`. Periodic external anchoring of `head_event_hash` (e.g., to immutable object storage / WORM logs / on-chain memos) is recommended for high-assurance production deployments and documented as an operational hardening step.
