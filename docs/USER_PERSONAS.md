# Soroban Quorum — User Personas

**Last Updated:** 2026-11-30  
**Status:** Domain Hypotheses (Not Validated Through Customer Interviews)  
**Scope:** Target roles interacting with Soroban Quorum in Phase 1

---

## 1. Purpose

This document defines the user roles ("personas") Soroban Quorum is designed to serve.

> [!NOTE]
> These personas are **engineering and domain-analysis hypotheses** derived from Soroban `SmartAccount` operations and the technical validation studies (`stellar_soroban_quorum_technical_validation_2026-11-30/`). **They have NOT been validated through customer interviews or field studies.**

---

## 2. Persona Inventory

### P-01 — Smart-Account Owner
- **Role Summary:** Protocol founder, DAO lead, or entity controller who deploys and configures OpenZeppelin `SmartAccount` contracts and their initial `ContextRule` / verifier policies.
- **Technical Fluency:** High Stellar/Soroban familiarity; understands contract IDs (`C...`), signer verifiers, and WASM versions (`v0.7.3` vs `v0.8.0+`).
- **Primary Goals in Soroban Quorum:**
  - Register deployed `SmartAccount` contracts cleanly with verified digest schemes (`preimage-v1` vs `legacy-concat`).
  - Ensure privileged wallet upgrades (`upgrade`, `add_signer`, `remove_signer`) cannot slip through co-signing unnoticed.
- **Key Frustrations:** Manual tracking of contract upgrades invalidating pending approvals; mismatch between on-chain WASM digest scheme and off-chain signing scripts.

### P-02 — Transaction Proposer
- **Role Summary:** Smart-contract developer, protocol engineer, or ops specialist who prepares a Soroban invocation (e.g., treasury transfer, contract admin call, policy update) and initiates co-signing.
- **Technical Fluency:** High; comfortable using Stellar CLI or dApp builders to generate `simulatedTransactionXdr` or `hostFunctionXdr` + `authEntryXdrs`.
- **Primary Goals in Soroban Quorum:**
  - Create a tamper-proof `SigningRequest` with exact `contextRuleIds`, expiration ledger buffer, threshold, and expected participants.
  - Share a clean reference/session link with distributed co-signers without juggling XDR files in chat.
- **Key Frustrations:** Co-signer signatures becoming useless when fee-payer sequence numbers advance or a participant uses the wrong context rule or nonce.

### P-03 — Required Co-Signer
- **Role Summary:** Executive, multisig council member, or advisor holding one credential registered on the SmartAccount (a hardware/CLI `Ed25519` key, a `G...` wallet such as Freighter/Varial, or a browser/phone `WebAuthn` passkey).
- **Technical Fluency:** Mixed (from CLI engineers to non-developer council signers using mobile passkeys or browser wallets).
- **Primary Goals in Soroban Quorum:**
  - Understand *what* contract and function they are authorizing—especially whether it modifies SmartAccount policies/signers.
  - Inspect remaining ledger time before expiration, review current co-signer progress, sign once with their preferred credential, and see immediate cryptographic verification feedback.
- **Key Frustrations:** Confusing raw XDR blobs, needing all signers online simultaneously in one browser tab, silent failures on expiration or wrong origin/rpId.

### P-04 — Treasury / Security Operator
- **Role Summary:** Operations lead or security engineer responsible for closing finalized requests: inspecting quorum readiness, re-simulating with a live fee-payer `G...` account, broadcasting the transaction (or triggering a Relayer), and verifying audit records.
- **Technical Fluency:** Medium-High; reads transaction hashes, ledger numbers, resource fees, and audit chains.
- **Primary Goals in Soroban Quorum:**
  - Confirm quorum is mathematically verified (not merely claimed) before spending fees.
  - Re-simulate cleanly when hours have passed since initial creation, submit via RPC or Relayer, and confirm ledger finality.
  - Verify audit chain integrity (`chainIntegrity.valid`) for compliance/post-mortem review.
- **Key Frustrations:** `FAILED` or `TIMEOUT` transactions leaving ambiguous state; audit logs that can be edited silently in the database.

### P-05 — Technical Administrator
- **Role Summary:** DevOps / infrastructure engineer self-hosting Soroban Quorum inside a team's Docker/VPS/VPN environment.
- **Technical Fluency:** High (Docker Compose, PostgreSQL, reverse proxy TLS, Node.js env configuration).
- **Primary Goals in Soroban Quorum:**
  - Run PostgreSQL (`infrastructure/docker-compose.yml`), backend API/worker (`soroban-quorum-server/`), and frontend console (`soroban-quorum-client/`) cleanly with minimal operational overhead.
  - Guarantee TLS termination for `WebAuthn` `rpId`, lock down network access (given zero built-in API auth in Phase 1 — [OPD-01](./OPEN_PRODUCT_DECISIONS.md#opd-01--authentication-access-control-and-audit-attribution)), confirm `/ready`, and back up Postgres.
- **Key Frustrations:** Secret leaks in logs, port collisions (addressed via port `5437` default), unclear migration status.
