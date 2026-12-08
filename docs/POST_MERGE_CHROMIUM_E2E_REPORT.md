# Soroban Quorum — Post-Merge Chromium WebAuthn CDP E2E Report

**Date:** 2026-12-08  
**Merged PR #54 Commit Tested:** `826d90f742400c2b436c185582a5cf0449e60087` (on `origin/main` as squash commit `518462e`)  
**Worktree:** `/tmp/soroban-quorum-wireframe-audit` (`soroban-quorum-client/` & `soroban-quorum-server/`)

---

## 1. Browser & Playwright Environment

- **Playwright Version:** `1.65.2` (`@playwright/test`)
- **System Chrome Detected (`playwright.config.ts` `channel: "chrome"`):** `Google Chrome 153.0.8010.47` (`/usr/bin/google-chrome`)
- **Playwright Chromium Binary Installed:** `159.0.8154.6` (`chromium_headless_shell-1255` via `pnpm exec playwright install chromium`)

---

## 2. Environment Configuration

Executed `pnpm test:e2e` with local development PostgreSQL 16 (`soroban-quorum-postgres` on port `5437`) and `playwright.config.ts` webServer processes:

- **Backend Harness:** `soroban-quorum-server/tests/e2e/e2e-backend-harness.ts` listening on `http://127.0.0.1:3101` (with mock RPC metadata server on `http://127.0.0.1:3102`, `WEBAUTHN_RP_ID=localhost`, `WEBAUTHN_ALLOWED_ORIGINS=http://localhost:5174`, `corsOrigins=["http://localhost:5174"]`, and in-memory/test operator bearer token).
- **Frontend Server:** Vite dev server on `http://localhost:5174` with `VITE_API_BASE_URL=http://localhost:3101`.
- **Database:** Local PostgreSQL 16 (`localhost:5437`, Drizzle migrations applied at harness startup).

---

## 3. Test Cases Executed & Counts

- **Spec File:** `soroban-quorum-client/tests/e2e/webauthn-e2e.spec.ts`
- **Test Case:** `completes real browser WebAuthn preimage-v1 signing ceremony via CDP virtual authenticator`
- **Total:** `1` executed · **`1` passed** (`9.6s` test duration, `40.7s` total run, exit code `0`) · **`0` failed** · **`0` skipped**

---

## 4. Actual WebAuthn Verification Evidence

Observed live HTTP & CDP execution during `pnpm test:e2e`:

1. **CDP Virtual Authenticator:** Enabled `WebAuthn.enable` and attached a `ctap2` / `internal` virtual authenticator (`hasResidentKey: true`, `hasUserVerification: true`, `isUserVerified: true`).
2. **Operator Session Setup:** Navigated to `/settings`, saved the in-memory Operator Bearer Token (`Active (...)` visible).
3. **Passkey Registration (`navigator.credentials.create`):** Generated a real P-256 ECDSA credential (`04...` 65-byte uncompressed public key + `credentialIdBase64Url`) in the browser virtual authenticator.
4. **Live Backend Persistence:**
   - `POST /v1/smart-accounts` -> `201 Created` (`157ms`)
   - `POST /v1/signing-requests` -> `201 Created` (`226ms`)
   - `GET /v1/signing-requests/b68c3a9e-996d-49ed-a814-bf9054a4122d` -> `200 OK`
5. **WebAuthn Signing Ceremony (`navigator.credentials.get`):** Triggered the WebAuthn assertion in the real Chromium/Chrome DOM against the frozen `authDigestHex` challenge and submitted to `POST /v1/signing-requests/b68c3a9e-996d-49ed-a814-bf9054a4122d/signatures` -> **`200 OK`** (`172ms`), passing full backend `origin`, `rpIdHash`, `UP`/`UV`, and low-S ECDSA P-256 verification.

---

## 5. Outstanding Defects

- **None.** No defects discovered during post-merge Chromium WebAuthn CDP E2E execution.
