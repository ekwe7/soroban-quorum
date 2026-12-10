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
import { buildApp } from "../../src/app.js";
import { loadConfig, type QuorumConfig } from "../../src/config/index.js";
import {
  asc,
  auditEvents,
  createDatabase,
  eq,
  runMigrations,
  signingRequests,
  signingSessions,
  smartAccounts,
  transactionAttempts,
  verifyAuditChain,
  type DatabaseConnection,
} from "../../src/database/index.js";
import { OpenZeppelinRelayerClient } from "../../src/integrations/openzeppelin/index.js";
import { StellarRpcClient } from "../../src/integrations/stellar/index.js";
import { BlockchainSubmissionError } from "../../src/shared/errors.js";
import type { AuthDigestScheme } from "../../src/shared/types.js";
import { runWorkerTick } from "../../src/workers/expiration-worker.js";

const CONTRACT_SMART_ACCOUNT_ID = StrKey.encodeContract(Buffer.alloc(32, 0x51));
const CONTRACT_TARGET_ID = StrKey.encodeContract(Buffer.alloc(32, 0x62));
const ED25519_VERIFIER_CONTRACT_ID = "CAAVTMCBXEIBPR64EAASKFXERVPYFZA2JYP5A3BG6PESWEFUJX5IHKN4";
const BASELINE_WASM_HASH_HEX = "c514d35ea67eaea9bfc1fb3327854c0c06111bc1ddebd4fe217c504c1004b9e1";
const UNKNOWN_UPGRADED_WASM_HASH_HEX =
  "deadbeef00112233445566778899aabbccddeeff00112233445566778899aabb";

interface ErrorEnvelopePayload {
  error: {
    code: string;
    message: string;
    details?: Record<string, unknown>;
  };
}

function expectDeterministicErrorEnvelope(
  response: { statusCode: number; json: () => unknown },
  expectedStatusCode: number,
  expectedErrorCode: string,
): ErrorEnvelopePayload {
  expect(response.statusCode).toBe(expectedStatusCode);
  const parsedBody = response.json() as ErrorEnvelopePayload;
  expect(parsedBody).toMatchObject({
    error: {
      code: expectedErrorCode,
      message: expect.any(String),
    },
  });
  expect(parsedBody.error.message.length).toBeGreaterThan(0);
  return parsedBody;
}

function buildSimulatedContractTransactionXdr(params: {
  smartAccountContractId: string;
  expirationLedger: number;
  functionName?: string;
  nonceValue?: string;
}): string {
  const sourceKeypair = Keypair.random();
  const invokedFunctionName = params.functionName ?? "transfer";
  const invokedContractId =
    invokedFunctionName === "transfer" ? CONTRACT_TARGET_ID : params.smartAccountContractId;
  const invocationArguments = invokedFunctionName === "transfer" ? [xdr.ScVal.scvU32(250)] : [];

  const authorizationEntry = new xdr.SorobanAuthorizationEntry({
    credentials: xdr.SorobanCredentials.sorobanCredentialsAddressV2(
      new xdr.SorobanAddressCredentials({
        address: Address.fromString(params.smartAccountContractId).toScAddress(),
        nonce: xdr.Int64.fromString(params.nonceValue ?? "717171"),
        signatureExpirationLedger: params.expirationLedger,
        signature: xdr.ScVal.scvVoid(),
      }),
    ),
    rootInvocation: new xdr.SorobanAuthorizedInvocation({
      function: xdr.SorobanAuthorizedFunction.sorobanAuthorizedFunctionTypeContractFn(
        new xdr.InvokeContractArgs({
          contractAddress: Address.fromString(invokedContractId).toScAddress(),
          functionName: invokedFunctionName,
          args: invocationArguments,
        }),
      ),
      subInvocations: [],
    }),
  });

  const simulatedTransaction = new TransactionBuilder(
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
            contractAddress: Address.fromString(invokedContractId).toScAddress(),
            functionName: invokedFunctionName,
            args: invocationArguments,
          }),
        ),
        auth: [authorizationEntry],
      }),
    )
    .setTimeout(60)
    .build();

  return simulatedTransaction.toXDR();
}

function buildSignedOuterSubmissionTransactionXdr(params: {
  feePayerKeypair: Keypair;
  hostFunctionXdr: string;
  assembledAuthEntryXdrs: string[];
}): string {
  const decodedHostFunction = xdr.HostFunction.fromXDR(params.hostFunctionXdr, "base64");
  const decodedAuthEntries = params.assembledAuthEntryXdrs.map((encodedEntry) =>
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
        func: decodedHostFunction,
        auth: decodedAuthEntries,
      }),
    )
    .setTimeout(60)
    .build();

  outerTransaction.sign(params.feePayerKeypair);
  return outerTransaction.toXDR();
}

function signEd25519Payload(params: { signerKeypair: Keypair; digestHex: string }): {
  signatureHex: string;
  publicKeyHex: string;
} {
  const digestBytes = Buffer.from(params.digestHex, "hex");
  const rawSignature = params.signerKeypair.sign(digestBytes);
  return {
    signatureHex: Buffer.from(rawSignature).toString("hex"),
    publicKeyHex: Buffer.from(params.signerKeypair.rawPublicKey()).toString("hex"),
  };
}

