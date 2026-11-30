# Soroban Quorum — Technical Design

**Last Updated:** 2026-11-30  
**Status:** Active Technical Specification  
**Scope:** Detailed implementation design of `soroban-quorum-server/` and `soroban-quorum-client/`

---

## 1. Purpose

This document provides the low-level engineering specification of Soroban Quorum's cryptography, Soroban XDR canonicalization, database concurrency locks, background worker loop, RPC/Relayer integration, and identified code defects.

Related references: [ARCHITECTURE.md](./ARCHITECTURE.md), [API_SPECIFICATION.md](./API_SPECIFICATION.md), [DATABASE_DESIGN.md](./DATABASE_DESIGN.md), [SECURITY_MODEL.md](./SECURITY_MODEL.md).

---

## 2. Backend Internal Structure (`soroban-quorum-server/src/`)

- `config/index.ts`: Loads `.env` (`process.cwd()` or `../../.env`), parses with `envSchema` (Zod), produces `AppConfig` and `redactConfigForLogs(config)`.
- `shared/{types.ts,schemas.ts,errors.ts}`: Domain types, status enums, Zod input validation schemas, and `QuorumError` hierarchy.
- `integrations/stellar/`:
  - `auth-digest.ts`: Protocol 27+ `CAP-71` `signaturePayload` (`buildAuthorizationEntryPreimage`), dual digest schemes (`legacy-concat` vs `preimage-v1`), `KNOWN_AUTH_DIGEST_SCHEMES` WASM registry, and rejection of `sorobanCredentialsAddressWithDelegates`.
  - `auth-payload.ts`: Host-exact `compareScVal`, deduplicated `writeAuthPayload`, `WALLET_MUTATION_FUNCTIONS` inspector, `computeFrozenContextHash`, `extractFromSimulatedTransaction`, `buildSignerFingerprint`, `normalizeSignerDescriptor`.
  - `signature-verifier.ts`: Node `crypto`-based `verifyEd25519ExternalSignature`, `verifyWebAuthnSignature` (including low-S ECDSA P-256 normalization, `origin`, `rpIdHash`, flags), and `buildWebAuthnSignatureBytes`.
  - `delegated-auth.ts`: Verification of nested `__check_auth` `SorobanAuthorizationEntry` items (`DELEGATED_G`).
  - `rpc-client.ts`: Wraps `@stellar/stellar-sdk` `rpc.Server` (`getNetwork`, `getLatestLedgerSequence`, `getContractWasmHash`, `resimulateAndAssemble`, `sendSignedTransactionAndPoll`).
- `integrations/openzeppelin/relayer-client.ts`: Optional HTTP adapter posting `{ func, auth }` to `RELAYER_URL`.
- `database/{connection/index.ts,schema/index.ts,migrations/migrate.ts}`: `pg.Pool({ max: 10 })`, Drizzle schema, deterministic SQL migration runner.
- `modules/audit/audit.ts`: `GENESIS_AUDIT_HASH`, `stableSortValue`, `computeAuditEventHash`, `appendAuditEvent`, `verifyAuditChain`.
- `services/co-signing-service.ts`: Core transactional orchestrator across all domain workflows.
- `routes/{health,smart-accounts,signing-requests}.ts`: Fastify 5 route bindings (`14` routes total).
- `workers/expiration-worker.ts`: `runWorkerTick` & `startWorkerLoop`.

---

## 3. Soroban Cryptographic & XDR Mechanics

### 3.1 Digest Schemes & WASM Hash Registry (`auth-digest.ts`)
| WASM Hash (SHA-256 hex) | Contract Version | Inferred `authDigestScheme` |
|---|---|---|
| `1b5f4534a76322da2ad7c745f6900857a6802b0ca79850c35a03561df997785a` | `stellar-contracts@1e513890` (Protocol 27) | `legacy-concat` |
| `203e2970d9fed24fb5fca2e0aeebb3c1e4648b76dd6601567178e6474c9fec6f` | `stellar-accounts v0.7.3` | `legacy-concat` |
| `c514d35ea67eaea9bfc1fb3327854c0c06111bc1ddebd4fe217c504c1004b9e1` | `stellar-accounts v0.8.0` | `preimage-v1` |

- **`signaturePayload` (32 bytes):** `hash(buildAuthorizationEntryPreimage(entry, signatureExpirationLedger, networkPassphrase).toXdr())` from `@stellar/stellar-sdk@17.4.0`.
- **`legacy-concat`:**
  - `authDigest = sha256(signaturePayload || ScVal.scvVec(contextRuleIds.map(scvU32)).toXdr())`
  - `delegatedAuthArgs = [ScVal.scvBytes(authDigest)]`
- **`preimage-v1`:**
  - `preimage = ScVal.scvMap([{ account: ScAddress }, { context_rule_ids: ScVec<u32> }, { signature_payload: ScBytes(32) }])` *(strictly alphabetical keys)*
  - `authDigest = sha256(preimage.toXdr())`
  - `delegatedAuthArgs = [preimage]`

### 3.2 Host-Order `compareScVal` (`auth-payload.ts:38-167`)
Soroban host `metered_map::from_map` compares keys element-wise (`ScValType` enum numeric value first, then content). Naive XDR-byte sorting fails because `scvBytes` prefixes variable lengths (32-byte Ed25519 vs 65-byte WebAuthn P-256). `compareScVal(a, b)` mirrors Soroban host ordering across `scvVec`, `scvMap`, `scvSymbol`, `scvString`, `scvBytes` (raw content bytes without 4-byte length prefix), and `scvAddress`.

