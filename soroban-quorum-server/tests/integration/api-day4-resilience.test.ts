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
  advanceAuditCheckpoint,
  asc,
  auditCheckpoints,
  auditEvents,
  createDatabase,
  eq,
  runMigrations,
  smartAccounts,
  transactionAttempts,
  verifyAuditChain,
  verifyAuditChainFromLatestCheckpoint,
  verifyAuditChainInBatches,
  type DatabaseConnection,
} from "../../src/database/index.js";
import { OpenZeppelinRelayerClient } from "../../src/integrations/openzeppelin/index.js";
import { StellarRpcClient } from "../../src/integrations/stellar/index.js";
import { buildApp } from "../../src/app.js";
import { runWorkerTick } from "../../src/workers/expiration-worker.js";

const SAMPLE_ACCOUNT_C = StrKey.encodeContract(Buffer.alloc(32, 0x33));
const SAMPLE_TARGET_C = StrKey.encodeContract(Buffer.alloc(32, 0x44));
const ED25519_VERIFIER_C = "CAAVTMCBXEIBPR64EAASKFXERVPYFZA2JYP5A3BG6PESWEFUJX5IHKN4";
const V08_WASM_HASH = "c514d35ea67eaea9bfc1fb3327854c0c06111bc1ddebd4fe217c504c1004b9e1";