describe("Negative API Contracts & Day 2 Regression Suite", () => {
  const baseConfig: QuorumConfig = loadConfig();
  let databaseConnection: DatabaseConnection;
  let currentLedgerSequence = 200_000;
  let liveContractWasmHashHex = BASELINE_WASM_HASH_HEX;
  let liveInferredScheme: AuthDigestScheme | null = "preimage-v1";

  beforeAll(async () => {
    await runMigrations(baseConfig.databaseUrl);
    databaseConnection = createDatabase(baseConfig.databaseUrl);
  });

  afterAll(async () => {
    await databaseConnection.pool.end();
  });

  beforeEach(async () => {
    currentLedgerSequence = 200_000;
    liveContractWasmHashHex = BASELINE_WASM_HASH_HEX;
    liveInferredScheme = "preimage-v1";
    await databaseConnection.db.delete(auditEvents);
    await databaseConnection.db.delete(smartAccounts);
  });

  function createMockRpcClient(): StellarRpcClient {
    const rpcClient = new StellarRpcClient(
      baseConfig.sorobanRpcUrl,
      baseConfig.stellarNetworkPassphrase,
    );
    rpcClient.verifyNetworkPassphrase = async () => {};
    rpcClient.getLatestLedgerSequence = async () => currentLedgerSequence;
    rpcClient.getContractWasmHash = async () => ({
      wasmHashHex: liveContractWasmHashHex,
      inferredScheme: liveInferredScheme,
    });
    return rpcClient;
  }

  async function registerSmartAccountAndRequest(params: {
    application: Awaited<ReturnType<typeof buildApp>>;
    headers?: Record<string, string>;
    requiredThreshold?: number;
    expirationLedger?: number;
    functionName?: string;
    nonceValue?: string;
    allowWalletMutation?: boolean;
  }): Promise<{
    smartAccountId: string;
    signingRequestId: string;
    frozenContextHash: string;
    entryDigestHex: string;
    sessionId: string;
    firstSignerKeypair: Keypair;
    secondSignerKeypair: Keypair;
  }> {
    const firstSignerKeypair = Keypair.random();
    const secondSignerKeypair = Keypair.random();

    const registerResponse = await params.application.inject({
      method: "POST",
      url: "/v1/smart-accounts",
      headers: params.headers,
      payload: {
        contractId: CONTRACT_SMART_ACCOUNT_ID,
        label: "Contract Suite Treasury",
      },
    });
    expect(registerResponse.statusCode).toBe(201);
    const smartAccountRecord = registerResponse.json() as { id: string };

    const simulatedTransactionXdr = buildSimulatedContractTransactionXdr({
      smartAccountContractId: CONTRACT_SMART_ACCOUNT_ID,
      expirationLedger: params.expirationLedger ?? currentLedgerSequence + 500,
      functionName: params.functionName,
      nonceValue: params.nonceValue,
    });

    const createRequestResponse = await params.application.inject({
      method: "POST",
      url: "/v1/signing-requests",
      headers: params.headers,
      payload: {
        smartAccountId: smartAccountRecord.id,
        title: "Contract Suite Treasury Transfer",
        contextRuleIds: [0],
        simulatedTransactionXdr,
        requiredThreshold: params.requiredThreshold ?? 2,
        allowWalletMutation: params.allowWalletMutation ?? false,
        participants: [
          {
            signerType: "ED25519_EXTERNAL",
            verifierAddress: ED25519_VERIFIER_CONTRACT_ID,
            publicKeyHex: Buffer.from(firstSignerKeypair.rawPublicKey()).toString("hex"),
            label: "Signer One",
          },
          {
            signerType: "ED25519_EXTERNAL",
            verifierAddress: ED25519_VERIFIER_CONTRACT_ID,
            publicKeyHex: Buffer.from(secondSignerKeypair.rawPublicKey()).toString("hex"),
            label: "Signer Two",
          },
        ],
      },
    });
    expect(createRequestResponse.statusCode).toBe(201);
    const createdRequest = createRequestResponse.json() as {
      id: string;
      frozenContextHash: string;
      entries: Array<{ authDigestHex: string }>;
    };

    const createSessionResponse = await params.application.inject({
      method: "POST",
      url: `/v1/signing-requests/${createdRequest.id}/sessions`,
      headers: params.headers,
      payload: { createdBy: "contract-suite-operator" },
    });
    expect(createSessionResponse.statusCode).toBe(201);
    const createdSession = createSessionResponse.json() as { sessionId: string };

    return {
      smartAccountId: smartAccountRecord.id,
      signingRequestId: createdRequest.id,
      frozenContextHash: createdRequest.frozenContextHash,
      entryDigestHex: createdRequest.entries[0]!.authDigestHex,
      sessionId: createdSession.sessionId,
      firstSignerKeypair,
      secondSignerKeypair,
    };
  }

  it("returns deterministic 400 VALIDATION_ERROR envelopes for invalid payloads and non-UUID route parameters", async () => {
    const rpcClient = createMockRpcClient();
    const application = await buildApp({
      config: baseConfig,
      db: databaseConnection.db,
      rpcClient,
    });

    const seeded = await registerSmartAccountAndRequest({ application });

    expectDeterministicErrorEnvelope(
      await application.inject({
        method: "POST",
        url: "/v1/smart-accounts",
        payload: { contractId: "INVALID_CONTRACT_ID", label: "" },
      }),
      400,
      "VALIDATION_ERROR",
    );

    expectDeterministicErrorEnvelope(
      await application.inject({
        method: "POST",
        url: "/v1/signing-requests",
        payload: { smartAccountId: "not-a-uuid", simulatedTransactionXdr: "" },
      }),
      400,
      "VALIDATION_ERROR",
    );

    expectDeterministicErrorEnvelope(
      await application.inject({
        method: "POST",
        url: `/v1/signing-requests/${seeded.signingRequestId}/signatures`,
        payload: {
          signerType: "ED25519_EXTERNAL",
          signatureHex: "not-valid-hex",
        },
      }),
      400,
      "VALIDATION_ERROR",
    );

    expectDeterministicErrorEnvelope(
      await application.inject({
        method: "POST",
        url: `/v1/signing-requests/${seeded.signingRequestId}/resimulate`,
        payload: { feePayerAddress: "NOT_A_STELLAR_G_ADDRESS" },
      }),
      400,
      "VALIDATION_ERROR",
    );

    expectDeterministicErrorEnvelope(
      await application.inject({
        method: "POST",
        url: `/v1/signing-requests/${seeded.signingRequestId}/submit`,
        payload: { channel: "INVALID_CHANNEL" },
      }),
      400,
      "VALIDATION_ERROR",
    );

    expectDeterministicErrorEnvelope(
      await application.inject({
        method: "POST",
        url: `/v1/signing-requests/${seeded.signingRequestId}/cancel`,
        payload: { reason: "x".repeat(600) },
      }),
      400,
      "VALIDATION_ERROR",
    );

    for (const invalidRoute of [
      { method: "GET" as const, url: "/v1/smart-accounts/not-a-uuid" },
      { method: "GET" as const, url: "/v1/signing-requests/not-a-uuid" },
      { method: "GET" as const, url: "/v1/signing-requests/not-a-uuid/audit" },
      { method: "POST" as const, url: "/v1/signing-requests/not-a-uuid/sessions", payload: {} },
      { method: "POST" as const, url: "/v1/signing-requests/not-a-uuid/assemble", payload: {} },
      { method: "POST" as const, url: "/v1/signing-requests/not-a-uuid/cancel", payload: {} },
    ]) {
      expectDeterministicErrorEnvelope(
        await application.inject(invalidRoute),
        400,
        "VALIDATION_ERROR",
      );
    }

    await application.close();
  });

  it("returns deterministic 401 UNAUTHORIZED envelopes on all operator mutation routes when OPERATOR_API_TOKEN is configured", async () => {
    const rpcClient = createMockRpcClient();
    const configuredOperatorToken = "contracts-operator-secret-token-2026";
    const authenticatedApplication = await buildApp({
      config: {
        ...baseConfig,
        operatorApiToken: configuredOperatorToken,
      },
      db: databaseConnection.db,
      rpcClient,
    });

    const randomRequestId = crypto.randomUUID();
    const wrongBearerHeaders = { authorization: "Bearer wrong-operator-secret-token-0000" };

    const protectedMutationRoutes: Array<{ url: string; payload: Record<string, unknown> }> = [
      {
        url: "/v1/smart-accounts",
        payload: { contractId: CONTRACT_SMART_ACCOUNT_ID, label: "Blocked Account" },
      },
      {
        url: "/v1/signing-requests",
        payload: { smartAccountId: crypto.randomUUID(), simulatedTransactionXdr: "AAAA" },
      },
      {
        url: `/v1/signing-requests/${randomRequestId}/sessions`,
        payload: { createdBy: "unauthorized-caller" },
      },
      {
        url: `/v1/signing-requests/${randomRequestId}/assemble`,
        payload: {},
      },
      {
        url: `/v1/signing-requests/${randomRequestId}/resimulate`,
        payload: { sourceAccount: Keypair.random().publicKey() },
      },
      {
        url: `/v1/signing-requests/${randomRequestId}/submit`,
        payload: { channel: "RPC", signedTransactionXdr: "AAAA" },
      },
      {
        url: `/v1/signing-requests/${randomRequestId}/cancel`,
        payload: { reason: "Unauthorized cancel" },
      },
    ];

    for (const protectedRoute of protectedMutationRoutes) {
      expectDeterministicErrorEnvelope(
        await authenticatedApplication.inject({
          method: "POST",
          url: protectedRoute.url,
          payload: protectedRoute.payload,
        }),
        401,
        "UNAUTHORIZED",
      );

      expectDeterministicErrorEnvelope(
        await authenticatedApplication.inject({
          method: "POST",
          url: protectedRoute.url,
          headers: wrongBearerHeaders,
          payload: protectedRoute.payload,
        }),
        401,
        "UNAUTHORIZED",
      );
    }

    const protectedReadRoutes: string[] = [
      "/v1/smart-accounts",
      `/v1/smart-accounts/${randomRequestId}`,
      "/v1/signing-requests",
      `/v1/signing-requests/${randomRequestId}/audit`,
      "/v1/audit",
      "/v1/metrics",
    ];

    for (const protectedReadUrl of protectedReadRoutes) {
      expectDeterministicErrorEnvelope(
        await authenticatedApplication.inject({
          method: "GET",
          url: protectedReadUrl,
        }),
        401,
        "UNAUTHORIZED",
      );

      expectDeterministicErrorEnvelope(
        await authenticatedApplication.inject({
          method: "GET",
          url: protectedReadUrl,
          headers: wrongBearerHeaders,
        }),
        401,
        "UNAUTHORIZED",
      );
    }

    await authenticatedApplication.close();
  });

  it("returns deterministic 404 NOT_FOUND envelopes for unknown smart accounts, signing requests, audit logs, cancel targets, and session IDs", async () => {
    const rpcClient = createMockRpcClient();
    const application = await buildApp({
      config: baseConfig,
      db: databaseConnection.db,
      rpcClient,
    });

    const seeded = await registerSmartAccountAndRequest({ application });
    const unknownEntityId = crypto.randomUUID();

    expectDeterministicErrorEnvelope(
      await application.inject({ method: "GET", url: `/v1/smart-accounts/${unknownEntityId}` }),
      404,
      "NOT_FOUND",
    );

    expectDeterministicErrorEnvelope(
      await application.inject({ method: "GET", url: `/v1/signing-requests/${unknownEntityId}` }),
      404,
      "NOT_FOUND",
    );

    expectDeterministicErrorEnvelope(
      await application.inject({
        method: "GET",
        url: `/v1/signing-requests/${unknownEntityId}/audit`,
      }),
      404,
      "NOT_FOUND",
    );

    expectDeterministicErrorEnvelope(
      await application.inject({
        method: "POST",
        url: `/v1/signing-requests/${unknownEntityId}/cancel`,
        payload: { reason: "Does not exist" },
      }),
      404,
      "NOT_FOUND",
    );

    const firstSignature = signEd25519Payload({
      signerKeypair: seeded.firstSignerKeypair,
      digestHex: seeded.entryDigestHex,
    });

    expectDeterministicErrorEnvelope(
      await application.inject({
        method: "POST",
        url: `/v1/signing-requests/${seeded.signingRequestId}/signatures`,
        payload: {
          sessionId: crypto.randomUUID(),
          signerType: "ED25519_EXTERNAL",
          verifierAddress: ED25519_VERIFIER_CONTRACT_ID,
          publicKeyHex: firstSignature.publicKeyHex,
          signatureHex: firstSignature.signatureHex,
          entryIndex: 0,
          expectedFrozenContextHash: seeded.frozenContextHash,
        },
      }),
      404,
      "NOT_FOUND",
    );

    await application.close();
  });

  it("returns deterministic 409 CONFLICT envelopes for duplicate resources, premature assembly/submission, concurrent broadcasts, and post-cancel mutations", async () => {
    const rpcClient = createMockRpcClient();
    let releaseBroadcastPromise: (() => void) | undefined;
    rpcClient.sendSignedTransactionAndPoll = async () => {
      await new Promise<void>((resolve) => {
        releaseBroadcastPromise = resolve;
      });
      return {
        status: "SUCCESS",
        txHash: "contract_suite_concurrent_tx_hash_01",
        ledgerNumber: currentLedgerSequence + 1,
      };
    };

    const application = await buildApp({
      config: baseConfig,
      db: databaseConnection.db,
      rpcClient,
    });

    const seeded = await registerSmartAccountAndRequest({
      application,
      requiredThreshold: 2,
      nonceValue: "880011",
    });

    // 1. Duplicate smart account
    expectDeterministicErrorEnvelope(
      await application.inject({
        method: "POST",
        url: "/v1/smart-accounts",
        payload: {
          contractId: CONTRACT_SMART_ACCOUNT_ID,
          label: "Duplicate Account",
        },
      }),
      409,
      "CONFLICT",
    );

    // 2. Duplicate frozenContextHash
    const duplicateSimulatedXdr = buildSimulatedContractTransactionXdr({
      smartAccountContractId: CONTRACT_SMART_ACCOUNT_ID,
      expirationLedger: currentLedgerSequence + 500,
      nonceValue: "880011",
    });
    expectDeterministicErrorEnvelope(
      await application.inject({
        method: "POST",
        url: "/v1/signing-requests",
        payload: {
          smartAccountId: seeded.smartAccountId,
          title: "Duplicate Context Request",
          contextRuleIds: [0],
          simulatedTransactionXdr: duplicateSimulatedXdr,
          requiredThreshold: 2,
          participants: [
            {
              signerType: "ED25519_EXTERNAL",
              verifierAddress: ED25519_VERIFIER_CONTRACT_ID,
              publicKeyHex: Buffer.from(seeded.firstSignerKeypair.rawPublicKey()).toString("hex"),
            },
            {
              signerType: "ED25519_EXTERNAL",
              verifierAddress: ED25519_VERIFIER_CONTRACT_ID,
              publicKeyHex: Buffer.from(seeded.secondSignerKeypair.rawPublicKey()).toString("hex"),
            },
          ],
        },
      }),
      409,
      "CONFLICT",
    );

    // 3. Premature /assemble and /submit before threshold
    expectDeterministicErrorEnvelope(
      await application.inject({
        method: "POST",
        url: `/v1/signing-requests/${seeded.signingRequestId}/assemble`,
        payload: {},
      }),
      409,
      "CONFLICT",
    );
    expectDeterministicErrorEnvelope(
      await application.inject({
        method: "POST",
        url: `/v1/signing-requests/${seeded.signingRequestId}/submit`,
        payload: { channel: "RPC", signedTransactionXdr: duplicateSimulatedXdr },
      }),
      409,
      "CONFLICT",
    );

    // 4. Duplicate signer submission
    const firstSignature = signEd25519Payload({
      signerKeypair: seeded.firstSignerKeypair,
      digestHex: seeded.entryDigestHex,
    });
    const firstSubmitResponse = await application.inject({
      method: "POST",
      url: `/v1/signing-requests/${seeded.signingRequestId}/signatures`,
      payload: {
        sessionId: seeded.sessionId,
        signerType: "ED25519_EXTERNAL",
        verifierAddress: ED25519_VERIFIER_CONTRACT_ID,
        publicKeyHex: firstSignature.publicKeyHex,
        signatureHex: firstSignature.signatureHex,
        entryIndex: 0,
        expectedFrozenContextHash: seeded.frozenContextHash,
      },
    });
    expect(firstSubmitResponse.statusCode).toBe(200);

    expectDeterministicErrorEnvelope(
      await application.inject({
        method: "POST",
        url: `/v1/signing-requests/${seeded.signingRequestId}/signatures`,
        payload: {
          sessionId: seeded.sessionId,
          signerType: "ED25519_EXTERNAL",
          verifierAddress: ED25519_VERIFIER_CONTRACT_ID,
          publicKeyHex: firstSignature.publicKeyHex,
          signatureHex: firstSignature.signatureHex,
          entryIndex: 0,
          expectedFrozenContextHash: seeded.frozenContextHash,
        },
      }),
      409,
      "CONFLICT",
    );

    // Reach threshold so we can test concurrent /submit and cancelling an EXECUTED request
    const secondSignature = signEd25519Payload({
      signerKeypair: seeded.secondSignerKeypair,
      digestHex: seeded.entryDigestHex,
    });
    const secondSubmitResponse = await application.inject({
      method: "POST",
      url: `/v1/signing-requests/${seeded.signingRequestId}/signatures`,
      payload: {
        sessionId: seeded.sessionId,
        signerType: "ED25519_EXTERNAL",
        verifierAddress: ED25519_VERIFIER_CONTRACT_ID,
        publicKeyHex: secondSignature.publicKeyHex,
        signatureHex: secondSignature.signatureHex,
        entryIndex: 0,
        expectedFrozenContextHash: seeded.frozenContextHash,
      },
    });
    expect(secondSubmitResponse.statusCode).toBe(200);

    const assembleResponse = await application.inject({
      method: "POST",
      url: `/v1/signing-requests/${seeded.signingRequestId}/assemble`,
      payload: {},
    });
    expect(assembleResponse.statusCode).toBe(200);
    const assembledBody = assembleResponse.json() as {
      hostFunctionXdr: string;
      assembledAuthEntryXdrs: string[];
    };

    const signedOuterTransactionXdr = buildSignedOuterSubmissionTransactionXdr({
      feePayerKeypair: Keypair.random(),
      hostFunctionXdr: assembledBody.hostFunctionXdr,
      assembledAuthEntryXdrs: assembledBody.assembledAuthEntryXdrs,
    });

    // 5. Concurrent /submit race -> one succeeds, one gets 409 CONFLICT
    const firstBroadcastPromise = application.inject({
      method: "POST",
      url: `/v1/signing-requests/${seeded.signingRequestId}/submit`,
      payload: { channel: "RPC", signedTransactionXdr: signedOuterTransactionXdr },
    });
    while (!releaseBroadcastPromise) {
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    const competingBroadcastResponse = await application.inject({
      method: "POST",
      url: `/v1/signing-requests/${seeded.signingRequestId}/submit`,
      payload: { channel: "RPC", signedTransactionXdr: signedOuterTransactionXdr },
    });
    expectDeterministicErrorEnvelope(competingBroadcastResponse, 409, "CONFLICT");

    releaseBroadcastPromise();
    const winningBroadcastResponse = await firstBroadcastPromise;
    expect(winningBroadcastResponse.statusCode).toBe(200);

    // 6. Cancelling an already-EXECUTED request -> 409 CONFLICT
    expectDeterministicErrorEnvelope(
      await application.inject({
        method: "POST",
        url: `/v1/signing-requests/${seeded.signingRequestId}/cancel`,
        payload: { reason: "Too late" },
      }),
      409,
      "CONFLICT",
    );

    // 7. Create a second request, cancel it, then verify post-CANCELLED mutations & double-cancel return 409
    const cancellableRequestResponse = await application.inject({
      method: "POST",
      url: "/v1/signing-requests",
      payload: {
        smartAccountId: seeded.smartAccountId,
        title: "Cancellable Batch Request",
        contextRuleIds: [0],
        simulatedTransactionXdr: buildSimulatedContractTransactionXdr({
          smartAccountContractId: CONTRACT_SMART_ACCOUNT_ID,
          expirationLedger: currentLedgerSequence + 600,
          nonceValue: "880022",
        }),
        requiredThreshold: 1,
        participants: [
          {
            signerType: "ED25519_EXTERNAL",
            verifierAddress: ED25519_VERIFIER_CONTRACT_ID,
            publicKeyHex: Buffer.from(seeded.firstSignerKeypair.rawPublicKey()).toString("hex"),
          },
        ],
      },
    });
    expect(cancellableRequestResponse.statusCode).toBe(201);
    const cancellableRequest = cancellableRequestResponse.json() as {
      id: string;
      frozenContextHash: string;
      entries: Array<{ authDigestHex: string }>;
    };

    const cancelResponse = await application.inject({
      method: "POST",
      url: `/v1/signing-requests/${cancellableRequest.id}/cancel`,
      payload: { reason: "Superseded by updated payroll batch" },
    });
    expect(cancelResponse.statusCode).toBe(200);
    expect((cancelResponse.json() as { status: string }).status).toBe("CANCELLED");

    expectDeterministicErrorEnvelope(
      await application.inject({
        method: "POST",
        url: `/v1/signing-requests/${cancellableRequest.id}/cancel`,
        payload: { reason: "Duplicate cancel" },
      }),
      409,
      "CONFLICT",
    );

    const postCancelSignature = signEd25519Payload({
      signerKeypair: seeded.firstSignerKeypair,
      digestHex: cancellableRequest.entries[0]!.authDigestHex,
    });
    expectDeterministicErrorEnvelope(
      await application.inject({
        method: "POST",
        url: `/v1/signing-requests/${cancellableRequest.id}/signatures`,
        payload: {
          signerType: "ED25519_EXTERNAL",
          verifierAddress: ED25519_VERIFIER_CONTRACT_ID,
          publicKeyHex: postCancelSignature.publicKeyHex,
          signatureHex: postCancelSignature.signatureHex,
          entryIndex: 0,
          expectedFrozenContextHash: cancellableRequest.frozenContextHash,
        },
      }),
      409,
      "CONFLICT",
    );

    expectDeterministicErrorEnvelope(
      await application.inject({
        method: "POST",
        url: `/v1/signing-requests/${cancellableRequest.id}/assemble`,
        payload: {},
      }),
      409,
      "CONFLICT",
    );

    expectDeterministicErrorEnvelope(
      await application.inject({
        method: "POST",
        url: `/v1/signing-requests/${cancellableRequest.id}/submit`,
        payload: { channel: "RPC", signedTransactionXdr: signedOuterTransactionXdr },
      }),
      409,
      "CONFLICT",
    );

    await application.close();
  });

  it("returns deterministic 410 EXPIRED_AUTHORIZATION envelopes and commits EXPIRED status immediately on /signatures and /assemble", async () => {
    const rpcClient = createMockRpcClient();
    const application = await buildApp({
      config: baseConfig,
      db: databaseConnection.db,
      rpcClient,
    });

    const firstSeeded = await registerSmartAccountAndRequest({
      application,
      requiredThreshold: 1,
      expirationLedger: currentLedgerSequence + 300,
      nonceValue: "910001",
    });

    // Advance ledger past expiration before /signatures
    currentLedgerSequence += 305;

    const expiredSignature = signEd25519Payload({
      signerKeypair: firstSeeded.firstSignerKeypair,
      digestHex: firstSeeded.entryDigestHex,
    });
    expectDeterministicErrorEnvelope(
      await application.inject({
        method: "POST",
        url: `/v1/signing-requests/${firstSeeded.signingRequestId}/signatures`,
        payload: {
          sessionId: firstSeeded.sessionId,
          signerType: "ED25519_EXTERNAL",
          verifierAddress: ED25519_VERIFIER_CONTRACT_ID,
          publicKeyHex: expiredSignature.publicKeyHex,
          signatureHex: expiredSignature.signatureHex,
          entryIndex: 0,
          expectedFrozenContextHash: firstSeeded.frozenContextHash,
        },
      }),
      410,
      "EXPIRED_AUTHORIZATION",
    );

    const [persistedAfterSignature] = await databaseConnection.db
      .select()
      .from(signingRequests)
      .where(eq(signingRequests.id, firstSeeded.signingRequestId));
    expect(persistedAfterSignature?.status).toBe("EXPIRED");

    // Second request: sign while valid, then expire before /assemble
    const secondRequestResponse = await application.inject({
      method: "POST",
      url: "/v1/signing-requests",
      payload: {
        smartAccountId: firstSeeded.smartAccountId,
        title: "Expiring Before Assemble Request",
        contextRuleIds: [0],
        simulatedTransactionXdr: buildSimulatedContractTransactionXdr({
          smartAccountContractId: CONTRACT_SMART_ACCOUNT_ID,
          expirationLedger: currentLedgerSequence + 300,
          nonceValue: "910002",
        }),
        requiredThreshold: 1,
        participants: [
          {
            signerType: "ED25519_EXTERNAL",
            verifierAddress: ED25519_VERIFIER_CONTRACT_ID,
            publicKeyHex: Buffer.from(firstSeeded.firstSignerKeypair.rawPublicKey()).toString(
              "hex",
            ),
          },
        ],
      },
    });
    expect(secondRequestResponse.statusCode).toBe(201);
    const secondRequest = secondRequestResponse.json() as {
      id: string;
      frozenContextHash: string;
      entries: Array<{ authDigestHex: string }>;
    };

    const validSignature = signEd25519Payload({
      signerKeypair: firstSeeded.firstSignerKeypair,
      digestHex: secondRequest.entries[0]!.authDigestHex,
    });
    const signResponse = await application.inject({
      method: "POST",
      url: `/v1/signing-requests/${secondRequest.id}/signatures`,
      payload: {
        signerType: "ED25519_EXTERNAL",
        verifierAddress: ED25519_VERIFIER_CONTRACT_ID,
        publicKeyHex: validSignature.publicKeyHex,
        signatureHex: validSignature.signatureHex,
        entryIndex: 0,
        expectedFrozenContextHash: secondRequest.frozenContextHash,
      },
    });
    expect(signResponse.statusCode).toBe(200);

    currentLedgerSequence += 305;
    expectDeterministicErrorEnvelope(
      await application.inject({
        method: "POST",
        url: `/v1/signing-requests/${secondRequest.id}/assemble`,
        payload: {},
      }),
      410,
      "EXPIRED_AUTHORIZATION",
    );

    const [persistedAfterAssemble] = await databaseConnection.db
      .select()
      .from(signingRequests)
      .where(eq(signingRequests.id, secondRequest.id));
    expect(persistedAfterAssemble?.status).toBe("EXPIRED");

    await application.close();
  });

  it("returns deterministic 422 AUTHORIZATION_INTEGRITY_ERROR envelopes for hash mismatch, invalid signature, tampered submission XDR, and blocked wallet mutation", async () => {
    const rpcClient = createMockRpcClient();
    const application = await buildApp({
      config: baseConfig,
      db: databaseConnection.db,
      rpcClient,
    });

    const seeded = await registerSmartAccountAndRequest({
      application,
      requiredThreshold: 1,
      nonceValue: "920001",
    });

    // 1. Wallet-mutation rejection when allowWalletMutation is false (400 VALIDATION_ERROR with walletMutations detail)
    const walletMutationSimulatedXdr = buildSimulatedContractTransactionXdr({
      smartAccountContractId: CONTRACT_SMART_ACCOUNT_ID,
      expirationLedger: currentLedgerSequence + 500,
      functionName: "add_signer",
      nonceValue: "920002",
    });
    const walletMutationError = expectDeterministicErrorEnvelope(
      await application.inject({
        method: "POST",
        url: "/v1/signing-requests",
        payload: {
          smartAccountId: seeded.smartAccountId,
          title: "Blocked Wallet Mutation Request",
          contextRuleIds: [0],
          simulatedTransactionXdr: walletMutationSimulatedXdr,
          requiredThreshold: 1,
          allowWalletMutation: false,
          participants: [
            {
              signerType: "ED25519_EXTERNAL",
              verifierAddress: ED25519_VERIFIER_CONTRACT_ID,
              publicKeyHex: Buffer.from(seeded.firstSignerKeypair.rawPublicKey()).toString("hex"),
            },
          ],
        },
      }),
      400,
      "VALIDATION_ERROR",
    );
    expect(walletMutationError.error.details?.walletMutations).toEqual(["add_signer"]);

    const validSignature = signEd25519Payload({
      signerKeypair: seeded.firstSignerKeypair,
      digestHex: seeded.entryDigestHex,
    });

    // 2. expectedFrozenContextHash mismatch
    expectDeterministicErrorEnvelope(
      await application.inject({
        method: "POST",
        url: `/v1/signing-requests/${seeded.signingRequestId}/signatures`,
        payload: {
          sessionId: seeded.sessionId,
          signerType: "ED25519_EXTERNAL",
          verifierAddress: ED25519_VERIFIER_CONTRACT_ID,
          publicKeyHex: validSignature.publicKeyHex,
          signatureHex: validSignature.signatureHex,
          entryIndex: 0,
          expectedFrozenContextHash: "a".repeat(64),
        },
      }),
      422,
      "AUTHORIZATION_INTEGRITY_ERROR",
    );

    // 3. Invalid cryptographic signature (wrong keypair signed the digest)
    const wrongSignerKeypair = Keypair.random();
    const wrongSignature = signEd25519Payload({
      signerKeypair: wrongSignerKeypair,
      digestHex: seeded.entryDigestHex,
    });
    expectDeterministicErrorEnvelope(
      await application.inject({
        method: "POST",
        url: `/v1/signing-requests/${seeded.signingRequestId}/signatures`,
        payload: {
          sessionId: seeded.sessionId,
          signerType: "ED25519_EXTERNAL",
          verifierAddress: ED25519_VERIFIER_CONTRACT_ID,
          publicKeyHex: validSignature.publicKeyHex,
          signatureHex: wrongSignature.signatureHex,
          entryIndex: 0,
          expectedFrozenContextHash: seeded.frozenContextHash,
        },
      }),
      422,
      "AUTHORIZATION_INTEGRITY_ERROR",
    );

    // Submit valid signature so request becomes READY, then submit tampered signedTransactionXdr
    const acceptedSignatureResponse = await application.inject({
      method: "POST",
      url: `/v1/signing-requests/${seeded.signingRequestId}/signatures`,
      payload: {
        sessionId: seeded.sessionId,
        signerType: "ED25519_EXTERNAL",
        verifierAddress: ED25519_VERIFIER_CONTRACT_ID,
        publicKeyHex: validSignature.publicKeyHex,
        signatureHex: validSignature.signatureHex,
        entryIndex: 0,
        expectedFrozenContextHash: seeded.frozenContextHash,
      },
    });
    expect(acceptedSignatureResponse.statusCode).toBe(200);

    // 4. Tampered signedTransactionXdr (different host function / auth entries)
    const tamperedTransactionXdr = buildSimulatedContractTransactionXdr({
      smartAccountContractId: CONTRACT_SMART_ACCOUNT_ID,
      expirationLedger: currentLedgerSequence + 500,
      nonceValue: "999999",
    });
    expectDeterministicErrorEnvelope(
      await application.inject({
        method: "POST",
        url: `/v1/signing-requests/${seeded.signingRequestId}/submit`,
        payload: {
          channel: "RPC",
          signedTransactionXdr: tamperedTransactionXdr,
        },
      }),
      422,
      "AUTHORIZATION_INTEGRITY_ERROR",
    );

    await application.close();
  });

  it("returns deterministic 502 BLOCKCHAIN_SUBMISSION_ERROR envelopes for RPC re-simulation failures and Relayer HTTP failures", async () => {
    const rpcClient = createMockRpcClient();
    rpcClient.resimulateAndAssemble = async () => {
      throw new BlockchainSubmissionError("Soroban RPC simulation rejected contract invocation");
    };

    const failingRelayerClient = new OpenZeppelinRelayerClient({
      url: "https://relayer.internal.local/v1/submit",
      apiKey: "relayer-contract-suite-secret",
    });
    failingRelayerClient.submitSponsored = async () => {
      throw new BlockchainSubmissionError("OpenZeppelin Relayer returned HTTP 503: upstream busy");
    };

    const application = await buildApp({
      config: baseConfig,
      db: databaseConnection.db,
      rpcClient,
      relayerClient: failingRelayerClient,
    });

    const seeded = await registerSmartAccountAndRequest({
      application,
      requiredThreshold: 1,
      nonceValue: "930001",
    });

    const validSignature = signEd25519Payload({
      signerKeypair: seeded.firstSignerKeypair,
      digestHex: seeded.entryDigestHex,
    });
    const signResponse = await application.inject({
      method: "POST",
      url: `/v1/signing-requests/${seeded.signingRequestId}/signatures`,
      payload: {
        sessionId: seeded.sessionId,
        signerType: "ED25519_EXTERNAL",
        verifierAddress: ED25519_VERIFIER_CONTRACT_ID,
        publicKeyHex: validSignature.publicKeyHex,
        signatureHex: validSignature.signatureHex,
        entryIndex: 0,
        expectedFrozenContextHash: seeded.frozenContextHash,
      },
    });
    expect(signResponse.statusCode).toBe(200);

    // 1. RPC re-simulation failure -> 502 BLOCKCHAIN_SUBMISSION_ERROR
    expectDeterministicErrorEnvelope(
      await application.inject({
        method: "POST",
        url: `/v1/signing-requests/${seeded.signingRequestId}/resimulate`,
        payload: {
          feePayerAddress: Keypair.random().publicKey(),
        },
      }),
      502,
      "BLOCKCHAIN_SUBMISSION_ERROR",
    );

    // 2. Relayer HTTP failure -> 502 BLOCKCHAIN_SUBMISSION_ERROR
    expectDeterministicErrorEnvelope(
      await application.inject({
        method: "POST",
        url: `/v1/signing-requests/${seeded.signingRequestId}/submit`,
        payload: {
          channel: "RELAYER",
        },
      }),
      502,
      "BLOCKCHAIN_SUBMISSION_ERROR",
    );

    await application.close();
  });

  it("verifies Day 2 behaviors end to end: worker SUBMITTED reconciliation, /cancel workflow, unknown-WASM drift invalidation, multi-origin CORS, and GET /v1/config secret non-leakage", async () => {
    const rpcClient = createMockRpcClient();
    const transactionStatusesByHash = new Map<
      string,
      {
        status: "SUCCESS" | "FAILED" | "NOT_FOUND";
        ledgerNumber: number | null;
        errorMessage?: string;
      }
    >();
    rpcClient.getTransactionOutcome = async (transactionHash: string) =>
      transactionStatusesByHash.get(transactionHash) ?? { status: "NOT_FOUND", ledgerNumber: null };

    const secretOperatorToken = "day2-regression-operator-token-2026";
    const secretRelayerApiKey = "day2-regression-relayer-secret-key";
    const internalRelayerUrl = "https://relayer.day2.internal/v1/channels";

    const day2Config = loadConfig({
      NODE_ENV: "development",
      DATABASE_URL: baseConfig.databaseUrl,
      CORS_ORIGIN: "http://localhost:5173,https://console.quorum.internal",
      SOROBAN_RPC_URL:
        "https://rpcuser:rpcsecret@soroban-testnet.stellar.org/rpc?token=rpc-query-secret",
      WEBAUTHN_RP_ID: "console.quorum.internal",
      AUTH_EXPIRATION_MIN_BUFFER_LEDGERS: "150",
      RELAYER_URL: internalRelayerUrl,
      RELAYER_API_KEY: secretRelayerApiKey,
      OPERATOR_API_TOKEN: secretOperatorToken,
    });

    const application = await buildApp({
      config: day2Config,
      db: databaseConnection.db,
      rpcClient,
    });
    const operatorHeaders = {
      authorization: `Bearer ${secretOperatorToken}`,
      "x-quorum-actor": "day2-regression-operator",
    };

    // P2-04: Multi-origin CORS allowlist enforcement
    const allowedOriginResponse = await application.inject({
      method: "GET",
      url: "/v1/config",
      headers: { origin: "https://console.quorum.internal" },
    });
    expect(allowedOriginResponse.statusCode).toBe(200);
    expect(allowedOriginResponse.headers["access-control-allow-origin"]).toBe(
      "https://console.quorum.internal",
    );

    const disallowedOriginResponse = await application.inject({
      method: "GET",
      url: "/v1/config",
      headers: { origin: "https://untrusted.example" },
    });
    expect(disallowedOriginResponse.statusCode).toBe(200);
    expect(disallowedOriginResponse.headers["access-control-allow-origin"]).toBeUndefined();

    // P2-05: Safe read-only GET /v1/config with zero secret leakage
    const runtimeConfigBody = allowedOriginResponse.json() as Record<string, unknown>;
    expect(Object.keys(runtimeConfigBody).sort()).toEqual([
      "authExpirationMinBufferLedgers",
      "authRequired",
      "networkPassphrase",
      "relayerConfigured",
      "sorobanRpcUrl",
      "webauthnRpId",
    ]);
    expect(runtimeConfigBody).toEqual({
      networkPassphrase: day2Config.stellarNetworkPassphrase,
      sorobanRpcUrl: "https://soroban-testnet.stellar.org/rpc",
      webauthnRpId: "console.quorum.internal",
      authExpirationMinBufferLedgers: 150,
      relayerConfigured: true,
      authRequired: true,
    });
    const serializedConfigResponse = allowedOriginResponse.body;
    expect(serializedConfigResponse).not.toContain("quorum_dev_password");
    expect(serializedConfigResponse).not.toContain(secretOperatorToken);
    expect(serializedConfigResponse).not.toContain(secretRelayerApiKey);
    expect(serializedConfigResponse).not.toContain(internalRelayerUrl);
    expect(serializedConfigResponse).not.toContain("rpcuser");
    expect(serializedConfigResponse).not.toContain("rpcsecret");
    expect(serializedConfigResponse).not.toContain("rpc-query-secret");

    // Seed account + 3 requests for P2-01 (SUBMITTED->EXECUTED & FAILED), P2-02 (/cancel), and P2-03 (unknown WASM drift)
    const primarySeeded = await registerSmartAccountAndRequest({
      application,
      headers: operatorHeaders,
      requiredThreshold: 1,
      nonceValue: "940001",
    });

    // P2-02: Cancel request and verify session closure + audit trail
    const cancelResponse = await application.inject({
      method: "POST",
      url: `/v1/signing-requests/${primarySeeded.signingRequestId}/cancel`,
      headers: operatorHeaders,
      payload: { reason: "Operator cancelled during Day 2 regression check" },
    });
    expect(cancelResponse.statusCode).toBe(200);
    const [closedSessionAfterCancel] = await databaseConnection.db
      .select()
      .from(signingSessions)
      .where(eq(signingSessions.id, primarySeeded.sessionId));
    expect(closedSessionAfterCancel?.status).toBe("CLOSED");

    // P2-01: Create two SUBMITTED requests (one resolves SUCCESS, one resolves FAILED)
    const createSecondaryRequest = async (nonceValue: string): Promise<string> => {
      const response = await application.inject({
        method: "POST",
        url: "/v1/signing-requests",
        headers: operatorHeaders,
        payload: {
          smartAccountId: primarySeeded.smartAccountId,
          title: `Day 2 Regression Request ${nonceValue}`,
          contextRuleIds: [0],
          simulatedTransactionXdr: buildSimulatedContractTransactionXdr({
            smartAccountContractId: CONTRACT_SMART_ACCOUNT_ID,
            expirationLedger: currentLedgerSequence + 500,
            nonceValue,
          }),
          requiredThreshold: 1,
          participants: [
            {
              signerType: "ED25519_EXTERNAL",
              verifierAddress: ED25519_VERIFIER_CONTRACT_ID,
              publicKeyHex: Buffer.from(primarySeeded.firstSignerKeypair.rawPublicKey()).toString(
                "hex",
              ),
            },
          ],
        },
      });
      expect(response.statusCode).toBe(201);
      return (response.json() as { id: string }).id;
    };

    const executedReconcileRequestId = await createSecondaryRequest("940002");
    const failedReconcileRequestId = await createSecondaryRequest("940003");
    const wasmDriftRequestId = await createSecondaryRequest("940004");

    await databaseConnection.db
      .update(signingRequests)
      .set({ status: "SUBMITTED" })
      .where(eq(signingRequests.id, executedReconcileRequestId));
    await databaseConnection.db.insert(transactionAttempts).values({
      id: crypto.randomUUID(),
      signingRequestId: executedReconcileRequestId,
      submissionChannel: "RPC",
      status: "TIMEOUT",
      txHash: "day2_reconcile_success_hash",
    });
    transactionStatusesByHash.set("day2_reconcile_success_hash", {
      status: "SUCCESS",
      ledgerNumber: currentLedgerSequence + 2,
    });

    await databaseConnection.db
      .update(signingRequests)
      .set({ status: "SUBMITTED" })
      .where(eq(signingRequests.id, failedReconcileRequestId));
    await databaseConnection.db.insert(transactionAttempts).values({
      id: crypto.randomUUID(),
      signingRequestId: failedReconcileRequestId,
      submissionChannel: "RPC",
      status: "SUBMITTED",
      txHash: "day2_reconcile_failed_hash",
    });
    transactionStatusesByHash.set("day2_reconcile_failed_hash", {
      status: "FAILED",
      ledgerNumber: null,
      errorMessage: "tx_failed_on_chain",
    });

    // P2-03: Simulate on-chain upgrade to unrecognized WASM hash (inferredScheme: null)
    liveContractWasmHashHex = UNKNOWN_UPGRADED_WASM_HASH_HEX;
    liveInferredScheme = null;

    const workerTickResult = await runWorkerTick({
      db: databaseConnection.db,
      rpcClient,
    });

    expect(workerTickResult.reconciledExecutedRequestIds).toContain(executedReconcileRequestId);
    expect(workerTickResult.reconciledFailedRequestIds).toContain(failedReconcileRequestId);
    expect(workerTickResult.invalidatedRequestIds).toContain(wasmDriftRequestId);

    const [reconciledExecutedRow] = await databaseConnection.db
      .select()
      .from(signingRequests)
      .where(eq(signingRequests.id, executedReconcileRequestId));
    const [reconciledFailedRow] = await databaseConnection.db
      .select()
      .from(signingRequests)
      .where(eq(signingRequests.id, failedReconcileRequestId));
    const [invalidatedDriftRow] = await databaseConnection.db
      .select()
      .from(signingRequests)
      .where(eq(signingRequests.id, wasmDriftRequestId));

    expect(reconciledExecutedRow?.status).toBe("EXECUTED");
    expect(reconciledFailedRow?.status).toBe("FAILED");
    expect(invalidatedDriftRow?.status).toBe("INVALIDATED");

    const orderedAuditEvents = await databaseConnection.db
      .select()
      .from(auditEvents)
      .orderBy(asc(auditEvents.seq));
    const auditIntegrity = verifyAuditChain(orderedAuditEvents);
    expect(auditIntegrity.valid).toBe(true);

    await application.close();
  });
});