### 3.3 Wallet Mutation Guard (`auth-payload.ts:11-23, 216-242`)
`inspectWalletMutations` recursively inspects `rootInvocation` and `subInvocations` of every smart-account entry. Any call where `contractAddress === smartAccountContractId` and `functionName` belongs to the 11 guarded functions (`execute`, `upgrade`, `add_policy`, `remove_policy`, `add_signer`, `remove_signer`, `add_context_rule`, `remove_context_rule`, `batch_add_signer`, `update_context_rule_name`, `update_context_rule_valid_until`) flags `isWalletMutation = true` and requires `allowWalletMutation: true`.

### 3.4 Signer Verification & Assembly
- **`ED25519_EXTERNAL`:** Validates 32B key, 64B sig, 32B digest via `Keypair.fromPublicKey(StrKey.encodeEd25519PublicKey(pk)).verify(authDigest, sigBytes)`.
- **`WEBAUTHN_EXTERNAL`:** Parses uncompressed P-256 key (`0x04` + 64B coords; uses `publicKeyHex.slice(0, 130)`), enforces `clientDataJSON <= 1024B`, `type === "webauthn.get"`, `challenge === base64url(authDigest)`, `origin ∈ WEBAUTHN_ALLOWED_ORIGINS`, `authenticatorData >= 37B`, `authenticatorData[0..32] === sha256(WEBAUTHN_RP_ID)`, flags `UP (0x01)` & `UV (0x04)` & `!(!BE && BS)`, normalizes DER/IEEE P1363 signature `s` to low-S (`<= P256_ORDER >> 1n`), and verifies ECDSA SHA-256. Assembled payload is `ScMap { authenticator_data, client_data, signature }`. *(Open question on credential ID suffix in [OPD-06](./OPEN_PRODUCT_DECISIONS.md#opd-06--webauthn-publickeyhex-storage-width-pubkey65--credentialid).)*
- **`DELEGATED_G`:** Validates nested `SorobanAuthorizationEntry` (`scAddressTypeAccount` matching `accountAddress`, `signatureExpirationLedger > latestLedger`, 0 sub-invocations, `contractFn === smartAccountContractId.__check_auth(delegatedAuthArgs)`, valid Ed25519 signature vector). During assembly, `AuthPayload.signers` stores `Buffer.alloc(0)` for `Delegated(accountAddress)` and appends the signed nested `SorobanAuthorizationEntry` to `assembledAuthEntryXdrs`.

---

## 4. Transactional Locking & Concurrency Controls

| Operation | Database Lock | External I/O Scope |
|---|---|---|
| `submitSignature` | `SELECT ... FOR UPDATE` on `signing_requests` | Reads `getLatestLedgerSequence` inside tx before lock/update |
| `assembleAuthorization` | `SELECT ... FOR UPDATE` on `signing_requests` | Reads `getLatestLedgerSequence` inside tx |
| `runWorkerTick` (expiry) | `SELECT ... FOR UPDATE SKIP LOCKED` | Reads `getLatestLedgerSequence` before tx |
| `runWorkerTick` (drift) | `SELECT ... FOR UPDATE` on `signing_requests` | Inspects each smart account WASM sequentially before tx |
| `appendAuditEvent` | `pg_advisory_xact_lock(99887766)` | None (pure DB inside caller's tx) |
| `submitTransaction` | Tx 1: `assembleAuthorization`; Tx 2: update/insert attempt | **RPC/Relayer network call executes WITHOUT holding DB lock between Tx 1 and Tx 2** |

---

## 5. Known Code-Level Defects & Limitations (Documented, Not Altered)

1. **Lazy-Expiration DB Rollback (`co-signing-service.ts:695-703, 898-908`):** Setting `status = "EXPIRED"` inside `db.transaction` immediately before throwing `ExpiredAuthorizationError` rolls back the `UPDATE`. HTTP returns `410`, while DB remains `OPEN`/`READY` until the worker sweeps it.
2. **Concurrent `POST /submit` Race Window:** Lack of lock/claim state across external RPC/Relayer call allows two parallel `/submit` requests to pass `assembleAuthorization` and broadcast duplicate outer transactions.
3. **No Worker Polling for `SUBMITTED` / `TIMEOUT` Requests ([OPD-03](./OPEN_PRODUCT_DECISIONS.md#opd-03--post-submission-submitted-reconciliation-and-failed-retry-policy)):** `RELAYER` submissions and `RPC` timeouts remain `SUBMITTED` permanently unless manually inspected.
4. **Unused `CANCELLED` Status ([OPD-02](./OPEN_PRODUCT_DECISIONS.md#opd-02--signing-request-cancellation-workflow)):** Present in SQL/TS enums without any route or transition.
5. **Worker WASM Drift `schemeOverride` & Unknown WASM Gap ([OPD-07](./OPEN_PRODUCT_DECISIONS.md#opd-07--smartaccount-wasm-upgrade--schemeoverride-handling)):** Ignores `schemeOverride` when switching across known hashes and does not invalidate open requests when upgrading to an unknown hash (`inferredScheme === null`).
6. **Dropped Non-Smart-Account Auth Entries ([OPD-05](./OPEN_PRODUCT_DECISIONS.md#opd-05--multi-entry-transactions-and-external-co-authorized-contracts)):** `createSigningRequest` silently filters out auth entries for contracts/accounts other than `smartAccount.contractId`.
7. **Unbounded List & Audit Scans ([OPD-09](./OPEN_PRODUCT_DECISIONS.md#opd-09--audit-trail-verification-scaling-and-list-pagination)):** `GET /v1/signing-requests` fetches all `collected_signatures`, and `GET .../audit` verifies the entire `audit_events` table on each call.
8. **Frontend Prototype Gap:** `soroban-quorum-client/src/App.tsx` renders only basic list/inspection/re-simulation and displays `collectedSignatures.length` instead of `verifiedSignatureCount` at `App.tsx:175`.
