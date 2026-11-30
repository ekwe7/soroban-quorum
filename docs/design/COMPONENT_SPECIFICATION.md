# Soroban Quorum — Component Specification

**Last Updated:** 2026-11-30  
**Status:** Design Specification  
**Scope:** Reusable domain and UI primitives for `soroban-quorum-client/`

---

## 1. Purpose

Defines reusable React components corresponding strictly to real backend DTO fields (`soroban-quorum-server/src/shared/types.ts`) and operational states.

---

## 2. Core Domain Components

### 2.1 `LedgerStatusBar`
- **Data Inputs:** `ReadyResponse` (`status`, `database`, `rpcLatestLedger`), `networkPassphrase`, `lastRefreshedAt`, `onRefresh()`.
- **Display:** Network tag (`Stellar Testnet`), live green/red DB + RPC pulse, `Ledger #<rpcLatestLedger>`, Refresh icon button.
- **States:** Loading (`Checking...`), Ready (`200`), Degraded/Offline (`503` amber/red banner disabling write CTAs).

### 2.2 `CopyableIdentifier`
- **Data Inputs:** `value: string`, `kind: "contract" | "account" | "hash" | "tx"`, `truncate?: boolean`.
- **Display:** Monospace value (`CDDCWY...PLVXQU` when truncated on narrow screens, full `title` tooltip + explicit Copy button returning `Copied` feedback).

### 2.3 `StatusBadge`
- **Data Inputs:** `status: SigningRequestStatus | SigningSessionStatus | TransactionAttemptStatus | "MUTATION_GUARD"`.
- **Mapping:** Distinct icon + label + contrast colour matching [DESIGN_SYSTEM.md](./DESIGN_SYSTEM.md#2-colour-palette) (`OPEN`, `READY`, `SUBMITTED`, `EXECUTED`, `FAILED`, `EXPIRED`, `CANCELLED`, `INVALIDATED`).

### 2.4 `CountdownLedgerChip`
- **Data Inputs:** `minExpirationLedger: number`, `rpcLatestLedger: number | null`.
- **Calculations:** `remainingLedgers = minExpirationLedger - rpcLatestLedger`; estimated wall-clock margin `~5s * remainingLedgers` (labelled clearly as *approximate*).
- **Thresholds:**
  - `remainingLedgers <= 0` -> Danger chip `Expired at #<ledger>` (disables signing/assembly actions).
  - `0 < remainingLedgers <= 120` -> Warning chip `~<N> min remaining (<remainingLedgers> ledgers)`.
  - `> 120` -> Neutral chip `Expires #<minExpirationLedger>`.

### 2.5 `MutationWarningBanner`
- **Condition:** Shown prominently whenever `isWalletMutation === true`.
- **Display:** High-contrast red banner listing `walletMutationFunctions[]` (`add_signer`, `upgrade`, `remove_context_rule`, etc.) and warning co-signers that executing this authorization modifies on-chain wallet security policy.

### 2.6 `FrozenContextCard`
- **Data Inputs:** `frozenContextHash`, `smartAccountContractId`, `authDigestScheme`, `entries[]` (`nonce`, `signatureExpirationLedger`, `contextRuleIds`, `authDigestHex`, `signaturePayloadHex`).
- **Behavior:** Read-only immutable inspector with copy buttons and badge `Context Locked (SHA-256)`.

### 2.7 `SignerProgressList`
- **Data Inputs:** `participants: SigningParticipantDto[]`, `collectedSignatures: CollectedSignatureDto[]`, `requiredThreshold: number`, `entries: AuthorizationEntryDto[]`, `verifiedSignatureCount: number`.
- **Fix for Prototype Bug:** Progress header MUST use server-computed `verifiedSignatureCount / requiredThreshold` (or per-entry count for multi-entry requests), fixing `App.tsx:175`'s use of `collectedSignatures.length`.
- **Display per Participant:** `label`, `signerType` badge (`Ed25519` | `WebAuthn` | `Delegated G`), `CopyableIdentifier`, and verification timestamp or `Awaiting Signature` badge.

### 2.8 `AuthEntryInspector`
- **Data Inputs:** `entries: AuthorizationEntryDto[]`, `invocationSummary`.
- **Display:** Entry tabs (`Entry #0 [ROOT]`, `Entry #1 [SUB_INVOCATION]`, etc.), decoded `invocationSummary` table (`contractId`, `functionName`, structured JSON args), and collapsible raw base64 `unsignedEntryXdr` / `rootInvocationXdr` viewer.

### 2.9 `XdrViewer`
- **Data Inputs:** `label: string`, `xdr: string`, `maxHeight?: number`.
- **Display:** Scrollable monospace well (`overflow-wrap: anywhere`), byte-length counter, Copy XDR button, and optional Download `.xdr.txt` trigger.

### 2.10 `AuditChainBanner & AuditEventTable`
- **Data Inputs:** `chainIntegrity: { valid: boolean; brokenAtSeq?: number; reason?: string }`, `events: AuditEventDto[]`.
- **Display:** Banner showing green `SHA-256 Chain Intact (N events)` or red `Chain Integrity Broken at seq #<brokenAtSeq>` (`reason`), above chronological table (`seq`, timestamp, `eventType`, `actor`, expandable JSON `payload`, truncated `prevEventHash -> eventHash`).
