# Soroban Quorum — Project Overview

**Soroban Quorum** is an independent, self-hosted operational coordination platform for Stellar smart accounts (`OpenZeppelin stellar-accounts`) and governance operations (`TimelockController`).

## Why Soroban Quorum Exists

Teams deploying OpenZeppelin `SmartAccount` contracts on Soroban face three verified operational gaps validated in [`stellar_soroban_quorum_technical_validation_2026-11-30/`](../stellar_soroban_quorum_technical_validation_2026-11-30/):

1. **Synchronous Co-Signing Lock-In:** Existing client SDKs (`stellar/smart-account-kit`) collect multi-signer approvals inside volatile browser memory during a single session or rely on manual copy-pasting of base64 `SorobanAuthorizationEntry` XDR strings.
2. **Protocol 27 (`CAP-71`) & Dual-Digest Complexity:** Co-signing requires strict consistency across `ADDRESS_V2` preimages, `legacy-concat` (`v0.7.3` & earlier) vs `preimage-v1` (`v0.8.0+`) digest computation, Soroban host-order `ScMap` canonical sorting, nested `Delegated (G...)` authorization entries, and off-chain WebAuthn `origin`/`rpIdHash` verification (which `webauthn.rs` intentionally omits on-chain).
3. **Timelock Visibility Gap (Phase 2):** `TimelockController` stores only `operation_id -> ready_ledger` (`TimelockStorageKey`) with zero calldata on-chain.

## Locked MVP Boundary (Option A Narrow MVP)

- **Included in MVP:**
  - **Module A — Asynchronous Co-Signing (Phase 1 vertical slice + hardening):** Explicit `SmartAccount` contract registration, signing request creation & context freezing, persistent signing sessions, partial Ed25519 / Delegated (`G...`) / same-`rpId` WebAuthn signature verification & collection, canonical `AuthPayload` assembly, live Soroban RPC `resimulateAndAssemble`, optional OpenZeppelin Relayer Channels submission, and tamper-evident audit logging.
  - **Module B — Timelock Operations (Phase 2):** Explicit `TimelockController` registration, event+storage hybrid tracking, predecessor dependency DAG, manual `keccak256`-verified calldata import, and `CustomAccountInterface::__check_auth` self-administration.
- **Explicitly Excluded:**
  - Full network-wide Schema-2 global wallet discovery / Mercury replacement.
  - `SocialRecovery` security watchdog (deferred until `stellar-accounts 0.9.0` is published on `crates.io`).
  - Custodial private-key storage, seed management, or browser-cross-domain passkey federation.

## Project Components

- [`soroban-quorum-server/`](../soroban-quorum-server) — Standalone TypeScript/Fastify backend API, background expiration/drift worker, Drizzle PostgreSQL schema & migrations, and Soroban XDR/RPC/verifier core.
- [`soroban-quorum-client/`](../soroban-quorum-client) — Standalone React + Vite operator dashboard communicating with the backend over HTTP REST.
- [`infrastructure/docker-compose.yml`](../infrastructure/docker-compose.yml) — Containerised PostgreSQL 16 service (`POSTGRES_PORT=5437`).
