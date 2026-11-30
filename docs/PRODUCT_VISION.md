# Soroban Quorum — Product Vision

**Last Updated:** 2026-11-30  
**Status:** Active Vision Document  
**Scope:** Product mission, positioning, principles, boundaries, and multi-phase trajectory

---

## 1. Purpose

This document defines why Soroban Quorum exists, who it serves, how it is positioned relative to existing Stellar tooling, and the invariants that govern its architecture across Phase 1 and future phases.

---

## 2. What Soroban Quorum Is

**Soroban Quorum** is a self-hosted, zero-custody operational coordination platform for **Stellar Soroban smart accounts** (`OpenZeppelin stellar-accounts`) and governance operations.

It enables distributed teams, protocol signers, and treasury operators to coordinate **asynchronous multi-party Soroban authorization (`CAP-71`)** across heterogeneous signer types (`Ed25519 External`, `Delegated G...` accounts, and same-domain `WebAuthn P-256` passkeys), inspect wallet-mutation risks before signing, re-simulate against live Soroban RPC with a fresh fee-payer sequence, and maintain a tamper-evident audit trail.

---

## 3. The Problem It Solves

Deploying smart-account policies on Soroban (threshold rules, role policies, delegated signers, passkeys) introduces operational friction that existing client SDKs and classic Stellar multisig tools do not address:

