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
  collectedSignatures,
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
import { StellarRpcClient } from "../../src/integrations/stellar/index.js";
import type { AuthDigestScheme } from "../../src/shared/types.js";
import { runWorkerTick } from "../../src/workers/expiration-worker.js";

const PRIMARY_SMART_ACCOUNT_CONTRACT_ID = StrKey.encodeContract(Buffer.alloc(32, 0x31));
const SECONDARY_SMART_ACCOUNT_CONTRACT_ID = StrKey.encodeContract(Buffer.alloc(32, 0x32));
const TERTIARY_SMART_ACCOUNT_CONTRACT_ID = StrKey.encodeContract(Buffer.alloc(32, 0x33));
const TARGET_TOKEN_CONTRACT_ID = StrKey.encodeContract(Buffer.alloc(32, 0x44));
const EXTERNAL_COUNTERPARTY_CONTRACT_ID = StrKey.encodeContract(Buffer.alloc(32, 0x55));
const ED25519_VERIFIER_CONTRACT_ID = "CAAVTMCBXEIBPR64EAASKFXERVPYFZA2JYP5A3BG6PESWEFUJX5IHKN4";

const KNOWN_PREIMAGE_V1_WASM_HASH_HEX =
  "c514d35ea67eaea9bfc1fb3327854c0c06111bc1ddebd4fe217c504c1004b9e1";
const KNOWN_LEGACY_CONCAT_WASM_HASH_HEX =
  "1b5f4534a76322da2ad7c745f6900857a6802b0ca79850c35a03561df997785a";
const UNKNOWN_UPGRADED_WASM_HASH_HEX =
  "abcdef0123456789abcdef0123456789abcdef0123456789abcdef0123456789";

interface ErrorEnvelopePayload {
  error: {
    code: string;
    message: string;
    details?: Record<string, unknown>;
  };
}

function assertErrorEnvelope(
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

function buildSimulatedSingleAccountTransactionXdr(params: {
  smartAccountContractId: string;
  expirationLedger: number;
  nonceValue: string;
  transferAmount?: number;
}): string {
  const sourceKeypair = Keypair.random();
  const authorizationEntry = new xdr.SorobanAuthorizationEntry({
    credentials: xdr.SorobanCredentials.sorobanCredentialsAddressV2(
      new xdr.SorobanAddressCredentials({
        address: Address.fromString(params.smartAccountContractId).toScAddress(),
        nonce: xdr.Int64.fromString(params.nonceValue),
        signatureExpirationLedger: params.expirationLedger,
        signature: xdr.ScVal.scvVoid(),
      }),
    ),
    rootInvocation: new xdr.SorobanAuthorizedInvocation({
      function: xdr.SorobanAuthorizedFunction.sorobanAuthorizedFunctionTypeContractFn(
        new xdr.InvokeContractArgs({
          contractAddress: Address.fromString(TARGET_TOKEN_CONTRACT_ID).toScAddress(),
          functionName: "transfer",
          args: [xdr.ScVal.scvU32(params.transferAmount ?? 100)],
        }),
      ),
      subInvocations: [],
    }),
  });

  const transaction = new TransactionBuilder(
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
            contractAddress: Address.fromString(TARGET_TOKEN_CONTRACT_ID).toScAddress(),
            functionName: "transfer",
            args: [xdr.ScVal.scvU32(params.transferAmount ?? 100)],
          }),
        ),
        auth: [authorizationEntry],
      }),
    )
    .setTimeout(60)
    .build();

  return transaction.toXDR();
}

function buildSimulatedMultiContractTransactionXdr(params: {
  smartAccountContractId: string;
  externalContractId: string;
  externalAccountAddress: string;
  expirationLedger: number;
  noncePrefix: string;
}): string {
  const sourceKeypair = Keypair.random();
  const buildInvocation = (targetContractId: string) =>
    new xdr.SorobanAuthorizedInvocation({
      function: xdr.SorobanAuthorizedFunction.sorobanAuthorizedFunctionTypeContractFn(
        new xdr.InvokeContractArgs({
          contractAddress: Address.fromString(targetContractId).toScAddress(),
          functionName: "transfer",
          args: [xdr.ScVal.scvU32(42)],
        }),
      ),
      subInvocations: [],
    });

  const smartAccountEntry = new xdr.SorobanAuthorizationEntry({
    credentials: xdr.SorobanCredentials.sorobanCredentialsAddressV2(
      new xdr.SorobanAddressCredentials({
        address: Address.fromString(params.smartAccountContractId).toScAddress(),
        nonce: xdr.Int64.fromString(`${params.noncePrefix}1`),
        signatureExpirationLedger: params.expirationLedger,
        signature: xdr.ScVal.scvVoid(),
      }),
    ),
    rootInvocation: buildInvocation(TARGET_TOKEN_CONTRACT_ID),
  });

  const externalContractEntry = new xdr.SorobanAuthorizationEntry({
    credentials: xdr.SorobanCredentials.sorobanCredentialsAddress(
      new xdr.SorobanAddressCredentials({
        address: Address.fromString(params.externalContractId).toScAddress(),
        nonce: xdr.Int64.fromString(`${params.noncePrefix}2`),
        signatureExpirationLedger: params.expirationLedger,
        signature: xdr.ScVal.scvVoid(),
      }),
    ),
    rootInvocation: buildInvocation(params.externalContractId),
  });

  const externalAccountEntry = new xdr.SorobanAuthorizationEntry({
    credentials: xdr.SorobanCredentials.sorobanCredentialsAddress(
      new xdr.SorobanAddressCredentials({
        address: Address.fromString(params.externalAccountAddress).toScAddress(),
        nonce: xdr.Int64.fromString(`${params.noncePrefix}3`),
        signatureExpirationLedger: params.expirationLedger,
        signature: xdr.ScVal.scvVoid(),
      }),
    ),
    rootInvocation: buildInvocation(params.externalContractId),
  });

  const sourceAccountEntry = new xdr.SorobanAuthorizationEntry({
    credentials: xdr.SorobanCredentials.sorobanCredentialsSourceAccount(),
    rootInvocation: buildInvocation(params.externalContractId),
  });

  const transaction = new TransactionBuilder(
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
            contractAddress: Address.fromString(TARGET_TOKEN_CONTRACT_ID).toScAddress(),
            functionName: "transfer",
            args: [xdr.ScVal.scvU32(42)],
          }),
        ),
        auth: [smartAccountEntry, externalContractEntry, externalAccountEntry, sourceAccountEntry],
      }),
    )
    .setTimeout(60)
    .build();

  return transaction.toXDR();
}