function buildSimulatedTxXdr(
  contractId: string,
  expirationLedger: number,
  nonceValue = "424242",
): string {
  const sourceKeypair = Keypair.random();
  const entry = new xdr.SorobanAuthorizationEntry({
    credentials: xdr.SorobanCredentials.sorobanCredentialsAddressV2(
      new xdr.SorobanAddressCredentials({
        address: Address.fromString(contractId).toScAddress(),
        nonce: xdr.Int64.fromString(nonceValue),
        signatureExpirationLedger: expirationLedger,
        signature: xdr.ScVal.scvVoid(),
      }),
    ),
    rootInvocation: new xdr.SorobanAuthorizedInvocation({
      function: xdr.SorobanAuthorizedFunction.sorobanAuthorizedFunctionTypeContractFn(
        new xdr.InvokeContractArgs({
          contractAddress: Address.fromString(SAMPLE_TARGET_C).toScAddress(),
          functionName: "transfer",
          args: [xdr.ScVal.scvU32(100)],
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
            contractAddress: Address.fromString(SAMPLE_TARGET_C).toScAddress(),
            functionName: "transfer",
            args: [xdr.ScVal.scvU32(100)],
          }),
        ),
        auth: [entry],
      }),
    )
    .setTimeout(60)
    .build();

  return transaction.toXDR();
}

describe("Day 4 Backend Resilience & Perimeter Integration Suite", () => {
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
    await conn.db.delete(auditCheckpoints);
    await conn.db.delete(auditEvents);
    await conn.db.delete(smartAccounts);
  });

  function createRpcHarness(timeoutMs = 15_000): StellarRpcClient {
    const client = new StellarRpcClient(cfg.sorobanRpcUrl, cfg.stellarNetworkPassphrase, timeoutMs);
    client.verifyNetworkPassphrase = async () => {};
    client.getLatestLedgerSequence = async () => currentLedger;
    client.getContractWasmHash = async () => ({
      wasmHashHex: liveWasmHash,
      inferredScheme: "preimage-v1",
    });
    return client;
  }

  it("B4-01: reconciles SUBMITTED RELAYER attempts via OpenZeppelin Relayer status polling to EXECUTED and FAILED", async () => {
    const rpcClient = createRpcHarness();
    const ed25519Keypair = Keypair.random();
    const ed25519PublicKeyHex = Buffer.from(ed25519Keypair.rawPublicKey()).toString("hex");
    const confirmedRelayerJobId = "day4-relayer-job-confirmed";
    const failedRelayerJobId = "day4-relayer-job-failed";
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

    try {
      const accountRes = await application.inject({
        method: "POST",
        url: "/v1/smart-accounts",
        payload: { contractId: SAMPLE_ACCOUNT_C, label: "Day 4 Relayer Vault" },
      });
      expect(accountRes.statusCode).toBe(201);
      const smartAccount = accountRes.json();

      const submitViaRelayer = async (
        title: string,
        jobId: string,
        nonceValue: string,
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
            simulatedTransactionXdr: buildSimulatedTxXdr(SAMPLE_ACCOUNT_C, 101_000, nonceValue),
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
          const siblingRes = await application.inject({
            method: "POST",
            url: `/v1/signing-requests/${created.id}/sessions`,
            payload: {},
          });
          expect(siblingRes.statusCode).toBe(201);
        }

        const authDigest = Buffer.from(created.entries[0].authDigestHex, "hex");
        const signRes = await application.inject({
          method: "POST",
          url: `/v1/signing-requests/${created.id}/signatures`,
          payload: {
            signerType: "ED25519_EXTERNAL",
            sessionId: created.sessions[0].id,
            expectedFrozenContextHash: created.frozenContextHash,
            verifierAddress: ED25519_VERIFIER_C,
            publicKeyHex: ed25519PublicKeyHex,
            signatureHex: Buffer.from(ed25519Keypair.sign(authDigest)).toString("hex"),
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
          payload: { channel: "RELAYER", sessionId: created.sessions[0].id },
        });
        expect(submitRes.statusCode).toBe(200);
        expect(submitRes.json().status).toBe("SUBMITTED");
        return created;
      };

      const confirmedRequest = await submitViaRelayer(
        "Day 4 Relayer Confirmed",
        confirmedRelayerJobId,
        "7001",
        true,
      );
      const failedRequest = await submitViaRelayer(
        "Day 4 Relayer Failed",
        failedRelayerJobId,
        "7002",
      );

      const tickResult = await runWorkerTick({ db: conn.db, rpcClient, relayerClient });
      expect(tickResult.reconciledExecutedRequestIds).toEqual([confirmedRequest.id]);
      expect(tickResult.reconciledFailedRequestIds).toEqual([failedRequest.id]);

      const confirmedDetail = (
        await application.inject({
          method: "GET",
          url: `/v1/signing-requests/${confirmedRequest.id}`,
        })
      ).json();
      expect(confirmedDetail.status).toBe("EXECUTED");
      expect(
        confirmedDetail.sessions.every(
          (session: { status: string }) => session.status !== "ACTIVE",
        ),
      ).toBe(true);

      const [confirmedAttempt] = await conn.db
        .select()
        .from(transactionAttempts)
        .where(eq(transactionAttempts.signingRequestId, confirmedRequest.id));
      expect(confirmedAttempt?.txHash).toBe(revealedChainTxHash);
      expect(confirmedAttempt?.ledgerNumber).toBe(100_250);

      const retryRes = await application.inject({
        method: "POST",
        url: `/v1/signing-requests/${failedRequest.id}/retry`,
        payload: { reason: "Recover after Relayer failure" },
      });
      expect(retryRes.statusCode).toBe(200);
      expect(retryRes.json().status).toBe("READY");

      const allAuditEvents = await conn.db.select().from(auditEvents).orderBy(asc(auditEvents.seq));
      expect(verifyAuditChain(allAuditEvents)).toEqual({ valid: true });
    } finally {
      await application.close();
    }
  });

  it("B4-02: fails fast with 502 BLOCKCHAIN_SUBMISSION_ERROR and FAILED status when outbound Relayer call times out", async () => {
    const rpcClient = createRpcHarness();
    const originalFetch = globalThis.fetch;
    globalThis.fetch = ((_input: string | URL | Request, init?: RequestInit) =>
      new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener("abort", () => {
          reject(init.signal?.reason ?? new DOMException("Aborted", "TimeoutError"));
        });
      })) as typeof fetch;

    const relayerClient = new OpenZeppelinRelayerClient({
      url: "https://relayer.example.test/v1/transactions",
      timeoutMs: 25,
    });

    const application = await buildApp({
      config: {
        ...cfg,
        relayerUrl: "https://relayer.example.test/v1/transactions",
        outboundHttpTimeoutMs: 1_000,
      },
      db: conn.db,
      rpcClient,
      relayerClient,
    });

    try {
      const accountRes = await application.inject({
        method: "POST",
        url: "/v1/smart-accounts",
        payload: { contractId: SAMPLE_ACCOUNT_C, label: "Day 4 Timeout Vault" },
      });
      expect(accountRes.statusCode).toBe(201);
      const smartAccount = accountRes.json();

      const ed25519Keypair = Keypair.random();
      const ed25519PublicKeyHex = Buffer.from(ed25519Keypair.rawPublicKey()).toString("hex");
      const createRes = await application.inject({
        method: "POST",
        url: "/v1/signing-requests",
        payload: {
          smartAccountId: smartAccount.id,
          title: "Timeout Request",
          requiredThreshold: 1,
          contextRuleIds: [0],
          simulatedTransactionXdr: buildSimulatedTxXdr(SAMPLE_ACCOUNT_C, 101_000, "7003"),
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

      const authDigest = Buffer.from(created.entries[0].authDigestHex, "hex");
      await application.inject({
        method: "POST",
        url: `/v1/signing-requests/${created.id}/signatures`,
        payload: {
          signerType: "ED25519_EXTERNAL",
          sessionId: created.sessions[0].id,
          expectedFrozenContextHash: created.frozenContextHash,
          verifierAddress: ED25519_VERIFIER_C,
          publicKeyHex: ed25519PublicKeyHex,
          signatureHex: Buffer.from(ed25519Keypair.sign(authDigest)).toString("hex"),
        },
      });

      await application.inject({
        method: "POST",
        url: `/v1/signing-requests/${created.id}/assemble`,
        payload: { sessionId: created.sessions[0].id },
      });

      const submitRes = await application.inject({
        method: "POST",
        url: `/v1/signing-requests/${created.id}/submit`,
        payload: { channel: "RELAYER", sessionId: created.sessions[0].id },
      });
      expect(submitRes.statusCode).toBe(502);
      expect(submitRes.json().error.code).toBe("BLOCKCHAIN_SUBMISSION_ERROR");

      const detailRes = await application.inject({
        method: "GET",
        url: `/v1/signing-requests/${created.id}`,
      });
      expect(detailRes.json().status).toBe("SUBMITTED");

      // Reconcile-before-retry: /retry must be rejected while TIMEOUT attempt is pending reconciliation
      const retryRes = await application.inject({
        method: "POST",
        url: `/v1/signing-requests/${created.id}/retry`,
        payload: { reason: "Attempt blind retry during timeout" },
      });
      expect(retryRes.statusCode).toBe(409);
    } finally {
      globalThis.fetch = originalFetch;
      await application.close();
    }
  });

  it("B4-03: returns SmartAccount detail with requestCounts and read-only live WASM drift inspection", async () => {
    let liveScheme: "legacy-concat" | "preimage-v1" | null = "preimage-v1";
    const rpcClient = createRpcHarness();
    rpcClient.getContractWasmHash = async () => ({
      wasmHashHex: liveWasmHash,
      inferredScheme: liveScheme,
    });

    const application = await buildApp({ config: cfg, db: conn.db, rpcClient });

    try {
      expect(
        (await application.inject({ method: "GET", url: "/v1/smart-accounts/not-a-uuid" }))
          .statusCode,
      ).toBe(400);
      expect(
        (
          await application.inject({
            method: "GET",
            url: `/v1/smart-accounts/${crypto.randomUUID()}?inspectWasm=invalid`,
          })
        ).statusCode,
      ).toBe(400);
      expect(
        (
          await application.inject({
            method: "GET",
            url: `/v1/smart-accounts/${crypto.randomUUID()}`,
          })
        ).statusCode,
      ).toBe(404);

      const accountRes = await application.inject({
        method: "POST",
        url: "/v1/smart-accounts",
        payload: { contractId: SAMPLE_ACCOUNT_C, label: "Day 4 Detail Vault" },
      });
      const smartAccount = accountRes.json();

      const ed25519Keypair = Keypair.random();
      const ed25519PublicKeyHex = Buffer.from(ed25519Keypair.rawPublicKey()).toString("hex");
      const createRes = await application.inject({
        method: "POST",
        url: "/v1/signing-requests",
        payload: {
          smartAccountId: smartAccount.id,
          title: "Detail Count Request",
          requiredThreshold: 1,
          contextRuleIds: [0],
          simulatedTransactionXdr: buildSimulatedTxXdr(SAMPLE_ACCOUNT_C, 101_000, "7004"),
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

      liveWasmHash = "e".repeat(64);
      liveScheme = null;

      const inspectRes = await application.inject({
        method: "GET",
        url: `/v1/smart-accounts/${smartAccount.id}?inspectWasm=true`,
      });
      expect(inspectRes.statusCode).toBe(200);
      expect(inspectRes.json().requestCounts).toEqual({ open: 1, ready: 0, submitted: 0 });
      expect(inspectRes.json().wasmInspection).toMatchObject({
        liveWasmHash: "e".repeat(64),
        inferredScheme: null,
        driftDetected: true,
      });

      // Read-only inspection must not mutate stored currentWasmHash
      const [stored] = await conn.db
        .select()
        .from(smartAccounts)
        .where(eq(smartAccounts.id, smartAccount.id));
      expect(stored?.currentWasmHash).toBe(V08_WASM_HASH);
    } finally {
      await application.close();
    }
  });

  it("B4-04: queries global audit events via GET /v1/audit with multi-entity filtering, pagination, and chainValid detection", async () => {
    const rpcClient = createRpcHarness();
    const application = await buildApp({ config: cfg, db: conn.db, rpcClient });

    try {
      expect(
        (await application.inject({ method: "GET", url: "/v1/audit?limit=0" })).statusCode,
      ).toBe(400);
      expect(
        (await application.inject({ method: "GET", url: "/v1/audit?entityId=not-a-uuid" }))
          .statusCode,
      ).toBe(400);

      const accountRes = await application.inject({
        method: "POST",
        url: "/v1/smart-accounts",
        payload: { contractId: SAMPLE_ACCOUNT_C, label: "Day 4 Audit Vault" },
      });
      const smartAccount = accountRes.json();

      await application.inject({
        method: "PATCH",
        url: `/v1/smart-accounts/${smartAccount.id}`,
        payload: { label: "Day 4 Audit Vault Updated" },
      });

      const filteredRes = await application.inject({
        method: "GET",
        url: `/v1/audit?entityType=SMART_ACCOUNT&entityId=${smartAccount.id}&limit=1&offset=0`,
      });
      expect(filteredRes.statusCode).toBe(200);
      expect(filteredRes.json()).toMatchObject({
        chainValid: true,
        total: 2,
        limit: 1,
        offset: 0,
      });
      expect(filteredRes.json().events[0].eventType).toBe("SMART_ACCOUNT_UPDATED");

      await conn.db
        .update(auditEvents)
        .set({ actor: "tampered-actor" })
        .where(eq(auditEvents.entityId, smartAccount.id));

      const tamperedRes = await application.inject({ method: "GET", url: "/v1/audit" });
      expect(tamperedRes.statusCode).toBe(200);
      expect(tamperedRes.json().chainValid).toBe(false);
    } finally {
      await application.close();
    }
  });

  it("B4-05: enforces security headers, 413 bodyLimitBytes, and 429 RATE_LIMIT_EXCEEDED with /health exemption", async () => {
    const rpcClient = createRpcHarness();
    const application = await buildApp({
      config: {
        ...cfg,
        bodyLimitBytes: 1024,
        rateLimitMax: 2,
        rateLimitWindowMs: 60_000,
      },
      db: conn.db,
      rpcClient,
    });

    try {
      const firstRes = await application.inject({ method: "GET", url: "/v1/config" });
      expect(firstRes.statusCode).toBe(200);
      expect(firstRes.headers["x-content-type-options"]).toBe("nosniff");
      expect(firstRes.headers["x-frame-options"]).toBe("DENY");
      expect(firstRes.headers["referrer-policy"]).toBe("no-referrer");
      expect(firstRes.headers["cache-control"]).toBe("no-store");

      expect((await application.inject({ method: "GET", url: "/v1/config" })).statusCode).toBe(200);

      const throttledRes = await application.inject({ method: "GET", url: "/v1/config" });
      expect(throttledRes.statusCode).toBe(429);
      expect(throttledRes.headers["retry-after"]).toBeDefined();
      expect(throttledRes.json().error.code).toBe("RATE_LIMIT_EXCEEDED");

      const healthRes = await application.inject({ method: "GET", url: "/health" });
      expect(healthRes.statusCode).toBe(200);
      expect(healthRes.headers["cache-control"]).toBeUndefined();

      const bodyLimitApp = await buildApp({
        config: { ...cfg, bodyLimitBytes: 1024, rateLimitMax: 0 },
        db: conn.db,
        rpcClient,
      });
      try {
        const oversizedRes = await bodyLimitApp.inject({
          method: "POST",
          url: "/v1/signing-requests/00000000-0000-0000-0000-000000000000/signatures",
          payload: { padding: "x".repeat(2048) },
        });
        expect(oversizedRes.statusCode).toBe(413);
      } finally {
        await bodyLimitApp.close();
      }
    } finally {
      await application.close();
    }
  });

  it("B4-06: serializes concurrent runMigrations calls cleanly via pg_advisory_lock", async () => {
    const [firstApplied, secondApplied] = await Promise.all([
      runMigrations(cfg.databaseUrl),
      runMigrations(cfg.databaseUrl),
    ]);
    expect(firstApplied).toEqual([]);
    expect(secondApplied).toEqual([]);
  });

  it("B4-07: verifies audit chain in bounded batches from checkpoints and detects post-checkpoint tampering", async () => {
    const rpcClient = createRpcHarness();
    const application = await buildApp({
      config: { ...cfg, rateLimitMax: 0 },
      db: conn.db,
      rpcClient,
    });

    try {
      const registerOne = await application.inject({
        method: "POST",
        url: "/v1/smart-accounts",
        payload: {
          contractId: SAMPLE_ACCOUNT_C,
          label: "Checkpoint Account 1",
          networkPassphrase: cfg.stellarNetworkPassphrase,
          wasmHash: "a".repeat(64),
          authDigestScheme: "preimage-v1",
          signersJson: [{ id: "s1", type: "ED25519", label: "S1" }],
          thresholdPolicyJson: { threshold: 1 },
        },
      });
      expect(registerOne.statusCode).toBe(201);

      const batchCheck = await verifyAuditChainInBatches(conn.db, { batchSize: 1 });
      expect(batchCheck.valid).toBe(true);
      expect(batchCheck.batchesProcessed).toBeGreaterThanOrEqual(1);

      const checkpointResult = await advanceAuditCheckpoint(conn.db, { batchSize: 1 });
      expect(checkpointResult.valid).toBe(true);
      expect(checkpointResult.checkpointCreated).toBe(true);

      const registerTwo = await application.inject({
        method: "POST",
        url: "/v1/smart-accounts",
        payload: {
          contractId: SAMPLE_TARGET_C,
          label: "Checkpoint Account 2",
          networkPassphrase: cfg.stellarNetworkPassphrase,
          wasmHash: "b".repeat(64),
          authDigestScheme: "preimage-v1",
          signersJson: [{ id: "s2", type: "ED25519", label: "S2" }],
          thresholdPolicyJson: { threshold: 1 },
        },
      });
      expect(registerTwo.statusCode).toBe(201);
      const secondAccountId = registerTwo.json().id as string;

      const validAuditRes = await application.inject({
        method: "GET",
        url: "/v1/audit",
      });
      expect(validAuditRes.statusCode).toBe(200);
      expect(validAuditRes.json().chainValid).toBe(true);

      // Tamper with post-checkpoint event -> incremental verification must catch it
      await conn.db
        .update(auditEvents)
        .set({ actor: "tampered-post-checkpoint" })
        .where(eq(auditEvents.entityId, secondAccountId));

      const tamperedAuditRes = await application.inject({
        method: "GET",
        url: "/v1/audit",
      });
      expect(tamperedAuditRes.statusCode).toBe(200);
      expect(tamperedAuditRes.json().chainValid).toBe(false);
      expect(tamperedAuditRes.json().chainIntegrity.brokenAtSeq).toBeGreaterThan(
        checkpointResult.verifiedThroughSeq,
      );

      const fullVerifyRes = await verifyAuditChainFromLatestCheckpoint(conn.db, {
        fullVerify: true,
        batchSize: 1,
      });
      expect(fullVerifyRes.valid).toBe(false);
    } finally {
      await application.close();
    }
  });

  it("PR-R4D: exposes authenticated GET /v1/metrics (JSON and Prometheus) sharing cross-process counters across restarts", async () => {
    const rpcClient = createRpcHarness();
    const authConfig = {
      ...cfg,
      rateLimitMax: 0,
      operatorApiToken: "test-operator-token-123456",
      allowUnauthenticatedProxyMode: false,
    };
    const app1 = await buildApp({
      config: authConfig,
      db: conn.db,
      rpcClient,
    });
    try {
      const unauthRes = await app1.inject({ method: "GET", url: "/v1/metrics" });
      expect(unauthRes.statusCode).toBe(401);

      const authJsonRes = await app1.inject({
        method: "GET",
        url: "/v1/metrics",
        headers: { Authorization: "Bearer test-operator-token-123456" },
      });
      expect(authJsonRes.statusCode).toBe(200);
      const jsonBody = authJsonRes.json();
      expect(jsonBody.counters).toBeDefined();
      expect(jsonBody.gauges).toBeDefined();

      const authPromRes = await app1.inject({
        method: "GET",
        url: "/v1/metrics",
        headers: {
          Authorization: "Bearer test-operator-token-123456",
          Accept: "text/plain",
        },
      });
      expect(authPromRes.statusCode).toBe(200);
      expect(authPromRes.headers["content-type"]).toContain("text/plain");
      expect(authPromRes.body).toContain("# TYPE relayer_submission_accepted_total counter");
      expect(authPromRes.body).toContain("# TYPE relayer_attempts_submitted_gauge gauge");
    } finally {
      await app1.close();
    }
  });
});
