# User Flow — WebAuthn / Passkey Signing (`WEBAUTHN_EXTERNAL`)

**Last Updated:** 2026-11-30  
**Status:** Design Flow Specification (Browser DOM Execution Unverified in Phase 1)  
**Related Pages:** [Page 11](../PAGE_INVENTORY.md#page-11--webauthn--passkey-signing-interface-webauthn_external), [Mobile Wireframe 08](../wireframes/08-mobile-signing-session.svg)

---

## 1. Critical Security Context

OpenZeppelin's on-chain `webauthn.rs` verifier omits `origin` and `rpIdHash` checks. Soroban Quorum enforces `WEBAUTHN_RP_ID`, `WEBAUTHN_ALLOWED_ORIGINS`, `challenge === base64url(authDigest)`, `UP` (`0x01`), `UV` (`0x04`), backup bit consistency, and low-S ECDSA P-256 verification off-chain (`src/integrations/stellar/signature-verifier.ts`) before persisting any proof.

---

## 2. Happy Path: Browser / Mobile Passkey Approval (Planned Phase 1.5)

1. Co-signer opens `/requests/:requestId/sessions/:sessionId` (desktop or mobile phone) and chooses **Passkey (`WebAuthn`)**.
2. UI checks registered `WEBAUTHN_EXTERNAL` participants and displays current `window.location.origin` alongside `authDigestHex`.
3. Co-signer selects their passkey identity and clicks **Approve with Passkey** (`PasskeyCeremonyModal` opens, background polling pauses).
4. Client converts 32-byte `authDigestHex` into `ArrayBuffer` challenge and invokes `navigator.credentials.get({ publicKey: { challenge, userVerification: "required" } })` *(or scoped `allowCredentials` if credential ID is stored — see [OPD-06](../../OPEN_PRODUCT_DECISIONS.md#opd-06--webauthn-publickeyhex-storage-width-pubkey65--credentialid))*.
5. Browser/OS presents `TouchID` / `FaceID` / hardware key prompt.
6. Client base64url-encodes `response.authenticatorData`, `response.clientDataJSON`, and `response.signature`, then submits `POST /v1/signing-requests/:id/signatures` with `{ signerType: "WEBAUTHN_EXTERNAL", verifierAddress, publicKeyHex, authenticatorDataBase64Url, clientDataJsonBase64Url, signatureBase64Url, expectedFrozenContextHash, sessionId }`.
7. Server normalizes high-S -> low-S if present, verifies `origin`/`rpIdHash`/`challenge`/P-256 signature, stores proof, and updates quorum (`200`).

---

## 3. Error & Recovery Flows

- **Insecure Origin / `NotAllowedError`:** Browser blocks WebAuthn over plain HTTP on non-localhost domains; UI surfaces `"Passkey signing requires HTTPS matching WEBAUTHN_RP_ID"`.
- **Origin or `rpIdHash` Rejected (`422`):** User accessed UI from an unlisted origin (`CORS`/proxy mismatch); UI displays `window.location.origin` and instructs opening canonical deployment URL.
- **User Cancelled Browser Prompt:** Modal closes safely without mutating state; co-signer can immediately retry.
- **Advanced / Debug Manual Assertion Panel:** Collapsed toggle lets developers paste raw base64url assertion fields manually if testing external hardware/CLI harnesses.