1. **Synchronous Co-Signing Lock-In:** Existing client-side libraries (such as `@stellar/smart-account-kit`) collect multi-signer approvals inside volatile browser memory during a single user session, or require operators to pass base64 `SorobanAuthorizationEntry` XDR strings manually over chat.
2. **Protocol & Cryptography Subtlety (`CAP-71` & Dual Digest Schemes):** Multi-party signing fails silently or traps on-chain unless all signers agree on the exact immutable context: `ADDRESS_V2` preimages (`buildAuthorizationEntryPreimage`), `legacy-concat` (`v0.7.3`) vs. `preimage-v1` (`v0.8.0+`) digest computation, Soroban host-order `ScMap` key sorting (`compareScVal`), and off-chain WebAuthn `origin` / `rpIdHash` verification (deliberately omitted by OpenZeppelin's on-chain `webauthn.rs`).
3. **Outer Sequence Drift vs. Inner Authorization Stability:** When a co-signing round spans minutes or hours, the proposer's outer Stellar account sequence number or resource fee estimate changes. Without cleanly separating inner Soroban `SorobanAuthorizationEntry` signatures from outer transaction envelope assembly (`resimulateAndAssemble`), signatures are lost or transactions fail submission.
4. **Future Timelock Governance Opacity (Phase 2):** On-chain `TimelockController` contracts store only `operation_id -> ready_ledger`, hiding human-readable calldata, predecessor DAGs, and authorization readiness.

---

## 4. Why This Problem Matters

- **Security:** Blind-signing raw XDR payloads or copying XDR snippets across Slack/Telegram increases phishing and parameter-substitution risk—especially for smart-account policy mutations (`upgrade`, `add_signer`, `add_context_rule`).
- **Operational Reliability:** Teams using mixed hardware keys, Stellar wallets (`G...`), and passkeys across time zones need deterministic persistence, ledger-expiration monitoring, and WASM-upgrade invalidation without surrendering private keys to a third-party SaaS custodian.
- **Sovereignty:** Institutional and protocol teams require self-hosted infrastructure (Node.js + PostgreSQL + Docker) that stores **zero private keys**.

---

## 5. Target Users

Detailed role profiles appear in [USER_PERSONAS.md](./USER_PERSONAS.md). Core roles include:
- **Smart-Account Owner** — defines on-chain signer policies and registers smart accounts for team coordination.
- **Transaction Proposer** — builds/simulates contract invocations and freezes signing requests for co-signers.
- **Required Co-Signer** — reviews decoded context and signs independently across sessions via Ed25519 key, Stellar `G...` wallet, or passkey.
- **Treasury / Security Operator** — verifies threshold completion, inspects wallet-mutation flags and audit hash chains, re-simulates, and submits transactions.
- **Technical Administrator** — deploys and operates the self-hosted server, PostgreSQL database, worker, and web console.

---

## 6. Product Positioning

| Alternative | Focus | Difference vs. Soroban Quorum |
|---|---|---|
| `@stellar/smart-account-kit` | Client library for interactive single-session passkey/signer flows | Stateful single-browser library; lacks persistent multi-session database coordination, audit hash chain, or expiration/drift monitoring |
| Classic Stellar Transaction Coordination (`txrep` / XDR tools) | Outer Stellar `TransactionEnvelope` multi-sig (`manageData`, `payment`, classic threshold accounts) | Designed for classic `G...` account signatures, not nested Soroban `CAP-71` `AuthPayload` host-sorted `ScMap`s or `ADDRESS_V2` preimages |
| Third-Party Hosted Multisig SaaS | Custodial or vendor-hosted approval UIs | Introduces external vendor dependency and telemetry exposure; Soroban Quorum is 100% self-hosted and zero-custody |
| Network-Wide Indexers (Mercury / Hubble) | Full historical ledger indexing across all contracts | Broad chain indexing infrastructure; Soroban Quorum intentionally tracks explicitly registered smart accounts and active coordination state |

---

## 7. Product Principles

1. **Zero Private-Key Custody:** Never store `S...` secret seeds, mnemonics, or private WebAuthn keys in PostgreSQL or backend config (optional OpenZeppelin Relayer API key is strictly an HTTP bearer credential, redacted from logs).
2. **Frozen Authorization Context First:** Commit every signature-sensitive input (`networkPassphrase`, `contractId`, `rootInvocationXdr`, `nonce`, `signatureExpirationLedger`, `contextRuleIds`, `authDigestScheme`) into a SHA-256 `frozen_context_hash` before collecting any signature.
3. **Zero-Trust Verification & Assembly:** Never trust client booleans or cached DB flags; cryptographically re-verify every stored signature inside transactional database locks before assembling final XDR.
4. **Explicit Risk Visibility:** Highlight privileged smart-account self-mutations (`WALLET_MUTATION_FUNCTIONS`) rather than treating them identically to routine token transfers.
5. **Conservative Protocol Grounding:** Mirror exact Soroban host behavior (`compareScVal`, low-S P-256 normalization, `CAP-71` preimages) and explicitly surface unverified/out-of-scope boundaries.

---

## 8. What Soroban Quorum Is Not

- **Not a key vault or custodial signer.**
- **Not a cross-domain passkey provider** (`webauthn` assertions are bound to the deployment's `WEBAUTHN_RP_ID` and `WEBAUTHN_ALLOWED_ORIGINS`).
- **Not a global Soroban blockchain indexer** (no Schema-2 global account discovery crawler).
- **Not an on-chain policy engine replacement** (final authorization rules such as `SimpleThreshold`, `WeightedThreshold`, and `SpendingLimit` are enforced on-chain by Soroban; off-chain verification proves signer authenticity and request completeness).

---

## 9. Long-Term Direction

1. **Phase 1 Completion (Current Track):** Harden asynchronous co-signing (fixing identified worker/lifecycle edge cases), complete the multi-page operator Web Console (`soroban-quorum-client`), wire live browser WebAuthn & Freighter/Varial SEP-43 wallet signing, verify with Playwright, and publish MVP v0.1.0.
2. **Phase 2 — Timelock Operations:** Layer `TimelockController` registration, event+storage hybrid tracking, predecessor DAG visualization, calldata hash verification, and self-administered timelock execution proposals cleanly onto the existing backend core.
3. **Post-Phase 2 Future:** Re-evaluate `SocialRecovery` monitoring once `stellar-accounts 0.9.0` stabilizes on `crates.io`, plus optional operator authentication / RBAC ([OPD-01](./OPEN_PRODUCT_DECISIONS.md#opd-01--authentication-access-control-and-audit-attribution)).