function buildSignedOuterTransactionXdr(params: {
  feePayerKeypair: Keypair;
  hostFunctionXdr: string;
  assembledAuthEntryXdrs: string[];
}): string {
  const decodedHostFunction = xdr.HostFunction.fromXDR(params.hostFunctionXdr, "base64");
  const decodedAuthEntries = params.assembledAuthEntryXdrs.map((encodedEntryXdr) =>
    xdr.SorobanAuthorizationEntry.fromXDR(encodedEntryXdr, "base64"),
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

function signDigestWithEd25519(params: { signerKeypair: Keypair; authDigestHex: string }): {
  signatureHex: string;
  publicKeyHex: string;
} {
  const digestBytes = Buffer.from(params.authDigestHex, "hex");
  const signatureBytes = params.signerKeypair.sign(digestBytes);
  return {
    signatureHex: Buffer.from(signatureBytes).toString("hex"),
    publicKeyHex: Buffer.from(params.signerKeypair.rawPublicKey()).toString("hex"),
  };
}

describe("Day 3 Backend Hardening & Recovery Integration Suite", () => {
  const baseConfig: QuorumConfig = loadConfig();
  const configuredOperatorToken = "day3-hardening-operator-token-2026";
  const operatorHeaders = {
    authorization: `Bearer ${configuredOperatorToken}`,
    "x-quorum-actor": "day3-release-operator",
  };

  let databaseConnection: DatabaseConnection;
  let currentLedgerSequence = 300_000;
  let liveContractWasmHashHex = KNOWN_PREIMAGE_V1_WASM_HASH_HEX;
  let liveInferredScheme: AuthDigestScheme | null = "preimage-v1";

  beforeAll(async () => {
    await runMigrations(baseConfig.databaseUrl);
    databaseConnection = createDatabase(baseConfig.databaseUrl);
  });

  afterAll(async () => {
    await databaseConnection.pool.end();
  });

  beforeEach(async () => {
    currentLedgerSequence = 300_000;
    liveContractWasmHashHex = KNOWN_PREIMAGE_V1_WASM_HASH_HEX;
    liveInferredScheme = "preimage-v1";
    await databaseConnection.db.delete(auditEvents);
    await databaseConnection.db.delete(smartAccounts);
  });

  function createDay3RpcHarness(): StellarRpcClient {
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

  function createAuthenticatedTestApp(rpcClient: StellarRpcClient) {
    return buildApp({
      config: {
        ...baseConfig,
        operatorApiToken: configuredOperatorToken,
      },
      db: databaseConnection.db,
      rpcClient,
    });
  }

  async function verifyFullPostgreSqlAuditChain(): Promise<void> {
    const orderedEvents = await databaseConnection.db
      .select()
      .from(auditEvents)
      .orderBy(asc(auditEvents.seq));
    expect(orderedEvents.length).toBeGreaterThan(0);
    expect(verifyAuditChain(orderedEvents)).toEqual({ valid: true });
  }

  it("B3-01: verifies multi-page pagination, status/smartAccountId/search filtering, invalid query 400 envelopes, and paginated /audit", async () => {
    const rpcClient = createDay3RpcHarness();
    const application = await createAuthenticatedTestApp(rpcClient);

    const registerAccount = async (contractId: string, label: string) => {
      const response = await application.inject({
        method: "POST",
        url: "/v1/smart-accounts",
        headers: operatorHeaders,
        payload: { contractId, label },
      });
      expect(response.statusCode).toBe(201);
      return response.json() as { id: string; contractId: string; label: string };
    };

    const primaryAccount = await registerAccount(
      PRIMARY_SMART_ACCOUNT_CONTRACT_ID,
      "Treasury Vault 100%_Alpha",
    );
    const secondaryAccount = await registerAccount(
      SECONDARY_SMART_ACCOUNT_CONTRACT_ID,
      "Operations Escrow Beta",
    );
    const tertiaryAccount = await registerAccount(
      TERTIARY_SMART_ACCOUNT_CONTRACT_ID,
      "Treasury Reserve Gamma",
    );

    // Multi-page smart-account pagination (page 1 & page 2)
    const accountsPageOneResponse = await application.inject({
      method: "GET",
      url: "/v1/smart-accounts?limit=2&offset=0",
      headers: operatorHeaders,
    });
    expect(accountsPageOneResponse.statusCode).toBe(200);
    const accountsPageOneBody = accountsPageOneResponse.json() as {
      accounts: Array<{ id: string }>;
      total: number;
      limit: number;
      offset: number;
    };
    expect(accountsPageOneBody.total).toBe(3);
    expect(accountsPageOneBody.limit).toBe(2);
    expect(accountsPageOneBody.offset).toBe(0);
    expect(accountsPageOneBody.accounts).toHaveLength(2);

    const accountsPageTwoResponse = await application.inject({
      method: "GET",
      url: "/v1/smart-accounts?limit=2&offset=2",
      headers: operatorHeaders,
    });
    expect(accountsPageTwoResponse.statusCode).toBe(200);
    const accountsPageTwoBody = accountsPageTwoResponse.json() as {
      accounts: Array<{ id: string }>;
      total: number;
      limit: number;
      offset: number;
    };
    expect(accountsPageTwoBody.total).toBe(3);
    expect(accountsPageTwoBody.accounts).toHaveLength(1);
    const returnedAccountIds = new Set([
      ...accountsPageOneBody.accounts.map((account) => account.id),
      ...accountsPageTwoBody.accounts.map((account) => account.id),
    ]);
    expect(returnedAccountIds.size).toBe(3);

    // Wildcard-escaped search filter (100%_)
    const wildcardSearchResponse = await application.inject({
      method: "GET",
      url: `/v1/smart-accounts?search=${encodeURIComponent("100%_Alpha")}`,
      headers: operatorHeaders,
    });
    expect(wildcardSearchResponse.statusCode).toBe(200);
    const wildcardSearchBody = wildcardSearchResponse.json() as {
      accounts: Array<{ id: string; label: string }>;
      total: number;
    };
    expect(wildcardSearchBody.total).toBe(1);
    expect(wildcardSearchBody.accounts[0]?.id).toBe(primaryAccount.id);

    // Create 4 signing requests across two SmartAccounts and multiple statuses
    const signerKeypair = Keypair.random();
    const signerPublicKeyHex = Buffer.from(signerKeypair.rawPublicKey()).toString("hex");

    const createSigningRequest = async (params: {
      smartAccountId: string;
      contractId: string;
      title: string;
      nonceValue: string;
    }) => {
      const response = await application.inject({
        method: "POST",
        url: "/v1/signing-requests",
        headers: operatorHeaders,
        payload: {
          smartAccountId: params.smartAccountId,
          title: params.title,
          requiredThreshold: 1,
          contextRuleIds: [0],
          simulatedTransactionXdr: buildSimulatedSingleAccountTransactionXdr({
            smartAccountContractId: params.contractId,
            expirationLedger: currentLedgerSequence + 400,
            nonceValue: params.nonceValue,
          }),
          participants: [
            {
              signerType: "ED25519_EXTERNAL",
              verifierAddress: ED25519_VERIFIER_CONTRACT_ID,
              publicKeyHex: signerPublicKeyHex,
              label: "Primary Signer",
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

    const firstOpenRequest = await createSigningRequest({
      smartAccountId: primaryAccount.id,
      contractId: primaryAccount.contractId,
      title: "Payroll Batch 01",
      nonceValue: "10001",
    });
    const secondOpenRequest = await createSigningRequest({
      smartAccountId: primaryAccount.id,
      contractId: primaryAccount.contractId,
      title: "Payroll Batch 02",
      nonceValue: "10002",
    });
    const readyRequest = await createSigningRequest({
      smartAccountId: primaryAccount.id,
      contractId: primaryAccount.contractId,
      title: "Vendor Settlement Priority",
      nonceValue: "10003",
    });
    const cancelledSecondaryRequest = await createSigningRequest({
      smartAccountId: secondaryAccount.id,
      contractId: secondaryAccount.contractId,
      title: "Escrow Refund Secondary",
      nonceValue: "10004",
    });

    // Sign readyRequest -> READY (generates additional audit events)
    const signaturePayload = signDigestWithEd25519({
      signerKeypair,
      authDigestHex: readyRequest.entries[0]!.authDigestHex,
    });
    const submitSignatureResponse = await application.inject({
      method: "POST",
      url: `/v1/signing-requests/${readyRequest.id}/signatures`,
      payload: {
        signerType: "ED25519_EXTERNAL",
        verifierAddress: ED25519_VERIFIER_CONTRACT_ID,
        publicKeyHex: signaturePayload.publicKeyHex,
        signatureHex: signaturePayload.signatureHex,
        expectedFrozenContextHash: readyRequest.frozenContextHash,
      },
    });
    expect(submitSignatureResponse.statusCode).toBe(200);

    // Cancel secondary request -> CANCELLED
    const cancelResponse = await application.inject({
      method: "POST",
      url: `/v1/signing-requests/${cancelledSecondaryRequest.id}/cancel`,
      headers: operatorHeaders,
      payload: { reason: "Superseded batch" },
    });
    expect(cancelResponse.statusCode).toBe(200);

    // Multi-page signing-requests pagination
    const requestsPageOneResponse = await application.inject({
      method: "GET",
      url: "/v1/signing-requests?limit=2&offset=0",
      headers: operatorHeaders,
    });
    expect(requestsPageOneResponse.statusCode).toBe(200);
    const requestsPageOneBody = requestsPageOneResponse.json() as {
      requests: Array<{ id: string }>;
      total: number;
      limit: number;
      offset: number;
    };
    expect(requestsPageOneBody.total).toBe(4);
    expect(requestsPageOneBody.limit).toBe(2);
    expect(requestsPageOneBody.offset).toBe(0);
    expect(requestsPageOneBody.requests).toHaveLength(2);

    const requestsPageTwoResponse = await application.inject({
      method: "GET",
      url: "/v1/signing-requests?limit=2&offset=2",
      headers: operatorHeaders,
    });
    expect(requestsPageTwoResponse.statusCode).toBe(200);
    const requestsPageTwoBody = requestsPageTwoResponse.json() as {
      requests: Array<{ id: string }>;
      total: number;
    };
    expect(requestsPageTwoBody.total).toBe(4);
    expect(requestsPageTwoBody.requests).toHaveLength(2);
    const distinctPagedRequestIds = new Set([
      ...requestsPageOneBody.requests.map((requestItem) => requestItem.id),
      ...requestsPageTwoBody.requests.map((requestItem) => requestItem.id),
    ]);
    expect(distinctPagedRequestIds.size).toBe(4);

    // Combined filters: status + smartAccountId + search
    const filteredOpenResponse = await application.inject({
      method: "GET",
      url: `/v1/signing-requests?status=OPEN&smartAccountId=${primaryAccount.id}&search=Payroll&limit=1&offset=0`,
      headers: operatorHeaders,
    });
    expect(filteredOpenResponse.statusCode).toBe(200);
    const filteredOpenBody = filteredOpenResponse.json() as {
      requests: Array<{ id: string; verifiedSignatureCount: number }>;
      total: number;
      limit: number;
      offset: number;
    };
    expect(filteredOpenBody.total).toBe(2);
    expect(filteredOpenBody.requests).toHaveLength(1);
    expect([firstOpenRequest.id, secondOpenRequest.id]).toContain(filteredOpenBody.requests[0]?.id);
    expect(filteredOpenBody.requests[0]?.verifiedSignatureCount).toBe(0);

    // Search by frozenContextHash
    const hashSearchResponse = await application.inject({
      method: "GET",
      url: `/v1/signing-requests?search=${readyRequest.frozenContextHash.slice(0, 16)}`,
      headers: operatorHeaders,
    });
    expect(hashSearchResponse.statusCode).toBe(200);
    const hashSearchBody = hashSearchResponse.json() as {
      requests: Array<{ id: string; verifiedSignatureCount: number }>;
      total: number;
    };
    expect(hashSearchBody.total).toBe(1);
    expect(hashSearchBody.requests[0]?.id).toBe(readyRequest.id);
    expect(hashSearchBody.requests[0]?.verifiedSignatureCount).toBe(1);

    // Filter by tertiary account returns empty gracefully without error
    const emptyAccountFilterResponse = await application.inject({
      method: "GET",
      url: `/v1/signing-requests?smartAccountId=${tertiaryAccount.id}`,
      headers: operatorHeaders,
    });
    expect(emptyAccountFilterResponse.statusCode).toBe(200);
    expect(emptyAccountFilterResponse.json()).toMatchObject({
      requests: [],
      total: 0,
    });

    // Paginated /audit endpoint preserves full chainValid and slices events cleanly
    const auditPageOneResponse = await application.inject({
      method: "GET",
      url: `/v1/signing-requests/${readyRequest.id}/audit?limit=1&offset=0`,
      headers: operatorHeaders,
    });
    expect(auditPageOneResponse.statusCode).toBe(200);
    const auditPageOneBody = auditPageOneResponse.json() as {
      chainValid: boolean;
      chainIntegrity: { valid: boolean };
      total: number;
      limit: number;
      offset: number;
      events: Array<{ seq: number; eventType: string }>;
    };
    expect(auditPageOneBody.chainValid).toBe(true);
    expect(auditPageOneBody.chainIntegrity).toEqual({ valid: true });
    expect(auditPageOneBody.total).toBe(3);
    expect(auditPageOneBody.limit).toBe(1);
    expect(auditPageOneBody.offset).toBe(0);
    expect(auditPageOneBody.events).toHaveLength(1);
    expect(auditPageOneBody.events[0]?.eventType).toBe("SIGNING_REQUEST_CREATED");

    const auditPageTwoResponse = await application.inject({
      method: "GET",
      url: `/v1/signing-requests/${readyRequest.id}/audit?limit=1&offset=1`,
      headers: operatorHeaders,
    });
    expect(auditPageTwoResponse.statusCode).toBe(200);
    const auditPageTwoBody = auditPageTwoResponse.json() as {
      chainValid: boolean;
      total: number;
      events: Array<{ seq: number; eventType: string }>;
    };
    expect(auditPageTwoBody.chainValid).toBe(true);
    expect(auditPageTwoBody.total).toBe(3);
    expect(auditPageTwoBody.events).toHaveLength(1);
    expect(auditPageTwoBody.events[0]?.eventType).toBe("SIGNATURE_COLLECTED");
    expect(auditPageTwoBody.events[0]!.seq).toBeGreaterThan(auditPageOneBody.events[0]!.seq);

    // Invalid query parameters return 400 VALIDATION_ERROR envelopes
    for (const invalidQueryUrl of [
      "/v1/smart-accounts?limit=0",
      "/v1/smart-accounts?limit=101",
      "/v1/smart-accounts?offset=-1",
      "/v1/signing-requests?limit=0",
      "/v1/signing-requests?limit=101",
      "/v1/signing-requests?offset=-2",
      "/v1/signing-requests?status=BOGUS_STATUS",
      "/v1/signing-requests?smartAccountId=invalid-uuid",
      `/v1/signing-requests/${readyRequest.id}/audit?limit=0`,
      `/v1/signing-requests/${readyRequest.id}/audit?limit=201`,
      `/v1/signing-requests/${readyRequest.id}/audit?offset=-1`,
    ]) {
      assertErrorEnvelope(
        await application.inject({
          method: "GET",
          url: invalidQueryUrl,
          headers: operatorHeaders,
        }),
        400,
        "VALIDATION_ERROR",
      );
    }

    await verifyFullPostgreSqlAuditChain();
    await application.close();
  });

  it("B3-02: verifies worker unknown-WASM invalidation, PATCH scheme override recovery, label-only preservation, and clearing override on known vs unknown WASM", async () => {
    const rpcClient = createDay3RpcHarness();
    const application = await createAuthenticatedTestApp(rpcClient);

    // Negative error envelopes for PATCH /v1/smart-accounts/:id
    assertErrorEnvelope(
      await application.inject({
        method: "PATCH",
        url: `/v1/smart-accounts/${crypto.randomUUID()}`,
        payload: { label: "Missing Bearer Token" },
      }),
      401,
      "UNAUTHORIZED",
    );
    assertErrorEnvelope(
      await application.inject({
        method: "PATCH",
        url: "/v1/smart-accounts/not-a-uuid",
        headers: operatorHeaders,
        payload: { label: "Invalid UUID" },
      }),
      400,
      "VALIDATION_ERROR",
    );
    assertErrorEnvelope(
      await application.inject({
        method: "PATCH",
        url: `/v1/smart-accounts/${crypto.randomUUID()}`,
        headers: operatorHeaders,
        payload: {},
      }),
      400,
      "VALIDATION_ERROR",
    );
    assertErrorEnvelope(
      await application.inject({
        method: "PATCH",
        url: `/v1/smart-accounts/${crypto.randomUUID()}`,
        headers: operatorHeaders,
        payload: { label: "Unknown Account" },
      }),
      404,
      "NOT_FOUND",
    );

    const registerResponse = await application.inject({
      method: "POST",
      url: "/v1/smart-accounts",
      headers: operatorHeaders,
      payload: {
        contractId: PRIMARY_SMART_ACCOUNT_CONTRACT_ID,
        label: "Treasury Upgrade Target",
      },
    });
    expect(registerResponse.statusCode).toBe(201);
    const registeredAccount = registerResponse.json() as {
      id: string;
      authDigestScheme: string;
      schemeOverride: boolean;
    };
    expect(registeredAccount.authDigestScheme).toBe("preimage-v1");
    expect(registeredAccount.schemeOverride).toBe(false);

    const signerKeypair = Keypair.random();
    const signerPublicKeyHex = Buffer.from(signerKeypair.rawPublicKey()).toString("hex");

    const createOpenRequest = async (title: string, nonceValue: string) => {
      const response = await application.inject({
        method: "POST",
        url: "/v1/signing-requests",
        headers: operatorHeaders,
        payload: {
          smartAccountId: registeredAccount.id,
          title,
          requiredThreshold: 1,
          contextRuleIds: [0],
          simulatedTransactionXdr: buildSimulatedSingleAccountTransactionXdr({
            smartAccountContractId: PRIMARY_SMART_ACCOUNT_CONTRACT_ID,
            expirationLedger: currentLedgerSequence + 400,
            nonceValue,
          }),
          participants: [
            {
              signerType: "ED25519_EXTERNAL",
              verifierAddress: ED25519_VERIFIER_CONTRACT_ID,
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

    const preUpgradeOpenRequest = await createOpenRequest("Pre-Upgrade Open Request", "20001");
    const preUpgradeSessionResponse = await application.inject({
      method: "POST",
      url: `/v1/signing-requests/${preUpgradeOpenRequest.id}/sessions`,
      headers: operatorHeaders,
      payload: { createdBy: "day3-release-operator" },
    });
    expect(preUpgradeSessionResponse.statusCode).toBe(201);
    const preUpgradeSession = preUpgradeSessionResponse.json() as { sessionId: string };

    // Simulate contract upgrade to an unknown WASM hash -> worker invalidates open requests & closes sessions
    liveContractWasmHashHex = UNKNOWN_UPGRADED_WASM_HASH_HEX;
    liveInferredScheme = null;

    const workerTickOutcome = await runWorkerTick({
      db: databaseConnection.db,
      rpcClient,
    });
    expect(workerTickOutcome.invalidatedRequestIds).toContain(preUpgradeOpenRequest.id);

    const [invalidatedRequestRow] = await databaseConnection.db
      .select()
      .from(signingRequests)
      .where(eq(signingRequests.id, preUpgradeOpenRequest.id));
    expect(invalidatedRequestRow?.status).toBe("INVALIDATED");

    const [closedSessionRow] = await databaseConnection.db
      .select()
      .from(signingSessions)
      .where(eq(signingSessions.id, preUpgradeSession.sessionId));
    expect(closedSessionRow?.status).toBe("CLOSED");

    // Attempt to clear override (null) while WASM is still unknown -> 400 VALIDATION_ERROR
    assertErrorEnvelope(
      await application.inject({
        method: "PATCH",
        url: `/v1/smart-accounts/${registeredAccount.id}`,
        headers: operatorHeaders,
        payload: { authDigestSchemeOverride: null },
      }),
      400,
      "VALIDATION_ERROR",
    );

    // Operator recovers via PATCH with explicit scheme override
    const recoveryPatchResponse = await application.inject({
      method: "PATCH",
      url: `/v1/smart-accounts/${registeredAccount.id}`,
      headers: operatorHeaders,
      payload: {
        label: "Treasury Upgraded Override",
        authDigestSchemeOverride: "legacy-concat",
      },
    });
    expect(recoveryPatchResponse.statusCode).toBe(200);
    expect(recoveryPatchResponse.json()).toMatchObject({
      id: registeredAccount.id,
      label: "Treasury Upgraded Override",
      authDigestScheme: "legacy-concat",
      schemeOverride: true,
    });

    // New request created after recovery works under legacy-concat override
    const postRecoveryOpenRequest = await createOpenRequest("Post-Recovery Open Request", "20002");
    const postRecoveryReadyRequest = await createOpenRequest(
      "Post-Recovery Ready Request",
      "20003",
    );

    const readySignature = signDigestWithEd25519({
      signerKeypair,
      authDigestHex: postRecoveryReadyRequest.entries[0]!.authDigestHex,
    });
    const readySignResponse = await application.inject({
      method: "POST",
      url: `/v1/signing-requests/${postRecoveryReadyRequest.id}/signatures`,
      payload: {
        signerType: "ED25519_EXTERNAL",
        verifierAddress: ED25519_VERIFIER_CONTRACT_ID,
        publicKeyHex: readySignature.publicKeyHex,
        signatureHex: readySignature.signatureHex,
        expectedFrozenContextHash: postRecoveryReadyRequest.frozenContextHash,
      },
    });
    expect(readySignResponse.statusCode).toBe(200);

    // Label-only PATCH must NOT invalidate OPEN or READY requests
    const labelOnlyPatchResponse = await application.inject({
      method: "PATCH",
      url: `/v1/smart-accounts/${registeredAccount.id}`,
      headers: operatorHeaders,
      payload: { label: "Treasury Renamed Safely" },
    });
    expect(labelOnlyPatchResponse.statusCode).toBe(200);
    expect(labelOnlyPatchResponse.json()).toMatchObject({
      label: "Treasury Renamed Safely",
      authDigestScheme: "legacy-concat",
      schemeOverride: true,
    });

    const [openAfterLabelUpdate] = await databaseConnection.db
      .select()
      .from(signingRequests)
      .where(eq(signingRequests.id, postRecoveryOpenRequest.id));
    const [readyAfterLabelUpdate] = await databaseConnection.db
      .select()
      .from(signingRequests)
      .where(eq(signingRequests.id, postRecoveryReadyRequest.id));
    expect(openAfterLabelUpdate?.status).toBe("OPEN");
    expect(readyAfterLabelUpdate?.status).toBe("READY");

    // Contract upgrades to a known preimage-v1 WASM -> clearing override (null) restores auto-detection
    // and invalidates open/ready requests bound to the prior legacy-concat scheme
    liveContractWasmHashHex = KNOWN_PREIMAGE_V1_WASM_HASH_HEX;
    liveInferredScheme = "preimage-v1";

    const clearOverrideResponse = await application.inject({
      method: "PATCH",
      url: `/v1/smart-accounts/${registeredAccount.id}`,
      headers: operatorHeaders,
      payload: { authDigestSchemeOverride: null },
    });
    expect(clearOverrideResponse.statusCode).toBe(200);
    expect(clearOverrideResponse.json()).toMatchObject({
      id: registeredAccount.id,
      authDigestScheme: "preimage-v1",
      schemeOverride: false,
      currentWasmHash: KNOWN_PREIMAGE_V1_WASM_HASH_HEX,
    });

    const [openAfterSchemeReset] = await databaseConnection.db
      .select()
      .from(signingRequests)
      .where(eq(signingRequests.id, postRecoveryOpenRequest.id));
    const [readyAfterSchemeReset] = await databaseConnection.db
      .select()
      .from(signingRequests)
      .where(eq(signingRequests.id, postRecoveryReadyRequest.id));
    expect(openAfterSchemeReset?.status).toBe("INVALIDATED");
    expect(readyAfterSchemeReset?.status).toBe("INVALIDATED");

    await verifyFullPostgreSqlAuditChain();
    await application.close();
  });

  it("B3-03: verifies per-session revocation, post-revocation 409, sibling session continuity, and cross-request 404", async () => {
    const rpcClient = createDay3RpcHarness();
    const application = await createAuthenticatedTestApp(rpcClient);

    const registerResponse = await application.inject({
      method: "POST",
      url: "/v1/smart-accounts",
      headers: operatorHeaders,
      payload: {
        contractId: PRIMARY_SMART_ACCOUNT_CONTRACT_ID,
        label: "Session Revocation Treasury",
      },
    });
    expect(registerResponse.statusCode).toBe(201);
    const smartAccount = registerResponse.json() as { id: string };

    const signerKeypair = Keypair.random();
    const signerPublicKeyHex = Buffer.from(signerKeypair.rawPublicKey()).toString("hex");

    const createRequestWithSigner = async (title: string, nonceValue: string) => {
      const response = await application.inject({
        method: "POST",
        url: "/v1/signing-requests",
        headers: operatorHeaders,
        payload: {
          smartAccountId: smartAccount.id,
          title,
          requiredThreshold: 1,
          contextRuleIds: [0],
          simulatedTransactionXdr: buildSimulatedSingleAccountTransactionXdr({
            smartAccountContractId: PRIMARY_SMART_ACCOUNT_CONTRACT_ID,
            expirationLedger: currentLedgerSequence + 400,
            nonceValue,
          }),
          participants: [
            {
              signerType: "ED25519_EXTERNAL",
              verifierAddress: ED25519_VERIFIER_CONTRACT_ID,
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

    const targetRequest = await createRequestWithSigner("Target Session Request", "30001");
    const siblingRequest = await createRequestWithSigner("Separate Request", "30002");

    const createSession = async (signingRequestId: string, createdBy: string) => {
      const response = await application.inject({
        method: "POST",
        url: `/v1/signing-requests/${signingRequestId}/sessions`,
        headers: operatorHeaders,
        payload: { createdBy },
      });
      expect(response.statusCode).toBe(201);
      return response.json() as { sessionId: string };
    };

    const leakedSession = await createSession(targetRequest.id, "leaked-browser-link");
    const siblingActiveSession = await createSession(targetRequest.id, "trusted-signer-link");
    const separateRequestSession = await createSession(siblingRequest.id, "other-request-link");

    // Auth (401), invalid UUIDs (400), unknown session (404), and cross-request session (404)
    assertErrorEnvelope(
      await application.inject({
        method: "POST",
        url: `/v1/signing-requests/${targetRequest.id}/sessions/${leakedSession.sessionId}/close`,
        payload: { reason: "No token" },
      }),
      401,
      "UNAUTHORIZED",
    );
    assertErrorEnvelope(
      await application.inject({
        method: "POST",
        url: `/v1/signing-requests/${targetRequest.id}/sessions/not-a-uuid/close`,
        headers: operatorHeaders,
        payload: {},
      }),
      400,
      "VALIDATION_ERROR",
    );
    assertErrorEnvelope(
      await application.inject({
        method: "POST",
        url: `/v1/signing-requests/${targetRequest.id}/sessions/${crypto.randomUUID()}/close`,
        headers: operatorHeaders,
        payload: {},
      }),
      404,
      "NOT_FOUND",
    );
    assertErrorEnvelope(
      await application.inject({
        method: "POST",
        url: `/v1/signing-requests/${targetRequest.id}/sessions/${separateRequestSession.sessionId}/close`,
        headers: operatorHeaders,
        payload: {},
      }),
      404,
      "NOT_FOUND",
    );

    // Revoke leaked session -> 200 CLOSED
    const closeResponse = await application.inject({
      method: "POST",
      url: `/v1/signing-requests/${targetRequest.id}/sessions/${leakedSession.sessionId}/close`,
      headers: operatorHeaders,
      payload: { reason: "Shared in wrong channel" },
    });
    expect(closeResponse.statusCode).toBe(200);
    expect(closeResponse.json()).toMatchObject({
      sessionId: leakedSession.sessionId,
      signingRequestId: targetRequest.id,
      status: "CLOSED",
      closedAt: expect.any(String),
    });

    // Re-closing already CLOSED session -> 409 CONFLICT
    assertErrorEnvelope(
      await application.inject({
        method: "POST",
        url: `/v1/signing-requests/${targetRequest.id}/sessions/${leakedSession.sessionId}/close`,
        headers: operatorHeaders,
        payload: { reason: "Duplicate close" },
      }),
      409,
      "CONFLICT",
    );

    // Signing with revoked session -> 409 CONFLICT
    const signaturePayload = signDigestWithEd25519({
      signerKeypair,
      authDigestHex: targetRequest.entries[0]!.authDigestHex,
    });
    assertErrorEnvelope(
      await application.inject({
        method: "POST",
        url: `/v1/signing-requests/${targetRequest.id}/signatures`,
        payload: {
          sessionId: leakedSession.sessionId,
          signerType: "ED25519_EXTERNAL",
          verifierAddress: ED25519_VERIFIER_CONTRACT_ID,
          publicKeyHex: signaturePayload.publicKeyHex,
          signatureHex: signaturePayload.signatureHex,
          expectedFrozenContextHash: targetRequest.frozenContextHash,
        },
      }),
      409,
      "CONFLICT",
    );

    // Sibling ACTIVE session continues working seamlessly and advances request to READY
    const siblingSignResponse = await application.inject({
      method: "POST",
      url: `/v1/signing-requests/${targetRequest.id}/signatures`,
      payload: {
        sessionId: siblingActiveSession.sessionId,
        signerType: "ED25519_EXTERNAL",
        verifierAddress: ED25519_VERIFIER_CONTRACT_ID,
        publicKeyHex: signaturePayload.publicKeyHex,
        signatureHex: signaturePayload.signatureHex,
        expectedFrozenContextHash: targetRequest.frozenContextHash,
      },
    });
    expect(siblingSignResponse.statusCode).toBe(200);
    expect(siblingSignResponse.json()).toMatchObject({
      status: "READY",
      verifiedSignatureCount: 1,
    });

    await verifyFullPostgreSqlAuditChain();
    await application.close();
  });

  it("B3-04: verifies transient RPC failure -> FAILED -> POST /retry -> READY -> EXECUTED with preserved attempt history, plus expired 410 and tampered 422", async () => {
    let shouldSimulateRpcFailure = true;
    const rpcClient = createDay3RpcHarness();
    rpcClient.sendSignedTransactionAndPoll = async () => {
      if (shouldSimulateRpcFailure) {
        return {
          status: "FAILED",
          txHash: "failed-tx-hash-001",
          ledgerNumber: currentLedgerSequence + 1,
          errorMessage: "txBAD_SEQ: transient fee-payer sequence collision",
        };
      }
      return {
        status: "SUCCESS",
        txHash: "executed-tx-hash-002",
        ledgerNumber: currentLedgerSequence + 3,
      };
    };

    const application = await createAuthenticatedTestApp(rpcClient);

    const registerResponse = await application.inject({
      method: "POST",
      url: "/v1/smart-accounts",
      headers: operatorHeaders,
      payload: {
        contractId: PRIMARY_SMART_ACCOUNT_CONTRACT_ID,
        label: "Retry Recovery Treasury",
      },
    });
    expect(registerResponse.statusCode).toBe(201);
    const smartAccount = registerResponse.json() as { id: string };

    const signerKeypair = Keypair.random();
    const signerPublicKeyHex = Buffer.from(signerKeypair.rawPublicKey()).toString("hex");
    const feePayerKeypair = Keypair.random();

    const createAndSignReadyRequest = async (params: {
      title: string;
      nonceValue: string;
      expirationLedger: number;
    }) => {
      const createResponse = await application.inject({
        method: "POST",
        url: "/v1/signing-requests",
        headers: operatorHeaders,
        payload: {
          smartAccountId: smartAccount.id,
          title: params.title,
          requiredThreshold: 1,
          contextRuleIds: [0],
          simulatedTransactionXdr: buildSimulatedSingleAccountTransactionXdr({
            smartAccountContractId: PRIMARY_SMART_ACCOUNT_CONTRACT_ID,
            expirationLedger: params.expirationLedger,
            nonceValue: params.nonceValue,
          }),
          participants: [
            {
              signerType: "ED25519_EXTERNAL",
              verifierAddress: ED25519_VERIFIER_CONTRACT_ID,
              publicKeyHex: signerPublicKeyHex,
            },
          ],
        },
      });
      expect(createResponse.statusCode).toBe(201);
      const createdRequest = createResponse.json() as {
        id: string;
        frozenContextHash: string;
        entries: Array<{ authDigestHex: string }>;
      };

      const signaturePayload = signDigestWithEd25519({
        signerKeypair,
        authDigestHex: createdRequest.entries[0]!.authDigestHex,
      });
      const signResponse = await application.inject({
        method: "POST",
        url: `/v1/signing-requests/${createdRequest.id}/signatures`,
        payload: {
          signerType: "ED25519_EXTERNAL",
          verifierAddress: ED25519_VERIFIER_CONTRACT_ID,
          publicKeyHex: signaturePayload.publicKeyHex,
          signatureHex: signaturePayload.signatureHex,
          expectedFrozenContextHash: createdRequest.frozenContextHash,
        },
      });
      expect(signResponse.statusCode).toBe(200);
      return createdRequest;
    };

    const recoverableRequest = await createAndSignReadyRequest({
      title: "Recoverable Treasury Transfer",
      nonceValue: "40001",
      expirationLedger: currentLedgerSequence + 600,
    });

    // Calling /retry while still READY returns 409 CONFLICT
    assertErrorEnvelope(
      await application.inject({
        method: "POST",
        url: `/v1/signing-requests/${recoverableRequest.id}/retry`,
        headers: operatorHeaders,
        payload: { reason: "Premature retry" },
      }),
      409,
      "CONFLICT",
    );

    const assemblePayload = async (signingRequestId: string) => {
      const assembleResponse = await application.inject({
        method: "POST",
        url: `/v1/signing-requests/${signingRequestId}/assemble`,
        headers: operatorHeaders,
        payload: {},
      });
      expect(assembleResponse.statusCode).toBe(200);
      return assembleResponse.json() as {
        hostFunctionXdr: string;
        assembledAuthEntryXdrs: string[];
      };
    };

    const firstAssembled = await assemblePayload(recoverableRequest.id);
    const firstSignedOuterXdr = buildSignedOuterTransactionXdr({
      feePayerKeypair,
      hostFunctionXdr: firstAssembled.hostFunctionXdr,
      assembledAuthEntryXdrs: firstAssembled.assembledAuthEntryXdrs,
    });

    // First submission fails transiently -> 502 + FAILED in PostgreSQL
    assertErrorEnvelope(
      await application.inject({
        method: "POST",
        url: `/v1/signing-requests/${recoverableRequest.id}/submit`,
        headers: operatorHeaders,
        payload: {
          channel: "RPC",
          signedTransactionXdr: firstSignedOuterXdr,
        },
      }),
      502,
      "BLOCKCHAIN_SUBMISSION_ERROR",
    );

    const [failedRow] = await databaseConnection.db
      .select()
      .from(signingRequests)
      .where(eq(signingRequests.id, recoverableRequest.id));
    expect(failedRow?.status).toBe("FAILED");

    // Auth (401), invalid UUID (400), unknown UUID (404) checks on /retry
    assertErrorEnvelope(
      await application.inject({
        method: "POST",
        url: `/v1/signing-requests/${recoverableRequest.id}/retry`,
        payload: { reason: "Unauthenticated retry" },
      }),
      401,
      "UNAUTHORIZED",
    );
    assertErrorEnvelope(
      await application.inject({
        method: "POST",
        url: "/v1/signing-requests/not-a-uuid/retry",
        headers: operatorHeaders,
        payload: {},
      }),
      400,
      "VALIDATION_ERROR",
    );
    assertErrorEnvelope(
      await application.inject({
        method: "POST",
        url: `/v1/signing-requests/${crypto.randomUUID()}/retry`,
        headers: operatorHeaders,
        payload: {},
      }),
      404,
      "NOT_FOUND",
    );

    // Operator calls POST /retry -> transitions FAILED -> READY
    const retryResponse = await application.inject({
      method: "POST",
      url: `/v1/signing-requests/${recoverableRequest.id}/retry`,
      headers: operatorHeaders,
      payload: { reason: "Transient sequence collision resolved" },
    });
    expect(retryResponse.statusCode).toBe(200);
    expect(retryResponse.json()).toMatchObject({
      id: recoverableRequest.id,
      status: "READY",
    });

    // Second submission succeeds -> EXECUTED, preserving both attempt rows
    shouldSimulateRpcFailure = false;
    const secondAssembled = await assemblePayload(recoverableRequest.id);
    const secondSignedOuterXdr = buildSignedOuterTransactionXdr({
      feePayerKeypair,
      hostFunctionXdr: secondAssembled.hostFunctionXdr,
      assembledAuthEntryXdrs: secondAssembled.assembledAuthEntryXdrs,
    });

    const secondSubmitResponse = await application.inject({
      method: "POST",
      url: `/v1/signing-requests/${recoverableRequest.id}/submit`,
      headers: operatorHeaders,
      payload: {
        channel: "RPC",
        signedTransactionXdr: secondSignedOuterXdr,
      },
    });
    expect(secondSubmitResponse.statusCode).toBe(200);
    expect(secondSubmitResponse.json()).toMatchObject({
      status: "SUCCESS",
      txHash: "executed-tx-hash-002",
    });

    const attemptRows = await databaseConnection.db
      .select()
      .from(transactionAttempts)
      .where(eq(transactionAttempts.signingRequestId, recoverableRequest.id))
      .orderBy(asc(transactionAttempts.createdAt));
    expect(attemptRows).toHaveLength(2);
    expect(attemptRows[0]?.status).toBe("FAILED");
    expect(attemptRows[0]?.txHash).toBe("failed-tx-hash-001");
    expect(attemptRows[1]?.status).toBe("SUCCESS");
    expect(attemptRows[1]?.txHash).toBe("executed-tx-hash-002");

    // Expired FAILED request -> /retry commits EXPIRED and returns 410 EXPIRED_AUTHORIZATION
    shouldSimulateRpcFailure = true;
    const expiringRequest = await createAndSignReadyRequest({
      title: "Expiring Failed Request",
      nonceValue: "40002",
      expirationLedger: currentLedgerSequence + 120,
    });
    const expiringAssembled = await assemblePayload(expiringRequest.id);
    const expiringSignedOuterXdr = buildSignedOuterTransactionXdr({
      feePayerKeypair,
      hostFunctionXdr: expiringAssembled.hostFunctionXdr,
      assembledAuthEntryXdrs: expiringAssembled.assembledAuthEntryXdrs,
    });
    assertErrorEnvelope(
      await application.inject({
        method: "POST",
        url: `/v1/signing-requests/${expiringRequest.id}/submit`,
        headers: operatorHeaders,
        payload: { channel: "RPC", signedTransactionXdr: expiringSignedOuterXdr },
      }),
      502,
      "BLOCKCHAIN_SUBMISSION_ERROR",
    );

    currentLedgerSequence += 150;
    assertErrorEnvelope(
      await application.inject({
        method: "POST",
        url: `/v1/signing-requests/${expiringRequest.id}/retry`,
        headers: operatorHeaders,
        payload: { reason: "Retry after expiry" },
      }),
      410,
      "EXPIRED_AUTHORIZATION",
    );

    const [expiredCommittedRow] = await databaseConnection.db
      .select()
      .from(signingRequests)
      .where(eq(signingRequests.id, expiringRequest.id));
    expect(expiredCommittedRow?.status).toBe("EXPIRED");

    // Tampered signature on a FAILED request -> /retry rejects with 422 AUTHORIZATION_INTEGRITY_ERROR
    const tamperedRequest = await createAndSignReadyRequest({
      title: "Tampered Failed Request",
      nonceValue: "40003",
      expirationLedger: currentLedgerSequence + 500,
    });
    const tamperedAssembled = await assemblePayload(tamperedRequest.id);
    const tamperedSignedOuterXdr = buildSignedOuterTransactionXdr({
      feePayerKeypair,
      hostFunctionXdr: tamperedAssembled.hostFunctionXdr,
      assembledAuthEntryXdrs: tamperedAssembled.assembledAuthEntryXdrs,
    });
    assertErrorEnvelope(
      await application.inject({
        method: "POST",
        url: `/v1/signing-requests/${tamperedRequest.id}/submit`,
        headers: operatorHeaders,
        payload: { channel: "RPC", signedTransactionXdr: tamperedSignedOuterXdr },
      }),
      502,
      "BLOCKCHAIN_SUBMISSION_ERROR",
    );

    await databaseConnection.db
      .update(collectedSignatures)
      .set({ signatureHex: "00".repeat(64) })
      .where(eq(collectedSignatures.signingRequestId, tamperedRequest.id));

    assertErrorEnvelope(
      await application.inject({
        method: "POST",
        url: `/v1/signing-requests/${tamperedRequest.id}/retry`,
        headers: operatorHeaders,
        payload: { reason: "Attempt retry with corrupted signature" },
      }),
      422,
      "AUTHORIZATION_INTEGRITY_ERROR",
    );

    await verifyFullPostgreSqlAuditChain();
    await application.close();
  });

  it("B3-05: rejects multi-contract simulated transactions by default (400 with externalAuthAddresses) and accepts explicit allowExternalAuthEntries=true (201)", async () => {
    const rpcClient = createDay3RpcHarness();
    const application = await createAuthenticatedTestApp(rpcClient);

    const registerResponse = await application.inject({
      method: "POST",
      url: "/v1/smart-accounts",
      headers: operatorHeaders,
      payload: {
        contractId: PRIMARY_SMART_ACCOUNT_CONTRACT_ID,
        label: "Multi-Contract Guard Treasury",
      },
    });
    expect(registerResponse.statusCode).toBe(201);
    const smartAccount = registerResponse.json() as { id: string };

    const externalAccountAddress = Keypair.random().publicKey();
    const signerKeypair = Keypair.random();
    const signerPublicKeyHex = Buffer.from(signerKeypair.rawPublicKey()).toString("hex");

    const multiContractTransactionXdr = buildSimulatedMultiContractTransactionXdr({
      smartAccountContractId: PRIMARY_SMART_ACCOUNT_CONTRACT_ID,
      externalContractId: EXTERNAL_COUNTERPARTY_CONTRACT_ID,
      externalAccountAddress,
      expirationLedger: currentLedgerSequence + 450,
      noncePrefix: "5500",
    });

    // Default rejection (allowExternalAuthEntries omitted) -> 400 VALIDATION_ERROR with details
    const rejectedEnvelope = assertErrorEnvelope(
      await application.inject({
        method: "POST",
        url: "/v1/signing-requests",
        headers: operatorHeaders,
        payload: {
          smartAccountId: smartAccount.id,
          title: "Multi-Contract Unacknowledged Request",
          requiredThreshold: 1,
          contextRuleIds: [0],
          simulatedTransactionXdr: multiContractTransactionXdr,
          participants: [
            {
              signerType: "ED25519_EXTERNAL",
              verifierAddress: ED25519_VERIFIER_CONTRACT_ID,
              publicKeyHex: signerPublicKeyHex,
            },
          ],
        },
      }),
      400,
      "VALIDATION_ERROR",
    );
    expect(rejectedEnvelope.error.details).toMatchObject({
      externalAuthEntryCount: 3,
      externalAuthAddresses: [
        EXTERNAL_COUNTERPARTY_CONTRACT_ID,
        externalAccountAddress,
        "SOURCE_ACCOUNT",
      ],
    });

    // Explicit allowExternalAuthEntries: true -> 201 Created, freezing only SmartAccount entry
    const acceptedResponse = await application.inject({
      method: "POST",
      url: "/v1/signing-requests",
      headers: operatorHeaders,
      payload: {
        smartAccountId: smartAccount.id,
        title: "Multi-Contract Explicitly Allowed Request",
        requiredThreshold: 1,
        contextRuleIds: [0],
        allowExternalAuthEntries: true,
        simulatedTransactionXdr: multiContractTransactionXdr,
        participants: [
          {
            signerType: "ED25519_EXTERNAL",
            verifierAddress: ED25519_VERIFIER_CONTRACT_ID,
            publicKeyHex: signerPublicKeyHex,
          },
        ],
      },
    });
    expect(acceptedResponse.statusCode).toBe(201);
    const createdRequest = acceptedResponse.json() as {
      id: string;
      entries: Array<{ entryIndex: number }>;
    };
    expect(createdRequest.entries).toHaveLength(1);
    expect(createdRequest.entries[0]?.entryIndex).toBe(0);

    const createdAuditResponse = await application.inject({
      method: "GET",
      url: `/v1/signing-requests/${createdRequest.id}/audit`,
      headers: operatorHeaders,
    });
    expect(createdAuditResponse.statusCode).toBe(200);
    const createdAuditBody = createdAuditResponse.json() as {
      chainValid: boolean;
      events: Array<{ eventType: string; payload: Record<string, unknown> }>;
    };
    expect(createdAuditBody.chainValid).toBe(true);
    expect(createdAuditBody.events[0]?.eventType).toBe("SIGNING_REQUEST_CREATED");
    expect(createdAuditBody.events[0]?.payload).toMatchObject({
      allowExternalAuthEntries: true,
      externalAuthEntryCount: 3,
    });

    await verifyFullPostgreSqlAuditChain();
    await application.close();
  });

  it("Cross-Feature Day 3 E2E: unknown-WASM drift -> PATCH override recovery -> session revocation + sibling signing -> transient RPC failure -> POST /retry -> EXECUTED + paginated audit chain", async () => {
    let shouldFailNextSubmission = true;
    const rpcClient = createDay3RpcHarness();
    rpcClient.sendSignedTransactionAndPoll = async () => {
      if (shouldFailNextSubmission) {
        return {
          status: "FAILED",
          txHash: "cross-feature-failed-001",
          ledgerNumber: currentLedgerSequence + 2,
          errorMessage: "Transient Soroban RPC upstream 503",
        };
      }
      return {
        status: "SUCCESS",
        txHash: "cross-feature-executed-002",
        ledgerNumber: currentLedgerSequence + 4,
      };
    };

    const application = await createAuthenticatedTestApp(rpcClient);

    // Step 1: Register SmartAccount on known preimage-v1 WASM and create initial OPEN request
    const registerResponse = await application.inject({
      method: "POST",
      url: "/v1/smart-accounts",
      headers: operatorHeaders,
      payload: {
        contractId: PRIMARY_SMART_ACCOUNT_CONTRACT_ID,
        label: "Cross-Feature E2E Treasury",
      },
    });
    expect(registerResponse.statusCode).toBe(201);
    const smartAccount = registerResponse.json() as { id: string };

    const signerKeypair = Keypair.random();
    const signerPublicKeyHex = Buffer.from(signerKeypair.rawPublicKey()).toString("hex");
    const feePayerKeypair = Keypair.random();

    const staleRequestResponse = await application.inject({
      method: "POST",
      url: "/v1/signing-requests",
      headers: operatorHeaders,
      payload: {
        smartAccountId: smartAccount.id,
        title: "Pre-Drift Request",
        requiredThreshold: 1,
        contextRuleIds: [0],
        simulatedTransactionXdr: buildSimulatedSingleAccountTransactionXdr({
          smartAccountContractId: PRIMARY_SMART_ACCOUNT_CONTRACT_ID,
          expirationLedger: currentLedgerSequence + 500,
          nonceValue: "60001",
        }),
        participants: [
          {
            signerType: "ED25519_EXTERNAL",
            verifierAddress: ED25519_VERIFIER_CONTRACT_ID,
            publicKeyHex: signerPublicKeyHex,
          },
        ],
      },
    });
    expect(staleRequestResponse.statusCode).toBe(201);
    const staleRequest = staleRequestResponse.json() as { id: string };

    // Step 2: Unknown WASM upgrade detected by worker -> invalidates stale request
    liveContractWasmHashHex = UNKNOWN_UPGRADED_WASM_HASH_HEX;
    liveInferredScheme = null;
    const workerResult = await runWorkerTick({ db: databaseConnection.db, rpcClient });
    expect(workerResult.invalidatedRequestIds).toEqual([staleRequest.id]);

    // Step 3: Operator recovers via PATCH /v1/smart-accounts/:id with explicit scheme override
    const patchRecoveryResponse = await application.inject({
      method: "PATCH",
      url: `/v1/smart-accounts/${smartAccount.id}`,
      headers: operatorHeaders,
      payload: {
        authDigestSchemeOverride: "preimage-v1",
        label: "Cross-Feature E2E Treasury (Recovered)",
      },
    });
    expect(patchRecoveryResponse.statusCode).toBe(200);
    expect(patchRecoveryResponse.json()).toMatchObject({
      authDigestScheme: "preimage-v1",
      schemeOverride: true,
    });

    // Step 4: Create a new request, open 2 sessions, revoke 1, sign via sibling session
    const recoveredRequestResponse = await application.inject({
      method: "POST",
      url: "/v1/signing-requests",
      headers: operatorHeaders,
      payload: {
        smartAccountId: smartAccount.id,
        title: "Post-Recovery Treasury Execution",
        requiredThreshold: 1,
        contextRuleIds: [0],
        simulatedTransactionXdr: buildSimulatedSingleAccountTransactionXdr({
          smartAccountContractId: PRIMARY_SMART_ACCOUNT_CONTRACT_ID,
          expirationLedger: currentLedgerSequence + 600,
          nonceValue: "60002",
        }),
        participants: [
          {
            signerType: "ED25519_EXTERNAL",
            verifierAddress: ED25519_VERIFIER_CONTRACT_ID,
            publicKeyHex: signerPublicKeyHex,
          },
        ],
      },
    });
    expect(recoveredRequestResponse.statusCode).toBe(201);
    const recoveredRequest = recoveredRequestResponse.json() as {
      id: string;
      frozenContextHash: string;
      entries: Array<{ authDigestHex: string }>;
    };

    const revokedSession = (
      await application.inject({
        method: "POST",
        url: `/v1/signing-requests/${recoveredRequest.id}/sessions`,
        headers: operatorHeaders,
        payload: { createdBy: "compromised-device" },
      })
    ).json() as { sessionId: string };
    const activeSession = (
      await application.inject({
        method: "POST",
        url: `/v1/signing-requests/${recoveredRequest.id}/sessions`,
        headers: operatorHeaders,
        payload: { createdBy: "hardware-signer-device" },
      })
    ).json() as { sessionId: string };

    const revokeSessionResponse = await application.inject({
      method: "POST",
      url: `/v1/signing-requests/${recoveredRequest.id}/sessions/${revokedSession.sessionId}/close`,
      headers: operatorHeaders,
      payload: { reason: "Device lost before signing" },
    });
    expect(revokeSessionResponse.statusCode).toBe(200);

    const signerPayload = signDigestWithEd25519({
      signerKeypair,
      authDigestHex: recoveredRequest.entries[0]!.authDigestHex,
    });
    const signResponse = await application.inject({
      method: "POST",
      url: `/v1/signing-requests/${recoveredRequest.id}/signatures`,
      payload: {
        sessionId: activeSession.sessionId,
        signerType: "ED25519_EXTERNAL",
        verifierAddress: ED25519_VERIFIER_CONTRACT_ID,
        publicKeyHex: signerPayload.publicKeyHex,
        signatureHex: signerPayload.signatureHex,
        expectedFrozenContextHash: recoveredRequest.frozenContextHash,
      },
    });
    expect(signResponse.statusCode).toBe(200);

    // Step 5: First outer submission fails transiently -> FAILED -> POST /retry -> READY -> second submission EXECUTED
    const assembledForFirstSubmit = (
      await application.inject({
        method: "POST",
        url: `/v1/signing-requests/${recoveredRequest.id}/assemble`,
        headers: operatorHeaders,
        payload: { sessionId: activeSession.sessionId },
      })
    ).json() as { hostFunctionXdr: string; assembledAuthEntryXdrs: string[] };

    assertErrorEnvelope(
      await application.inject({
        method: "POST",
        url: `/v1/signing-requests/${recoveredRequest.id}/submit`,
        headers: operatorHeaders,
        payload: {
          channel: "RPC",
          sessionId: activeSession.sessionId,
          signedTransactionXdr: buildSignedOuterTransactionXdr({
            feePayerKeypair,
            hostFunctionXdr: assembledForFirstSubmit.hostFunctionXdr,
            assembledAuthEntryXdrs: assembledForFirstSubmit.assembledAuthEntryXdrs,
          }),
        },
      }),
      502,
      "BLOCKCHAIN_SUBMISSION_ERROR",
    );

    const retryResponse = await application.inject({
      method: "POST",
      url: `/v1/signing-requests/${recoveredRequest.id}/retry`,
      headers: operatorHeaders,
      payload: { reason: "RPC outage cleared" },
    });
    expect(retryResponse.statusCode).toBe(200);
    expect(retryResponse.json()).toMatchObject({ status: "READY" });

    shouldFailNextSubmission = false;
    const assembledForSecondSubmit = (
      await application.inject({
        method: "POST",
        url: `/v1/signing-requests/${recoveredRequest.id}/assemble`,
        headers: operatorHeaders,
        payload: { sessionId: activeSession.sessionId },
      })
    ).json() as { hostFunctionXdr: string; assembledAuthEntryXdrs: string[] };

    const finalSubmitResponse = await application.inject({
      method: "POST",
      url: `/v1/signing-requests/${recoveredRequest.id}/submit`,
      headers: operatorHeaders,
      payload: {
        channel: "RPC",
        sessionId: activeSession.sessionId,
        signedTransactionXdr: buildSignedOuterTransactionXdr({
          feePayerKeypair,
          hostFunctionXdr: assembledForSecondSubmit.hostFunctionXdr,
          assembledAuthEntryXdrs: assembledForSecondSubmit.assembledAuthEntryXdrs,
        }),
      },
    });
    expect(finalSubmitResponse.statusCode).toBe(200);
    expect(finalSubmitResponse.json()).toMatchObject({
      status: "SUCCESS",
      txHash: "cross-feature-executed-002",
    });

    // Step 6: Verify paginated list filter and full paginated /audit trail + full audit chain
    const executedListResponse = await application.inject({
      method: "GET",
      url: `/v1/signing-requests?status=EXECUTED&smartAccountId=${smartAccount.id}&limit=10&offset=0`,
      headers: operatorHeaders,
    });
    expect(executedListResponse.statusCode).toBe(200);
    expect(executedListResponse.json()).toMatchObject({
      total: 1,
      requests: [{ id: recoveredRequest.id, status: "EXECUTED", verifiedSignatureCount: 1 }],
    });

    const auditPageOne = (
      await application.inject({
        method: "GET",
        url: `/v1/signing-requests/${recoveredRequest.id}/audit?limit=3&offset=0`,
        headers: operatorHeaders,
      })
    ).json() as {
      chainValid: boolean;
      total: number;
      events: Array<{ eventType: string }>;
    };
    const auditPageTwo = (
      await application.inject({
        method: "GET",
        url: `/v1/signing-requests/${recoveredRequest.id}/audit?limit=10&offset=3`,
        headers: operatorHeaders,
      })
    ).json() as {
      chainValid: boolean;
      total: number;
      events: Array<{ eventType: string }>;
    };

    expect(auditPageOne.chainValid).toBe(true);
    expect(auditPageTwo.chainValid).toBe(true);
    const combinedAuditEventTypes = [
      ...auditPageOne.events.map((eventItem) => eventItem.eventType),
      ...auditPageTwo.events.map((eventItem) => eventItem.eventType),
    ];
    expect(auditPageOne.total).toBe(12);
    expect(auditPageTwo.total).toBe(12);
    expect(combinedAuditEventTypes).toEqual([
      "SIGNING_REQUEST_CREATED",
      "SIGNING_SESSION_OPENED",
      "SIGNING_SESSION_OPENED",
      "SIGNATURE_COLLECTED",
      "SIGNING_REQUEST_READY",
      "AUTHORIZATION_ASSEMBLED",
      "AUTHORIZATION_ASSEMBLED",
      "TRANSACTION_FAILED",
      "SIGNING_REQUEST_REOPENED_FOR_RETRY",
      "AUTHORIZATION_ASSEMBLED",
      "AUTHORIZATION_ASSEMBLED",
      "TRANSACTION_SUCCESS",
    ]);

    // Also confirm KNOWN_LEGACY_CONCAT_WASM_HASH_HEX works cleanly if needed and full chain is valid
    expect(KNOWN_LEGACY_CONCAT_WASM_HASH_HEX).toHaveLength(64);
    await verifyFullPostgreSqlAuditChain();
    await application.close();
  });
});
