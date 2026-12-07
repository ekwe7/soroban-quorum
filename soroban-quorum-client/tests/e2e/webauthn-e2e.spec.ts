import { expect, test } from "@playwright/test";

const API_BASE = "http://localhost:3101";
const RPC_BASE = "http://127.0.0.1:3102";
const OPERATOR_TOKEN = "e2e-operator-secret-token-2026";

test("completes real browser WebAuthn preimage-v1 signing ceremony via CDP virtual authenticator", async ({
  page,
}) => {
  const cdp = await page.context().newCDPSession(page);
  await cdp.send("WebAuthn.enable");
  await cdp.send("WebAuthn.addVirtualAuthenticator", {
    options: {
      protocol: "ctap2",
      transport: "internal",
      hasResidentKey: true,
      hasUserVerification: true,
      isUserVerified: true,
    },
  });

  await page.goto("/settings");
  await page.getByLabel("Operator Bearer Token").fill(OPERATOR_TOKEN);
  await page.getByRole("button", { name: "Save Session Credentials" }).click();
  await expect(page.getByText(/Active \(/)).toBeVisible();

  // Create a real P-256 passkey credential in the browser's CDP virtual authenticator
  const passkey = await page.evaluate(async () => {
    const challenge = new Uint8Array(32).fill(0x42);
    const userId = new Uint8Array(16).fill(0x11);
    const credential = (await navigator.credentials.create({
      publicKey: {
        rp: { id: "localhost", name: "Soroban Quorum E2E" },
        user: { id: userId, name: "e2e-signer", displayName: "E2E Signer" },
        challenge,
        pubKeyCredParams: [{ type: "public-key", alg: -7 }],
        authenticatorSelection: {
          authenticatorAttachment: "platform",
          residentKey: "required",
          requireResidentKey: true,
          userVerification: "required",
        },
      },
    })) as PublicKeyCredential;

    const attestation = credential.response as AuthenticatorAttestationResponse;
    const spki = new Uint8Array(attestation.getPublicKey()!);
    const uncompressed65 = spki.slice(-65);
    const publicKeyHex = Array.from(uncompressed65)
      .map((b) => b.toString(16).padStart(2, "0"))
      .join("");
    const rawIdBytes = new Uint8Array(credential.rawId);
    const credentialIdBase64Url = btoa(String.fromCharCode(...rawIdBytes))
      .replace(/\+/g, "-")
      .replace(/\//g, "_")
      .replace(/=+$/g, "");

    return { publicKeyHex, credentialIdBase64Url };
  });

  expect(passkey.publicKeyHex).toMatch(/^04[0-9a-f]{128}$/);

  // Register SmartAccount + SigningRequest via live Fastify API
  const metaRes = await fetch(`${RPC_BASE}/contract-id`);
  expect(metaRes.ok).toBe(true);
  const { contractId, hostFunctionXdr, authEntryXdr } = (await metaRes.json()) as {
    contractId: string;
    hostFunctionXdr: string;
    authEntryXdr: string;
  };

  const uniqueSuffix = globalThis.crypto.randomUUID().slice(0, 8);
  const signersJson = [
    {
      id: "passkey-1",
      type: "WEBAUTHN",
      label: "E2E Passkey",
      publicKeyHex: passkey.publicKeyHex,
      credentialIdBase64Url: passkey.credentialIdBase64Url,
    },
  ];
  const accountRes = await fetch(`${API_BASE}/v1/smart-accounts`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${OPERATOR_TOKEN}`,
    },
    body: JSON.stringify({
      contractId,
      label: `E2E WebAuthn Account ${uniqueSuffix}`,
      networkPassphrase: "Test SDF Network ; September 2015",
      wasmHash: "e".repeat(64),
      authDigestScheme: "preimage-v1",
      signersJson,
      thresholdPolicyJson: { threshold: 1 },
    }),
  });

  let accountId: string;
  if (accountRes.status === 201) {
    accountId = ((await accountRes.json()) as { id: string }).id;
  } else if (accountRes.status === 409) {
    const listRes = await fetch(`${API_BASE}/v1/smart-accounts`, {
      headers: { Authorization: `Bearer ${OPERATOR_TOKEN}` },
    });
    const listBody = (await listRes.json()) as {
      smartAccounts: Array<{ id: string; contractId: string }>;
    };
    const existing = listBody.smartAccounts.find((a) => a.contractId === contractId);
    expect(existing).toBeDefined();
    accountId = existing!.id;
    const patchRes = await fetch(`${API_BASE}/v1/smart-accounts/${accountId}`, {
      method: "PATCH",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${OPERATOR_TOKEN}`,
      },
      body: JSON.stringify({ signersJson }),
    });
    expect(patchRes.ok).toBe(true);
  } else {
    throw new Error(
      `Unexpected /v1/smart-accounts status ${accountRes.status}: ${await accountRes.text()}`,
    );
  }

  const reqRes = await fetch(`${API_BASE}/v1/signing-requests`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${OPERATOR_TOKEN}`,
    },
    body: JSON.stringify({
      smartAccountId: accountId,
      title: `E2E WebAuthn Ceremony ${uniqueSuffix}`,
      requiredThreshold: 1,
      contextRuleIds: [0],
      hostFunctionXdr,
      authEntryXdrs: [authEntryXdr],
      participants: [
        {
          signerType: "WEBAUTHN_EXTERNAL",
          signerLabel: "E2E Passkey Signer",
          verifierAddress: contractId,
          publicKeyHex: passkey.publicKeyHex,
          credentialIdBase64Url: passkey.credentialIdBase64Url,
        },
      ],
    }),
  });
  expect(reqRes.status).toBe(201);
  const createdReq = (await reqRes.json()) as {
    id: string;
    sessions?: Array<{ id: string }>;
  };

  let sessionId = createdReq.sessions?.[0]?.id;
  if (!sessionId) {
    const sessRes = await fetch(`${API_BASE}/v1/signing-requests/${createdReq.id}/sessions`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${OPERATOR_TOKEN}`,
      },
      body: JSON.stringify({ createdBy: "e2e-runner" }),
    });
    expect(sessRes.status).toBe(201);
    sessionId = ((await sessRes.json()) as { id: string }).id;
  }

  // Navigate to SigningSessionPage and set operator Bearer token in React memory
  await page.goto(`/requests/${createdReq.id}/sessions/${sessionId}`);
  await page.getByRole("button", { name: /Configure operator authentication token/i }).click();
  await page.getByLabel("Operator Bearer Token").fill(OPERATOR_TOKEN);
  await page.getByRole("button", { name: /Save Credentials/i }).click();

  await page.getByRole("tab", { name: /WebAuthn Passkey/i }).click();
  await expect(page.getByText(/WebAuthn Challenge \(authDigestHex\)/i)).toBeVisible();

  const [signatureResponse] = await Promise.all([
    page.waitForResponse(
      (res) =>
        res.url().includes(`/v1/signing-requests/${createdReq.id}/signatures`) &&
        res.request().method() === "POST",
    ),
    page.getByRole("button", { name: /Sign with Passkey/i }).click(),
  ]);

  expect(signatureResponse.status()).toBe(200);
  const signedRequest = (await signatureResponse.json()) as {
    status: string;
    verifiedSignatureCount: number;
  };
  expect(signedRequest.status).toBe("READY");
  expect(signedRequest.verifiedSignatureCount).toBe(1);
  await expect(page.getByText(/1\s*\/\s*1/)).toBeVisible();
});
