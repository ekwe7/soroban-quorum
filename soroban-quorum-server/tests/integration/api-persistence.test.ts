import crypto from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  Address,
  Keypair,
  Networks,
  Operation,
  StrKey,
  TransactionBuilder,
  xdr,
} from "@stellar/stellar-sdk";
import { loadConfig } from "../../src/config/index.js";
import {
  asc,
  collectedSignatures,
  createDatabase,
  eq,
  runMigrations,
  signingRequests,
  signingSessions,
  smartAccounts,
  transactionAttempts,
  verifyAuditChain,
  auditEvents,
  type DatabaseConnection,
} from "../../src/database/index.js";
import {
  buildDelegatedAuthEntry,
  computeEntryAuthDigest,
  normalizeP256SignatureToLowS,
  signDelegatedAuthEntryWithKeypair,
  StellarRpcClient,
  toBase64Url,
} from "../../src/integrations/stellar/index.js";
import { buildApp } from "../../src/app.js";
import { OpenZeppelinRelayerClient } from "../../src/integrations/openzeppelin/index.js";
import { runWorkerTick } from "../../src/workers/expiration-worker.js";

const SAMPLE_ACCOUNT_C = StrKey.encodeContract(Buffer.alloc(32, 0x33));
const SAMPLE_TARGET_C = StrKey.encodeContract(Buffer.alloc(32, 0x44));
const ED25519_VERIFIER_C = "CAAVTMCBXEIBPR64EAASKFXERVPYFZA2JYP5A3BG6PESWEFUJX5IHKN4";
const WEBAUTHN_VERIFIER_C = "CC7EKIHQP3TN4CARQDND6CEOY2UXLWWC2X5GHTD5NLAT7BG5GPZIOM3F";
const V08_WASM_HASH = "c514d35ea67eaea9bfc1fb3327854c0c06111bc1ddebd4fe217c504c1004b9e1";

function buildSimulatedTxXdr(
  contractId: string,
  expirationLedger: number,
  fnName = "transfer",
): string {
  const src = Keypair.random();
  const entry = new xdr.SorobanAuthorizationEntry({
    credentials: xdr.SorobanCredentials.sorobanCredentialsAddressV2(
      new xdr.SorobanAddressCredentials({
        address: Address.fromString(contractId).toScAddress(),
        nonce: xdr.Int64.fromString("424242"),
        signatureExpirationLedger: expirationLedger,
        signature: xdr.ScVal.scvVoid(),
      }),
    ),
    rootInvocation: new xdr.SorobanAuthorizedInvocation({
      function: xdr.SorobanAuthorizedFunction.sorobanAuthorizedFunctionTypeContractFn(
        new xdr.InvokeContractArgs({
          contractAddress: Address.fromString(
            fnName === "transfer" ? SAMPLE_TARGET_C : contractId,
          ).toScAddress(),
          functionName: fnName,
          args: fnName === "transfer" ? [xdr.ScVal.scvU32(100)] : [],
        }),
      ),
      subInvocations: [],
    }),
  });

  const tx = new TransactionBuilder(
    {
      accountId: () => src.publicKey(),
      sequenceNumber: () => "1",
      incrementSequenceNumber: () => {},
    },
    { fee: "100", networkPassphrase: Networks.TESTNET },
  )
    .addOperation(
      Operation.invokeHostFunction({
        func: xdr.HostFunction.hostFunctionTypeInvokeContract(
          new xdr.InvokeContractArgs({
            contractAddress: Address.fromString(
              fnName === "transfer" ? SAMPLE_TARGET_C : contractId,
            ).toScAddress(),
            functionName: fnName,
            args: fnName === "transfer" ? [xdr.ScVal.scvU32(100)] : [],
          }),
        ),
        auth: [entry],
      }),
    )
    .setTimeout(60)
    .build();

  return tx.toXDR();
}

function buildSignedOuterSubmissionTransactionXdr(params: {
  feePayerKeypair: Keypair;
  hostFunctionXdr: string;
  assembledAuthEntryXdrs: string[];
}): string {
  const parsedHostFunction = xdr.HostFunction.fromXDR(params.hostFunctionXdr, "base64");
  const parsedAuthEntries = params.assembledAuthEntryXdrs.map((encodedEntry) =>
    xdr.SorobanAuthorizationEntry.fromXDR(encodedEntry, "base64"),
  );
  const outerTransaction = new TransactionBuilder(
    {
      accountId: () => params.feePayerKeypair.publicKey(),
      sequenceNumber: () => "1",
      incrementSequenceNumber: () => {},
    },
    { fee: "100", networkPassphrase: Networks.TESTNET },
  )
    .addOperation(
      Operation.invokeHostFunction({
        func: parsedHostFunction,
        auth: parsedAuthEntries,
      }),
    )
    .setTimeout(60)
    .build();

  outerTransaction.sign(params.feePayerKeypair);
  return outerTransaction.toXDR();
}

