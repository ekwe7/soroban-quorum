# Soroban Quorum — Engineering Diagrams Index

**Last Updated:** 2026-11-30  
**Status:** Complete Black & White PNG Diagram Suite (`8` Diagrams)  
**Scope:** Database ER, Use Cases, Domain Model, Backend Architecture & Protocol Sequences

> All standalone Mermaid (`.mmd`) diagram files have been removed and replaced by crisp, strictly black-and-white (`#000000` ink on `#FFFFFF` white background) PNG diagrams rendered in [`png/`](./png/).

---

## 1. Black & White PNG Diagram Catalogue (`png/`)

| # | Diagram | Target Spec | Format | Scope |
|---|---|---|---|---|
| `1` | [erd-database.png](./png/erd-database.png) | Database Schema | PNG (B&W) | Exact `8` domain tables + `_quorum_migrations` & foreign keys |
| `2` | [use-case-diagram.png](./png/use-case-diagram.png) | Actors & Use Cases | PNG (B&W) | Primary roles (`P-01`..`P-04`), external Soroban systems, Phase 1 vs planned boundary |
| `3` | [class-domain-model.png](./png/class-domain-model.png) | Domain Model | PNG (B&W) | Core persistent entities, multiplicities, compositions & domain enumerations |
| `4` | [class-backend-architecture.png](./png/class-backend-architecture.png) | Backend Services | PNG (B&W) | Modular monolith classes inside `soroban-quorum-server/src/` |
| `5` | [sequence-async-cosigning.png](./png/sequence-async-cosigning.png) | Async Co-Signing | PNG (B&W) | Cross-session signature collection, quorum promotion & submission |
| `6` | [sequence-signing-request-creation.png](./png/sequence-signing-request-creation.png) | Request Creation | PNG (B&W) | `POST /v1/signing-requests` simulation, wallet-mutation guard & SHA-256 freeze |
| `7` | [sequence-signing-methods.png](./png/sequence-signing-methods.png) | Signer Verification | PNG (B&W) | `POST /v1/signing-requests/:id/signatures` (`ED25519_EXTERNAL`, `DELEGATED_G`, `WEBAUTHN_EXTERNAL`) |
| `8` | [sequence-assembly-resim-submit.png](./png/sequence-assembly-resim-submit.png) | Assembly & Submission | PNG (B&W) | Zero-trust `/assemble`, fresh fee-payer `/resimulate`, and `/submit` (`RPC` / `RELAYER`) |

---

## 2. Diagram Previews

### Database Entity-Relationship Diagram (ERD)
![Database ERD](./png/erd-database.png)

### UML Use-Case Diagram
![UML Use-Case Diagram](./png/use-case-diagram.png)

### UML Domain Model Class Diagram
![Domain Model Class Diagram](./png/class-domain-model.png)

### Backend Services & Class Relationships Diagram
![Backend Architecture Class Diagram](./png/class-backend-architecture.png)

### Asynchronous Multi-Session Co-Signing Sequence
![Asynchronous Multi-Session Co-Signing Sequence](./png/sequence-async-cosigning.png)

### Signing Request Creation & Context Freezing Sequence
![Signing Request Creation Sequence](./png/sequence-signing-request-creation.png)

### Heterogeneous Signer Verification Sequence
![Heterogeneous Signer Verification Sequence](./png/sequence-signing-methods.png)

### Zero-Trust Assembly, Re-Simulation & Submission Sequence
![Assembly, Re-Simulation and Submission Sequence](./png/sequence-assembly-resim-submit.png)