describe("API + PostgreSQL Co-Signing Vertical Slice Integration", () => {
  const cfg = loadConfig();
  let conn: DatabaseConnection;
  let currentLedger = 100_000;
  let liveWasmHash = V08_WASM_HASH;

  beforeAll(async () => {
    await runMigrations(cfg.databaseUrl);
    conn = createDatabase(cfg.databaseUrl);
  });

  afterAll(async () => {
    await conn.pool.end();
  });

  beforeEach(async () => {
    currentLedger = 100_000;
    liveWasmHash = V08_WASM_HASH;
    await conn.db.delete(auditEvents);
    await conn.db.delete(smartAccounts);
  });

  function createRpcHarness(): StellarRpcClient {
    const client = new StellarRpcClient(cfg.sorobanRpcUrl, cfg.stellarNetworkPassphrase);
    client.verifyNetworkPassphrase = async () => {};
    client.getLatestLedgerSequence = async () => currentLedger;
    client.getContractWasmHash = async () => ({
      wasmHashHex: liveWasmHash,
      inferredScheme: "preimage-v1",
    });
    return client;
  }

  it("exposes safe read-only GET /v1/config runtime diagnostics without leaking credentials or internal secrets", async () => {
    const rpcClient = createRpcHarness();

    const defaultConfigApplication = await buildApp({
      config: {
        ...cfg,
        operatorApiToken: undefined,
        relayerUrl: undefined,
        relayerApiKey: undefined,
      },
      db: conn.db,
      rpcClient,
    });

    const defaultConfigResponse = await defaultConfigApplication.inject({
      method: "GET",
      url: "/v1/config",
    });
    expect(defaultConfigResponse.statusCode).toBe(200);
    const defaultConfigBody = defaultConfigResponse.json();
    expect(Object.keys(defaultConfigBody).sort()).toEqual([
      "authExpirationMinBufferLedgers",
      "authRequired",
      "networkPassphrase",
      "relayerConfigured",
      "sorobanRpcUrl",
      "webauthnRpId",
    ]);
    expect(defaultConfigBody).toEqual({
      networkPassphrase: cfg.stellarNetworkPassphrase,
      sorobanRpcUrl: "https://soroban-testnet.stellar.org",
      webauthnRpId: cfg.webauthnRpId,
      authExpirationMinBufferLedgers: cfg.authExpirationMinBufferLedgers,
      relayerConfigured: false,
      authRequired: false,
    });
    await defaultConfigApplication.close();

    const secretOperatorToken = "confidential-operator-bearer-token-2026";
    const secretRelayerApiKey = "confidential-relayer-api-key-2026";
    const internalRelayerEndpoint = "https://private-relayer.internal.local/v1/submit";
    const credentialedRpcUrl =
      "https://rpc-admin:super-secret-rpc-pass@soroban-testnet.stellar.org/v1/rpc?apiKey=secret-query-key";

    const hardenedConfigApplication = await buildApp({
      config: {
        ...cfg,
        databaseUrl: "postgresql://quorum:quorum_dev_password@localhost:5437/soroban_quorum",
        sorobanRpcUrl: credentialedRpcUrl,
        webauthnRpId: "console.quorum.local",
        authExpirationMinBufferLedgers: 240,
        relayerUrl: internalRelayerEndpoint,
        relayerApiKey: secretRelayerApiKey,
        operatorApiToken: secretOperatorToken,
        allowUnauthenticatedProxyMode: false,
      },
      db: conn.db,
      rpcClient,
    });

    // Unauthenticated callers can still inspect GET /v1/config while operator POST routes return 401
    const hardenedConfigResponse = await hardenedConfigApplication.inject({
      method: "GET",
      url: "/v1/config",
    });
    expect(hardenedConfigResponse.statusCode).toBe(200);

    const unauthenticatedWriteResponse = await hardenedConfigApplication.inject({
      method: "POST",
      url: "/v1/smart-accounts",
      payload: { contractId: SAMPLE_ACCOUNT_C, label: "Blocked Unauthenticated Register" },
    });
    expect(unauthenticatedWriteResponse.statusCode).toBe(401);

    const hardenedConfigBody = hardenedConfigResponse.json();
    expect(Object.keys(hardenedConfigBody).sort()).toEqual([
      "authExpirationMinBufferLedgers",
      "authRequired",
      "networkPassphrase",
      "relayerConfigured",
      "sorobanRpcUrl",
      "webauthnRpId",
    ]);
    expect(hardenedConfigBody).toEqual({
      networkPassphrase: cfg.stellarNetworkPassphrase,
      sorobanRpcUrl: "https://soroban-testnet.stellar.org/v1/rpc",
      webauthnRpId: "console.quorum.local",
      authExpirationMinBufferLedgers: 240,
      relayerConfigured: true,
      authRequired: true,
    });

    const rawSerializedResponse = hardenedConfigResponse.body;
    expect(rawSerializedResponse).not.toContain("quorum_dev_password");
    expect(rawSerializedResponse).not.toContain("databaseUrl");
    expect(rawSerializedResponse).not.toContain("DATABASE_URL");
    expect(rawSerializedResponse).not.toContain(secretOperatorToken);
    expect(rawSerializedResponse).not.toContain("operatorApiToken");
    expect(rawSerializedResponse).not.toContain(secretRelayerApiKey);
    expect(rawSerializedResponse).not.toContain("relayerApiKey");
    expect(rawSerializedResponse).not.toContain(internalRelayerEndpoint);
    expect(rawSerializedResponse).not.toContain("relayerUrl");
    expect(rawSerializedResponse).not.toContain("allowUnauthenticatedProxyMode");
    expect(rawSerializedResponse).not.toContain("rpc-admin");
    expect(rawSerializedResponse).not.toContain("super-secret-rpc-pass");
    expect(rawSerializedResponse).not.toContain("secret-query-key");

    await hardenedConfigApplication.close();
  });

  it("persists signing requests, collects heterogeneous signatures across sessions, detects DB tampering, and expires cleanly", async () => {
    const rpcClient = createRpcHarness();
    const app = await buildApp({ config: cfg, db: conn.db, rpcClient });

    const edSigner = Keypair.random();
    const delegatedSigner = Keypair.random();
    const ecPair = crypto.generateKeyPairSync("ec", { namedCurve: "prime256v1" });
    const spki = ecPair.publicKey.export({ format: "der", type: "spki" });
    const webauthnPub65Hex = spki.subarray(spki.length - 65).toString("hex");

    // 1. Health & Register
    const healthRes = await app.inject({ method: "GET", url: "/health" });
    expect(healthRes.statusCode).toBe(200);

    const regRes = await app.inject({
      method: "POST",
      url: "/v1/smart-accounts",
      payload: { contractId: SAMPLE_ACCOUNT_C, label: "Integration Vault" },
    });
    expect(regRes.statusCode).toBe(201);
    const account = regRes.json();
    expect(account.authDigestScheme).toBe("preimage-v1");

    // 2. Wallet mutation guardrail without opt-in
    const mutationTxXdr = buildSimulatedTxXdr(SAMPLE_ACCOUNT_C, 100_500, "add_signer");
    const blockedRes = await app.inject({
      method: "POST",
      url: "/v1/signing-requests",
      payload: {
        smartAccountId: account.id,
        title: "Dangerous Mutation",
        requiredThreshold: 1,
        contextRuleIds: [0],
        simulatedTransactionXdr: mutationTxXdr,
        participants: [
          {
            signerType: "ED25519_EXTERNAL",
            verifierAddress: ED25519_VERIFIER_C,
            publicKeyHex: Buffer.from(edSigner.rawPublicKey()).toString("hex"),
          },
        ],
      },
    });
    expect(blockedRes.statusCode).toBe(400);
    expect(blockedRes.json().error.message).toMatch(/WALLET_MUTATION|add_signer/i);

    // 3. Create valid signing request (2-of-3 mixed signers)
    const txXdr = buildSimulatedTxXdr(SAMPLE_ACCOUNT_C, 100_500, "transfer");
    const reqRes = await app.inject({
      method: "POST",
      url: "/v1/signing-requests",
      payload: {
        smartAccountId: account.id,
        title: "Pay Contractor",
        requiredThreshold: 2,
        contextRuleIds: [0],
        simulatedTransactionXdr: txXdr,
        participants: [
          {
            signerType: "ED25519_EXTERNAL",
            verifierAddress: ED25519_VERIFIER_C,
            publicKeyHex: Buffer.from(edSigner.rawPublicKey()).toString("hex"),
            label: "Signer A (Ed25519)",
          },
          {
            signerType: "WEBAUTHN_EXTERNAL",
            verifierAddress: WEBAUTHN_VERIFIER_C,
            publicKeyHex: webauthnPub65Hex,
            label: "Signer B (Passkey)",
          },
          {
            signerType: "DELEGATED_G",
            accountAddress: delegatedSigner.publicKey(),
            label: "Signer C (Freighter G)",
          },
        ],
      },
    });
    expect(reqRes.statusCode).toBe(201);
    const createdReq = reqRes.json();
    expect(createdReq.status).toBe("OPEN");

    // 4. Reject forged signature / wrong frozen hash
    const edAuthDigest = Buffer.from(createdReq.entries[0].authDigestHex, "hex");
    const validEdSig = edSigner.sign(edAuthDigest);
    const badHashRes = await app.inject({
      method: "POST",
      url: `/v1/signing-requests/${createdReq.id}/signatures`,
      payload: {
        signerType: "ED25519_EXTERNAL",
        expectedFrozenContextHash: "f".repeat(64),
        verifierAddress: ED25519_VERIFIER_C,
        publicKeyHex: Buffer.from(edSigner.rawPublicKey()).toString("hex"),
        signatureHex: Buffer.from(validEdSig).toString("hex"),
      },
    });
    expect(badHashRes.statusCode).toBe(422);

    // 5. Session 1: Ed25519 signature persisted
    const s1 = createdReq.sessions[0].id;
    const sig1Res = await app.inject({
      method: "POST",
      url: `/v1/signing-requests/${createdReq.id}/signatures`,
      payload: {
        signerType: "ED25519_EXTERNAL",
        sessionId: s1,
        expectedFrozenContextHash: createdReq.frozenContextHash,
        verifierAddress: ED25519_VERIFIER_C,
        publicKeyHex: Buffer.from(edSigner.rawPublicKey()).toString("hex"),
        signatureHex: Buffer.from(validEdSig).toString("hex"),
      },
    });
    expect(sig1Res.statusCode).toBe(200);
    expect(sig1Res.json().status).toBe("OPEN");
    expect(sig1Res.json().verifiedSignatureCount).toBe(1);

    // 6. Session 2 (hours later): reload request from Postgres & collect WebAuthn P-256 signature
    currentLedger = 100_250;
    const sess2Res = await app.inject({
      method: "POST",
      url: `/v1/signing-requests/${createdReq.id}/sessions`,
      payload: { createdBy: "signer-b-webauthn" },
    });
    expect(sess2Res.statusCode).toBe(201);
    const session2Id = sess2Res.json().sessionId;
    const reloaded = sess2Res.json().request;
    expect(reloaded.frozenContextHash).toBe(createdReq.frozenContextHash);

    const rpIdHash = crypto.createHash("sha256").update("localhost").digest();
    const authData = Buffer.concat([rpIdHash, Buffer.from([0x05]), Buffer.alloc(4)]);
    const clientData = Buffer.from(
      JSON.stringify({
        type: "webauthn.get",
        challenge: toBase64Url(edAuthDigest),
        origin: "http://localhost:5173",
      }),
      "utf8",
    );
    const clientDataHash = crypto.createHash("sha256").update(clientData).digest();
    const derSig = crypto.sign(
      "sha256",
      Buffer.concat([authData, clientDataHash]),
      ecPair.privateKey,
    );
    const lowS = normalizeP256SignatureToLowS(derSig);

    const sig2Res = await app.inject({
      method: "POST",
      url: `/v1/signing-requests/${createdReq.id}/signatures`,
      payload: {
        signerType: "WEBAUTHN_EXTERNAL",
        sessionId: session2Id,
        expectedFrozenContextHash: reloaded.frozenContextHash,
        verifierAddress: WEBAUTHN_VERIFIER_C,
        publicKeyHex: webauthnPub65Hex,
        authenticatorDataBase64Url: authData.toString("base64url"),
        clientDataJsonBase64Url: clientData.toString("base64url"),
        signatureBase64Url: lowS.toString("base64url"),
      },
    });
    expect(sig2Res.statusCode).toBe(200);
    expect(sig2Res.json().status).toBe("READY");
    expect(sig2Res.json().verifiedSignatureCount).toBe(2);

    // 7. Also collect Delegated G... signature (3rd signer) in Session 3
    const entryXdrObj = xdr.SorobanAuthorizationEntry.fromXDR(
      reloaded.entries[0].unsignedEntryXdr,
      "base64",
    );
    const digestObj = computeEntryAuthDigest(
      Networks.TESTNET,
      entryXdrObj,
      reloaded.entries[0].signatureExpirationLedger,
      reloaded.entries[0].contextRuleIds,
      "preimage-v1",
    );
    const unsignedDelegated = buildDelegatedAuthEntry({
      smartAccountContractId: SAMPLE_ACCOUNT_C,
      delegatedAccountAddress: delegatedSigner.publicKey(),
      delegatedAuthArgs: digestObj.delegatedAuthArgs,
      nonce: xdr.Int64.fromString("88888"),
      signatureExpirationLedger: 100_500,
    });
    const signedDelegated = await signDelegatedAuthEntryWithKeypair({
      entry: unsignedDelegated,
      keypair: delegatedSigner,
      validUntilLedgerSeq: 100_500,
      networkPassphrase: Networks.TESTNET,
    });

    const sig3Res = await app.inject({
      method: "POST",
      url: `/v1/signing-requests/${createdReq.id}/signatures`,
      payload: {
        signerType: "DELEGATED_G",
        sessionId: session2Id,
        expectedFrozenContextHash: reloaded.frozenContextHash,
        accountAddress: delegatedSigner.publicKey(),
        signedAuthEntryXdr: Buffer.from(signedDelegated.toXdr()).toString("base64"),
      },
    });
    expect(sig3Res.statusCode).toBe(200);
    expect(sig3Res.json().verifiedSignatureCount).toBe(3);

    // 8. Assemble canonical AuthPayload + nested Delegated entry
    const assembleRes = await app.inject({
      method: "POST",
      url: `/v1/signing-requests/${createdReq.id}/assemble`,
      payload: { sessionId: session2Id },
    });
    expect(assembleRes.statusCode).toBe(200);
    // Root AuthPayload entry + 1 nested Delegated entry = 2 entries
    expect(assembleRes.json().assembledAuthEntryXdrs).toHaveLength(2);

    // 9. Zero-trust DB tampering check: corrupt Ed25519 signature directly in Postgres
    const sigRows = await conn.db
      .select()
      .from(collectedSignatures)
      .where(eq(collectedSignatures.signingRequestId, createdReq.id));
    const edRow = sigRows.find((r) => r.signerType === "ED25519_EXTERNAL")!;
    await conn.db
      .update(collectedSignatures)
      .set({ signatureHex: "00".repeat(64) })
      .where(eq(collectedSignatures.id, edRow.id));

    const tamperedAssembleRes = await app.inject({
      method: "POST",
      url: `/v1/signing-requests/${createdReq.id}/assemble`,
      payload: {},
    });
    expect(tamperedAssembleRes.statusCode).toBe(422);
    expect(tamperedAssembleRes.json().error.code).toBe("AUTHORIZATION_INTEGRITY_ERROR");

    // 10. Advance ledger past expiration and verify idempotent worker sweep
    currentLedger = 100_501;
    const tick1 = await runWorkerTick({ db: conn.db, rpcClient });
    expect(tick1.expiredRequestIds).toEqual([createdReq.id]);
    const tick2 = await runWorkerTick({ db: conn.db, rpcClient });
    expect(tick2.expiredRequestIds).toEqual([]);

    const finalGet = await app.inject({
      method: "GET",
      url: `/v1/signing-requests/${createdReq.id}`,
    });
    expect(finalGet.json().status).toBe("EXPIRED");

    // 11. Verify full global audit hash chain integrity
    const allAudit = await conn.db.select().from(auditEvents).orderBy(asc(auditEvents.seq));
    expect(verifyAuditChain(allAudit)).toEqual({ valid: true });

    // Silence unused import lint
    void signingRequests;
    await app.close();
  });

  it("commits EXPIRED status, closes active sessions, and logs audit event when POST /signatures arrives past expiration", async () => {
    const rpcClient = createRpcHarness();
    const application = await buildApp({ config: cfg, db: conn.db, rpcClient });

    const ed25519Keypair = Keypair.random();
    const ed25519PublicKeyHex = Buffer.from(ed25519Keypair.rawPublicKey()).toString("hex");

    const accountRegistrationResponse = await application.inject({
      method: "POST",
      url: "/v1/smart-accounts",
      payload: { contractId: SAMPLE_ACCOUNT_C, label: "Lazy Signature Expiry Vault" },
    });
    expect(accountRegistrationResponse.statusCode).toBe(201);
    const registeredSmartAccount = accountRegistrationResponse.json();

    const simulatedTransactionXdr = buildSimulatedTxXdr(SAMPLE_ACCOUNT_C, 100_500, "transfer");
    const createRequestResponse = await application.inject({
      method: "POST",
      url: "/v1/signing-requests",
      payload: {
        smartAccountId: registeredSmartAccount.id,
        title: "Expire During Signature",
        requiredThreshold: 1,
        contextRuleIds: [0],
        simulatedTransactionXdr,
        participants: [
          {
            signerType: "ED25519_EXTERNAL",
            verifierAddress: ED25519_VERIFIER_C,
            publicKeyHex: ed25519PublicKeyHex,
            label: "Signer One",
          },
        ],
      },
    });
    expect(createRequestResponse.statusCode).toBe(201);
    const createdRequest = createRequestResponse.json();

    const secondarySessionResponse = await application.inject({
      method: "POST",
      url: `/v1/signing-requests/${createdRequest.id}/sessions`,
      payload: { createdBy: "second-operator" },
    });
    expect(secondarySessionResponse.statusCode).toBe(201);

    const authorizationDigest = Buffer.from(createdRequest.entries[0].authDigestHex, "hex");
    const validEd25519Signature = Buffer.from(ed25519Keypair.sign(authorizationDigest)).toString(
      "hex",
    );

    currentLedger = 100_500;
    const expiredSignatureResponse = await application.inject({
      method: "POST",
      url: `/v1/signing-requests/${createdRequest.id}/signatures`,
      payload: {
        signerType: "ED25519_EXTERNAL",
        sessionId: createdRequest.sessions[0].id,
        expectedFrozenContextHash: createdRequest.frozenContextHash,
        verifierAddress: ED25519_VERIFIER_C,
        publicKeyHex: ed25519PublicKeyHex,
        signatureHex: validEd25519Signature,
      },
    });
    expect(expiredSignatureResponse.statusCode).toBe(410);
    expect(expiredSignatureResponse.json().error.code).toBe("EXPIRED_AUTHORIZATION");

    const fetchedAfterExpiryResponse = await application.inject({
      method: "GET",
      url: `/v1/signing-requests/${createdRequest.id}`,
    });
    expect(fetchedAfterExpiryResponse.statusCode).toBe(200);
    const fetchedAfterExpiry = fetchedAfterExpiryResponse.json();
    expect(fetchedAfterExpiry.status).toBe("EXPIRED");
    expect(fetchedAfterExpiry.verifiedSignatureCount).toBe(0);
    expect(fetchedAfterExpiry.sessions).toHaveLength(2);
    for (const session of fetchedAfterExpiry.sessions) {
      expect(session.status).toBe("EXPIRED");
      expect(session.closedAt).not.toBeNull();
    }

    const allAuditEvents = await conn.db.select().from(auditEvents).orderBy(asc(auditEvents.seq));
    const expiredAuditEvents = allAuditEvents.filter(
      (auditEvent) =>
        auditEvent.entityId === createdRequest.id &&
        auditEvent.eventType === "SIGNING_REQUEST_EXPIRED",
    );
    expect(expiredAuditEvents).toHaveLength(1);
    expect(expiredAuditEvents[0].actor).toBe("system");
    expect(verifyAuditChain(allAuditEvents)).toEqual({ valid: true });

    const workerSweepAfterExpiry = await runWorkerTick({ db: conn.db, rpcClient });
    expect(workerSweepAfterExpiry.expiredRequestIds).toEqual([]);

    await application.close();
  });

  it("commits EXPIRED status and logs audit event when POST /assemble or /resimulate arrives past expiration", async () => {
    const rpcClient = createRpcHarness();
    const application = await buildApp({ config: cfg, db: conn.db, rpcClient });

    const ed25519Keypair = Keypair.random();
    const ed25519PublicKeyHex = Buffer.from(ed25519Keypair.rawPublicKey()).toString("hex");

    const accountRegistrationResponse = await application.inject({
      method: "POST",
      url: "/v1/smart-accounts",
      payload: { contractId: SAMPLE_ACCOUNT_C, label: "Lazy Assembly Expiry Vault" },
    });
    expect(accountRegistrationResponse.statusCode).toBe(201);
    const registeredSmartAccount = accountRegistrationResponse.json();

    const simulatedTransactionXdr = buildSimulatedTxXdr(SAMPLE_ACCOUNT_C, 100_500, "transfer");
    const createRequestResponse = await application.inject({
      method: "POST",
      url: "/v1/signing-requests",
      payload: {
        smartAccountId: registeredSmartAccount.id,
        title: "Expire Before Assemble",
        requiredThreshold: 1,
        contextRuleIds: [0],
        simulatedTransactionXdr,
        participants: [
          {
            signerType: "ED25519_EXTERNAL",
            verifierAddress: ED25519_VERIFIER_C,
            publicKeyHex: ed25519PublicKeyHex,
            label: "Signer One",
          },
        ],
      },
    });
    expect(createRequestResponse.statusCode).toBe(201);
    const createdRequest = createRequestResponse.json();

    const authorizationDigest = Buffer.from(createdRequest.entries[0].authDigestHex, "hex");
    const validEd25519Signature = Buffer.from(ed25519Keypair.sign(authorizationDigest)).toString(
      "hex",
    );

    const readySignatureResponse = await application.inject({
      method: "POST",
      url: `/v1/signing-requests/${createdRequest.id}/signatures`,
      payload: {
        signerType: "ED25519_EXTERNAL",
        sessionId: createdRequest.sessions[0].id,
        expectedFrozenContextHash: createdRequest.frozenContextHash,
        verifierAddress: ED25519_VERIFIER_C,
        publicKeyHex: ed25519PublicKeyHex,
        signatureHex: validEd25519Signature,
      },
    });
    expect(readySignatureResponse.statusCode).toBe(200);
    expect(readySignatureResponse.json().status).toBe("READY");

    currentLedger = 100_501;
    const assembledExpirationResponse = await application.inject({
      method: "POST",
      url: `/v1/signing-requests/${createdRequest.id}/assemble`,
      payload: { sessionId: createdRequest.sessions[0].id },
    });
    expect(assembledExpirationResponse.statusCode).toBe(410);
    expect(assembledExpirationResponse.json().error.code).toBe("EXPIRED_AUTHORIZATION");

    const fetchedAfterExpiryResponse = await application.inject({
      method: "GET",
      url: `/v1/signing-requests/${createdRequest.id}`,
    });
    expect(fetchedAfterExpiryResponse.statusCode).toBe(200);
    const fetchedAfterExpiry = fetchedAfterExpiryResponse.json();
    expect(fetchedAfterExpiry.status).toBe("EXPIRED");
    for (const session of fetchedAfterExpiry.sessions) {
      expect(session.status).toBe("EXPIRED");
      expect(session.closedAt).not.toBeNull();
    }

    const feePayerKeypair = Keypair.random();
    const resimulateExpirationResponse = await application.inject({
      method: "POST",
      url: `/v1/signing-requests/${createdRequest.id}/resimulate`,
      payload: {
        sessionId: createdRequest.sessions[0].id,
        feePayerAddress: feePayerKeypair.publicKey(),
      },
    });
    expect(resimulateExpirationResponse.statusCode).toBe(410);
    expect(resimulateExpirationResponse.json().error.code).toBe("EXPIRED_AUTHORIZATION");

    const allAuditEvents = await conn.db.select().from(auditEvents).orderBy(asc(auditEvents.seq));
    const expiredAuditEvents = allAuditEvents.filter(
      (auditEvent) =>
        auditEvent.entityId === createdRequest.id &&
        auditEvent.eventType === "SIGNING_REQUEST_EXPIRED",
    );
    expect(expiredAuditEvents).toHaveLength(1);
    expect(expiredAuditEvents[0].actor).toBe("system");
    expect(verifyAuditChain(allAuditEvents)).toEqual({ valid: true });

    await application.close();
  });

  it("prevents concurrent double broadcasts by claiming SUBMITTED atomically and rejecting competing calls with 409", async () => {
    const rpcClient = createRpcHarness();
    let broadcastInvocationCount = 0;
    const expectedTransactionHash = "a".repeat(64);
    rpcClient.sendSignedTransactionAndPoll = async () => {
      broadcastInvocationCount += 1;
      await new Promise((resolveDelay) => setTimeout(resolveDelay, 150));
      return {
        txHash: expectedTransactionHash,
        status: "SUCCESS",
        ledgerNumber: 100_050,
      };
    };

    const application = await buildApp({ config: cfg, db: conn.db, rpcClient });

    const ed25519Keypair = Keypair.random();
    const ed25519PublicKeyHex = Buffer.from(ed25519Keypair.rawPublicKey()).toString("hex");
    const feePayerKeypair = Keypair.random();

    const accountRegistrationResponse = await application.inject({
      method: "POST",
      url: "/v1/smart-accounts",
      payload: { contractId: SAMPLE_ACCOUNT_C, label: "Concurrent Claim Lock Vault" },
    });
    expect(accountRegistrationResponse.statusCode).toBe(201);
    const registeredSmartAccount = accountRegistrationResponse.json();

    const simulatedTransactionXdr = buildSimulatedTxXdr(SAMPLE_ACCOUNT_C, 100_500, "transfer");
    const createRequestResponse = await application.inject({
      method: "POST",
      url: "/v1/signing-requests",
      payload: {
        smartAccountId: registeredSmartAccount.id,
        title: "Concurrent Broadcast Guard",
        requiredThreshold: 1,
        contextRuleIds: [0],
        simulatedTransactionXdr,
        participants: [
          {
            signerType: "ED25519_EXTERNAL",
            verifierAddress: ED25519_VERIFIER_C,
            publicKeyHex: ed25519PublicKeyHex,
            label: "Signer One",
          },
        ],
      },
    });
    expect(createRequestResponse.statusCode).toBe(201);
    const createdRequest = createRequestResponse.json();

    const authorizationDigest = Buffer.from(createdRequest.entries[0].authDigestHex, "hex");
    const validEd25519Signature = Buffer.from(ed25519Keypair.sign(authorizationDigest)).toString(
      "hex",
    );

    const readySignatureResponse = await application.inject({
      method: "POST",
      url: `/v1/signing-requests/${createdRequest.id}/signatures`,
      payload: {
        signerType: "ED25519_EXTERNAL",
        sessionId: createdRequest.sessions[0].id,
        expectedFrozenContextHash: createdRequest.frozenContextHash,
        verifierAddress: ED25519_VERIFIER_C,
        publicKeyHex: ed25519PublicKeyHex,
        signatureHex: validEd25519Signature,
      },
    });
    expect(readySignatureResponse.statusCode).toBe(200);
    expect(readySignatureResponse.json().status).toBe("READY");

    const assembleResponse = await application.inject({
      method: "POST",
      url: `/v1/signing-requests/${createdRequest.id}/assemble`,
      payload: { sessionId: createdRequest.sessions[0].id },
    });
    expect(assembleResponse.statusCode).toBe(200);
    const assembledBody = assembleResponse.json();

    const signedOuterTransactionXdr = buildSignedOuterSubmissionTransactionXdr({
      feePayerKeypair,
      hostFunctionXdr: assembledBody.hostFunctionXdr,
      assembledAuthEntryXdrs: assembledBody.assembledAuthEntryXdrs,
    });

    const [firstSubmissionResponse, secondSubmissionResponse] = await Promise.all([
      application.inject({
        method: "POST",
        url: `/v1/signing-requests/${createdRequest.id}/submit`,
        payload: {
          channel: "RPC",
          sessionId: createdRequest.sessions[0].id,
          signedTransactionXdr: signedOuterTransactionXdr,
        },
      }),
      application.inject({
        method: "POST",
        url: `/v1/signing-requests/${createdRequest.id}/submit`,
        payload: {
          channel: "RPC",
          sessionId: createdRequest.sessions[0].id,
          signedTransactionXdr: signedOuterTransactionXdr,
        },
      }),
    ]);

    const submissionStatusCodes = [
      firstSubmissionResponse.statusCode,
      secondSubmissionResponse.statusCode,
    ].sort((leftCode, rightCode) => leftCode - rightCode);
    expect(submissionStatusCodes).toEqual([200, 409]);

    const rejectedResponse =
      firstSubmissionResponse.statusCode === 409
        ? firstSubmissionResponse
        : secondSubmissionResponse;
    expect(rejectedResponse.json().error.code).toBe("CONFLICT");
    expect(broadcastInvocationCount).toBe(1);

    const finalRequestResponse = await application.inject({
      method: "GET",
      url: `/v1/signing-requests/${createdRequest.id}`,
    });
    expect(finalRequestResponse.statusCode).toBe(200);
    const finalRequestDetail = finalRequestResponse.json();
    expect(finalRequestDetail.status).toBe("EXECUTED");
    expect(finalRequestDetail.attempts).toHaveLength(1);
    expect(finalRequestDetail.attempts[0].status).toBe("SUCCESS");
    expect(finalRequestDetail.attempts[0].txHash).toBe(expectedTransactionHash);

    const allAuditEvents = await conn.db.select().from(auditEvents).orderBy(asc(auditEvents.seq));
    expect(verifyAuditChain(allAuditEvents)).toEqual({ valid: true });

    await application.close();
  });

  it("rejects tampered signedTransactionXdr with 422 before claiming SUBMITTED so a valid retry immediately succeeds", async () => {
    const rpcClient = createRpcHarness();
    let broadcastInvocationCount = 0;
    const expectedTransactionHash = "b".repeat(64);
    rpcClient.sendSignedTransactionAndPoll = async () => {
      broadcastInvocationCount += 1;
      return {
        txHash: expectedTransactionHash,
        status: "SUCCESS",
        ledgerNumber: 100_060,
      };
    };

    const application = await buildApp({ config: cfg, db: conn.db, rpcClient });

    const ed25519Keypair = Keypair.random();
    const ed25519PublicKeyHex = Buffer.from(ed25519Keypair.rawPublicKey()).toString("hex");
    const feePayerKeypair = Keypair.random();

    const accountRegistrationResponse = await application.inject({
      method: "POST",
      url: "/v1/smart-accounts",
      payload: { contractId: SAMPLE_ACCOUNT_C, label: "Non-Poisoning Validation Vault" },
    });
    expect(accountRegistrationResponse.statusCode).toBe(201);
    const registeredSmartAccount = accountRegistrationResponse.json();

    const simulatedTransactionXdr = buildSimulatedTxXdr(SAMPLE_ACCOUNT_C, 100_500, "transfer");
    const createRequestResponse = await application.inject({
      method: "POST",
      url: "/v1/signing-requests",
      payload: {
        smartAccountId: registeredSmartAccount.id,
        title: "Tampered XDR Retry Check",
        requiredThreshold: 1,
        contextRuleIds: [0],
        simulatedTransactionXdr,
        participants: [
          {
            signerType: "ED25519_EXTERNAL",
            verifierAddress: ED25519_VERIFIER_C,
            publicKeyHex: ed25519PublicKeyHex,
            label: "Signer One",
          },
        ],
      },
    });
    expect(createRequestResponse.statusCode).toBe(201);
    const createdRequest = createRequestResponse.json();

    const authorizationDigest = Buffer.from(createdRequest.entries[0].authDigestHex, "hex");
    const validEd25519Signature = Buffer.from(ed25519Keypair.sign(authorizationDigest)).toString(
      "hex",
    );

    const readySignatureResponse = await application.inject({
      method: "POST",
      url: `/v1/signing-requests/${createdRequest.id}/signatures`,
      payload: {
        signerType: "ED25519_EXTERNAL",
        sessionId: createdRequest.sessions[0].id,
        expectedFrozenContextHash: createdRequest.frozenContextHash,
        verifierAddress: ED25519_VERIFIER_C,
        publicKeyHex: ed25519PublicKeyHex,
        signatureHex: validEd25519Signature,
      },
    });
    expect(readySignatureResponse.statusCode).toBe(200);

    const assembleResponse = await application.inject({
      method: "POST",
      url: `/v1/signing-requests/${createdRequest.id}/assemble`,
      payload: { sessionId: createdRequest.sessions[0].id },
    });
    expect(assembleResponse.statusCode).toBe(200);
    const assembledBody = assembleResponse.json();

    const tamperedTransactionXdr = buildSimulatedTxXdr(SAMPLE_ACCOUNT_C, 100_500, "transfer");
    const tamperedSubmitResponse = await application.inject({
      method: "POST",
      url: `/v1/signing-requests/${createdRequest.id}/submit`,
      payload: {
        channel: "RPC",
        sessionId: createdRequest.sessions[0].id,
        signedTransactionXdr: tamperedTransactionXdr,
      },
    });
    expect(tamperedSubmitResponse.statusCode).toBe(422);
    expect(tamperedSubmitResponse.json().error.code).toBe("AUTHORIZATION_INTEGRITY_ERROR");
    expect(broadcastInvocationCount).toBe(0);

    const intermediateRequestResponse = await application.inject({
      method: "GET",
      url: `/v1/signing-requests/${createdRequest.id}`,
    });
    expect(intermediateRequestResponse.statusCode).toBe(200);
    expect(intermediateRequestResponse.json().status).toBe("READY");
    expect(intermediateRequestResponse.json().attempts).toHaveLength(0);

    const validOuterTransactionXdr = buildSignedOuterSubmissionTransactionXdr({
      feePayerKeypair,
      hostFunctionXdr: assembledBody.hostFunctionXdr,
      assembledAuthEntryXdrs: assembledBody.assembledAuthEntryXdrs,
    });
    const retrySubmitResponse = await application.inject({
      method: "POST",
      url: `/v1/signing-requests/${createdRequest.id}/submit`,
      payload: {
        channel: "RPC",
        sessionId: createdRequest.sessions[0].id,
        signedTransactionXdr: validOuterTransactionXdr,
      },
    });
    expect(retrySubmitResponse.statusCode).toBe(200);
    expect(retrySubmitResponse.json().status).toBe("SUCCESS");
    expect(broadcastInvocationCount).toBe(1);

    const allAuditEvents = await conn.db.select().from(auditEvents).orderBy(asc(auditEvents.seq));
    expect(verifyAuditChain(allAuditEvents)).toEqual({ valid: true });

    await application.close();
  });

  it("marks claimed attempt and request FAILED when external RPC broadcast throws a transport error", async () => {
    const rpcClient = createRpcHarness();
    rpcClient.sendSignedTransactionAndPoll = async () => {
      throw new Error("RPC socket hang up");
    };

    const application = await buildApp({ config: cfg, db: conn.db, rpcClient });

    const ed25519Keypair = Keypair.random();
    const ed25519PublicKeyHex = Buffer.from(ed25519Keypair.rawPublicKey()).toString("hex");
    const feePayerKeypair = Keypair.random();

    const accountRegistrationResponse = await application.inject({
      method: "POST",
      url: "/v1/smart-accounts",
      payload: { contractId: SAMPLE_ACCOUNT_C, label: "Transport Error Finalization Vault" },
    });
    expect(accountRegistrationResponse.statusCode).toBe(201);
    const registeredSmartAccount = accountRegistrationResponse.json();

    const simulatedTransactionXdr = buildSimulatedTxXdr(SAMPLE_ACCOUNT_C, 100_500, "transfer");
    const createRequestResponse = await application.inject({
      method: "POST",
      url: "/v1/signing-requests",
      payload: {
        smartAccountId: registeredSmartAccount.id,
        title: "Transport Error Cleanup",
        requiredThreshold: 1,
        contextRuleIds: [0],
        simulatedTransactionXdr,
        participants: [
          {
            signerType: "ED25519_EXTERNAL",
            verifierAddress: ED25519_VERIFIER_C,
            publicKeyHex: ed25519PublicKeyHex,
            label: "Signer One",
          },
        ],
      },
    });
    expect(createRequestResponse.statusCode).toBe(201);
    const createdRequest = createRequestResponse.json();

    const authorizationDigest = Buffer.from(createdRequest.entries[0].authDigestHex, "hex");
    const validEd25519Signature = Buffer.from(ed25519Keypair.sign(authorizationDigest)).toString(
      "hex",
    );

    const readySignatureResponse = await application.inject({
      method: "POST",
      url: `/v1/signing-requests/${createdRequest.id}/signatures`,
      payload: {
        signerType: "ED25519_EXTERNAL",
        sessionId: createdRequest.sessions[0].id,
        expectedFrozenContextHash: createdRequest.frozenContextHash,
        verifierAddress: ED25519_VERIFIER_C,
        publicKeyHex: ed25519PublicKeyHex,
        signatureHex: validEd25519Signature,
      },
    });
    expect(readySignatureResponse.statusCode).toBe(200);

    const assembleResponse = await application.inject({
      method: "POST",
      url: `/v1/signing-requests/${createdRequest.id}/assemble`,
      payload: { sessionId: createdRequest.sessions[0].id },
    });
    expect(assembleResponse.statusCode).toBe(200);
    const assembledBody = assembleResponse.json();

    const signedOuterTransactionXdr = buildSignedOuterSubmissionTransactionXdr({
      feePayerKeypair,
      hostFunctionXdr: assembledBody.hostFunctionXdr,
      assembledAuthEntryXdrs: assembledBody.assembledAuthEntryXdrs,
    });

    const failedTransportResponse = await application.inject({
      method: "POST",
      url: `/v1/signing-requests/${createdRequest.id}/submit`,
      payload: {
        channel: "RPC",
        sessionId: createdRequest.sessions[0].id,
        signedTransactionXdr: signedOuterTransactionXdr,
      },
    });
    expect(failedTransportResponse.statusCode).toBe(502);
    expect(failedTransportResponse.json().error.code).toBe("BLOCKCHAIN_SUBMISSION_ERROR");

    const finalRequestResponse = await application.inject({
      method: "GET",
      url: `/v1/signing-requests/${createdRequest.id}`,
    });
    expect(finalRequestResponse.statusCode).toBe(200);
    const finalRequestDetail = finalRequestResponse.json();
    expect(finalRequestDetail.status).toBe("FAILED");
    expect(finalRequestDetail.attempts).toHaveLength(1);
    expect(finalRequestDetail.attempts[0].status).toBe("FAILED");
    expect(finalRequestDetail.attempts[0].errorMessage).toBe("RPC socket hang up");

    const allAuditEvents = await conn.db.select().from(auditEvents).orderBy(asc(auditEvents.seq));
    expect(verifyAuditChain(allAuditEvents)).toEqual({ valid: true });

    await application.close();
  });

  it("enforces operator Bearer authentication on mutation routes while keeping health probes and participant signing open", async () => {
    const rpcClient = createRpcHarness();
    const feePayerKeypair = Keypair.random();
    rpcClient.resimulateAndAssemble = async ({ hostFunctionXdr, signedAuthEntryXdrs }) => ({
      assembledTransactionXdr: buildSignedOuterSubmissionTransactionXdr({
        feePayerKeypair,
        hostFunctionXdr,
        assembledAuthEntryXdrs: signedAuthEntryXdrs,
      }),
      minResourceFee: "1200",
      latestLedger: currentLedger,
      authEntryCount: signedAuthEntryXdrs.length,
    });

    const configuredOperatorToken = "integration-operator-secret-token-99";
    const authenticatedConfig = {
      ...cfg,
      operatorApiToken: configuredOperatorToken,
      allowUnauthenticatedProxyMode: false,
    };

    const application = await buildApp({
      config: authenticatedConfig,
      db: conn.db,
      rpcClient,
    });

    // Health probes remain open without Authorization header
    const healthResponse = await application.inject({ method: "GET", url: "/health" });
    expect(healthResponse.statusCode).toBe(200);
    const readyResponse = await application.inject({ method: "GET", url: "/ready" });
    expect(readyResponse.statusCode).toBe(200);

    // Operator registration rejects missing or incorrect Bearer tokens
    const missingAuthSmartAccountResponse = await application.inject({
      method: "POST",
      url: "/v1/smart-accounts",
      payload: { contractId: SAMPLE_ACCOUNT_C, label: "Auth Perimeter Vault" },
    });
    expect(missingAuthSmartAccountResponse.statusCode).toBe(401);
    expect(missingAuthSmartAccountResponse.json().error.code).toBe("UNAUTHORIZED");

    const wrongTokenSmartAccountResponse = await application.inject({
      method: "POST",
      url: "/v1/smart-accounts",
      headers: { authorization: "Bearer wrong-operator-token-00" },
      payload: { contractId: SAMPLE_ACCOUNT_C, label: "Auth Perimeter Vault" },
    });
    expect(wrongTokenSmartAccountResponse.statusCode).toBe(401);
    expect(wrongTokenSmartAccountResponse.json().error.code).toBe("UNAUTHORIZED");

    // Valid Bearer + x-quorum-actor succeeds and preserves actor in audit trail
    const authorizedSmartAccountResponse = await application.inject({
      method: "POST",
      url: "/v1/smart-accounts",
      headers: {
        authorization: `Bearer ${configuredOperatorToken}`,
        "x-quorum-actor": "treasury-operator",
      },
      payload: { contractId: SAMPLE_ACCOUNT_C, label: "Auth Perimeter Vault" },
    });
    expect(authorizedSmartAccountResponse.statusCode).toBe(201);
    const registeredSmartAccount = authorizedSmartAccountResponse.json();

    const ed25519Keypair = Keypair.random();
    const ed25519PublicKeyHex = Buffer.from(ed25519Keypair.rawPublicKey()).toString("hex");
    const simulatedTransactionXdr = buildSimulatedTxXdr(SAMPLE_ACCOUNT_C, 100_500, "transfer");

    const missingAuthCreateRequestResponse = await application.inject({
      method: "POST",
      url: "/v1/signing-requests",
      payload: {
        smartAccountId: registeredSmartAccount.id,
        title: "Protected Request",
        requiredThreshold: 1,
        contextRuleIds: [0],
        simulatedTransactionXdr,
        participants: [
          {
            signerType: "ED25519_EXTERNAL",
            verifierAddress: ED25519_VERIFIER_C,
            publicKeyHex: ed25519PublicKeyHex,
          },
        ],
      },
    });
    expect(missingAuthCreateRequestResponse.statusCode).toBe(401);

    const authorizedCreateRequestResponse = await application.inject({
      method: "POST",
      url: "/v1/signing-requests",
      headers: {
        authorization: `Bearer ${configuredOperatorToken}`,
        "x-quorum-actor": "governance-proposer",
      },
      payload: {
        smartAccountId: registeredSmartAccount.id,
        title: "Protected Request",
        requiredThreshold: 1,
        contextRuleIds: [0],
        simulatedTransactionXdr,
        participants: [
          {
            signerType: "ED25519_EXTERNAL",
            verifierAddress: ED25519_VERIFIER_C,
            publicKeyHex: ed25519PublicKeyHex,
            label: "Co-Signer One",
          },
        ],
      },
    });
    expect(authorizedCreateRequestResponse.statusCode).toBe(201);
    const createdRequest = authorizedCreateRequestResponse.json();
    expect(createdRequest.sessions[0].createdBy).toBe("governance-proposer");

    // Participant signature endpoint stays usable without operator Bearer token
    const authorizationDigest = Buffer.from(createdRequest.entries[0].authDigestHex, "hex");
    const validEd25519Signature = Buffer.from(ed25519Keypair.sign(authorizationDigest)).toString(
      "hex",
    );
    const unauthenticatedSignatureResponse = await application.inject({
      method: "POST",
      url: `/v1/signing-requests/${createdRequest.id}/signatures`,
      payload: {
        signerType: "ED25519_EXTERNAL",
        sessionId: createdRequest.sessions[0].id,
        expectedFrozenContextHash: createdRequest.frozenContextHash,
        verifierAddress: ED25519_VERIFIER_C,
        publicKeyHex: ed25519PublicKeyHex,
        signatureHex: validEd25519Signature,
      },
    });
    expect(unauthenticatedSignatureResponse.statusCode).toBe(200);
    expect(unauthenticatedSignatureResponse.json().status).toBe("READY");

    // Protected lifecycle endpoints reject unauthenticated calls with 401
    const unauthenticatedSessionsResponse = await application.inject({
      method: "POST",
      url: `/v1/signing-requests/${createdRequest.id}/sessions`,
      payload: {},
    });
    expect(unauthenticatedSessionsResponse.statusCode).toBe(401);

    const unauthenticatedAssembleResponse = await application.inject({
      method: "POST",
      url: `/v1/signing-requests/${createdRequest.id}/assemble`,
      payload: {},
    });
    expect(unauthenticatedAssembleResponse.statusCode).toBe(401);

    const unauthenticatedResimulateResponse = await application.inject({
      method: "POST",
      url: `/v1/signing-requests/${createdRequest.id}/resimulate`,
      payload: { feePayerAddress: feePayerKeypair.publicKey() },
    });
    expect(unauthenticatedResimulateResponse.statusCode).toBe(401);

    const unauthenticatedSubmitResponse = await application.inject({
      method: "POST",
      url: `/v1/signing-requests/${createdRequest.id}/submit`,
      payload: { channel: "RELAYER" },
    });
    expect(unauthenticatedSubmitResponse.statusCode).toBe(401);

    // Authorized operator resimulation succeeds with valid Bearer token
    const authorizedResimulateResponse = await application.inject({
      method: "POST",
      url: `/v1/signing-requests/${createdRequest.id}/resimulate`,
      headers: {
        authorization: `Bearer ${configuredOperatorToken}`,
        "x-quorum-actor": "submission-operator",
      },
      payload: {
        sessionId: createdRequest.sessions[0].id,
        feePayerAddress: feePayerKeypair.publicKey(),
      },
    });
    expect(authorizedResimulateResponse.statusCode).toBe(200);
    expect(authorizedResimulateResponse.json().assembledAuthEntryXdrs).toHaveLength(1);

    const allAuditEvents = await conn.db.select().from(auditEvents).orderBy(asc(auditEvents.seq));
    const registrationAudit = allAuditEvents.find(
      (auditEvent) =>
        auditEvent.entityId === registeredSmartAccount.id &&
        auditEvent.eventType === "SMART_ACCOUNT_REGISTERED",
    );
    const requestCreationAudit = allAuditEvents.find(
      (auditEvent) =>
        auditEvent.entityId === createdRequest.id &&
        auditEvent.eventType === "SIGNING_REQUEST_CREATED",
    );
    expect(registrationAudit?.actor).toBe("treasury-operator");
    expect(requestCreationAudit?.actor).toBe("governance-proposer");
    expect(verifyAuditChain(allAuditEvents)).toEqual({ valid: true });

    await application.close();
  });

  it("validates sessionId ownership and active status across endpoints and closes sibling ACTIVE sessions on execution", async () => {
    const rpcClient = createRpcHarness();
    const feePayerKeypair = Keypair.random();
    const expectedTransactionHash = "c".repeat(64);
    rpcClient.resimulateAndAssemble = async ({ hostFunctionXdr, signedAuthEntryXdrs }) => ({
      assembledTransactionXdr: buildSignedOuterSubmissionTransactionXdr({
        feePayerKeypair,
        hostFunctionXdr,
        assembledAuthEntryXdrs: signedAuthEntryXdrs,
      }),
      minResourceFee: "1200",
      latestLedger: currentLedger,
      authEntryCount: signedAuthEntryXdrs.length,
    });
    rpcClient.sendSignedTransactionAndPoll = async () => ({
      txHash: expectedTransactionHash,
      status: "SUCCESS",
      ledgerNumber: 100_070,
    });

    const application = await buildApp({ config: cfg, db: conn.db, rpcClient });

    const ed25519Keypair = Keypair.random();
    const ed25519PublicKeyHex = Buffer.from(ed25519Keypair.rawPublicKey()).toString("hex");

    const accountRegistrationResponse = await application.inject({
      method: "POST",
      url: "/v1/smart-accounts",
      payload: { contractId: SAMPLE_ACCOUNT_C, label: "Session Ownership Vault" },
    });
    expect(accountRegistrationResponse.statusCode).toBe(201);
    const registeredSmartAccount = accountRegistrationResponse.json();

    const firstSimulatedTransactionXdr = buildSimulatedTxXdr(SAMPLE_ACCOUNT_C, 100_500, "transfer");
    const secondSimulatedTransactionXdr = buildSimulatedTxXdr(
      SAMPLE_ACCOUNT_C,
      100_600,
      "transfer",
    );

    const requestAResponse = await application.inject({
      method: "POST",
      url: "/v1/signing-requests",
      payload: {
        smartAccountId: registeredSmartAccount.id,
        title: "Primary Request A",
        requiredThreshold: 1,
        contextRuleIds: [0],
        simulatedTransactionXdr: firstSimulatedTransactionXdr,
        participants: [
          {
            signerType: "ED25519_EXTERNAL",
            verifierAddress: ED25519_VERIFIER_C,
            publicKeyHex: ed25519PublicKeyHex,
            label: "Signer One",
          },
        ],
      },
    });
    expect(requestAResponse.statusCode).toBe(201);
    const requestA = requestAResponse.json();
    const sessionA1Id = requestA.sessions[0].id as string;

    const sessionA2Response = await application.inject({
      method: "POST",
      url: `/v1/signing-requests/${requestA.id}/sessions`,
      payload: { createdBy: "sibling-cosigner" },
    });
    expect(sessionA2Response.statusCode).toBe(201);
    const sessionA2Id = sessionA2Response.json().sessionId as string;

    const sessionA3Response = await application.inject({
      method: "POST",
      url: `/v1/signing-requests/${requestA.id}/sessions`,
      payload: { createdBy: "revoked-cosigner" },
    });
    expect(sessionA3Response.statusCode).toBe(201);
    const sessionA3Id = sessionA3Response.json().sessionId as string;

    await conn.db
      .update(signingSessions)
      .set({ status: "CLOSED", closedAt: new Date(), updatedAt: new Date() })
      .where(eq(signingSessions.id, sessionA3Id));

    const requestBResponse = await application.inject({
      method: "POST",
      url: "/v1/signing-requests",
      payload: {
        smartAccountId: registeredSmartAccount.id,
        title: "Separate Request B",
        requiredThreshold: 1,
        contextRuleIds: [0],
        simulatedTransactionXdr: secondSimulatedTransactionXdr,
        participants: [
          {
            signerType: "ED25519_EXTERNAL",
            verifierAddress: ED25519_VERIFIER_C,
            publicKeyHex: ed25519PublicKeyHex,
            label: "Signer One",
          },
        ],
      },
    });
    expect(requestBResponse.statusCode).toBe(201);
    const requestB = requestBResponse.json();
    const foreignSessionB1Id = requestB.sessions[0].id as string;

    const unknownSessionId = crypto.randomUUID();
    const authorizationDigestA = Buffer.from(requestA.entries[0].authDigestHex, "hex");
    const validSignatureHexA = Buffer.from(ed25519Keypair.sign(authorizationDigestA)).toString(
      "hex",
    );

    // 1. Signature endpoint rejects unknown (404), cross-request (400), and closed (409) sessions
    const unknownSessionSignatureResponse = await application.inject({
      method: "POST",
      url: `/v1/signing-requests/${requestA.id}/signatures`,
      payload: {
        signerType: "ED25519_EXTERNAL",
        sessionId: unknownSessionId,
        expectedFrozenContextHash: requestA.frozenContextHash,
        verifierAddress: ED25519_VERIFIER_C,
        publicKeyHex: ed25519PublicKeyHex,
        signatureHex: validSignatureHexA,
      },
    });
    expect(unknownSessionSignatureResponse.statusCode).toBe(404);
    expect(unknownSessionSignatureResponse.json().error.code).toBe("NOT_FOUND");

    const foreignSessionSignatureResponse = await application.inject({
      method: "POST",
      url: `/v1/signing-requests/${requestA.id}/signatures`,
      payload: {
        signerType: "ED25519_EXTERNAL",
        sessionId: foreignSessionB1Id,
        expectedFrozenContextHash: requestA.frozenContextHash,
        verifierAddress: ED25519_VERIFIER_C,
        publicKeyHex: ed25519PublicKeyHex,
        signatureHex: validSignatureHexA,
      },
    });
    expect(foreignSessionSignatureResponse.statusCode).toBe(400);
    expect(foreignSessionSignatureResponse.json().error.code).toBe("VALIDATION_ERROR");

    const closedSessionSignatureResponse = await application.inject({
      method: "POST",
      url: `/v1/signing-requests/${requestA.id}/signatures`,
      payload: {
        signerType: "ED25519_EXTERNAL",
        sessionId: sessionA3Id,
        expectedFrozenContextHash: requestA.frozenContextHash,
        verifierAddress: ED25519_VERIFIER_C,
        publicKeyHex: ed25519PublicKeyHex,
        signatureHex: validSignatureHexA,
      },
    });
    expect(closedSessionSignatureResponse.statusCode).toBe(409);
    expect(closedSessionSignatureResponse.json().error.code).toBe("CONFLICT");

    // Valid active sessionA1 promotes requestA to READY
    const validSignatureResponse = await application.inject({
      method: "POST",
      url: `/v1/signing-requests/${requestA.id}/signatures`,
      payload: {
        signerType: "ED25519_EXTERNAL",
        sessionId: sessionA1Id,
        expectedFrozenContextHash: requestA.frozenContextHash,
        verifierAddress: ED25519_VERIFIER_C,
        publicKeyHex: ed25519PublicKeyHex,
        signatureHex: validSignatureHexA,
      },
    });
    expect(validSignatureResponse.statusCode).toBe(200);
    expect(validSignatureResponse.json().status).toBe("READY");

    // 2. Assemble & resimulate validate sessionId ownership & status cleanly
    const unknownAssembleResponse = await application.inject({
      method: "POST",
      url: `/v1/signing-requests/${requestA.id}/assemble`,
      payload: { sessionId: unknownSessionId },
    });
    expect(unknownAssembleResponse.statusCode).toBe(404);

    const foreignAssembleResponse = await application.inject({
      method: "POST",
      url: `/v1/signing-requests/${requestA.id}/assemble`,
      payload: { sessionId: foreignSessionB1Id },
    });
    expect(foreignAssembleResponse.statusCode).toBe(400);

    const closedResimulateResponse = await application.inject({
      method: "POST",
      url: `/v1/signing-requests/${requestA.id}/resimulate`,
      payload: {
        sessionId: sessionA3Id,
        feePayerAddress: feePayerKeypair.publicKey(),
      },
    });
    expect(closedResimulateResponse.statusCode).toBe(409);

    const validAssembleResponse = await application.inject({
      method: "POST",
      url: `/v1/signing-requests/${requestA.id}/assemble`,
      payload: { sessionId: sessionA1Id },
    });
    expect(validAssembleResponse.statusCode).toBe(200);
    const assembledBody = validAssembleResponse.json();

    const signedOuterTransactionXdr = buildSignedOuterSubmissionTransactionXdr({
      feePayerKeypair,
      hostFunctionXdr: assembledBody.hostFunctionXdr,
      assembledAuthEntryXdrs: assembledBody.assembledAuthEntryXdrs,
    });

    // 3. Submit validates sessionId before claiming SUBMITTED
    const unknownSubmitResponse = await application.inject({
      method: "POST",
      url: `/v1/signing-requests/${requestA.id}/submit`,
      payload: {
        channel: "RPC",
        sessionId: unknownSessionId,
        signedTransactionXdr: signedOuterTransactionXdr,
      },
    });
    expect(unknownSubmitResponse.statusCode).toBe(404);

    const foreignSubmitResponse = await application.inject({
      method: "POST",
      url: `/v1/signing-requests/${requestA.id}/submit`,
      payload: {
        channel: "RPC",
        sessionId: foreignSessionB1Id,
        signedTransactionXdr: signedOuterTransactionXdr,
      },
    });
    expect(foreignSubmitResponse.statusCode).toBe(400);

    const closedSubmitResponse = await application.inject({
      method: "POST",
      url: `/v1/signing-requests/${requestA.id}/submit`,
      payload: {
        channel: "RPC",
        sessionId: sessionA3Id,
        signedTransactionXdr: signedOuterTransactionXdr,
      },
    });
    expect(closedSubmitResponse.statusCode).toBe(409);

    // 4. Successful submission completes sessionA1 and closes remaining ACTIVE sibling sessionA2
    const validSubmitResponse = await application.inject({
      method: "POST",
      url: `/v1/signing-requests/${requestA.id}/submit`,
      payload: {
        channel: "RPC",
        sessionId: sessionA1Id,
        signedTransactionXdr: signedOuterTransactionXdr,
      },
    });
    expect(validSubmitResponse.statusCode).toBe(200);
    expect(validSubmitResponse.json().status).toBe("SUCCESS");

    const finalRequestAResponse = await application.inject({
      method: "GET",
      url: `/v1/signing-requests/${requestA.id}`,
    });
    expect(finalRequestAResponse.statusCode).toBe(200);
    const finalRequestADetail = finalRequestAResponse.json();
    expect(finalRequestADetail.status).toBe("EXECUTED");

    const sessionA1Final = finalRequestADetail.sessions.find(
      (sessionRecord: { id: string }) => sessionRecord.id === sessionA1Id,
    );
    const sessionA2Final = finalRequestADetail.sessions.find(
      (sessionRecord: { id: string }) => sessionRecord.id === sessionA2Id,
    );
    const sessionA3Final = finalRequestADetail.sessions.find(
      (sessionRecord: { id: string }) => sessionRecord.id === sessionA3Id,
    );
    expect(sessionA1Final?.status).toBe("COMPLETED");
    expect(sessionA1Final?.closedAt).not.toBeNull();
    expect(sessionA2Final?.status).toBe("CLOSED");
    expect(sessionA2Final?.closedAt).not.toBeNull();
    expect(sessionA3Final?.status).toBe("CLOSED");

    const allAuditEvents = await conn.db.select().from(auditEvents).orderBy(asc(auditEvents.seq));
    expect(verifyAuditChain(allAuditEvents)).toEqual({ valid: true });

    await application.close();
  });

  it("preserves full WebAuthn publicKeyHex with trailing credentialId in Postgres and exposes credentialIdBase64Url on GET", async () => {
    const rpcClient = createRpcHarness();
    const application = await buildApp({ config: cfg, db: conn.db, rpcClient });

    const accountRegistrationResponse = await application.inject({
      method: "POST",
      url: "/v1/smart-accounts",
      payload: { contractId: SAMPLE_ACCOUNT_C, label: "WebAuthn Credential Preservation Vault" },
    });
    expect(accountRegistrationResponse.statusCode).toBe(201);
    const registeredSmartAccount = accountRegistrationResponse.json();

    const plainEcPair = crypto.generateKeyPairSync("ec", { namedCurve: "prime256v1" });
    const plainSpki = plainEcPair.publicKey.export({ format: "der", type: "spki" });
    const plainWebAuthnPublicKeyHex = plainSpki.subarray(plainSpki.length - 65).toString("hex");

    const credentialEcPair = crypto.generateKeyPairSync("ec", { namedCurve: "prime256v1" });
    const credentialSpki = credentialEcPair.publicKey.export({ format: "der", type: "spki" });
    const credentialKey65Hex = credentialSpki.subarray(credentialSpki.length - 65).toString("hex");
    const trailingCredentialIdBytes = Buffer.from("passkey-credential-id-01", "utf8");
    const expectedCredentialIdBase64Url = trailingCredentialIdBytes.toString("base64url");
    const fullCredentialWebAuthnPublicKeyHex =
      credentialKey65Hex + trailingCredentialIdBytes.toString("hex");

    const simulatedTransactionXdr = buildSimulatedTxXdr(SAMPLE_ACCOUNT_C, 100_500, "transfer");
    const createRequestResponse = await application.inject({
      method: "POST",
      url: "/v1/signing-requests",
      payload: {
        smartAccountId: registeredSmartAccount.id,
        title: "Preserve WebAuthn CredentialId",
        requiredThreshold: 1,
        contextRuleIds: [0],
        simulatedTransactionXdr,
        participants: [
          {
            signerType: "WEBAUTHN_EXTERNAL",
            verifierAddress: WEBAUTHN_VERIFIER_C,
            publicKeyHex: plainWebAuthnPublicKeyHex,
            label: "Plain 65-Byte Key",
          },
          {
            signerType: "WEBAUTHN_EXTERNAL",
            verifierAddress: WEBAUTHN_VERIFIER_C,
            publicKeyHex: fullCredentialWebAuthnPublicKeyHex.toUpperCase(),
            label: "Full PublicKey + CredentialId",
          },
        ],
      },
    });
    expect(createRequestResponse.statusCode).toBe(201);
    const createdRequest = createRequestResponse.json();

    const plainParticipantOnCreate = createdRequest.participants.find(
      (participantRecord: { label: string | null }) =>
        participantRecord.label === "Plain 65-Byte Key",
    );
    const credentialParticipantOnCreate = createdRequest.participants.find(
      (participantRecord: { label: string | null }) =>
        participantRecord.label === "Full PublicKey + CredentialId",
    );
    expect(plainParticipantOnCreate?.publicKeyHex).toBe(plainWebAuthnPublicKeyHex);
    expect(plainParticipantOnCreate?.credentialIdBase64Url).toBeNull();
    expect(credentialParticipantOnCreate?.publicKeyHex).toBe(fullCredentialWebAuthnPublicKeyHex);
    expect(credentialParticipantOnCreate?.credentialIdBase64Url).toBe(
      expectedCredentialIdBase64Url,
    );

    const authorizationDigest = Buffer.from(createdRequest.entries[0].authDigestHex, "hex");
    const rpIdHash = crypto.createHash("sha256").update("localhost").digest();
    const authenticatorData = Buffer.concat([rpIdHash, Buffer.from([0x05]), Buffer.alloc(4)]);
    const clientData = Buffer.from(
      JSON.stringify({
        type: "webauthn.get",
        challenge: toBase64Url(authorizationDigest),
        origin: "http://localhost:5173",
      }),
      "utf8",
    );
    const clientDataHash = crypto.createHash("sha256").update(clientData).digest();
    const derSignature = crypto.sign(
      "sha256",
      Buffer.concat([authenticatorData, clientDataHash]),
      credentialEcPair.privateKey,
    );
    const lowSSignature = normalizeP256SignatureToLowS(derSignature);

    const signatureResponse = await application.inject({
      method: "POST",
      url: `/v1/signing-requests/${createdRequest.id}/signatures`,
      payload: {
        signerType: "WEBAUTHN_EXTERNAL",
        sessionId: createdRequest.sessions[0].id,
        expectedFrozenContextHash: createdRequest.frozenContextHash,
        verifierAddress: WEBAUTHN_VERIFIER_C,
        publicKeyHex: fullCredentialWebAuthnPublicKeyHex,
        authenticatorDataBase64Url: authenticatorData.toString("base64url"),
        clientDataJsonBase64Url: clientData.toString("base64url"),
        signatureBase64Url: lowSSignature.toString("base64url"),
      },
    });
    expect(signatureResponse.statusCode).toBe(200);
    expect(signatureResponse.json().status).toBe("READY");

    const fetchedRequestResponse = await application.inject({
      method: "GET",
      url: `/v1/signing-requests/${createdRequest.id}`,
    });
    expect(fetchedRequestResponse.statusCode).toBe(200);
    const fetchedRequestDetail = fetchedRequestResponse.json();
    const credentialParticipantOnGet = fetchedRequestDetail.participants.find(
      (participantRecord: { label: string | null }) =>
        participantRecord.label === "Full PublicKey + CredentialId",
    );
    expect(credentialParticipantOnGet?.publicKeyHex).toBe(fullCredentialWebAuthnPublicKeyHex);
    expect(credentialParticipantOnGet?.credentialIdBase64Url).toBe(expectedCredentialIdBase64Url);
    expect(fetchedRequestDetail.collectedSignatures[0].publicKeyHex).toBe(
      fullCredentialWebAuthnPublicKeyHex,
    );

    const assembleResponse = await application.inject({
      method: "POST",
      url: `/v1/signing-requests/${createdRequest.id}/assemble`,
      payload: { sessionId: createdRequest.sessions[0].id },
    });
    expect(assembleResponse.statusCode).toBe(200);
    expect(assembleResponse.json().assembledAuthEntryXdrs).toHaveLength(1);

    const allAuditEvents = await conn.db.select().from(auditEvents).orderBy(asc(auditEvents.seq));
    expect(verifyAuditChain(allAuditEvents)).toEqual({ valid: true });

    await application.close();
  });

  it("validates UUID route params (400), maps duplicate frozen context inserts to 409, and returns 404 on unknown /audit", async () => {
    const rpcClient = createRpcHarness();
    const application = await buildApp({ config: cfg, db: conn.db, rpcClient });

    // 1. Malformed UUID route params return 400 VALIDATION_ERROR instead of Postgres 22P02 500
    const badSmartAccountResponse = await application.inject({
      method: "GET",
      url: "/v1/smart-accounts/not-a-uuid",
    });
    expect(badSmartAccountResponse.statusCode).toBe(400);
    expect(badSmartAccountResponse.json().error.code).toBe("VALIDATION_ERROR");

    const badSigningRequestResponse = await application.inject({
      method: "GET",
      url: "/v1/signing-requests/not-a-uuid",
    });
    expect(badSigningRequestResponse.statusCode).toBe(400);
    expect(badSigningRequestResponse.json().error.code).toBe("VALIDATION_ERROR");

    const badAuditResponse = await application.inject({
      method: "GET",
      url: "/v1/signing-requests/not-a-uuid/audit",
    });
    expect(badAuditResponse.statusCode).toBe(400);
    expect(badAuditResponse.json().error.code).toBe("VALIDATION_ERROR");

    const badAssembleResponse = await application.inject({
      method: "POST",
      url: "/v1/signing-requests/not-a-uuid/assemble",
      payload: {},
    });
    expect(badAssembleResponse.statusCode).toBe(400);
    expect(badAssembleResponse.json().error.code).toBe("VALIDATION_ERROR");

    // 2. Nonexistent UUID on /audit returns 404 NOT_FOUND
    const missingAuditResponse = await application.inject({
      method: "GET",
      url: "/v1/signing-requests/00000000-0000-4000-8000-000000000000/audit",
    });
    expect(missingAuditResponse.statusCode).toBe(404);
    expect(missingAuditResponse.json().error.code).toBe("NOT_FOUND");

    // 3. Duplicate frozenContextHash insert on same SmartAccount returns 409 CONFLICT
    const accountRegistrationResponse = await application.inject({
      method: "POST",
      url: "/v1/smart-accounts",
      payload: { contractId: SAMPLE_ACCOUNT_C, label: "Duplicate Context Guard Vault" },
    });
    expect(accountRegistrationResponse.statusCode).toBe(201);
    const registeredSmartAccount = accountRegistrationResponse.json();

    const ed25519Keypair = Keypair.random();
    const ed25519PublicKeyHex = Buffer.from(ed25519Keypair.rawPublicKey()).toString("hex");
    const simulatedTransactionXdr = buildSimulatedTxXdr(SAMPLE_ACCOUNT_C, 100_500, "transfer");

    const requestPayload = {
      smartAccountId: registeredSmartAccount.id,
      title: "Idempotent Context Proposal",
      requiredThreshold: 1,
      contextRuleIds: [0],
      simulatedTransactionXdr,
      participants: [
        {
          signerType: "ED25519_EXTERNAL",
          verifierAddress: ED25519_VERIFIER_C,
          publicKeyHex: ed25519PublicKeyHex,
          label: "Signer One",
        },
      ],
    };

    const firstCreateResponse = await application.inject({
      method: "POST",
      url: "/v1/signing-requests",
      payload: requestPayload,
    });
    expect(firstCreateResponse.statusCode).toBe(201);
    const createdRequest = firstCreateResponse.json();

    const duplicateCreateResponse = await application.inject({
      method: "POST",
      url: "/v1/signing-requests",
      payload: requestPayload,
    });
    expect(duplicateCreateResponse.statusCode).toBe(409);
    expect(duplicateCreateResponse.json().error.code).toBe("CONFLICT");

    // 4. Existing request /audit returns 200 with events and valid chainIntegrity
    const existingAuditResponse = await application.inject({
      method: "GET",
      url: `/v1/signing-requests/${createdRequest.id}/audit`,
    });
    expect(existingAuditResponse.statusCode).toBe(200);
    expect(existingAuditResponse.json().chainIntegrity).toEqual({ valid: true });
    expect(existingAuditResponse.json().events.length).toBeGreaterThanOrEqual(1);

    await application.close();
  });

  it("reconciles SUBMITTED RPC TIMEOUT attempt to EXECUTED on worker tick, closes sibling ACTIVE sessions, and preserves audit chain", async () => {
    const rpcClient = createRpcHarness();
    const feePayerKeypair = Keypair.random();
    const submittedTransactionHash = "d".repeat(64);
    let polledTransactionOutcome: Awaited<ReturnType<StellarRpcClient["getTransactionOutcome"]>> = {
      status: "NOT_FOUND",
      ledgerNumber: null,
    };

    rpcClient.sendSignedTransactionAndPoll = async () => ({
      txHash: submittedTransactionHash,
      status: "TIMEOUT",
      ledgerNumber: null,
      errorMessage: "Timed out waiting for Soroban transaction confirmation",
    });
    rpcClient.getTransactionOutcome = async (queriedHash) => {
      expect(queriedHash).toBe(submittedTransactionHash);
      return polledTransactionOutcome;
    };

    const application = await buildApp({ config: cfg, db: conn.db, rpcClient });

    const ed25519Keypair = Keypair.random();
    const ed25519PublicKeyHex = Buffer.from(ed25519Keypair.rawPublicKey()).toString("hex");

    const accountRegistrationResponse = await application.inject({
      method: "POST",
      url: "/v1/smart-accounts",
      payload: { contractId: SAMPLE_ACCOUNT_C, label: "Worker Reconciliation Vault" },
    });
    expect(accountRegistrationResponse.statusCode).toBe(201);
    const registeredSmartAccount = accountRegistrationResponse.json();

    const simulatedTransactionXdr = buildSimulatedTxXdr(SAMPLE_ACCOUNT_C, 100_500, "transfer");
    const createRequestResponse = await application.inject({
      method: "POST",
      url: "/v1/signing-requests",
      payload: {
        smartAccountId: registeredSmartAccount.id,
        title: "Worker Timeout Recovery Transfer",
        requiredThreshold: 1,
        contextRuleIds: [0],
        simulatedTransactionXdr,
        participants: [
          {
            signerType: "ED25519_EXTERNAL",
            verifierAddress: ED25519_VERIFIER_C,
            publicKeyHex: ed25519PublicKeyHex,
            label: "Signer One",
          },
        ],
      },
    });
    expect(createRequestResponse.statusCode).toBe(201);
    const createdRequest = createRequestResponse.json();
    const primarySessionId = createdRequest.sessions[0].id as string;

    const siblingSessionResponse = await application.inject({
      method: "POST",
      url: `/v1/signing-requests/${createdRequest.id}/sessions`,
      payload: { createdBy: "sibling-reviewer" },
    });
    expect(siblingSessionResponse.statusCode).toBe(201);
    const siblingSessionId = siblingSessionResponse.json().sessionId as string;

    const authorizationDigest = Buffer.from(createdRequest.entries[0].authDigestHex, "hex");
    const validEd25519Signature = Buffer.from(ed25519Keypair.sign(authorizationDigest)).toString(
      "hex",
    );

    const signResponse = await application.inject({
      method: "POST",
      url: `/v1/signing-requests/${createdRequest.id}/signatures`,
      payload: {
        signerType: "ED25519_EXTERNAL",
        sessionId: primarySessionId,
        expectedFrozenContextHash: createdRequest.frozenContextHash,
        verifierAddress: ED25519_VERIFIER_C,
        publicKeyHex: ed25519PublicKeyHex,
        signatureHex: validEd25519Signature,
      },
    });
    expect(signResponse.statusCode).toBe(200);
    expect(signResponse.json().status).toBe("READY");

    const assembleResponse = await application.inject({
      method: "POST",
      url: `/v1/signing-requests/${createdRequest.id}/assemble`,
      payload: { sessionId: primarySessionId },
    });
    expect(assembleResponse.statusCode).toBe(200);
    const assembledBody = assembleResponse.json();

    const signedOuterTransactionXdr = buildSignedOuterSubmissionTransactionXdr({
      feePayerKeypair,
      hostFunctionXdr: assembledBody.hostFunctionXdr,
      assembledAuthEntryXdrs: assembledBody.assembledAuthEntryXdrs,
    });

    const timeoutSubmitResponse = await application.inject({
      method: "POST",
      url: `/v1/signing-requests/${createdRequest.id}/submit`,
      payload: {
        channel: "RPC",
        sessionId: primarySessionId,
        signedTransactionXdr: signedOuterTransactionXdr,
      },
    });
    expect(timeoutSubmitResponse.statusCode).toBe(200);
    expect(timeoutSubmitResponse.json().status).toBe("TIMEOUT");

    // 1. NOT_FOUND before minExpirationLedger leaves request SUBMITTED
    const pendingTickResult = await runWorkerTick({ db: conn.db, rpcClient });
    expect(pendingTickResult.reconciledExecutedRequestIds).toEqual([]);
    expect(pendingTickResult.reconciledFailedRequestIds).toEqual([]);

    const stillSubmittedResponse = await application.inject({
      method: "GET",
      url: `/v1/signing-requests/${createdRequest.id}`,
    });
    expect(stillSubmittedResponse.statusCode).toBe(200);
    expect(stillSubmittedResponse.json().status).toBe("SUBMITTED");
    expect(
      stillSubmittedResponse
        .json()
        .sessions.every((sessionRow: { status: string }) => sessionRow.status === "ACTIVE"),
    ).toBe(true);

    // 2. Subsequent RPC SUCCESS reconciles request to EXECUTED and closes sessions
    polledTransactionOutcome = {
      status: "SUCCESS",
      ledgerNumber: 100_088,
    };
    const executedTickResult = await runWorkerTick({ db: conn.db, rpcClient });
    expect(executedTickResult.reconciledExecutedRequestIds).toEqual([createdRequest.id]);
    expect(executedTickResult.reconciledFailedRequestIds).toEqual([]);

    const reconciledDetailResponse = await application.inject({
      method: "GET",
      url: `/v1/signing-requests/${createdRequest.id}`,
    });
    expect(reconciledDetailResponse.statusCode).toBe(200);
    const reconciledDetail = reconciledDetailResponse.json();
    expect(reconciledDetail.status).toBe("EXECUTED");
    expect(reconciledDetail.attempts[0].status).toBe("SUCCESS");
    expect(reconciledDetail.attempts[0].ledgerNumber).toBe(100_088);

    const primarySessionAfterReconcile = reconciledDetail.sessions.find(
      (sessionRow: { id: string }) => sessionRow.id === primarySessionId,
    );
    const siblingSessionAfterReconcile = reconciledDetail.sessions.find(
      (sessionRow: { id: string }) => sessionRow.id === siblingSessionId,
    );
    expect(primarySessionAfterReconcile?.status).toBe("COMPLETED");
    expect(primarySessionAfterReconcile?.closedAt).not.toBeNull();
    expect(siblingSessionAfterReconcile?.status).toBe("CLOSED");
    expect(siblingSessionAfterReconcile?.closedAt).not.toBeNull();

    const allAuditEvents = await conn.db.select().from(auditEvents).orderBy(asc(auditEvents.seq));
    const reconciledAuditEvent = allAuditEvents.find(
      (auditEvent) =>
        auditEvent.entityId === createdRequest.id &&
        auditEvent.eventType === "SIGNING_REQUEST_RECONCILED_EXECUTED",
    );
    expect(reconciledAuditEvent?.actor).toBe("worker");
    expect(verifyAuditChain(allAuditEvents)).toEqual({ valid: true });

    await application.close();
  });

  it("reconciles SUBMITTED RPC attempts to FAILED on RPC FAILED or NOT_FOUND past expiration and skips RELAYER attempts without txHash", async () => {
    const rpcClient = createRpcHarness();
    const feePayerKeypair = Keypair.random();
    const failedOnChainTxHash = "e".repeat(64);
    const expiredNotFoundTxHash = "f".repeat(64);
    const polledHashes: string[] = [];

    rpcClient.getTransactionOutcome = async (transactionHash) => {
      polledHashes.push(transactionHash);
      if (transactionHash === failedOnChainTxHash) {
        return {
          status: "FAILED",
          ledgerNumber: 100_091,
          errorMessage: "Transaction execution FAILED on-chain",
        };
      }
      return {
        status: "NOT_FOUND",
        ledgerNumber: null,
      };
    };

    const application = await buildApp({ config: cfg, db: conn.db, rpcClient });

    const ed25519Keypair = Keypair.random();
    const ed25519PublicKeyHex = Buffer.from(ed25519Keypair.rawPublicKey()).toString("hex");

    const accountRegistrationResponse = await application.inject({
      method: "POST",
      url: "/v1/smart-accounts",
      payload: { contractId: SAMPLE_ACCOUNT_C, label: "Worker Failure Reconciliation Vault" },
    });
    expect(accountRegistrationResponse.statusCode).toBe(201);
    const registeredSmartAccount = accountRegistrationResponse.json();

    const createReadyAndSubmittedRequest = async (params: {
      title: string;
      expirationLedger: number;
      submissionChannel: "RPC" | "RELAYER";
      attemptStatus: "SUBMITTED" | "TIMEOUT";
      txHash: string | null;
    }): Promise<{ requestId: string; attemptId: string }> => {
      const simulatedTransactionXdr = buildSimulatedTxXdr(
        SAMPLE_ACCOUNT_C,
        params.expirationLedger,
        "transfer",
      );
      const createResponse = await application.inject({
        method: "POST",
        url: "/v1/signing-requests",
        payload: {
          smartAccountId: registeredSmartAccount.id,
          title: params.title,
          requiredThreshold: 1,
          contextRuleIds: [0],
          simulatedTransactionXdr,
          participants: [
            {
              signerType: "ED25519_EXTERNAL",
              verifierAddress: ED25519_VERIFIER_C,
              publicKeyHex: ed25519PublicKeyHex,
            },
          ],
        },
      });
      expect(createResponse.statusCode).toBe(201);
      const createdRequest = createResponse.json();

      const authorizationDigest = Buffer.from(createdRequest.entries[0].authDigestHex, "hex");
      const validSignature = Buffer.from(ed25519Keypair.sign(authorizationDigest)).toString("hex");
      const signResponse = await application.inject({
        method: "POST",
        url: `/v1/signing-requests/${createdRequest.id}/signatures`,
        payload: {
          signerType: "ED25519_EXTERNAL",
          sessionId: createdRequest.sessions[0].id,
          expectedFrozenContextHash: createdRequest.frozenContextHash,
          verifierAddress: ED25519_VERIFIER_C,
          publicKeyHex: ed25519PublicKeyHex,
          signatureHex: validSignature,
        },
      });
      expect(signResponse.statusCode).toBe(200);

      const attemptId = crypto.randomUUID();
      const attemptTimestamp = new Date();
      await conn.db
        .update(signingRequests)
        .set({ status: "SUBMITTED", updatedAt: attemptTimestamp })
        .where(eq(signingRequests.id, createdRequest.id));

      await conn.db.insert(transactionAttempts).values({
        id: attemptId,
        signingRequestId: createdRequest.id,
        sessionId: createdRequest.sessions[0].id,
        submissionChannel: params.submissionChannel,
        status: params.attemptStatus,
        feePayerAddress: params.submissionChannel === "RPC" ? feePayerKeypair.publicKey() : null,
        assembledTxXdr: null,
        txHash: params.txHash,
        ledgerNumber: null,
        errorMessage: null,
        createdAt: attemptTimestamp,
        updatedAt: attemptTimestamp,
      });

      return { requestId: createdRequest.id as string, attemptId };
    };

    const failedRpcRecord = await createReadyAndSubmittedRequest({
      title: "RPC Failed On-Chain Request",
      expirationLedger: 100_500,
      submissionChannel: "RPC",
      attemptStatus: "TIMEOUT",
      txHash: failedOnChainTxHash,
    });
    const expiredNotFoundRecord = await createReadyAndSubmittedRequest({
      title: "RPC Dropped Past Expiration Request",
      expirationLedger: 100_300,
      submissionChannel: "RPC",
      attemptStatus: "TIMEOUT",
      txHash: expiredNotFoundTxHash,
    });
    const relayerPendingRecord = await createReadyAndSubmittedRequest({
      title: "Relayer Pending Without TxHash",
      expirationLedger: 100_600,
      submissionChannel: "RELAYER",
      attemptStatus: "SUBMITTED",
      txHash: null,
    });

    // Advance ledger past expiredNotFoundRecord.minExpirationLedger (100_300)
    currentLedger = 100_300;
    const workerTickResult = await runWorkerTick({ db: conn.db, rpcClient });

    expect(polledHashes.sort()).toEqual([failedOnChainTxHash, expiredNotFoundTxHash].sort());
    expect(workerTickResult.reconciledExecutedRequestIds).toEqual([]);
    expect(workerTickResult.reconciledFailedRequestIds.sort()).toEqual(
      [failedRpcRecord.requestId, expiredNotFoundRecord.requestId].sort(),
    );

    const [failedRequestDetail, expiredRequestDetail, relayerRequestDetail] = await Promise.all([
      application.inject({
        method: "GET",
        url: `/v1/signing-requests/${failedRpcRecord.requestId}`,
      }),
      application.inject({
        method: "GET",
        url: `/v1/signing-requests/${expiredNotFoundRecord.requestId}`,
      }),
      application.inject({
        method: "GET",
        url: `/v1/signing-requests/${relayerPendingRecord.requestId}`,
      }),
    ]);

    expect(failedRequestDetail.json().status).toBe("FAILED");
    expect(failedRequestDetail.json().attempts[0].status).toBe("FAILED");
    expect(failedRequestDetail.json().attempts[0].ledgerNumber).toBe(100_091);

    expect(expiredRequestDetail.json().status).toBe("FAILED");
    expect(expiredRequestDetail.json().attempts[0].status).toBe("FAILED");
    expect(expiredRequestDetail.json().attempts[0].errorMessage).toContain("not found on-chain");

    expect(relayerRequestDetail.json().status).toBe("SUBMITTED");
    expect(relayerRequestDetail.json().attempts[0].status).toBe("SUBMITTED");

    const allAuditEvents = await conn.db.select().from(auditEvents).orderBy(asc(auditEvents.seq));
    const failureAuditEvents = allAuditEvents.filter(
      (auditEvent) => auditEvent.eventType === "SIGNING_REQUEST_RECONCILED_FAILED",
    );
    expect(failureAuditEvents).toHaveLength(2);
    expect(failureAuditEvents.every((auditEvent) => auditEvent.actor === "worker")).toBe(true);
    expect(verifyAuditChain(allAuditEvents)).toEqual({ valid: true });

    await application.close();
  });

  it("invalidates OPEN/READY requests on unknown WASM upgrades, cross-scheme upgrades, and schemeOverride drift while keeping repeated ticks idempotent", async () => {
    const rpcClient = createRpcHarness();
    let observedWasmHashHex: string | null = V08_WASM_HASH;
    let observedInferredScheme: "legacy-concat" | "preimage-v1" | null = "preimage-v1";
    rpcClient.getContractWasmHash = async () => ({
      wasmHashHex: observedWasmHashHex,
      inferredScheme: observedInferredScheme,
    });

    const application = await buildApp({ config: cfg, db: conn.db, rpcClient });

    const ed25519Keypair = Keypair.random();
    const ed25519PublicKeyHex = Buffer.from(ed25519Keypair.rawPublicKey()).toString("hex");

    // 1. Register standard account (known WASM, schemeOverride=false) and create OPEN request
    const primaryAccountResponse = await application.inject({
      method: "POST",
      url: "/v1/smart-accounts",
      payload: { contractId: SAMPLE_ACCOUNT_C, label: "WASM Drift Guard Vault" },
    });
    expect(primaryAccountResponse.statusCode).toBe(201);
    const primaryAccount = primaryAccountResponse.json();
    expect(primaryAccount.schemeOverride).toBe(false);

    const openRequestResponse = await application.inject({
      method: "POST",
      url: "/v1/signing-requests",
      payload: {
        smartAccountId: primaryAccount.id,
        title: "Open Request Before Unknown WASM Upgrade",
        requiredThreshold: 1,
        contextRuleIds: [0],
        simulatedTransactionXdr: buildSimulatedTxXdr(SAMPLE_ACCOUNT_C, 100_500, "transfer"),
        participants: [
          {
            signerType: "ED25519_EXTERNAL",
            verifierAddress: ED25519_VERIFIER_C,
            publicKeyHex: ed25519PublicKeyHex,
          },
        ],
      },
    });
    expect(openRequestResponse.statusCode).toBe(201);
    const openRequest = openRequestResponse.json();

    // Upgrade contract to an unrecognized WASM hash (inferredScheme: null)
    const unknownWasmHashHex = "1".repeat(64);
    observedWasmHashHex = unknownWasmHashHex;
    observedInferredScheme = null;

    const unknownUpgradeTick = await runWorkerTick({ db: conn.db, rpcClient });
    expect(unknownUpgradeTick.invalidatedRequestIds).toEqual([openRequest.id]);

    const openRequestAfterUnknownUpgrade = await application.inject({
      method: "GET",
      url: `/v1/signing-requests/${openRequest.id}`,
    });
    expect(openRequestAfterUnknownUpgrade.json().status).toBe("INVALIDATED");
    expect(openRequestAfterUnknownUpgrade.json().sessions[0].status).toBe("CLOSED");
    expect(openRequestAfterUnknownUpgrade.json().sessions[0].closedAt).not.toBeNull();

    const primaryAccountAfterUnknownUpgrade = await application.inject({
      method: "GET",
      url: `/v1/smart-accounts/${primaryAccount.id}`,
    });
    expect(primaryAccountAfterUnknownUpgrade.json().currentWasmHash).toBe(unknownWasmHashHex);
    expect(primaryAccountAfterUnknownUpgrade.json().authDigestScheme).toBe("preimage-v1");

    // Repeated tick with unchanged WASM hash must be a strict no-op (zero extra audit events)
    const auditCountBeforeRepeatTick = (await conn.db.select().from(auditEvents)).length;
    const repeatedTick = await runWorkerTick({ db: conn.db, rpcClient });
    expect(repeatedTick.invalidatedRequestIds).toEqual([]);
    const auditCountAfterRepeatTick = (await conn.db.select().from(auditEvents)).length;
    expect(auditCountAfterRepeatTick).toBe(auditCountBeforeRepeatTick);

    // 2. Create READY request and upgrade to a different known scheme (legacy-concat)
    const readyRequestResponse = await application.inject({
      method: "POST",
      url: "/v1/signing-requests",
      payload: {
        smartAccountId: primaryAccount.id,
        title: "Ready Request Before Cross-Scheme Upgrade",
        requiredThreshold: 1,
        contextRuleIds: [0],
        simulatedTransactionXdr: buildSimulatedTxXdr(SAMPLE_ACCOUNT_C, 100_600, "transfer"),
        participants: [
          {
            signerType: "ED25519_EXTERNAL",
            verifierAddress: ED25519_VERIFIER_C,
            publicKeyHex: ed25519PublicKeyHex,
          },
        ],
      },
    });
    expect(readyRequestResponse.statusCode).toBe(201);
    const readyRequest = readyRequestResponse.json();

    const readyDigest = Buffer.from(readyRequest.entries[0].authDigestHex, "hex");
    const readySignatureHex = Buffer.from(ed25519Keypair.sign(readyDigest)).toString("hex");
    const signReadyResponse = await application.inject({
      method: "POST",
      url: `/v1/signing-requests/${readyRequest.id}/signatures`,
      payload: {
        signerType: "ED25519_EXTERNAL",
        sessionId: readyRequest.sessions[0].id,
        expectedFrozenContextHash: readyRequest.frozenContextHash,
        verifierAddress: ED25519_VERIFIER_C,
        publicKeyHex: ed25519PublicKeyHex,
        signatureHex: readySignatureHex,
      },
    });
    expect(signReadyResponse.statusCode).toBe(200);
    expect(signReadyResponse.json().status).toBe("READY");

    const legacyWasmHashHex = "2".repeat(64);
    observedWasmHashHex = legacyWasmHashHex;
    observedInferredScheme = "legacy-concat";

    const crossSchemeTick = await runWorkerTick({ db: conn.db, rpcClient });
    expect(crossSchemeTick.invalidatedRequestIds).toEqual([readyRequest.id]);

    const readyRequestAfterCrossScheme = await application.inject({
      method: "GET",
      url: `/v1/signing-requests/${readyRequest.id}`,
    });
    expect(readyRequestAfterCrossScheme.json().status).toBe("INVALIDATED");
    expect(readyRequestAfterCrossScheme.json().sessions[0].status).toBe("CLOSED");

    const primaryAccountAfterCrossScheme = await application.inject({
      method: "GET",
      url: `/v1/smart-accounts/${primaryAccount.id}`,
    });
    expect(primaryAccountAfterCrossScheme.json().currentWasmHash).toBe(legacyWasmHashHex);
    expect(primaryAccountAfterCrossScheme.json().authDigestScheme).toBe("legacy-concat");

    // 3. Account with schemeOverride=true and initial null currentWasmHash hydrates cleanly without spurious invalidation,
    //    then invalidates conservatively on a subsequent WASM hash change.
    const overrideContractId = StrKey.encodeContract(Buffer.alloc(32, 0x55));
    const overrideWasmBaselineHex = "3".repeat(64);
    const overrideWasmUpgradedHex = "4".repeat(64);
    let overrideLiveWasmHash: string | null = null;
    let overrideLiveInferredScheme: "legacy-concat" | "preimage-v1" | null = null;

    rpcClient.getContractWasmHash = async (contractId) => {
      if (contractId === overrideContractId) {
        return {
          wasmHashHex: overrideLiveWasmHash,
          inferredScheme: overrideLiveInferredScheme,
        };
      }
      return {
        wasmHashHex: observedWasmHashHex,
        inferredScheme: observedInferredScheme,
      };
    };

    const overrideAccountResponse = await application.inject({
      method: "POST",
      url: "/v1/smart-accounts",
      payload: {
        contractId: overrideContractId,
        label: "Override Baseline Vault",
        authDigestSchemeOverride: "preimage-v1",
      },
    });
    expect(overrideAccountResponse.statusCode).toBe(201);
    const overrideAccount = overrideAccountResponse.json();
    expect(overrideAccount.currentWasmHash).toBeNull();
    expect(overrideAccount.schemeOverride).toBe(true);

    const overrideOpenRequestResponse = await application.inject({
      method: "POST",
      url: "/v1/signing-requests",
      payload: {
        smartAccountId: overrideAccount.id,
        title: "Override Account Open Request",
        requiredThreshold: 1,
        contextRuleIds: [0],
        simulatedTransactionXdr: buildSimulatedTxXdr(overrideContractId, 100_700, "transfer"),
        participants: [
          {
            signerType: "ED25519_EXTERNAL",
            verifierAddress: ED25519_VERIFIER_C,
            publicKeyHex: ed25519PublicKeyHex,
          },
        ],
      },
    });
    expect(overrideOpenRequestResponse.statusCode).toBe(201);
    const overrideOpenRequest = overrideOpenRequestResponse.json();

    // First WASM discovery (null -> baseline hash) populates currentWasmHash without invalidating
    overrideLiveWasmHash = overrideWasmBaselineHex;
    overrideLiveInferredScheme = "preimage-v1";
    const baselineHydrationTick = await runWorkerTick({ db: conn.db, rpcClient });
    expect(baselineHydrationTick.invalidatedRequestIds).toEqual([]);

    const overrideRequestAfterHydration = await application.inject({
      method: "GET",
      url: `/v1/signing-requests/${overrideOpenRequest.id}`,
    });
    expect(overrideRequestAfterHydration.json().status).toBe("OPEN");

    // Subsequent WASM hash change while schemeOverride=true invalidates conservatively
    overrideLiveWasmHash = overrideWasmUpgradedHex;
    overrideLiveInferredScheme = "preimage-v1";
    const overrideUpgradeTick = await runWorkerTick({ db: conn.db, rpcClient });
    expect(overrideUpgradeTick.invalidatedRequestIds).toEqual([overrideOpenRequest.id]);

    const overrideRequestAfterUpgrade = await application.inject({
      method: "GET",
      url: `/v1/signing-requests/${overrideOpenRequest.id}`,
    });
    expect(overrideRequestAfterUpgrade.json().status).toBe("INVALIDATED");
    expect(overrideRequestAfterUpgrade.json().sessions[0].status).toBe("CLOSED");

    const allAuditEvents = await conn.db.select().from(auditEvents).orderBy(asc(auditEvents.seq));
    const unknownDriftEvent = allAuditEvents.find(
      (auditEvent) =>
        auditEvent.entityId === openRequest.id &&
        auditEvent.eventType === "SIGNING_REQUEST_INVALIDATED_SCHEME_DRIFT",
    );
    const crossSchemeDriftEvent = allAuditEvents.find(
      (auditEvent) =>
        auditEvent.entityId === readyRequest.id &&
        auditEvent.eventType === "SIGNING_REQUEST_INVALIDATED_SCHEME_DRIFT",
    );
    const overrideDriftEvent = allAuditEvents.find(
      (auditEvent) =>
        auditEvent.entityId === overrideOpenRequest.id &&
        auditEvent.eventType === "SIGNING_REQUEST_INVALIDATED_SCHEME_DRIFT",
    );
    expect(unknownDriftEvent?.payload.reason).toBe("UNKNOWN_WASM_UPGRADE");
    expect(crossSchemeDriftEvent?.payload.reason).toBe("KNOWN_SCHEME_CHANGE");
    expect(overrideDriftEvent?.payload.reason).toBe("SCHEME_OVERRIDE_RECONFIRM_REQUIRED");
    expect(verifyAuditChain(allAuditEvents)).toEqual({ valid: true });

    await application.close();
  });

  it("cancels OPEN and READY signing requests, closes active sessions, enforces 400/401/404/409 guards, and logs audit events", async () => {
    const rpcClient = createRpcHarness();
    const configuredOperatorToken = "operator-cancel-secret-token-2026";
    const authenticatedConfig = {
      ...cfg,
      operatorApiToken: configuredOperatorToken,
    };
    const application = await buildApp({
      config: authenticatedConfig,
      db: conn.db,
      rpcClient,
    });
    const operatorHeaders = {
      authorization: `Bearer ${configuredOperatorToken}`,
      "x-quorum-actor": "treasury-canceller",
    };

    // 1. Auth (401), bad UUID (400), bad reason (400), and unknown UUID (404) checks
    const unauthenticatedCancelResponse = await application.inject({
      method: "POST",
      url: `/v1/signing-requests/${crypto.randomUUID()}/cancel`,
      payload: { reason: "Unauthorized attempt" },
    });
    expect(unauthenticatedCancelResponse.statusCode).toBe(401);
    expect(unauthenticatedCancelResponse.json().error.code).toBe("UNAUTHORIZED");

    const invalidUuidCancelResponse = await application.inject({
      method: "POST",
      url: "/v1/signing-requests/not-a-uuid/cancel",
      headers: operatorHeaders,
      payload: {},
    });
    expect(invalidUuidCancelResponse.statusCode).toBe(400);
    expect(invalidUuidCancelResponse.json().error.code).toBe("VALIDATION_ERROR");

    const blankReasonCancelResponse = await application.inject({
      method: "POST",
      url: `/v1/signing-requests/${crypto.randomUUID()}/cancel`,
      headers: operatorHeaders,
      payload: { reason: "   " },
    });
    expect(blankReasonCancelResponse.statusCode).toBe(400);
    expect(blankReasonCancelResponse.json().error.code).toBe("VALIDATION_ERROR");

    const unknownRequestCancelResponse = await application.inject({
      method: "POST",
      url: "/v1/signing-requests/00000000-0000-4000-8000-000000000000/cancel",
      headers: operatorHeaders,
      payload: { reason: "Missing request" },
    });
    expect(unknownRequestCancelResponse.statusCode).toBe(404);
    expect(unknownRequestCancelResponse.json().error.code).toBe("NOT_FOUND");

    // Register smart account and create two signing requests (one cancelled from OPEN, one from READY)
    const accountRegistrationResponse = await application.inject({
      method: "POST",
      url: "/v1/smart-accounts",
      headers: operatorHeaders,
      payload: { contractId: SAMPLE_ACCOUNT_C, label: "Cancellation Lifecycle Vault" },
    });
    expect(accountRegistrationResponse.statusCode).toBe(201);
    const registeredSmartAccount = accountRegistrationResponse.json();

    const ed25519Keypair = Keypair.random();
    const ed25519PublicKeyHex = Buffer.from(ed25519Keypair.rawPublicKey()).toString("hex");
    const feePayerKeypair = Keypair.random();

    const openRequestResponse = await application.inject({
      method: "POST",
      url: "/v1/signing-requests",
      headers: operatorHeaders,
      payload: {
        smartAccountId: registeredSmartAccount.id,
        title: "Mistaken Open Proposal",
        requiredThreshold: 1,
        contextRuleIds: [0],
        simulatedTransactionXdr: buildSimulatedTxXdr(SAMPLE_ACCOUNT_C, 100_500, "transfer"),
        participants: [
          {
            signerType: "ED25519_EXTERNAL",
            verifierAddress: ED25519_VERIFIER_C,
            publicKeyHex: ed25519PublicKeyHex,
            label: "Signer One",
          },
        ],
      },
    });
    expect(openRequestResponse.statusCode).toBe(201);
    const openRequest = openRequestResponse.json();

    const siblingSessionResponse = await application.inject({
      method: "POST",
      url: `/v1/signing-requests/${openRequest.id}/sessions`,
      headers: operatorHeaders,
      payload: { createdBy: "second-cosigner" },
    });
    expect(siblingSessionResponse.statusCode).toBe(201);

    // 2. Cancel OPEN request with reason -> 200 CANCELLED and all ACTIVE sessions CLOSED
    const cancelOpenResponse = await application.inject({
      method: "POST",
      url: `/v1/signing-requests/${openRequest.id}/cancel`,
      headers: operatorHeaders,
      payload: { reason: "Incorrect transfer amount" },
    });
    expect(cancelOpenResponse.statusCode).toBe(200);
    const cancelledOpenDetail = cancelOpenResponse.json();
    expect(cancelledOpenDetail.status).toBe("CANCELLED");
    expect(cancelledOpenDetail.sessions).toHaveLength(2);
    expect(
      cancelledOpenDetail.sessions.every(
        (sessionRecord: { status: string; closedAt: string | null }) =>
          sessionRecord.status === "CLOSED" && sessionRecord.closedAt !== null,
      ),
    ).toBe(true);

    // 3. Follow-up lifecycle mutations on CANCELLED request all return 409 CONFLICT
    const openAuthorizationDigest = Buffer.from(openRequest.entries[0].authDigestHex, "hex");
    const openSignatureHex = Buffer.from(ed25519Keypair.sign(openAuthorizationDigest)).toString(
      "hex",
    );

    const postCancelSignatureResponse = await application.inject({
      method: "POST",
      url: `/v1/signing-requests/${openRequest.id}/signatures`,
      payload: {
        signerType: "ED25519_EXTERNAL",
        expectedFrozenContextHash: openRequest.frozenContextHash,
        verifierAddress: ED25519_VERIFIER_C,
        publicKeyHex: ed25519PublicKeyHex,
        signatureHex: openSignatureHex,
      },
    });
    expect(postCancelSignatureResponse.statusCode).toBe(409);
    expect(postCancelSignatureResponse.json().error.code).toBe("CONFLICT");

    const postCancelSessionResponse = await application.inject({
      method: "POST",
      url: `/v1/signing-requests/${openRequest.id}/sessions`,
      headers: operatorHeaders,
      payload: {},
    });
    expect(postCancelSessionResponse.statusCode).toBe(409);

    const postCancelAssembleResponse = await application.inject({
      method: "POST",
      url: `/v1/signing-requests/${openRequest.id}/assemble`,
      headers: operatorHeaders,
      payload: {},
    });
    expect(postCancelAssembleResponse.statusCode).toBe(409);

    const postCancelResimulateResponse = await application.inject({
      method: "POST",
      url: `/v1/signing-requests/${openRequest.id}/resimulate`,
      headers: operatorHeaders,
      payload: { feePayerAddress: feePayerKeypair.publicKey() },
    });
    expect(postCancelResimulateResponse.statusCode).toBe(409);

    const postCancelSubmitResponse = await application.inject({
      method: "POST",
      url: `/v1/signing-requests/${openRequest.id}/submit`,
      headers: operatorHeaders,
      payload: { channel: "RPC", signedTransactionXdr: "AAAA" },
    });
    expect(postCancelSubmitResponse.statusCode).toBe(409);

    const secondCancelResponse = await application.inject({
      method: "POST",
      url: `/v1/signing-requests/${openRequest.id}/cancel`,
      headers: operatorHeaders,
    });
    expect(secondCancelResponse.statusCode).toBe(409);
    expect(secondCancelResponse.json().error.code).toBe("CONFLICT");

    // 4. Cancel READY request with omitted body -> 200 CANCELLED
    const readyRequestResponse = await application.inject({
      method: "POST",
      url: "/v1/signing-requests",
      headers: operatorHeaders,
      payload: {
        smartAccountId: registeredSmartAccount.id,
        title: "Superseded Ready Proposal",
        requiredThreshold: 1,
        contextRuleIds: [0],
        simulatedTransactionXdr: buildSimulatedTxXdr(SAMPLE_ACCOUNT_C, 100_600, "transfer"),
        participants: [
          {
            signerType: "ED25519_EXTERNAL",
            verifierAddress: ED25519_VERIFIER_C,
            publicKeyHex: ed25519PublicKeyHex,
            label: "Signer One",
          },
        ],
      },
    });
    expect(readyRequestResponse.statusCode).toBe(201);
    const readyRequest = readyRequestResponse.json();

    const readyDigest = Buffer.from(readyRequest.entries[0].authDigestHex, "hex");
    const readySignatureHex = Buffer.from(ed25519Keypair.sign(readyDigest)).toString("hex");
    const readySignResponse = await application.inject({
      method: "POST",
      url: `/v1/signing-requests/${readyRequest.id}/signatures`,
      payload: {
        signerType: "ED25519_EXTERNAL",
        sessionId: readyRequest.sessions[0].id,
        expectedFrozenContextHash: readyRequest.frozenContextHash,
        verifierAddress: ED25519_VERIFIER_C,
        publicKeyHex: ed25519PublicKeyHex,
        signatureHex: readySignatureHex,
      },
    });
    expect(readySignResponse.statusCode).toBe(200);
    expect(readySignResponse.json().status).toBe("READY");

    const cancelReadyResponse = await application.inject({
      method: "POST",
      url: `/v1/signing-requests/${readyRequest.id}/cancel`,
      headers: operatorHeaders,
    });
    expect(cancelReadyResponse.statusCode).toBe(200);
    expect(cancelReadyResponse.json().status).toBe("CANCELLED");
    expect(cancelReadyResponse.json().sessions[0].status).toBe("CLOSED");

    // 5. Non-cancellable terminal/in-flight statuses reject with 409 CONFLICT
    for (const nonCancellableStatus of [
      "SUBMITTED",
      "EXECUTED",
      "EXPIRED",
      "FAILED",
      "INVALIDATED",
    ] as const) {
      await conn.db
        .update(signingRequests)
        .set({ status: nonCancellableStatus, updatedAt: new Date() })
        .where(eq(signingRequests.id, readyRequest.id));

      const blockedCancelResponse = await application.inject({
        method: "POST",
        url: `/v1/signing-requests/${readyRequest.id}/cancel`,
        headers: operatorHeaders,
        payload: {},
      });
      expect(blockedCancelResponse.statusCode).toBe(409);
      expect(blockedCancelResponse.json().error.code).toBe("CONFLICT");
    }

    // 6. Verify SIGNING_REQUEST_CANCELLED audit events and full chain integrity
    const allAuditEvents = await conn.db.select().from(auditEvents).orderBy(asc(auditEvents.seq));
    const cancelledOpenAudit = allAuditEvents.find(
      (auditEvent) =>
        auditEvent.entityId === openRequest.id &&
        auditEvent.eventType === "SIGNING_REQUEST_CANCELLED",
    );
    const cancelledReadyAudit = allAuditEvents.find(
      (auditEvent) =>
        auditEvent.entityId === readyRequest.id &&
        auditEvent.eventType === "SIGNING_REQUEST_CANCELLED",
    );
    expect(cancelledOpenAudit?.actor).toBe("treasury-canceller");
    expect(cancelledOpenAudit?.payload).toEqual({
      previousStatus: "OPEN",
      reason: "Incorrect transfer amount",
    });
    expect(cancelledReadyAudit?.actor).toBe("treasury-canceller");
    expect(cancelledReadyAudit?.payload).toEqual({
      previousStatus: "READY",
      reason: null,
    });
    expect(verifyAuditChain(allAuditEvents)).toEqual({ valid: true });

    await application.close();
  });

  it("updates SmartAccount label and authDigestSchemeOverride via PATCH /v1/smart-accounts/:id with drift invalidation and recovery", async () => {
    let mockedWasmHashHex = V08_WASM_HASH;
    let mockedInferredScheme: "legacy-concat" | "preimage-v1" | null = "preimage-v1";

    const rpcClient = createRpcHarness();
    rpcClient.getContractWasmHash = async () => ({
      wasmHashHex: mockedWasmHashHex,
      inferredScheme: mockedInferredScheme,
    });

    const configuredOperatorToken = "operator-patch-account-secret-2026";
    const application = await buildApp({
      config: {
        ...cfg,
        operatorApiToken: configuredOperatorToken,
      },
      db: conn.db,
      rpcClient,
    });
    const operatorHeaders = {
      authorization: `Bearer ${configuredOperatorToken}`,
      "x-quorum-actor": "treasury-admin",
    };

    // 1. Auth (401), invalid UUID (400), empty body (400), and unknown UUID (404) checks
    const unauthenticatedPatchResponse = await application.inject({
      method: "PATCH",
      url: `/v1/smart-accounts/${crypto.randomUUID()}`,
      payload: { label: "Unauthorized Rename" },
    });
    expect(unauthenticatedPatchResponse.statusCode).toBe(401);
    expect(unauthenticatedPatchResponse.json().error.code).toBe("UNAUTHORIZED");

    const invalidUuidPatchResponse = await application.inject({
      method: "PATCH",
      url: "/v1/smart-accounts/not-a-uuid",
      headers: operatorHeaders,
      payload: { label: "Invalid UUID Rename" },
    });
    expect(invalidUuidPatchResponse.statusCode).toBe(400);
    expect(invalidUuidPatchResponse.json().error.code).toBe("VALIDATION_ERROR");

    const emptyPayloadPatchResponse = await application.inject({
      method: "PATCH",
      url: `/v1/smart-accounts/${crypto.randomUUID()}`,
      headers: operatorHeaders,
      payload: {},
    });
    expect(emptyPayloadPatchResponse.statusCode).toBe(400);
    expect(emptyPayloadPatchResponse.json().error.code).toBe("VALIDATION_ERROR");

    const unknownAccountPatchResponse = await application.inject({
      method: "PATCH",
      url: `/v1/smart-accounts/${crypto.randomUUID()}`,
      headers: operatorHeaders,
      payload: { label: "Missing Account" },
    });
    expect(unknownAccountPatchResponse.statusCode).toBe(404);
    expect(unknownAccountPatchResponse.json().error.code).toBe("NOT_FOUND");

    // 2. Register SmartAccount + create OPEN and READY requests with active sessions
    const registerResponse = await application.inject({
      method: "POST",
      url: "/v1/smart-accounts",
      headers: operatorHeaders,
      payload: {
        contractId: SAMPLE_ACCOUNT_C,
        label: "Initial Treasury Account",
      },
    });
    expect(registerResponse.statusCode).toBe(201);
    const createdAccount = registerResponse.json() as {
      id: string;
      authDigestScheme: string;
      schemeOverride: boolean;
    };
    expect(createdAccount.authDigestScheme).toBe("preimage-v1");
    expect(createdAccount.schemeOverride).toBe(false);

    const signerKeypair = Keypair.random();
    const signerPublicKeyHex = Buffer.from(signerKeypair.rawPublicKey()).toString("hex");

    const createRequest = async (title: string, expirationLedger: number) => {
      const response = await application.inject({
        method: "POST",
        url: "/v1/signing-requests",
        headers: operatorHeaders,
        payload: {
          smartAccountId: createdAccount.id,
          title,
          requiredThreshold: 1,
          contextRuleIds: [0],
          simulatedTransactionXdr: buildSimulatedTxXdr(SAMPLE_ACCOUNT_C, expirationLedger),
          participants: [
            {
              signerType: "ED25519_EXTERNAL",
              verifierAddress: ED25519_VERIFIER_C,
              publicKeyHex: signerPublicKeyHex,
            },
          ],
        },
      });
      expect(response.statusCode).toBe(201);
      return response.json() as {
        id: string;
        frozenContextHash: string;
        entries: Array<{ authDigestHex: string }>;
      };
    };

    const openRequest = await createRequest("Open Treasury Request", currentLedger + 400);
    const readyRequest = await createRequest("Ready Treasury Request", currentLedger + 450);

    const openSessionResponse = await application.inject({
      method: "POST",
      url: `/v1/signing-requests/${openRequest.id}/sessions`,
      headers: operatorHeaders,
      payload: { createdBy: "treasury-admin" },
    });
    expect(openSessionResponse.statusCode).toBe(201);
    const openSession = openSessionResponse.json() as { sessionId: string };

    const readySignatureBytes = signerKeypair.sign(
      Buffer.from(readyRequest.entries[0]!.authDigestHex, "hex"),
    );
    const readySignResponse = await application.inject({
      method: "POST",
      url: `/v1/signing-requests/${readyRequest.id}/signatures`,
      payload: {
        signerType: "ED25519_EXTERNAL",
        verifierAddress: ED25519_VERIFIER_C,
        publicKeyHex: signerPublicKeyHex,
        signatureHex: Buffer.from(readySignatureBytes).toString("hex"),
        expectedFrozenContextHash: readyRequest.frozenContextHash,
      },
    });
    expect(readySignResponse.statusCode).toBe(200);

    // 3. Label-only update preserves OPEN/READY requests and ACTIVE sessions
    const renameResponse = await application.inject({
      method: "PATCH",
      url: `/v1/smart-accounts/${createdAccount.id}`,
      headers: operatorHeaders,
      payload: { label: "Renamed Treasury Account" },
    });
    expect(renameResponse.statusCode).toBe(200);
    expect(renameResponse.json()).toMatchObject({
      id: createdAccount.id,
      label: "Renamed Treasury Account",
      authDigestScheme: "preimage-v1",
      schemeOverride: false,
    });

    const [openAfterRename] = await conn.db
      .select()
      .from(signingRequests)
      .where(eq(signingRequests.id, openRequest.id));
    const [readyAfterRename] = await conn.db
      .select()
      .from(signingRequests)
      .where(eq(signingRequests.id, readyRequest.id));
    expect(openAfterRename?.status).toBe("OPEN");
    expect(readyAfterRename?.status).toBe("READY");

    // 4. Changing authDigestSchemeOverride to legacy-concat invalidates OPEN/READY requests and closes ACTIVE sessions
    const overrideResponse = await application.inject({
      method: "PATCH",
      url: `/v1/smart-accounts/${createdAccount.id}`,
      headers: operatorHeaders,
      payload: { authDigestSchemeOverride: "legacy-concat" },
    });
    expect(overrideResponse.statusCode).toBe(200);
    expect(overrideResponse.json()).toMatchObject({
      id: createdAccount.id,
      authDigestScheme: "legacy-concat",
      schemeOverride: true,
    });

    const [openAfterOverride] = await conn.db
      .select()
      .from(signingRequests)
      .where(eq(signingRequests.id, openRequest.id));
    const [readyAfterOverride] = await conn.db
      .select()
      .from(signingRequests)
      .where(eq(signingRequests.id, readyRequest.id));
    const [sessionAfterOverride] = await conn.db
      .select()
      .from(signingSessions)
      .where(eq(signingSessions.id, openSession.sessionId));
    expect(openAfterOverride?.status).toBe("INVALIDATED");
    expect(readyAfterOverride?.status).toBe("INVALIDATED");
    expect(sessionAfterOverride?.status).toBe("CLOSED");

    // 5. Clearing override (null) rejects with 400 when live WASM is unrecognized
    mockedWasmHashHex = "ff".repeat(32);
    mockedInferredScheme = null;
    const clearUnknownWasmResponse = await application.inject({
      method: "PATCH",
      url: `/v1/smart-accounts/${createdAccount.id}`,
      headers: operatorHeaders,
      payload: { authDigestSchemeOverride: null },
    });
    expect(clearUnknownWasmResponse.statusCode).toBe(400);
    expect(clearUnknownWasmResponse.json().error.code).toBe("VALIDATION_ERROR");

    // 6. Clearing override (null) succeeds when live WASM resolves to a known scheme
    mockedWasmHashHex = V08_WASM_HASH;
    mockedInferredScheme = "preimage-v1";
    const clearKnownWasmResponse = await application.inject({
      method: "PATCH",
      url: `/v1/smart-accounts/${createdAccount.id}`,
      headers: operatorHeaders,
      payload: { authDigestSchemeOverride: null },
    });
    expect(clearKnownWasmResponse.statusCode).toBe(200);
    expect(clearKnownWasmResponse.json()).toMatchObject({
      id: createdAccount.id,
      authDigestScheme: "preimage-v1",
      schemeOverride: false,
      currentWasmHash: V08_WASM_HASH,
    });

    const orderedAuditEvents = await conn.db
      .select()
      .from(auditEvents)
      .orderBy(asc(auditEvents.seq));
    expect(verifyAuditChain(orderedAuditEvents)).toEqual({ valid: true });

    await application.close();
  });

  it("revokes an ACTIVE signing session via POST /v1/signing-requests/:id/sessions/:sessionId/close while keeping sibling sessions usable", async () => {
    const rpcClient = createRpcHarness();
    const configuredOperatorToken = "operator-close-session-secret-2026";
    const application = await buildApp({
      config: {
        ...cfg,
        operatorApiToken: configuredOperatorToken,
      },
      db: conn.db,
      rpcClient,
    });
    const operatorHeaders = {
      authorization: `Bearer ${configuredOperatorToken}`,
      "x-quorum-actor": "session-security-officer",
    };

    // 1. Auth (401), bad UUIDs (400), oversized reason (400), and unknown request (404)
    const unauthenticatedResponse = await application.inject({
      method: "POST",
      url: `/v1/signing-requests/${crypto.randomUUID()}/sessions/${crypto.randomUUID()}/close`,
      payload: { reason: "Unauthorized close" },
    });
    expect(unauthenticatedResponse.statusCode).toBe(401);
    expect(unauthenticatedResponse.json().error.code).toBe("UNAUTHORIZED");

    for (const invalidUrl of [
      `/v1/signing-requests/not-a-uuid/sessions/${crypto.randomUUID()}/close`,
      `/v1/signing-requests/${crypto.randomUUID()}/sessions/not-a-uuid/close`,
    ]) {
      const invalidUuidResponse = await application.inject({
        method: "POST",
        url: invalidUrl,
        headers: operatorHeaders,
        payload: {},
      });
      expect(invalidUuidResponse.statusCode).toBe(400);
      expect(invalidUuidResponse.json().error.code).toBe("VALIDATION_ERROR");
    }

    const oversizedReasonResponse = await application.inject({
      method: "POST",
      url: `/v1/signing-requests/${crypto.randomUUID()}/sessions/${crypto.randomUUID()}/close`,
      headers: operatorHeaders,
      payload: { reason: "x".repeat(600) },
    });
    expect(oversizedReasonResponse.statusCode).toBe(400);
    expect(oversizedReasonResponse.json().error.code).toBe("VALIDATION_ERROR");

    const unknownRequestResponse = await application.inject({
      method: "POST",
      url: `/v1/signing-requests/${crypto.randomUUID()}/sessions/${crypto.randomUUID()}/close`,
      headers: operatorHeaders,
      payload: {},
    });
    expect(unknownRequestResponse.statusCode).toBe(404);
    expect(unknownRequestResponse.json().error.code).toBe("NOT_FOUND");

    // 2. Register SmartAccount + 2 requests + 2 sessions on request 1 + 1 session on request 2
    const registerResponse = await application.inject({
      method: "POST",
      url: "/v1/smart-accounts",
      headers: operatorHeaders,
      payload: { contractId: SAMPLE_ACCOUNT_C, label: "Session Revocation Treasury" },
    });
    expect(registerResponse.statusCode).toBe(201);
    const smartAccount = registerResponse.json() as { id: string };

    const signerKeypair = Keypair.random();
    const signerPublicKeyHex = Buffer.from(signerKeypair.rawPublicKey()).toString("hex");

    const createRequest = async (title: string, expirationLedger: number) => {
      const response = await application.inject({
        method: "POST",
        url: "/v1/signing-requests",
        headers: operatorHeaders,
        payload: {
          smartAccountId: smartAccount.id,
          title,
          requiredThreshold: 1,
          contextRuleIds: [0],
          simulatedTransactionXdr: buildSimulatedTxXdr(SAMPLE_ACCOUNT_C, expirationLedger),
          participants: [
            {
              signerType: "ED25519_EXTERNAL",
              verifierAddress: ED25519_VERIFIER_C,
              publicKeyHex: signerPublicKeyHex,
            },
          ],
        },
      });
      expect(response.statusCode).toBe(201);
      return response.json() as {
        id: string;
        frozenContextHash: string;
        entries: Array<{ authDigestHex: string }>;
      };
    };

    const primaryRequest = await createRequest("Primary Session Request", currentLedger + 400);
    const otherRequest = await createRequest("Other Session Request", currentLedger + 450);

    const openSession = async (requestId: string) => {
      const response = await application.inject({
        method: "POST",
        url: `/v1/signing-requests/${requestId}/sessions`,
        headers: operatorHeaders,
        payload: { createdBy: "session-security-officer" },
      });
      expect(response.statusCode).toBe(201);
      return (response.json() as { sessionId: string }).sessionId;
    };

    const revokedSessionId = await openSession(primaryRequest.id);
    const siblingSessionId = await openSession(primaryRequest.id);
    const otherRequestSessionId = await openSession(otherRequest.id);

    // 3. Unknown sessionId and cross-request sessionId return identical 404 NOT_FOUND pattern
    const randomSessionId = crypto.randomUUID();
    const unknownSessionResponse = await application.inject({
      method: "POST",
      url: `/v1/signing-requests/${primaryRequest.id}/sessions/${randomSessionId}/close`,
      headers: operatorHeaders,
      payload: {},
    });
    expect(unknownSessionResponse.statusCode).toBe(404);
    expect(unknownSessionResponse.json().error.code).toBe("NOT_FOUND");
    expect(unknownSessionResponse.json().error.message).toBe(
      `SigningSession ${randomSessionId} not found for signing request ${primaryRequest.id}`,
    );

    const crossRequestSessionResponse = await application.inject({
      method: "POST",
      url: `/v1/signing-requests/${primaryRequest.id}/sessions/${otherRequestSessionId}/close`,
      headers: operatorHeaders,
      payload: {},
    });
    expect(crossRequestSessionResponse.statusCode).toBe(404);
    expect(crossRequestSessionResponse.json().error.code).toBe("NOT_FOUND");
    expect(crossRequestSessionResponse.json().error.message).toBe(
      `SigningSession ${otherRequestSessionId} not found for signing request ${primaryRequest.id}`,
    );

    // 4. Close the target ACTIVE session -> 200 CLOSED
    const closeResponse = await application.inject({
      method: "POST",
      url: `/v1/signing-requests/${primaryRequest.id}/sessions/${revokedSessionId}/close`,
      headers: operatorHeaders,
      payload: { reason: "Shared in wrong Slack channel" },
    });
    expect(closeResponse.statusCode).toBe(200);
    const closedPayload = closeResponse.json() as {
      sessionId: string;
      signingRequestId: string;
      status: string;
      closedAt: string;
    };
    expect(closedPayload).toMatchObject({
      sessionId: revokedSessionId,
      signingRequestId: primaryRequest.id,
      status: "CLOSED",
    });
    expect(typeof closedPayload.closedAt).toBe("string");

    // 5. Re-closing an already CLOSED session -> 409 CONFLICT
    const doubleCloseResponse = await application.inject({
      method: "POST",
      url: `/v1/signing-requests/${primaryRequest.id}/sessions/${revokedSessionId}/close`,
      headers: operatorHeaders,
      payload: {},
    });
    expect(doubleCloseResponse.statusCode).toBe(409);
    expect(doubleCloseResponse.json().error.code).toBe("CONFLICT");

    // 6. Signing with revoked session -> 409 CONFLICT; signing with sibling ACTIVE session -> 200
    const signatureHex = Buffer.from(
      signerKeypair.sign(Buffer.from(primaryRequest.entries[0]!.authDigestHex, "hex")),
    ).toString("hex");

    const revokedSignatureResponse = await application.inject({
      method: "POST",
      url: `/v1/signing-requests/${primaryRequest.id}/signatures`,
      payload: {
        sessionId: revokedSessionId,
        signerType: "ED25519_EXTERNAL",
        verifierAddress: ED25519_VERIFIER_C,
        publicKeyHex: signerPublicKeyHex,
        signatureHex,
        expectedFrozenContextHash: primaryRequest.frozenContextHash,
      },
    });
    expect(revokedSignatureResponse.statusCode).toBe(409);
    expect(revokedSignatureResponse.json().error.code).toBe("CONFLICT");

    const siblingSignatureResponse = await application.inject({
      method: "POST",
      url: `/v1/signing-requests/${primaryRequest.id}/signatures`,
      payload: {
        sessionId: siblingSessionId,
        signerType: "ED25519_EXTERNAL",
        verifierAddress: ED25519_VERIFIER_C,
        publicKeyHex: signerPublicKeyHex,
        signatureHex,
        expectedFrozenContextHash: primaryRequest.frozenContextHash,
      },
    });
    expect(siblingSignatureResponse.statusCode).toBe(200);
    expect((siblingSignatureResponse.json() as { status: string }).status).toBe("READY");

    // 7. Audit trail includes SIGNING_SESSION_CLOSED and valid hash chain
    const orderedAuditEvents = await conn.db
      .select()
      .from(auditEvents)
      .orderBy(asc(auditEvents.seq));
    const closedAuditEvent = orderedAuditEvents.find(
      (eventRow) =>
        eventRow.entityType === "SIGNING_SESSION" &&
        eventRow.entityId === revokedSessionId &&
        eventRow.eventType === "SIGNING_SESSION_CLOSED",
    );
    expect(closedAuditEvent?.actor).toBe("session-security-officer");
    expect(closedAuditEvent?.payload).toEqual({
      signingRequestId: primaryRequest.id,
      reason: "Shared in wrong Slack channel",
    });
    expect(verifyAuditChain(orderedAuditEvents)).toEqual({ valid: true });

    await application.close();
  });

  it("reopens transiently FAILED requests via POST /v1/signing-requests/:id/retry for successful resubmission and commits EXPIRED when past expiration", async () => {
    let shouldFailNextBroadcast = true;
    const rpcClient = createRpcHarness();
    rpcClient.sendSignedTransactionAndPoll = async () => {
      if (shouldFailNextBroadcast) {
        shouldFailNextBroadcast = false;
        throw new Error("Transient Soroban RPC 503 gateway timeout");
      }
      return {
        status: "SUCCESS",
        txHash: "retry_recovery_success_tx_hash_01",
        ledgerNumber: currentLedger + 1,
      };
    };

    const configuredOperatorToken = "operator-retry-recovery-secret-2026";
    const application = await buildApp({
      config: {
        ...cfg,
        operatorApiToken: configuredOperatorToken,
      },
      db: conn.db,
      rpcClient,
    });
    const operatorHeaders = {
      authorization: `Bearer ${configuredOperatorToken}`,
      "x-quorum-actor": "treasury-recovery-operator",
    };

    // 1. Auth (401), invalid UUID (400), oversized reason (400), and unknown UUID (404)
    const unauthenticatedRetry = await application.inject({
      method: "POST",
      url: `/v1/signing-requests/${crypto.randomUUID()}/retry`,
      payload: { reason: "Unauthorized retry" },
    });
    expect(unauthenticatedRetry.statusCode).toBe(401);
    expect(unauthenticatedRetry.json().error.code).toBe("UNAUTHORIZED");

    const invalidUuidRetry = await application.inject({
      method: "POST",
      url: "/v1/signing-requests/not-a-uuid/retry",
      headers: operatorHeaders,
      payload: {},
    });
    expect(invalidUuidRetry.statusCode).toBe(400);
    expect(invalidUuidRetry.json().error.code).toBe("VALIDATION_ERROR");

    const oversizedReasonRetry = await application.inject({
      method: "POST",
      url: `/v1/signing-requests/${crypto.randomUUID()}/retry`,
      headers: operatorHeaders,
      payload: { reason: "r".repeat(600) },
    });
    expect(oversizedReasonRetry.statusCode).toBe(400);
    expect(oversizedReasonRetry.json().error.code).toBe("VALIDATION_ERROR");

    const unknownRequestRetry = await application.inject({
      method: "POST",
      url: `/v1/signing-requests/${crypto.randomUUID()}/retry`,
      headers: operatorHeaders,
      payload: {},
    });
    expect(unknownRequestRetry.statusCode).toBe(404);
    expect(unknownRequestRetry.json().error.code).toBe("NOT_FOUND");

    // 2. Register account and create a signing request
    const registerResponse = await application.inject({
      method: "POST",
      url: "/v1/smart-accounts",
      headers: operatorHeaders,
      payload: { contractId: SAMPLE_ACCOUNT_C, label: "Retry Recovery Treasury" },
    });
    expect(registerResponse.statusCode).toBe(201);
    const smartAccount = registerResponse.json() as { id: string };

    const signerKeypair = Keypair.random();
    const signerPublicKeyHex = Buffer.from(signerKeypair.rawPublicKey()).toString("hex");

    const createAndSignRequest = async (title: string, expirationLedger: number) => {
      const createResponse = await application.inject({
        method: "POST",
        url: "/v1/signing-requests",
        headers: operatorHeaders,
        payload: {
          smartAccountId: smartAccount.id,
          title,
          requiredThreshold: 1,
          contextRuleIds: [0],
          simulatedTransactionXdr: buildSimulatedTxXdr(SAMPLE_ACCOUNT_C, expirationLedger),
          participants: [
            {
              signerType: "ED25519_EXTERNAL",
              verifierAddress: ED25519_VERIFIER_C,
              publicKeyHex: signerPublicKeyHex,
            },
          ],
        },
      });
      expect(createResponse.statusCode).toBe(201);
      const created = createResponse.json() as {
        id: string;
        frozenContextHash: string;
        entries: Array<{ authDigestHex: string }>;
      };

      // Retry while OPEN -> 409 CONFLICT
      const openRetryResponse = await application.inject({
        method: "POST",
        url: `/v1/signing-requests/${created.id}/retry`,
        headers: operatorHeaders,
        payload: {},
      });
      expect(openRetryResponse.statusCode).toBe(409);
      expect(openRetryResponse.json().error.code).toBe("CONFLICT");

      const signatureHex = Buffer.from(
        signerKeypair.sign(Buffer.from(created.entries[0]!.authDigestHex, "hex")),
      ).toString("hex");
      const signResponse = await application.inject({
        method: "POST",
        url: `/v1/signing-requests/${created.id}/signatures`,
        payload: {
          signerType: "ED25519_EXTERNAL",
          verifierAddress: ED25519_VERIFIER_C,
          publicKeyHex: signerPublicKeyHex,
          signatureHex,
          expectedFrozenContextHash: created.frozenContextHash,
        },
      });
      expect(signResponse.statusCode).toBe(200);
      return created;
    };

    const recoverableRequest = await createAndSignRequest(
      "Transient RPC Failure Recovery",
      currentLedger + 500,
    );

    // Retry while READY -> 409 CONFLICT
    const readyRetryResponse = await application.inject({
      method: "POST",
      url: `/v1/signing-requests/${recoverableRequest.id}/retry`,
      headers: operatorHeaders,
      payload: {},
    });
    expect(readyRetryResponse.statusCode).toBe(409);
    expect(readyRetryResponse.json().error.code).toBe("CONFLICT");

    const assembleResponse = await application.inject({
      method: "POST",
      url: `/v1/signing-requests/${recoverableRequest.id}/assemble`,
      headers: operatorHeaders,
      payload: {},
    });
    expect(assembleResponse.statusCode).toBe(200);
    const assembled = assembleResponse.json() as {
      hostFunctionXdr: string;
      assembledAuthEntryXdrs: string[];
    };

    const signedOuterTxXdr = buildSignedOuterSubmissionTransactionXdr({
      feePayerKeypair: Keypair.random(),
      hostFunctionXdr: assembled.hostFunctionXdr,
      assembledAuthEntryXdrs: assembled.assembledAuthEntryXdrs,
    });

    // First /submit fails due to transient RPC error -> status FAILED
    const firstSubmitResponse = await application.inject({
      method: "POST",
      url: `/v1/signing-requests/${recoverableRequest.id}/submit`,
      headers: operatorHeaders,
      payload: { channel: "RPC", signedTransactionXdr: signedOuterTxXdr },
    });
    expect(firstSubmitResponse.statusCode).toBe(502);

    const [failedRow] = await conn.db
      .select()
      .from(signingRequests)
      .where(eq(signingRequests.id, recoverableRequest.id));
    expect(failedRow?.status).toBe("FAILED");

    // 3. Reopen FAILED -> READY via POST /retry
    const retryResponse = await application.inject({
      method: "POST",
      url: `/v1/signing-requests/${recoverableRequest.id}/retry`,
      headers: operatorHeaders,
      payload: { reason: "Retrying after Soroban RPC 503 cleared" },
    });
    expect(retryResponse.statusCode).toBe(200);
    expect((retryResponse.json() as { status: string }).status).toBe("READY");

    // Second /submit succeeds -> EXECUTED with 2 preserved transaction_attempts rows
    const secondSubmitResponse = await application.inject({
      method: "POST",
      url: `/v1/signing-requests/${recoverableRequest.id}/submit`,
      headers: operatorHeaders,
      payload: { channel: "RPC", signedTransactionXdr: signedOuterTxXdr },
    });
    expect(secondSubmitResponse.statusCode).toBe(200);
    expect((secondSubmitResponse.json() as { status: string }).status).toBe("SUCCESS");

    const [executedRow] = await conn.db
      .select()
      .from(signingRequests)
      .where(eq(signingRequests.id, recoverableRequest.id));
    expect(executedRow?.status).toBe("EXECUTED");

    const preservedAttempts = await conn.db
      .select()
      .from(transactionAttempts)
      .where(eq(transactionAttempts.signingRequestId, recoverableRequest.id));
    expect(preservedAttempts).toHaveLength(2);
    expect(preservedAttempts.map((attempt) => attempt.status).sort()).toEqual([
      "FAILED",
      "SUCCESS",
    ]);

    // Retry while EXECUTED -> 409 CONFLICT
    const executedRetryResponse = await application.inject({
      method: "POST",
      url: `/v1/signing-requests/${recoverableRequest.id}/retry`,
      headers: operatorHeaders,
      payload: {},
    });
    expect(executedRetryResponse.statusCode).toBe(409);
    expect(executedRetryResponse.json().error.code).toBe("CONFLICT");

    // 4. Expired FAILED request commits EXPIRED and returns 410 EXPIRED_AUTHORIZATION
    const expiringRequest = await createAndSignRequest(
      "Expired Failed Request",
      currentLedger + 300,
    );
    await conn.db
      .update(signingRequests)
      .set({ status: "FAILED" })
      .where(eq(signingRequests.id, expiringRequest.id));

    currentLedger += 305;
    const expiredRetryResponse = await application.inject({
      method: "POST",
      url: `/v1/signing-requests/${expiringRequest.id}/retry`,
      headers: operatorHeaders,
      payload: { reason: "Too late to retry" },
    });
    expect(expiredRetryResponse.statusCode).toBe(410);
    expect(expiredRetryResponse.json().error.code).toBe("EXPIRED_AUTHORIZATION");

    const [expiredPersistedRow] = await conn.db
      .select()
      .from(signingRequests)
      .where(eq(signingRequests.id, expiringRequest.id));
    expect(expiredPersistedRow?.status).toBe("EXPIRED");

    // 5. Audit trail contains SIGNING_REQUEST_REOPENED_FOR_RETRY and valid hash chain
    const orderedAuditEvents = await conn.db
      .select()
      .from(auditEvents)
      .orderBy(asc(auditEvents.seq));
    const reopenedAuditEvent = orderedAuditEvents.find(
      (eventRow) =>
        eventRow.entityId === recoverableRequest.id &&
        eventRow.eventType === "SIGNING_REQUEST_REOPENED_FOR_RETRY",
    );
    expect(reopenedAuditEvent?.actor).toBe("treasury-recovery-operator");
    expect(reopenedAuditEvent?.payload).toMatchObject({
      previousStatus: "FAILED",
      reason: "Retrying after Soroban RPC 503 cleared",
    });
    expect(verifyAuditChain(orderedAuditEvents)).toEqual({ valid: true });

    await application.close();
  });

  it("paginates, filters, and bounds GET /v1/smart-accounts, GET /v1/signing-requests, and GET /v1/signing-requests/:id/audit", async () => {
    const rpcClient = createMockRpcForPagination();
    const application = await buildApp({ config: cfg, db: conn.db, rpcClient });

    function createMockRpcForPagination(): StellarRpcClient {
      return createRpcHarness();
    }

    const firstAccountContractId = StrKey.encodeContract(Buffer.alloc(32, 0x71));
    const secondAccountContractId = StrKey.encodeContract(Buffer.alloc(32, 0x72));
    const thirdAccountContractId = StrKey.encodeContract(Buffer.alloc(32, 0x73));

    const firstAccountResponse = await application.inject({
      method: "POST",
      url: "/v1/smart-accounts",
      payload: { contractId: firstAccountContractId, label: "Alpha Treasury 100%" },
    });
    const secondAccountResponse = await application.inject({
      method: "POST",
      url: "/v1/smart-accounts",
      payload: { contractId: secondAccountContractId, label: "Beta Operations" },
    });
    const thirdAccountResponse = await application.inject({
      method: "POST",
      url: "/v1/smart-accounts",
      payload: { contractId: thirdAccountContractId, label: "Gamma Treasury Reserve" },
    });
    expect(firstAccountResponse.statusCode).toBe(201);
    expect(secondAccountResponse.statusCode).toBe(201);
    expect(thirdAccountResponse.statusCode).toBe(201);

    const firstAccount = firstAccountResponse.json() as { id: string };
    const secondAccount = secondAccountResponse.json() as { id: string };

    // 1. Smart accounts pagination and search (including literal % wildcard escaping)
    const pagedAccountsResponse = await application.inject({
      method: "GET",
      url: "/v1/smart-accounts?limit=2&offset=0",
    });
    expect(pagedAccountsResponse.statusCode).toBe(200);
    const pagedAccountsBody = pagedAccountsResponse.json() as {
      accounts: Array<{ id: string; label: string }>;
      total: number;
      limit: number;
      offset: number;
    };
    expect(pagedAccountsBody.total).toBe(3);
    expect(pagedAccountsBody.limit).toBe(2);
    expect(pagedAccountsBody.offset).toBe(0);
    expect(pagedAccountsBody.accounts).toHaveLength(2);

    const searchTreasuryResponse = await application.inject({
      method: "GET",
      url: "/v1/smart-accounts?search=Treasury&limit=5&offset=0",
    });
    expect(searchTreasuryResponse.statusCode).toBe(200);
    const searchTreasuryBody = searchTreasuryResponse.json() as {
      accounts: Array<{ label: string }>;
      total: number;
    };
    expect(searchTreasuryBody.total).toBe(2);
    expect(searchTreasuryBody.accounts).toHaveLength(2);

    const escapedPercentResponse = await application.inject({
      method: "GET",
      url: "/v1/smart-accounts?search=100%25",
    });
    expect(escapedPercentResponse.statusCode).toBe(200);
    const escapedPercentBody = escapedPercentResponse.json() as {
      accounts: Array<{ label: string }>;
      total: number;
    };
    expect(escapedPercentBody.total).toBe(1);
    expect(escapedPercentBody.accounts[0]?.label).toBe("Alpha Treasury 100%");

    // 2. Seed signing requests across accounts & statuses
    const signerKeypair = Keypair.random();
    const signerPublicKeyHex = Buffer.from(signerKeypair.rawPublicKey()).toString("hex");

    const createRequestForAccount = async (
      smartAccountId: string,
      contractId: string,
      title: string,
      expirationLedger: number,
    ) => {
      const response = await application.inject({
        method: "POST",
        url: "/v1/signing-requests",
        payload: {
          smartAccountId,
          title,
          requiredThreshold: 1,
          contextRuleIds: [0],
          simulatedTransactionXdr: buildSimulatedTxXdr(contractId, expirationLedger),
          participants: [
            {
              signerType: "ED25519_EXTERNAL",
              verifierAddress: ED25519_VERIFIER_C,
              publicKeyHex: signerPublicKeyHex,
            },
          ],
        },
      });
      expect(response.statusCode).toBe(201);
      return response.json() as {
        id: string;
        frozenContextHash: string;
        entries: Array<{ authDigestHex: string }>;
      };
    };

    const openRequest = await createRequestForAccount(
      firstAccount.id,
      firstAccountContractId,
      "Payroll Batch Alpha",
      currentLedger + 400,
    );
    const readyRequest = await createRequestForAccount(
      firstAccount.id,
      firstAccountContractId,
      "Vendor Settlement Alpha",
      currentLedger + 450,
    );
    const cancelledRequest = await createRequestForAccount(
      secondAccount.id,
      secondAccountContractId,
      "Operations Transfer Beta",
      currentLedger + 500,
    );

    // Transition readyRequest -> READY (and verify scoped verifiedSignatureCount)
    const rawSignature = signerKeypair.sign(
      Buffer.from(readyRequest.entries[0]!.authDigestHex, "hex"),
    );
    const signResponse = await application.inject({
      method: "POST",
      url: `/v1/signing-requests/${readyRequest.id}/signatures`,
      payload: {
        signerType: "ED25519_EXTERNAL",
        verifierAddress: ED25519_VERIFIER_C,
        publicKeyHex: signerPublicKeyHex,
        signatureHex: Buffer.from(rawSignature).toString("hex"),
        expectedFrozenContextHash: readyRequest.frozenContextHash,
      },
    });
    expect(signResponse.statusCode).toBe(200);

    // Transition cancelledRequest -> CANCELLED
    const cancelResponse = await application.inject({
      method: "POST",
      url: `/v1/signing-requests/${cancelledRequest.id}/cancel`,
      payload: { reason: "Pagination filter test cancel" },
    });
    expect(cancelResponse.statusCode).toBe(200);

    // Filter by status=OPEN, smartAccountId, search, and pagination
    const openOnlyResponse = await application.inject({
      method: "GET",
      url: "/v1/signing-requests?status=OPEN&limit=10&offset=0",
    });
    expect(openOnlyResponse.statusCode).toBe(200);
    const openOnlyBody = openOnlyResponse.json() as {
      requests: Array<{ id: string; status: string; verifiedSignatureCount: number }>;
      total: number;
      limit: number;
      offset: number;
    };
    expect(openOnlyBody.total).toBe(1);
    expect(openOnlyBody.limit).toBe(10);
    expect(openOnlyBody.offset).toBe(0);
    expect(openOnlyBody.requests[0]?.id).toBe(openRequest.id);
    expect(openOnlyBody.requests[0]?.verifiedSignatureCount).toBe(0);

    const readyOnlyResponse = await application.inject({
      method: "GET",
      url: `/v1/signing-requests?status=READY&smartAccountId=${firstAccount.id}&search=Vendor`,
    });
    expect(readyOnlyResponse.statusCode).toBe(200);
    const readyOnlyBody = readyOnlyResponse.json() as {
      requests: Array<{ id: string; verifiedSignatureCount: number }>;
      total: number;
    };
    expect(readyOnlyBody.total).toBe(1);
    expect(readyOnlyBody.requests[0]?.id).toBe(readyRequest.id);
    expect(readyOnlyBody.requests[0]?.verifiedSignatureCount).toBe(1);

    const pagedRequestsResponse = await application.inject({
      method: "GET",
      url: "/v1/signing-requests?limit=2&offset=1",
    });
    expect(pagedRequestsResponse.statusCode).toBe(200);
    const pagedRequestsBody = pagedRequestsResponse.json() as {
      requests: Array<{ id: string }>;
      total: number;
      limit: number;
      offset: number;
    };
    expect(pagedRequestsBody.total).toBe(3);
    expect(pagedRequestsBody.limit).toBe(2);
    expect(pagedRequestsBody.offset).toBe(1);
    expect(pagedRequestsBody.requests).toHaveLength(2);

    // 3. Paginated GET /v1/signing-requests/:id/audit
    const auditPageOneResponse = await application.inject({
      method: "GET",
      url: `/v1/signing-requests/${readyRequest.id}/audit?limit=1&offset=0`,
    });
    expect(auditPageOneResponse.statusCode).toBe(200);
    const auditPageOneBody = auditPageOneResponse.json() as {
      chainValid: boolean;
      chainIntegrity: { valid: boolean };
      total: number;
      limit: number;
      offset: number;
      events: Array<{ seq: number }>;
    };
    expect(auditPageOneBody.chainValid).toBe(true);
    expect(auditPageOneBody.chainIntegrity.valid).toBe(true);
    expect(auditPageOneBody.total).toBeGreaterThanOrEqual(2);
    expect(auditPageOneBody.limit).toBe(1);
    expect(auditPageOneBody.offset).toBe(0);
    expect(auditPageOneBody.events).toHaveLength(1);

    const auditPageTwoResponse = await application.inject({
      method: "GET",
      url: `/v1/signing-requests/${readyRequest.id}/audit?limit=1&offset=1`,
    });
    expect(auditPageTwoResponse.statusCode).toBe(200);
    const auditPageTwoBody = auditPageTwoResponse.json() as {
      events: Array<{ seq: number }>;
    };
    expect(auditPageTwoBody.events).toHaveLength(1);
    expect(auditPageTwoBody.events[0]?.seq).toBeGreaterThan(auditPageOneBody.events[0]!.seq);

    // 4. Invalid query parameters return 400 VALIDATION_ERROR
    for (const invalidUrl of [
      "/v1/smart-accounts?limit=0",
      "/v1/smart-accounts?limit=999",
      "/v1/smart-accounts?offset=-1",
      "/v1/signing-requests?limit=0",
      "/v1/signing-requests?limit=999",
      "/v1/signing-requests?offset=-1",
      "/v1/signing-requests?status=NOT_A_STATUS",
      "/v1/signing-requests?smartAccountId=not-a-uuid",
      `/v1/signing-requests/${readyRequest.id}/audit?limit=0`,
      `/v1/signing-requests/${readyRequest.id}/audit?limit=500`,
      `/v1/signing-requests/${readyRequest.id}/audit?offset=-1`,
    ]) {
      const invalidResponse = await application.inject({ method: "GET", url: invalidUrl });
      expect(invalidResponse.statusCode).toBe(400);
      expect((invalidResponse.json() as { error: { code: string } }).error.code).toBe(
        "VALIDATION_ERROR",
      );
    }

    await application.close();
  });

  it("rejects simulated transactions with external non-SmartAccount auth entries by default and allows them with allowExternalAuthEntries=true", async () => {
    const rpcClient = createRpcHarness();
    const application = await buildApp({ config: cfg, db: conn.db, rpcClient });

    const registerResponse = await application.inject({
      method: "POST",
      url: "/v1/smart-accounts",
      payload: { contractId: SAMPLE_ACCOUNT_C, label: "External Auth Guard Treasury" },
    });
    expect(registerResponse.statusCode).toBe(201);
    const smartAccount = registerResponse.json() as { id: string };

    const externalContractId = StrKey.encodeContract(Buffer.alloc(32, 0x88));
    const sourceKeypair = Keypair.random();

    const smartAccountEntry = new xdr.SorobanAuthorizationEntry({
      credentials: xdr.SorobanCredentials.sorobanCredentialsAddressV2(
        new xdr.SorobanAddressCredentials({
          address: Address.fromString(SAMPLE_ACCOUNT_C).toScAddress(),
          nonce: xdr.Int64.fromString("555001"),
          signatureExpirationLedger: currentLedger + 450,
          signature: xdr.ScVal.scvVoid(),
        }),
      ),
      rootInvocation: new xdr.SorobanAuthorizedInvocation({
        function: xdr.SorobanAuthorizedFunction.sorobanAuthorizedFunctionTypeContractFn(
          new xdr.InvokeContractArgs({
            contractAddress: Address.fromString(SAMPLE_TARGET_C).toScAddress(),
            functionName: "transfer",
            args: [xdr.ScVal.scvU32(42)],
          }),
        ),
        subInvocations: [],
      }),
    });

    const externalContractEntry = new xdr.SorobanAuthorizationEntry({
      credentials: xdr.SorobanCredentials.sorobanCredentialsAddress(
        new xdr.SorobanAddressCredentials({
          address: Address.fromString(externalContractId).toScAddress(),
          nonce: xdr.Int64.fromString("555002"),
          signatureExpirationLedger: currentLedger + 450,
          signature: xdr.ScVal.scvVoid(),
        }),
      ),
      rootInvocation: new xdr.SorobanAuthorizedInvocation({
        function: xdr.SorobanAuthorizedFunction.sorobanAuthorizedFunctionTypeContractFn(
          new xdr.InvokeContractArgs({
            contractAddress: Address.fromString(SAMPLE_TARGET_C).toScAddress(),
            functionName: "transfer",
            args: [xdr.ScVal.scvU32(42)],
          }),
        ),
        subInvocations: [],
      }),
    });

    const sourceAccountEntry = new xdr.SorobanAuthorizationEntry({
      credentials: xdr.SorobanCredentials.sorobanCredentialsSourceAccount(),
      rootInvocation: new xdr.SorobanAuthorizedInvocation({
        function: xdr.SorobanAuthorizedFunction.sorobanAuthorizedFunctionTypeContractFn(
          new xdr.InvokeContractArgs({
            contractAddress: Address.fromString(SAMPLE_TARGET_C).toScAddress(),
            functionName: "transfer",
            args: [xdr.ScVal.scvU32(42)],
          }),
        ),
        subInvocations: [],
      }),
    });

    const multiAuthTransactionXdr = new TransactionBuilder(
      {
        accountId: () => sourceKeypair.publicKey(),
        sequenceNumber: () => "1",
        incrementSequenceNumber: () => {},
      },
      { fee: "100", networkPassphrase: Networks.TESTNET },
    )
      .addOperation(
        Operation.invokeHostFunction({
          func: xdr.HostFunction.hostFunctionTypeInvokeContract(
            new xdr.InvokeContractArgs({
              contractAddress: Address.fromString(SAMPLE_TARGET_C).toScAddress(),
              functionName: "transfer",
              args: [xdr.ScVal.scvU32(42)],
            }),
          ),
          auth: [smartAccountEntry, externalContractEntry, sourceAccountEntry],
        }),
      )
      .setTimeout(60)
      .build()
      .toXDR();

    const signerKeypair = Keypair.random();
    const signerPublicKeyHex = Buffer.from(signerKeypair.rawPublicKey()).toString("hex");
    const basePayload = {
      smartAccountId: smartAccount.id,
      title: "Multi-Contract Auth Guard Request",
      requiredThreshold: 1,
      contextRuleIds: [0],
      simulatedTransactionXdr: multiAuthTransactionXdr,
      participants: [
        {
          signerType: "ED25519_EXTERNAL",
          verifierAddress: ED25519_VERIFIER_C,
          publicKeyHex: signerPublicKeyHex,
        },
      ],
    };

    // 1. Default (omitted allowExternalAuthEntries) -> 400 VALIDATION_ERROR with externalAuthAddresses
    const blockedResponse = await application.inject({
      method: "POST",
      url: "/v1/signing-requests",
      payload: basePayload,
    });
    expect(blockedResponse.statusCode).toBe(400);
    const blockedBody = blockedResponse.json() as {
      error: {
        code: string;
        details?: { externalAuthAddresses?: string[]; externalAuthEntryCount?: number };
      };
    };
    expect(blockedBody.error.code).toBe("VALIDATION_ERROR");
    expect(blockedBody.error.details?.externalAuthEntryCount).toBe(2);
    expect(blockedBody.error.details?.externalAuthAddresses).toEqual([
      externalContractId,
      "SOURCE_ACCOUNT",
    ]);

    // 2. Explicit allowExternalAuthEntries: true -> 201 freezing only the SmartAccount entry + audited
    const allowedResponse = await application.inject({
      method: "POST",
      url: "/v1/signing-requests",
      payload: {
        ...basePayload,
        allowExternalAuthEntries: true,
      },
    });
    expect(allowedResponse.statusCode).toBe(201);
    const createdRequest = allowedResponse.json() as {
      id: string;
      entries: Array<{ entryIndex: number }>;
    };
    expect(createdRequest.entries).toHaveLength(1);

    const orderedAuditEvents = await conn.db
      .select()
      .from(auditEvents)
      .orderBy(asc(auditEvents.seq));
    const createdAuditEvent = orderedAuditEvents.find(
      (eventRow) =>
        eventRow.entityId === createdRequest.id && eventRow.eventType === "SIGNING_REQUEST_CREATED",
    );
    expect(createdAuditEvent?.payload).toMatchObject({
      allowExternalAuthEntries: true,
      externalAuthEntryCount: 2,
      entryCount: 1,
    });
    expect(verifyAuditChain(orderedAuditEvents)).toEqual({ valid: true });

    await application.close();
  });

  it("reconciles SUBMITTED RELAYER attempts via OpenZeppelin Relayer status polling to EXECUTED and FAILED", async () => {
    const rpcClient = createRpcHarness();
    const ed25519Keypair = Keypair.random();
    const ed25519PublicKeyHex = Buffer.from(ed25519Keypair.rawPublicKey()).toString("hex");
    const confirmedRelayerJobId = "oz-relayer-job-confirmed-001";
    const failedRelayerJobId = "oz-relayer-job-failed-002";
    const revealedChainTxHash = "9".repeat(64);

    const relayerClient = new OpenZeppelinRelayerClient({
      url: "https://relayer.example.test/v1/transactions",
    });
    let nextSubmitJobId = confirmedRelayerJobId;
    relayerClient.submitSponsored = async () => ({
      relayerTransactionId: nextSubmitJobId,
      txHash: null,
      rawStatus: "pending",
      status: "PENDING",
    });
    relayerClient.getTransactionStatus = async (transactionId) => {
      if (transactionId === confirmedRelayerJobId) {
        return {
          status: "CONFIRMED",
          rawStatus: "confirmed",
          txHash: revealedChainTxHash,
          ledgerNumber: 100_250,
        };
      }
      if (transactionId === failedRelayerJobId) {
        return {
          status: "FAILED",
          rawStatus: "failed",
          txHash: null,
          ledgerNumber: 100_251,
          errorMessage: "Relayer simulation reverted",
        };
      }
      return { status: "PENDING", rawStatus: "pending", txHash: null, ledgerNumber: null };
    };

    const application = await buildApp({
      config: { ...cfg, relayerUrl: "https://relayer.example.test/v1/transactions" },
      db: conn.db,
      rpcClient,
      relayerClient,
    });

    const accountRes = await application.inject({
      method: "POST",
      url: "/v1/smart-accounts",
      payload: { contractId: SAMPLE_ACCOUNT_C, label: "Relayer Reconciliation Vault" },
    });
    expect(accountRes.statusCode).toBe(201);
    const smartAccount = accountRes.json();

    const submitViaRelayer = async (
      title: string,
      jobId: string,
      expirationLedger: number,
      openSiblingSession = false,
    ) => {
      nextSubmitJobId = jobId;
      const createRes = await application.inject({
        method: "POST",
        url: "/v1/signing-requests",
        payload: {
          smartAccountId: smartAccount.id,
          title,
          requiredThreshold: 1,
          contextRuleIds: [0],
          simulatedTransactionXdr: buildSimulatedTxXdr(
            SAMPLE_ACCOUNT_C,
            expirationLedger,
            "transfer",
          ),
          participants: [
            {
              signerType: "ED25519_EXTERNAL",
              verifierAddress: ED25519_VERIFIER_C,
              publicKeyHex: ed25519PublicKeyHex,
            },
          ],
        },
      });
      expect(createRes.statusCode).toBe(201);
      const created = createRes.json();

      if (openSiblingSession) {
        const siblingSessionRes = await application.inject({
          method: "POST",
          url: `/v1/signing-requests/${created.id}/sessions`,
          payload: {},
        });
        expect(siblingSessionRes.statusCode).toBe(201);
      }

      const authDigest = Buffer.from(created.entries[0].authDigestHex, "hex");
      const signatureHex = Buffer.from(ed25519Keypair.sign(authDigest)).toString("hex");
      const signRes = await application.inject({
        method: "POST",
        url: `/v1/signing-requests/${created.id}/signatures`,
        payload: {
          signerType: "ED25519_EXTERNAL",
          sessionId: created.sessions[0].id,
          expectedFrozenContextHash: created.frozenContextHash,
          verifierAddress: ED25519_VERIFIER_C,
          publicKeyHex: ed25519PublicKeyHex,
          signatureHex,
        },
      });
      expect(signRes.statusCode).toBe(200);

      const assembleRes = await application.inject({
        method: "POST",
        url: `/v1/signing-requests/${created.id}/assemble`,
        payload: { sessionId: created.sessions[0].id },
      });
      expect(assembleRes.statusCode).toBe(200);

      const submitRes = await application.inject({
        method: "POST",
        url: `/v1/signing-requests/${created.id}/submit`,
        payload: {
          channel: "RELAYER",
          sessionId: created.sessions[0].id,
        },
      });
      expect(submitRes.statusCode).toBe(200);
      expect(submitRes.json().status).toBe("SUBMITTED");
      return created;
    };

    const confirmedRequest = await submitViaRelayer(
      "Relayer Confirmed Tx",
      confirmedRelayerJobId,
      101_000,
      true,
    );
    const failedRequest = await submitViaRelayer("Relayer Failed Tx", failedRelayerJobId, 101_001);

    const tickResult = await runWorkerTick({
      db: conn.db,
      rpcClient,
      relayerClient,
    });
    expect(tickResult.reconciledExecutedRequestIds).toEqual([confirmedRequest.id]);
    expect(tickResult.reconciledFailedRequestIds).toEqual([failedRequest.id]);

    const confirmedDetail = (
      await application.inject({
        method: "GET",
        url: `/v1/signing-requests/${confirmedRequest.id}`,
      })
    ).json();
    expect(confirmedDetail.status).toBe("EXECUTED");
    expect(confirmedDetail.sessions.every((s: { status: string }) => s.status !== "ACTIVE")).toBe(
      true,
    );

    const [confirmedAttempt] = await conn.db
      .select()
      .from(transactionAttempts)
      .where(eq(transactionAttempts.signingRequestId, confirmedRequest.id));
    expect(confirmedAttempt?.status).toBe("SUCCESS");
    expect(confirmedAttempt?.txHash).toBe(revealedChainTxHash);
    expect(confirmedAttempt?.ledgerNumber).toBe(100_250);

    // Failed Relayer request should now be eligible for POST /retry -> READY
    const retryRes = await application.inject({
      method: "POST",
      url: `/v1/signing-requests/${failedRequest.id}/retry`,
      payload: { reason: "Retry after relayer failure" },
    });
    expect(retryRes.statusCode).toBe(200);
    expect(retryRes.json().status).toBe("READY");

    const allAuditEvents = await conn.db.select().from(auditEvents).orderBy(asc(auditEvents.seq));
    expect(verifyAuditChain(allAuditEvents)).toEqual({ valid: true });

    await application.close();
  });

  it("returns SmartAccount detail with requestCounts and read-only live WASM drift inspection via GET /v1/smart-accounts/:id", async () => {
    let liveInspectionHash = V08_WASM_HASH;
    let liveInspectionScheme: "legacy-concat" | "preimage-v1" | null = "preimage-v1";
    const rpcClient = createRpcHarness();
    rpcClient.getContractWasmHash = async () => ({
      wasmHashHex: liveInspectionHash,
      inferredScheme: liveInspectionScheme,
    });

    const application = await buildApp({ config: cfg, db: conn.db, rpcClient });

    // 1. 400 on non-UUID :id, 400 on invalid inspectWasm, and 404 on unknown UUID
    const invalidIdRes = await application.inject({
      method: "GET",
      url: "/v1/smart-accounts/not-a-uuid",
    });
    expect(invalidIdRes.statusCode).toBe(400);
    expect(invalidIdRes.json().error.code).toBe("VALIDATION_ERROR");

    const invalidQueryRes = await application.inject({
      method: "GET",
      url: `/v1/smart-accounts/${crypto.randomUUID()}?inspectWasm=maybe`,
    });
    expect(invalidQueryRes.statusCode).toBe(400);
    expect(invalidQueryRes.json().error.code).toBe("VALIDATION_ERROR");

    const notFoundRes = await application.inject({
      method: "GET",
      url: `/v1/smart-accounts/${crypto.randomUUID()}`,
    });
    expect(notFoundRes.statusCode).toBe(404);
    expect(notFoundRes.json().error.code).toBe("NOT_FOUND");

    // 2. Register SmartAccount and create 1 OPEN and 1 READY signing request
    const accountRes = await application.inject({
      method: "POST",
      url: "/v1/smart-accounts",
      payload: { contractId: SAMPLE_ACCOUNT_C, label: "Detail Inspection Vault" },
    });
    expect(accountRes.statusCode).toBe(201);
    const smartAccount = accountRes.json();

    const ed25519Keypair = Keypair.random();
    const ed25519PublicKeyHex = Buffer.from(ed25519Keypair.rawPublicKey()).toString("hex");

    const createReq = async (title: string, expirationLedger: number) => {
      const res = await application.inject({
        method: "POST",
        url: "/v1/signing-requests",
        payload: {
          smartAccountId: smartAccount.id,
          title,
          requiredThreshold: 1,
          contextRuleIds: [0],
          simulatedTransactionXdr: buildSimulatedTxXdr(
            SAMPLE_ACCOUNT_C,
            expirationLedger,
            "transfer",
          ),
          participants: [
            {
              signerType: "ED25519_EXTERNAL",
              verifierAddress: ED25519_VERIFIER_C,
              publicKeyHex: ed25519PublicKeyHex,
            },
          ],
        },
      });
      expect(res.statusCode).toBe(201);
      return res.json();
    };

    const openRequest = await createReq("Open Request", 101_000);
    const readyRequest = await createReq("Ready Request", 101_001);

    const readyDigest = Buffer.from(readyRequest.entries[0].authDigestHex, "hex");
    const signRes = await application.inject({
      method: "POST",
      url: `/v1/signing-requests/${readyRequest.id}/signatures`,
      payload: {
        signerType: "ED25519_EXTERNAL",
        sessionId: readyRequest.sessions[0].id,
        expectedFrozenContextHash: readyRequest.frozenContextHash,
        verifierAddress: ED25519_VERIFIER_C,
        publicKeyHex: ed25519PublicKeyHex,
        signatureHex: Buffer.from(ed25519Keypair.sign(readyDigest)).toString("hex"),
      },
    });
    expect(signRes.statusCode).toBe(200);

    // 3. Default GET /v1/smart-accounts/:id returns requestCounts without wasmInspection
    const detailRes = await application.inject({
      method: "GET",
      url: `/v1/smart-accounts/${smartAccount.id}`,
    });
    expect(detailRes.statusCode).toBe(200);
    const detailBody = detailRes.json();
    expect(detailBody.id).toBe(smartAccount.id);
    expect(detailBody.requestCounts).toEqual({ open: 1, ready: 1, submitted: 0 });
    expect(detailBody.wasmInspection).toBeUndefined();

    // 4. ?inspectWasm=true reports driftDetected=false when live WASM matches stored hash
    const cleanInspectRes = await application.inject({
      method: "GET",
      url: `/v1/smart-accounts/${smartAccount.id}?inspectWasm=true`,
    });
    expect(cleanInspectRes.statusCode).toBe(200);
    expect(cleanInspectRes.json().wasmInspection).toMatchObject({
      liveWasmHash: V08_WASM_HASH,
      inferredScheme: "preimage-v1",
      driftDetected: false,
    });

    // 5. Simulate on-chain upgrade to unknown WASM -> driftDetected=true without DB mutation
    const upgradedUnknownWasm = "f".repeat(64);
    liveInspectionHash = upgradedUnknownWasm;
    liveInspectionScheme = null;

    const driftInspectRes = await application.inject({
      method: "GET",
      url: `/v1/smart-accounts/${smartAccount.id}?inspectWasm=true`,
    });
    expect(driftInspectRes.statusCode).toBe(200);
    expect(driftInspectRes.json().wasmInspection).toMatchObject({
      liveWasmHash: upgradedUnknownWasm,
      inferredScheme: null,
      driftDetected: true,
      evaluation: {
        wasmHashChanged: true,
        upgradedToUnknownWasm: true,
        shouldInvalidateOpenRequests: true,
        invalidationReason: "UNKNOWN_WASM_UPGRADE",
      },
    });

    // Stored smartAccount and OPEN/READY requests remain untouched by read-only inspection
    const [storedAccount] = await conn.db
      .select()
      .from(smartAccounts)
      .where(eq(smartAccounts.id, smartAccount.id));
    expect(storedAccount?.currentWasmHash).toBe(V08_WASM_HASH);

    const openReqAfter = await application.inject({
      method: "GET",
      url: `/v1/signing-requests/${openRequest.id}`,
    });
    expect(openReqAfter.json().status).toBe("OPEN");

    await application.close();
  });

  it("queries global audit events via GET /v1/audit with multi-entity filtering, pagination, 400 validation, and chainValid detection", async () => {
    const rpcClient = createRpcHarness();
    const application = await buildApp({ config: cfg, db: conn.db, rpcClient });

    // 1. Invalid query parameter validation (400 VALIDATION_ERROR)
    for (const invalidUrl of [
      "/v1/audit?limit=0",
      "/v1/audit?limit=201",
      "/v1/audit?offset=-1",
      "/v1/audit?entityId=not-a-uuid",
      "/v1/audit?entityType=UNKNOWN_ENTITY",
    ]) {
      const invalidRes = await application.inject({ method: "GET", url: invalidUrl });
      expect(invalidRes.statusCode).toBe(400);
      expect(invalidRes.json().error.code).toBe("VALIDATION_ERROR");
    }

    // 2. Seed SMART_ACCOUNT, SIGNING_REQUEST, and SIGNING_SESSION events across actors
    const accountRes = await application.inject({
      method: "POST",
      url: "/v1/smart-accounts",
      headers: { "x-quorum-actor": "audit-admin-1" },
      payload: { contractId: SAMPLE_ACCOUNT_C, label: "Global Audit Vault" },
    });
    expect(accountRes.statusCode).toBe(201);
    const smartAccount = accountRes.json();

    const patchRes = await application.inject({
      method: "PATCH",
      url: `/v1/smart-accounts/${smartAccount.id}`,
      headers: { "x-quorum-actor": "audit-admin-2" },
      payload: { label: "Global Audit Vault v2" },
    });
    expect(patchRes.statusCode).toBe(200);

    const ed25519Keypair = Keypair.random();
    const ed25519PublicKeyHex = Buffer.from(ed25519Keypair.rawPublicKey()).toString("hex");
    const createReqRes = await application.inject({
      method: "POST",
      url: "/v1/signing-requests",
      headers: { "x-quorum-actor": "audit-requester" },
      payload: {
        smartAccountId: smartAccount.id,
        title: "Global Audit Request",
        requiredThreshold: 1,
        contextRuleIds: [0],
        simulatedTransactionXdr: buildSimulatedTxXdr(SAMPLE_ACCOUNT_C, 101_000, "transfer"),
        participants: [
          {
            signerType: "ED25519_EXTERNAL",
            verifierAddress: ED25519_VERIFIER_C,
            publicKeyHex: ed25519PublicKeyHex,
          },
        ],
      },
    });
    expect(createReqRes.statusCode).toBe(201);
    const signingRequest = createReqRes.json();
    const sessionId = signingRequest.sessions[0].id as string;

    const closeSessionRes = await application.inject({
      method: "POST",
      url: `/v1/signing-requests/${signingRequest.id}/sessions/${sessionId}/close`,
      headers: { "x-quorum-actor": "audit-security-ops" },
      payload: { reason: "Revoked during audit test" },
    });
    expect(closeSessionRes.statusCode).toBe(200);

    // 3. Global feed returns reverse-chronological events with chainValid=true and pagination
    const page1Res = await application.inject({
      method: "GET",
      url: "/v1/audit?limit=2&offset=0",
    });
    expect(page1Res.statusCode).toBe(200);
    const page1Body = page1Res.json();
    expect(page1Body.chainValid).toBe(true);
    expect(page1Body.total).toBeGreaterThanOrEqual(4);
    expect(page1Body.limit).toBe(2);
    expect(page1Body.offset).toBe(0);
    expect(page1Body.events).toHaveLength(2);
    expect(page1Body.events[0].seq).toBeGreaterThan(page1Body.events[1].seq);

    const page2Res = await application.inject({
      method: "GET",
      url: "/v1/audit?limit=2&offset=2",
    });
    expect(page2Res.statusCode).toBe(200);
    const page2Body = page2Res.json();
    expect(page2Body.events).toHaveLength(2);
    expect(page1Body.events[1].seq).toBeGreaterThan(page2Body.events[0].seq);

    // 4. Filter by entityType, entityId, eventType, and actor
    const smartAccountEventsRes = await application.inject({
      method: "GET",
      url: `/v1/audit?entityType=SMART_ACCOUNT&entityId=${smartAccount.id}`,
    });
    expect(smartAccountEventsRes.statusCode).toBe(200);
    const smartAccountEventsBody = smartAccountEventsRes.json();
    expect(smartAccountEventsBody.total).toBe(2);
    expect(smartAccountEventsBody.events.map((e: { eventType: string }) => e.eventType)).toEqual([
      "SMART_ACCOUNT_UPDATED",
      "SMART_ACCOUNT_REGISTERED",
    ]);

    const sessionClosedRes = await application.inject({
      method: "GET",
      url: `/v1/audit?entityType=SIGNING_SESSION&entityId=${sessionId}&eventType=SIGNING_SESSION_CLOSED&actor=operator`,
    });
    expect(sessionClosedRes.statusCode).toBe(200);
    expect(sessionClosedRes.json().total).toBe(1);
    expect(sessionClosedRes.json().events[0]).toMatchObject({
      entityType: "SIGNING_SESSION",
      entityId: sessionId,
      eventType: "SIGNING_SESSION_CLOSED",
      actor: "operator",
    });

    // 5. Tampering an audit row flips chainValid to false
    await conn.db
      .update(auditEvents)
      .set({ actor: "tampered-actor" })
      .where(eq(auditEvents.entityId, sessionId));

    const tamperedRes = await application.inject({
      method: "GET",
      url: "/v1/audit?limit=5&offset=0",
    });
    expect(tamperedRes.statusCode).toBe(200);
    expect(tamperedRes.json().chainValid).toBe(false);

    await application.close();
  });
});
