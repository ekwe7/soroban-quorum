import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  Account,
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
  auditEvents,
  createDatabase,
  eq,
  relayerMetricsCounters,
  runMigrations,
  signingRequests,
  signingSessions,
  smartAccounts,
  transactionAttempts,
  type DatabaseConnection,
} from "../../src/database/index.js";
import {
  formatPrometheusMetrics,
  getRelayerOperationalMetrics,
  incrementRelayerMetrics,
} from "../../src/modules/metrics/index.js";
import {
  OpenZeppelinRelayerClient,
  RelayerSubmissionError,
} from "../../src/integrations/openzeppelin/index.js";
import { StellarRpcClient } from "../../src/integrations/stellar/index.js";
import {
  CoSigningService,
  rethrowIfActiveClaimConflict,
} from "../../src/services/co-signing-service.js";
import { ConflictError } from "../../src/shared/errors.js";
import { persistPendingRelayerCheck, runWorkerTick } from "../../src/workers/expiration-worker.js";

const SAMPLE_ACCOUNT_C = StrKey.encodeContract(Buffer.alloc(32, 0x55));
const SAMPLE_TARGET_C = StrKey.encodeContract(Buffer.alloc(32, 0x66));
const ED25519_VERIFIER_C = "CAAVTMCBXEIBPR64EAASKFXERVPYFZA2JYP5A3BG6PESWEFUJX5IHKN4";
const V08_WASM_HASH = "c514d35ea67eaea9bfc1fb3327854c0c06111bc1ddebd4fe217c504c1004b9e1";

function buildSimulatedTxXdr(contractId: string, expirationLedger: number): string {
  const sourceKeypair = Keypair.random();
  const entry = new xdr.SorobanAuthorizationEntry({
    credentials: xdr.SorobanCredentials.sorobanCredentialsAddress(
      new xdr.SorobanAddressCredentials({
        address: Address.fromString(contractId).toScAddress(),
        nonce: xdr.Int64.fromString("919191"),
        signatureExpirationLedger: expirationLedger,
        signature: xdr.ScVal.scvVoid(),
      }),
    ),
    rootInvocation: new xdr.SorobanAuthorizedInvocation({
      function: xdr.SorobanAuthorizedFunction.sorobanAuthorizedFunctionTypeContractFn(
        new xdr.InvokeContractArgs({
          contractAddress: Address.fromString(SAMPLE_TARGET_C).toScAddress(),
          functionName: "transfer",
          args: [],
        }),
      ),
      subInvocations: [],
    }),
  });

  const op = Operation.invokeContractFunction({
    contract: SAMPLE_TARGET_C,
    function: "transfer",
    args: [],
    auth: [entry],
  });
  const account = new Account(sourceKeypair.publicKey(), "1");
  const tx = new TransactionBuilder(account, {
    fee: "100",
    networkPassphrase: Networks.TESTNET,
  })
    .addOperation(op)
    .setTimeout(30)
    .build();
  return tx.toXDR();
}

function createMockRpcClient(): StellarRpcClient {
  const rpc = new StellarRpcClient("https://rpc.example.test", Networks.TESTNET, 5000);
  rpc.getLatestLedgerSequence = async () => 100_000;
  rpc.verifyNetworkPassphrase = async () => {};
  rpc.getContractWasmHash = async () => ({
    wasmHashHex: V08_WASM_HASH,
    inferredScheme: "preimage-v1",
  });
  rpc.getTransactionOutcome = async () => ({ status: "NOT_FOUND", ledgerNumber: null });
  return rpc;
}

describe("Stage 2.7 PR-R1: Relayer Transaction Persistence & Recovery Foundation", () => {
  const cfg = loadConfig({
    NODE_ENV: "test",
    DATABASE_URL:
      process.env.DATABASE_URL ??
      "postgresql://quorum:quorum_dev_password@127.0.0.1:5437/soroban_quorum",
    STELLAR_NETWORK_PASSPHRASE: Networks.TESTNET,
    SOROBAN_RPC_URL: "https://rpc.example.test",
    OPERATOR_API_TOKEN: "integration-test-operator-token",
    RELAYER_URL: "https://relayer.example.test/v1/transactions",
  });

  let conn: DatabaseConnection;

  beforeAll(async () => {
    await runMigrations(cfg.databaseUrl);
    conn = createDatabase(cfg.databaseUrl);
  });

  beforeEach(async () => {
    await conn.db.delete(smartAccounts);
  });

  afterAll(async () => {
    await conn.pool.end();
  });

  async function seedReadySigningRequest(service: CoSigningService) {
    const account = await service.registerSmartAccount({
      contractId: SAMPLE_ACCOUNT_C,
      label: "PR-R1 Vault",
    });
    const kp = Keypair.random();
    const pubHex = Buffer.from(kp.rawPublicKey()).toString("hex");
    const created = await service.createSigningRequest({
      smartAccountId: account.id,
      title: "PR-R1 Relayer Persistence Test",
      requiredThreshold: 1,
      contextRuleIds: [0],
      simulatedTransactionXdr: buildSimulatedTxXdr(SAMPLE_ACCOUNT_C, 100_500),
      allowWalletMutation: false,
      allowShortExpirationForTest: false,
      participants: [
        {
          signerType: "ED25519_EXTERNAL",
          verifierAddress: ED25519_VERIFIER_C,
          publicKeyHex: pubHex,
        },
      ],
    });

    const entry = created.entries[0]!;
    const activeSession = created.sessions[0]!;
    const sigHex = Buffer.from(kp.sign(Buffer.from(entry.authDigestHex, "hex"))).toString("hex");
    await service.submitSignature(created.id, {
      signerType: "ED25519_EXTERNAL",
      authorizationEntryId: entry.id,
      sessionId: activeSession.id,
      expectedFrozenContextHash: created.frozenContextHash,
      verifierAddress: ED25519_VERIFIER_C,
      publicKeyHex: pubHex,
      signatureHex: sigHex,
    });

    return {
      smartAccountId: account.id,
      signingRequestId: created.id,
      sessionId: activeSession.id,
    };
  }

  it("applies 0000->0001->0002 migration cleanly on an isolated fresh schema and preserves pre-existing records", async () => {
    const schemaName = `pr_r1_mig_${crypto.randomUUID().replace(/-/g, "")}`;
    const migrationsDir = path.resolve(process.cwd(), "src/database/migrations");
    const sql0 = fs.readFileSync(path.join(migrationsDir, "0000_initial.sql"), "utf8");
    const sql1 = fs.readFileSync(path.join(migrationsDir, "0001_audit_checkpoints.sql"), "utf8");
    const sql2 = fs.readFileSync(path.join(migrationsDir, "0002_relayer_persistence.sql"), "utf8");

    const client = await conn.pool.connect();
    try {
      await client.query(`CREATE SCHEMA "${schemaName}"`);
      await client.query(`SET search_path TO "${schemaName}"`);
      await client.query(sql0);
      await client.query(sql1);

      const accountId = crypto.randomUUID();
      const requestId = crypto.randomUUID();
      const attemptId = crypto.randomUUID();
      await client.query(
        `INSERT INTO smart_accounts (id, contract_id, network_passphrase, label, auth_digest_scheme)
         VALUES ($1, $2, $3, $4, 'preimage-v1')`,
        [accountId, SAMPLE_ACCOUNT_C, Networks.TESTNET, "Pre-0002 Account"],
      );
      await client.query(
        `INSERT INTO signing_requests
          (id, smart_account_id, title, status, required_threshold, min_expiration_ledger, host_function_xdr, invocation_summary, frozen_context_json, frozen_context_hash)
         VALUES ($1, $2, 'Legacy Request', 'SUBMITTED', 1, 100500, 'AAAA', '{}'::jsonb, '{}'::jsonb, $3)`,
        [requestId, accountId, "a".repeat(64)],
      );
      await client.query(
        `INSERT INTO transaction_attempts
          (id, signing_request_id, submission_channel, status, tx_hash)
         VALUES ($1, $2, 'RELAYER', 'SUBMITTED', 'legacy-relayer-id')`,
        [attemptId, requestId],
      );

      // Apply 0002_relayer_persistence.sql on top of populated pre-0002 tables
      await client.query(sql2);

      const { rows } = await client.query(
        `SELECT id, tx_hash, relayer_transaction_id, idempotency_key, last_relayer_status, last_reconciled_at
         FROM transaction_attempts WHERE id = $1`,
        [attemptId],
      );
      expect(rows).toHaveLength(1);
      expect(rows[0].tx_hash).toBe("legacy-relayer-id");
      expect(rows[0].relayer_transaction_id).toBeNull();
      expect(rows[0].idempotency_key).toBeNull();
      expect(rows[0].last_relayer_status).toBeNull();
      expect(rows[0].last_reconciled_at).toBeNull();
    } finally {
      await client.query(`SET search_path TO public`).catch(() => {});
      await client.query(`DROP SCHEMA IF EXISTS "${schemaName}" CASCADE`).catch(() => {});
      client.release();
    }
  });

  it("persists relayerTransactionId, txHash, idempotencyKey, and reconciliation metadata independently and handles null relayer IDs", async () => {
    const rpcClient = createMockRpcClient();
    const relayerClient = new OpenZeppelinRelayerClient({
      url: "https://relayer.example.test/v1/transactions",
    });
    const relayerUuid = "oz-relayer-uuid-001";
    const initialTxHash = "1".repeat(64);
    const finalTxHash = "2".repeat(64);

    relayerClient.submitSponsored = async () => ({
      relayerTransactionId: relayerUuid,
      txHash: initialTxHash,
      rawStatus: "submitted",
      status: "PROCESSING",
    });

    const service = new CoSigningService({
      config: cfg,
      db: conn.db,
      rpcClient,
      relayerClient,
    });
    const { signingRequestId, sessionId } = await seedReadySigningRequest(service);

    const submitResult = await service.submitTransaction(signingRequestId, {
      channel: "RELAYER",
      sessionId,
    });
    expect(submitResult.txHash).toBe(initialTxHash);

    const [attemptAfterSubmit] = await conn.db
      .select()
      .from(transactionAttempts)
      .where(eq(transactionAttempts.id, submitResult.attemptId));

    expect(attemptAfterSubmit?.relayerTransactionId).toBe(relayerUuid);
    expect(attemptAfterSubmit?.txHash).toBe(initialTxHash);
    expect(attemptAfterSubmit?.idempotencyKey).toBeTruthy();
    expect(attemptAfterSubmit?.lastRelayerStatus).toBe("submitted");
    expect(attemptAfterSubmit?.lastReconciledAt).toBeInstanceOf(Date);

    // Poll 1: PENDING -> updates lastRelayerStatus & lastReconciledAt without creating duplicate attempt
    const polledIds: string[] = [];
    relayerClient.getTransactionStatus = async (id) => {
      polledIds.push(id);
      if (polledIds.length === 1) {
        return { status: "PENDING", rawStatus: "pending", txHash: null, ledgerNumber: null };
      }
      return {
        status: "CONFIRMED",
        rawStatus: "confirmed",
        txHash: finalTxHash,
        ledgerNumber: 100_123,
      };
    };

    await runWorkerTick({ db: conn.db, rpcClient, relayerClient });
    expect(polledIds).toEqual([relayerUuid]);

    // Poll 2: CONFIRMED -> updates txHash & terminal SUCCESS while keeping relayerTransactionId intact
    await runWorkerTick({ db: conn.db, rpcClient, relayerClient });
    expect(polledIds).toEqual([relayerUuid, relayerUuid]);

    const attempts = await conn.db
      .select()
      .from(transactionAttempts)
      .where(eq(transactionAttempts.signingRequestId, signingRequestId));
    expect(attempts).toHaveLength(1);
    expect(attempts[0]?.relayerTransactionId).toBe(relayerUuid);
    expect(attempts[0]?.txHash).toBe(finalTxHash);
    expect(attempts[0]?.status).toBe("SUCCESS");
    expect(attempts[0]?.lastRelayerStatus).toBe("confirmed");
    expect(attempts[0]?.ledgerNumber).toBe(100_123);

    // Missing hash on accepted submission: txHash remains null (never fabricated from relayerTransactionId)
    await conn.db.delete(smartAccounts);
    relayerClient.submitSponsored = async () => ({
      relayerTransactionId: "oz-job-no-hash-yet",
      txHash: null,
      rawStatus: "pending",
      status: "PENDING",
    });
    const { signingRequestId: req2Id, sessionId: sess2Id } = await seedReadySigningRequest(service);
    const submit2 = await service.submitTransaction(req2Id, {
      channel: "RELAYER",
      sessionId: sess2Id,
    });
    expect(submit2.txHash).toBeNull();
    expect(submit2.relayerTransactionId).toBe("oz-job-no-hash-yet");
    const [attempt2] = await conn.db
      .select()
      .from(transactionAttempts)
      .where(eq(transactionAttempts.id, submit2.attemptId));
    expect(attempt2?.relayerTransactionId).toBe("oz-job-no-hash-yet");
    expect(attempt2?.txHash).toBeNull();
  });

  it("recovers a pending relayer attempt with null txHash after simulated process restart", async () => {
    const rpcClient = createMockRpcClient();
    const relayerClient = new OpenZeppelinRelayerClient({
      url: "https://relayer.example.test/v1/transactions",
    });
    const service = new CoSigningService({
      config: cfg,
      db: conn.db,
      rpcClient,
      relayerClient,
    });
    const { signingRequestId, sessionId } = await seedReadySigningRequest(service);

    const relayerId = "oz-recovered-id-999";
    const confirmedHash = "4".repeat(64);
    const attemptId = crypto.randomUUID();

    // Simulate crash recovery state: signing_request=SUBMITTED, tx_hash=NULL, relayer_transaction_id set
    await conn.db
      .update(signingRequests)
      .set({ status: "SUBMITTED" })
      .where(eq(signingRequests.id, signingRequestId));
    await conn.db.insert(transactionAttempts).values({
      id: attemptId,
      signingRequestId,
      sessionId,
      submissionChannel: "RELAYER",
      status: "SUBMITTED",
      relayerTransactionId: relayerId,
      idempotencyKey: crypto.randomUUID(),
      txHash: null,
      lastRelayerStatus: "PENDING",
      lastReconciledAt: new Date(Date.now() - 10_000),
    });

    // Simulate fresh DB connection / restarted worker process
    const restartedConn = createDatabase(cfg.databaseUrl);
    try {
      const polled: string[] = [];
      relayerClient.getTransactionStatus = async (id) => {
        polled.push(id);
        return {
          status: "CONFIRMED",
          rawStatus: "confirmed",
          txHash: confirmedHash,
          ledgerNumber: 100_200,
        };
      };

      const res = await runWorkerTick({
        db: restartedConn.db,
        rpcClient,
        relayerClient,
      });

      expect(polled).toEqual([relayerId]);
      expect(res.reconciledExecutedRequestIds).toContain(signingRequestId);

      const [updatedAttempt] = await restartedConn.db
        .select()
        .from(transactionAttempts)
        .where(eq(transactionAttempts.id, attemptId));
      expect(updatedAttempt?.txHash).toBe(confirmedHash);
      expect(updatedAttempt?.relayerTransactionId).toBe(relayerId);
      expect(updatedAttempt?.status).toBe("SUCCESS");
    } finally {
      await restartedConn.pool.end();
    }
  });

  it("enforces active-attempt uniqueness at DB layer, allows historical FAILED attempts, handles concurrent submits, and rolls back failed tx", async () => {
    const rpcClient = createMockRpcClient();
    const relayerClient = new OpenZeppelinRelayerClient({
      url: "https://relayer.example.test/v1/transactions",
    });
    const service = new CoSigningService({
      config: cfg,
      db: conn.db,
      rpcClient,
      relayerClient,
    });
    const { signingRequestId, sessionId } = await seedReadySigningRequest(service);

    // Historical FAILED attempt must NOT block a new active SUBMITTED attempt
    await conn.db.insert(transactionAttempts).values({
      id: crypto.randomUUID(),
      signingRequestId,
      sessionId,
      submissionChannel: "RELAYER",
      status: "FAILED",
      errorMessage: "Historical failure",
    });

    // Concurrent submission attempts: exactly one succeeds, one fails with ConflictError (409)
    relayerClient.submitSponsored = async () => {
      await new Promise((r) => setTimeout(r, 40));
      return {
        relayerTransactionId: "oz-concurrent-1",
        txHash: "5".repeat(64),
        rawStatus: "submitted",
        status: "PROCESSING",
      };
    };

    const results = await Promise.allSettled([
      service.submitTransaction(signingRequestId, { channel: "RELAYER", sessionId }),
      service.submitTransaction(signingRequestId, { channel: "RELAYER", sessionId }),
    ]);

    const fulfilled = results.filter((r) => r.status === "fulfilled");
    const rejected = results.filter((r) => r.status === "rejected");
    expect(fulfilled).toHaveLength(1);
    expect(rejected).toHaveLength(1);
    expect((rejected[0] as PromiseRejectedResult).reason).toBeInstanceOf(ConflictError);

    // Direct DB insert of a second active attempt (SUBMITTED or TIMEOUT) must fail with 23505 and roll back transaction
    await expect(
      conn.db.transaction(async (tx) => {
        await tx
          .update(signingRequests)
          .set({ title: "Should Roll Back" })
          .where(eq(signingRequests.id, signingRequestId));

        await tx.insert(transactionAttempts).values({
          id: crypto.randomUUID(),
          signingRequestId,
          sessionId,
          submissionChannel: "RELAYER",
          status: "TIMEOUT",
        });
      }),
    ).rejects.toThrow();

    const [reqAfterRollback] = await conn.db
      .select()
      .from(signingRequests)
      .where(eq(signingRequests.id, signingRequestId));
    expect(reqAfterRollback?.title).toBe("PR-R1 Relayer Persistence Test");
  });

  it("rejects duplicate idempotency keys and propagates unrelated 23505 errors without misclassifying as active-submission ConflictError", async () => {
    const rpcClient = createMockRpcClient();
    const service = new CoSigningService({ config: cfg, db: conn.db, rpcClient });
    const { signingRequestId, sessionId } = await seedReadySigningRequest(service);

    const existingAttemptId = crypto.randomUUID();
    const sharedIdempotencyKey = crypto.randomUUID();
    await conn.db.insert(transactionAttempts).values({
      id: existingAttemptId,
      signingRequestId,
      sessionId,
      submissionChannel: "RELAYER",
      status: "FAILED",
      idempotencyKey: sharedIdempotencyKey,
    });

    const extractPgFields = (err: unknown): { code?: unknown; constraint?: unknown } => {
      let cur: unknown = err;
      for (let i = 0; i < 5 && cur; i += 1) {
        const pgErr = cur as { code?: unknown; constraint?: unknown; cause?: unknown };
        if (pgErr.code) {
          return { code: pgErr.code, constraint: pgErr.constraint };
        }
        cur = pgErr.cause;
      }
      return {};
    };

    // 1 & 2: Duplicate idempotency_key -> Postgres 23505 on tx_attempts_idempotency_key_unique -> NOT ConflictError
    let dupKeyError: unknown;
    try {
      await conn.db.insert(transactionAttempts).values({
        id: crypto.randomUUID(),
        signingRequestId,
        sessionId,
        submissionChannel: "RELAYER",
        status: "FAILED",
        idempotencyKey: sharedIdempotencyKey,
      });
    } catch (err) {
      dupKeyError = err;
    }
    expect(dupKeyError).toBeDefined();
    expect(extractPgFields(dupKeyError)).toEqual({
      code: "23505",
      constraint: "tx_attempts_idempotency_key_unique",
    });
    try {
      rethrowIfActiveClaimConflict(dupKeyError, signingRequestId);
      expect.unreachable("Expected rethrowIfActiveClaimConflict to throw");
    } catch (propagated) {
      expect(propagated).toBe(dupKeyError);
      expect(propagated).not.toBeInstanceOf(ConflictError);
    }

    // 3: Duplicate PK -> Postgres 23505 on transaction_attempts_pkey -> NOT ConflictError
    let pkError: unknown;
    try {
      await conn.db.insert(transactionAttempts).values({
        id: existingAttemptId,
        signingRequestId,
        sessionId,
        submissionChannel: "RELAYER",
        status: "FAILED",
      });
    } catch (err) {
      pkError = err;
    }
    expect(pkError).toBeDefined();
    expect(extractPgFields(pkError)).toEqual({
      code: "23505",
      constraint: "transaction_attempts_pkey",
    });
    try {
      rethrowIfActiveClaimConflict(pkError, signingRequestId);
      expect.unreachable("Expected rethrowIfActiveClaimConflict to throw");
    } catch (propagated) {
      expect(propagated).toBe(pkError);
      expect(propagated).not.toBeInstanceOf(ConflictError);
    }
  });

  it("guards PENDING reconciliation updates so terminal SUCCESS/FAILED rows cannot be clobbered while SUBMITTED/TIMEOUT rows update cleanly", async () => {
    const rpcClient = createMockRpcClient();
    const service = new CoSigningService({ config: cfg, db: conn.db, rpcClient });
    const { signingRequestId: req1, sessionId: sess1 } = await seedReadySigningRequest(service);

    const terminalTime = new Date("2026-12-08T05:00:00.000Z");
    const stalePendingTime = new Date("2026-12-08T05:05:00.000Z");

    // 4a: Terminal SUCCESS attempt must NOT be overwritten by late PENDING check
    const successAttemptId = crypto.randomUUID();
    await conn.db.insert(transactionAttempts).values({
      id: successAttemptId,
      signingRequestId: req1,
      sessionId: sess1,
      submissionChannel: "RELAYER",
      status: "SUCCESS",
      lastRelayerStatus: "CONFIRMED",
      lastReconciledAt: terminalTime,
    });
    const updatedSuccess = await persistPendingRelayerCheck({
      db: conn.db,
      attemptId: successAttemptId,
      relayerStatus: "PENDING",
      now: stalePendingTime,
    });
    expect(updatedSuccess).toBe(false);
    const [afterSuccess] = await conn.db
      .select()
      .from(transactionAttempts)
      .where(eq(transactionAttempts.id, successAttemptId));
    expect(afterSuccess?.lastRelayerStatus).toBe("CONFIRMED");
    expect(afterSuccess?.lastReconciledAt?.toISOString()).toBe(terminalTime.toISOString());

    // 4b: Terminal FAILED attempt must NOT be overwritten by late PENDING check
    const failedAttemptId = crypto.randomUUID();
    await conn.db.insert(transactionAttempts).values({
      id: failedAttemptId,
      signingRequestId: req1,
      sessionId: sess1,
      submissionChannel: "RELAYER",
      status: "FAILED",
      lastRelayerStatus: "FAILED",
      lastReconciledAt: terminalTime,
    });
    const updatedFailed = await persistPendingRelayerCheck({
      db: conn.db,
      attemptId: failedAttemptId,
      relayerStatus: "PENDING",
      now: stalePendingTime,
    });
    expect(updatedFailed).toBe(false);
    const [afterFailed] = await conn.db
      .select()
      .from(transactionAttempts)
      .where(eq(transactionAttempts.id, failedAttemptId));
    expect(afterFailed?.lastRelayerStatus).toBe("FAILED");

    // 5a: Active SUBMITTED attempt updates cleanly
    const submittedAttemptId = crypto.randomUUID();
    await conn.db.insert(transactionAttempts).values({
      id: submittedAttemptId,
      signingRequestId: req1,
      sessionId: sess1,
      submissionChannel: "RELAYER",
      status: "SUBMITTED",
      relayerTransactionId: "oz-active-submitted",
    });
    const updatedSubmitted = await persistPendingRelayerCheck({
      db: conn.db,
      attemptId: submittedAttemptId,
      relayerStatus: "PENDING",
      now: stalePendingTime,
    });
    expect(updatedSubmitted).toBe(true);
    const [afterSubmitted] = await conn.db
      .select()
      .from(transactionAttempts)
      .where(eq(transactionAttempts.id, submittedAttemptId));
    expect(afterSubmitted?.lastRelayerStatus).toBe("PENDING");
    expect(afterSubmitted?.lastReconciledAt?.toISOString()).toBe(stalePendingTime.toISOString());

    // 5b: Active TIMEOUT attempt updates cleanly (on a distinct signing request due to active unique index)
    await conn.db.delete(smartAccounts);
    const { signingRequestId: req2, sessionId: sess2 } = await seedReadySigningRequest(service);
    const timeoutAttemptId = crypto.randomUUID();
    await conn.db.insert(transactionAttempts).values({
      id: timeoutAttemptId,
      signingRequestId: req2,
      sessionId: sess2,
      submissionChannel: "RELAYER",
      status: "TIMEOUT",
      relayerTransactionId: "oz-active-timeout",
    });
    const updatedTimeout = await persistPendingRelayerCheck({
      db: conn.db,
      attemptId: timeoutAttemptId,
      relayerStatus: "PENDING",
      now: stalePendingTime,
    });
    expect(updatedTimeout).toBe(true);
    const [afterTimeout] = await conn.db
      .select()
      .from(transactionAttempts)
      .where(eq(transactionAttempts.id, timeoutAttemptId));
    expect(afterTimeout?.lastRelayerStatus).toBe("PENDING");
    expect(afterTimeout?.lastReconciledAt?.toISOString()).toBe(stalePendingTime.toISOString());
  });

  it("keeps PROCESSING/mined and UNKNOWN external statuses non-terminal without failing and never downgrades CONFIRMED", async () => {
    const rpcClient = createMockRpcClient();
    const relayerClient = new OpenZeppelinRelayerClient({
      url: "https://relayer.example.test/v1/transactions",
    });
    const relayerId = "oz-lifecycle-nonterminal-01";
    const finalHash = "7".repeat(64);

    relayerClient.submitSponsored = async () => ({
      relayerTransactionId: relayerId,
      txHash: null,
      rawStatus: "pending",
      status: "PENDING",
    });

    const service = new CoSigningService({
      config: cfg,
      db: conn.db,
      rpcClient,
      relayerClient,
    });
    const { signingRequestId, sessionId } = await seedReadySigningRequest(service);
    const submitRes = await service.submitTransaction(signingRequestId, {
      channel: "RELAYER",
      sessionId,
    });

    // Tick 1: "mined" -> PROCESSING (must NOT mark EXECUTED or FAILED prematurely)
    relayerClient.getTransactionStatus = async () => ({
      status: "PROCESSING",
      rawStatus: "mined",
      txHash: null,
      ledgerNumber: null,
    });
    const tick1 = await runWorkerTick({ db: conn.db, rpcClient, relayerClient });
    expect(tick1.reconciledExecutedRequestIds).toEqual([]);
    expect(tick1.reconciledFailedRequestIds).toEqual([]);

    const [afterMined] = await conn.db
      .select()
      .from(transactionAttempts)
      .where(eq(transactionAttempts.id, submitRes.attemptId));
    expect(afterMined?.status).toBe("SUBMITTED");
    expect(afterMined?.lastRelayerStatus).toBe("mined");

    // Tick 2: unrecognized status -> UNKNOWN (preserves rawStatus, does NOT mark FAILED)
    relayerClient.getTransactionStatus = async () => ({
      status: "UNKNOWN",
      rawStatus: "awaiting_quorum_quench",
      txHash: null,
      ledgerNumber: null,
    });
    const tick2 = await runWorkerTick({ db: conn.db, rpcClient, relayerClient });
    expect(tick2.reconciledExecutedRequestIds).toEqual([]);
    expect(tick2.reconciledFailedRequestIds).toEqual([]);

    const [afterUnknown] = await conn.db
      .select()
      .from(transactionAttempts)
      .where(eq(transactionAttempts.id, submitRes.attemptId));
    expect(afterUnknown?.status).toBe("SUBMITTED");
    expect(afterUnknown?.lastRelayerStatus).toBe("awaiting_quorum_quench");

    // Tick 3: confirmed -> EXECUTED / SUCCESS
    relayerClient.getTransactionStatus = async () => ({
      status: "CONFIRMED",
      rawStatus: "confirmed",
      txHash: finalHash,
      ledgerNumber: 100_333,
    });
    const tick3 = await runWorkerTick({ db: conn.db, rpcClient, relayerClient });
    expect(tick3.reconciledExecutedRequestIds).toContain(signingRequestId);

    // Late PENDING check cannot downgrade terminal SUCCESS
    const lateUpdate = await persistPendingRelayerCheck({
      db: conn.db,
      attemptId: submitRes.attemptId,
      relayerStatus: "pending",
    });
    expect(lateUpdate).toBe(false);

    const [finalAttempt] = await conn.db
      .select()
      .from(transactionAttempts)
      .where(eq(transactionAttempts.id, submitRes.attemptId));
    expect(finalAttempt?.status).toBe("SUCCESS");
    expect(finalAttempt?.lastRelayerStatus).toBe("confirmed");
    expect(finalAttempt?.txHash).toBe(finalHash);
  });

  it("PR-R3: transitions ambiguous timeout to TIMEOUT, blocks /retry, and reconciles via idempotencyKey without duplicate submit", async () => {
    const rpcClient = createMockRpcClient();
    const relayerClient = new OpenZeppelinRelayerClient({
      url: "https://relayer.example.test/v1/transactions",
    });

    const submittedIdempotencyKeys: string[] = [];
    relayerClient.submitSponsored = async (params) => {
      if (params.idempotencyKey) {
        submittedIdempotencyKeys.push(params.idempotencyKey);
      }
      throw new RelayerSubmissionError("Timeout after relayer received request", {
        isAmbiguous: true,
      });
    };

    const service = new CoSigningService({
      config: cfg,
      db: conn.db,
      rpcClient,
      relayerClient,
    });
    const { signingRequestId, sessionId } = await seedReadySigningRequest(service);

    await expect(
      service.submitTransaction(signingRequestId, { channel: "RELAYER", sessionId }),
    ).rejects.toBeInstanceOf(RelayerSubmissionError);

    expect(submittedIdempotencyKeys).toHaveLength(1);
    const firstIdempotencyKey = submittedIdempotencyKeys[0]!;

    // Request stays SUBMITTED and attempt is TIMEOUT (reconcile-before-retry blocks /retry)
    const [reqAfterTimeout] = await conn.db
      .select()
      .from(signingRequests)
      .where(eq(signingRequests.id, signingRequestId));
    expect(reqAfterTimeout?.status).toBe("SUBMITTED");

    const [attemptAfterTimeout] = await conn.db
      .select()
      .from(transactionAttempts)
      .where(eq(transactionAttempts.signingRequestId, signingRequestId));
    expect(attemptAfterTimeout?.status).toBe("TIMEOUT");
    expect(attemptAfterTimeout?.lastRelayerStatus).toBe("unknown_outcome");

    await expect(
      service.reopenFailedSigningRequest(signingRequestId, { reason: "Unsafe blind retry" }),
    ).rejects.toBeInstanceOf(ConflictError);

    // Worker recovers relayerTransactionId using the SAME idempotencyKey, then polls to EXECUTED
    const recoveredRelayerId = "oz-recovered-from-timeout-01";
    const confirmedHash = "8".repeat(64);
    relayerClient.submitSponsored = async (params) => {
      if (params.idempotencyKey) {
        submittedIdempotencyKeys.push(params.idempotencyKey);
      }
      return {
        relayerTransactionId: recoveredRelayerId,
        txHash: null,
        rawStatus: "submitted",
        status: "PROCESSING",
      };
    };
    relayerClient.getTransactionStatus = async (id) => {
      expect(id).toBe(recoveredRelayerId);
      return {
        status: "CONFIRMED",
        rawStatus: "confirmed",
        txHash: confirmedHash,
        ledgerNumber: 100_444,
      };
    };

    // Tick 1: recovers relayerTransactionId using identical idempotencyKey
    await runWorkerTick({ db: conn.db, rpcClient, relayerClient });
    expect(submittedIdempotencyKeys).toEqual([firstIdempotencyKey, firstIdempotencyKey]);

    // Tick 2: polls by recoveredRelayerId -> EXECUTED
    const tick2 = await runWorkerTick({ db: conn.db, rpcClient, relayerClient });
    expect(tick2.reconciledExecutedRequestIds).toContain(signingRequestId);

    const attempts = await conn.db
      .select()
      .from(transactionAttempts)
      .where(eq(transactionAttempts.signingRequestId, signingRequestId));
    expect(attempts).toHaveLength(1);
    expect(attempts[0]?.relayerTransactionId).toBe(recoveredRelayerId);
    expect(attempts[0]?.txHash).toBe(confirmedHash);
    expect(attempts[0]?.status).toBe("SUCCESS");

    // Definitive 400 rejection marks FAILED immediately and allows /retry
    await conn.db.delete(smartAccounts);
    relayerClient.submitSponsored = async () => {
      throw new RelayerSubmissionError("Invalid XDR", { isAmbiguous: false, httpStatus: 400 });
    };
    const { signingRequestId: req2, sessionId: sess2 } = await seedReadySigningRequest(service);
    await expect(
      service.submitTransaction(req2, { channel: "RELAYER", sessionId: sess2 }),
    ).rejects.toBeInstanceOf(RelayerSubmissionError);
    const reopened = await service.reopenFailedSigningRequest(req2, {
      reason: "Fix XDR after definitive 400",
    });
    expect(reopened.status).toBe("READY");
  });

  it("PR-R4A: applies 0003_relayer_recovery_and_leases.sql on both clean and populated 0002 schemas", async () => {
    const migrationsDir = path.resolve(process.cwd(), "src/database/migrations");
    const sql0 = fs.readFileSync(path.join(migrationsDir, "0000_initial.sql"), "utf8");
    const sql1 = fs.readFileSync(path.join(migrationsDir, "0001_audit_checkpoints.sql"), "utf8");
    const sql2 = fs.readFileSync(path.join(migrationsDir, "0002_relayer_persistence.sql"), "utf8");
    const sql3 = fs.readFileSync(
      path.join(migrationsDir, "0003_relayer_recovery_and_leases.sql"),
      "utf8",
    );

    const client = await conn.pool.connect();
    const cleanSchema = `pr_r4a_clean_${crypto.randomUUID().replace(/-/g, "")}`;
    const upgradeSchema = `pr_r4a_upg_${crypto.randomUUID().replace(/-/g, "")}`;
    try {
      // 1. Clean DB migration 0000 -> 0003
      await client.query(`CREATE SCHEMA "${cleanSchema}"`);
      await client.query(`SET search_path TO "${cleanSchema}"`);
      await client.query(sql0);
      await client.query(sql1);
      await client.query(sql2);
      await client.query(sql3);

      const colRes = await client.query(
        `SELECT column_name, data_type
         FROM information_schema.columns
         WHERE table_schema = $1 AND table_name = 'transaction_attempts' AND column_name = 'assembled_auth_xdrs'`,
        [cleanSchema],
      );
      expect(colRes.rows).toHaveLength(1);
      expect(colRes.rows[0].data_type).toBe("jsonb");

      // 2. Existing 0002 schema upgrade preserves pre-existing rows with NULL assembled_auth_xdrs
      await client.query(`CREATE SCHEMA "${upgradeSchema}"`);
      await client.query(`SET search_path TO "${upgradeSchema}"`);
      await client.query(sql0);
      await client.query(sql1);
      await client.query(sql2);

      const accountId = crypto.randomUUID();
      const requestId = crypto.randomUUID();
      const attemptId = crypto.randomUUID();
      await client.query(
        `INSERT INTO smart_accounts (id, contract_id, network_passphrase, label, auth_digest_scheme)
         VALUES ($1, $2, $3, $4, 'preimage-v1')`,
        [accountId, SAMPLE_ACCOUNT_C, Networks.TESTNET, "Pre-0003 Account"],
      );
      await client.query(
        `INSERT INTO signing_requests
          (id, smart_account_id, title, status, required_threshold, min_expiration_ledger, host_function_xdr, invocation_summary, frozen_context_json, frozen_context_hash)
         VALUES ($1, $2, 'Pre-0003 Request', 'SUBMITTED', 1, 100500, 'AAAA', '{}'::jsonb, '{}'::jsonb, $3)`,
        [requestId, accountId, "b".repeat(64)],
      );
      await client.query(
        `INSERT INTO transaction_attempts
          (id, signing_request_id, submission_channel, status, relayer_transaction_id, idempotency_key)
         VALUES ($1, $2, 'RELAYER', 'SUBMITTED', 'oz-legacy-1', 'idem-legacy-1')`,
        [attemptId, requestId],
      );

      await client.query(sql3);

      const upgraded = await client.query(
        `SELECT relayer_transaction_id, idempotency_key, assembled_auth_xdrs
         FROM transaction_attempts WHERE id = $1`,
        [attemptId],
      );
      expect(upgraded.rows).toHaveLength(1);
      expect(upgraded.rows[0].relayer_transaction_id).toBe("oz-legacy-1");
      expect(upgraded.rows[0].idempotency_key).toBe("idem-legacy-1");
      expect(upgraded.rows[0].assembled_auth_xdrs).toBeNull();
    } finally {
      await client.query(`SET search_path TO public`).catch(() => {});
      await client.query(`DROP SCHEMA IF EXISTS "${cleanSchema}" CASCADE`).catch(() => {});
      await client.query(`DROP SCHEMA IF EXISTS "${upgradeSchema}" CASCADE`).catch(() => {});
      client.release();
    }
  });

  it("PR-R4A: persists assembled_auth_xdrs on transaction_attempts with and without sessionId and recovers without session state", async () => {
    const rpcClient = createMockRpcClient();
    const relayerClient = new OpenZeppelinRelayerClient({
      url: "https://relayer.example.test/v1/transactions",
    });

    const capturedAuthPayloads: string[][] = [];
    relayerClient.submitSponsored = async (params) => {
      if ("auth" in params) {
        capturedAuthPayloads.push(params.auth);
      }
      return {
        relayerTransactionId: `oz-with-sess-${capturedAuthPayloads.length}`,
        txHash: null,
        rawStatus: "pending",
        status: "PENDING",
      };
    };

    const service = new CoSigningService({
      config: cfg,
      db: conn.db,
      rpcClient,
      relayerClient,
    });

    // Case 1: With sessionId -> assembledAuthXdrs persisted on attempt
    const { signingRequestId: reqWithSess, sessionId } = await seedReadySigningRequest(service);
    await service.submitTransaction(reqWithSess, { channel: "RELAYER", sessionId });
    const [attemptWithSess] = await conn.db
      .select()
      .from(transactionAttempts)
      .where(eq(transactionAttempts.signingRequestId, reqWithSess));
    expect(Array.isArray(attemptWithSess?.assembledAuthXdrs)).toBe(true);
    expect(attemptWithSess?.assembledAuthXdrs?.length).toBeGreaterThan(0);

    // Case 2: Without sessionId -> assembledAuthXdrs STILL persisted on attempt and worker recovers after timeout
    await conn.db.delete(smartAccounts);
    const { signingRequestId: reqNoSess, sessionId: existingSessionId } =
      await seedReadySigningRequest(service);
    // Clear session lastAssembledAuthXdrs to prove recovery does not depend on session state
    await conn.db
      .update(signingSessions)
      .set({ lastAssembledAuthXdrs: null })
      .where(eq(signingSessions.id, existingSessionId));

    const submittedKeys: string[] = [];
    relayerClient.submitSponsored = async (params) => {
      if (params.idempotencyKey) submittedKeys.push(params.idempotencyKey);
      throw new RelayerSubmissionError("Gateway timeout", { isAmbiguous: true, httpStatus: 504 });
    };

    await expect(
      service.submitTransaction(reqNoSess, { channel: "RELAYER" }),
    ).rejects.toBeInstanceOf(RelayerSubmissionError);

    const [attemptNoSess] = await conn.db
      .select()
      .from(transactionAttempts)
      .where(eq(transactionAttempts.signingRequestId, reqNoSess));
    expect(attemptNoSess?.sessionId).toBeNull();
    expect(attemptNoSess?.status).toBe("TIMEOUT");
    expect(Array.isArray(attemptNoSess?.assembledAuthXdrs)).toBe(true);
    expect(attemptNoSess?.assembledAuthXdrs?.length).toBeGreaterThan(0);

    const recoveredId = "oz-no-session-recovered-1";
    const confirmedHash = "7".repeat(64);
    relayerClient.submitSponsored = async (params) => {
      if (params.idempotencyKey) submittedKeys.push(params.idempotencyKey);
      expect(params.idempotencyKey).toBe(attemptNoSess?.idempotencyKey);
      expect("auth" in params && params.auth).toEqual(attemptNoSess?.assembledAuthXdrs);
      return {
        relayerTransactionId: recoveredId,
        txHash: confirmedHash,
        rawStatus: "confirmed",
        status: "CONFIRMED",
      };
    };

    const tick = await runWorkerTick({ db: conn.db, rpcClient, relayerClient });
    expect(tick.reconciledExecutedRequestIds).toContain(reqNoSess);
    expect(submittedKeys).toHaveLength(2);
    expect(submittedKeys[0]).toBe(submittedKeys[1]);

    const [finalAttempt] = await conn.db
      .select()
      .from(transactionAttempts)
      .where(eq(transactionAttempts.signingRequestId, reqNoSess));
    expect(finalAttempt?.status).toBe("SUCCESS");
    expect(finalAttempt?.relayerTransactionId).toBe(recoveredId);
    expect(finalAttempt?.txHash).toBe(confirmedHash);
  });

  it("PR-R4A: prevents Phase 3, markRelayerAttemptAmbiguousCommitted, and finalizeFailedSubmissionAttemptCommitted from overwriting terminal EXECUTED or FAILED states", async () => {
    const rpcClient = createMockRpcClient();
    const relayerClient = new OpenZeppelinRelayerClient({
      url: "https://relayer.example.test/v1/transactions",
    });
    const service = new CoSigningService({
      config: cfg,
      db: conn.db,
      rpcClient,
      relayerClient,
    });

    async function runDelayedSubmitVsWorkerTerminal(
      terminalWorkerStatus: "EXECUTED" | "FAILED",
      delayedOutcome: "resolve" | "ambiguous_error" | "definitive_400",
    ) {
      await conn.db.delete(smartAccounts);
      const { signingRequestId, sessionId } = await seedReadySigningRequest(service);
      const expectedAttemptStatus = terminalWorkerStatus === "EXECUTED" ? "SUCCESS" : "FAILED";

      let releaseSubmit!: () => void;
      const submitGate = new Promise<void>((resolve) => {
        releaseSubmit = resolve;
      });
      let submitEnteredResolve!: () => void;
      const submitEntered = new Promise<void>((resolve) => {
        submitEnteredResolve = resolve;
      });

      relayerClient.submitSponsored = async () => {
        submitEnteredResolve();
        await submitGate;
        if (delayedOutcome === "ambiguous_error") {
          throw new RelayerSubmissionError("Late 504", { isAmbiguous: true, httpStatus: 504 });
        }
        if (delayedOutcome === "definitive_400") {
          throw new RelayerSubmissionError("Late 400", { isAmbiguous: false, httpStatus: 400 });
        }
        return {
          relayerTransactionId: "oz-late-phase3",
          txHash: null,
          rawStatus: "pending",
          status: "PENDING",
        };
      };

      const submitPromise = service.submitTransaction(signingRequestId, {
        channel: "RELAYER",
        sessionId,
      });
      await submitEntered;

      // Simulate worker (or terminal reconciliation) finalizing the request while Phase 2 HTTP is still in flight
      await conn.db.transaction(async (tx) => {
        await tx
          .update(transactionAttempts)
          .set({
            status: expectedAttemptStatus,
            txHash: terminalWorkerStatus === "EXECUTED" ? "9".repeat(64) : null,
            errorMessage: terminalWorkerStatus === "FAILED" ? "Worker terminal failure" : null,
            updatedAt: new Date(),
          })
          .where(eq(transactionAttempts.signingRequestId, signingRequestId));

        await tx
          .update(signingRequests)
          .set({ status: terminalWorkerStatus, updatedAt: new Date() })
          .where(eq(signingRequests.id, signingRequestId));
      });

      const eventsBeforeLateResponse = await conn.db
        .select()
        .from(auditEvents)
        .where(eq(auditEvents.entityId, signingRequestId));

      releaseSubmit();
      if (delayedOutcome === "resolve") {
        await submitPromise;
      } else {
        await expect(submitPromise).rejects.toBeInstanceOf(RelayerSubmissionError);
      }

      const [reqAfter] = await conn.db
        .select()
        .from(signingRequests)
        .where(eq(signingRequests.id, signingRequestId));
      const [attemptAfter] = await conn.db
        .select()
        .from(transactionAttempts)
        .where(eq(transactionAttempts.signingRequestId, signingRequestId));
      const eventsAfter = await conn.db
        .select()
        .from(auditEvents)
        .where(eq(auditEvents.entityId, signingRequestId));

      expect(reqAfter?.status).toBe(terminalWorkerStatus);
      expect(attemptAfter?.status).toBe(expectedAttemptStatus);
      expect(eventsAfter).toHaveLength(eventsBeforeLateResponse.length);
    }

    // 1. Phase 3 cannot overwrite EXECUTED or terminal FAILED
    await runDelayedSubmitVsWorkerTerminal("EXECUTED", "resolve");
    await runDelayedSubmitVsWorkerTerminal("FAILED", "resolve");

    // 2. markRelayerAttemptAmbiguousCommitted cannot overwrite EXECUTED or terminal FAILED
    await runDelayedSubmitVsWorkerTerminal("EXECUTED", "ambiguous_error");
    await runDelayedSubmitVsWorkerTerminal("FAILED", "ambiguous_error");

    // 3. finalizeFailedSubmissionAttemptCommitted cannot overwrite EXECUTED or terminal FAILED
    await runDelayedSubmitVsWorkerTerminal("EXECUTED", "definitive_400");
    await runDelayedSubmitVsWorkerTerminal("FAILED", "definitive_400");
  });

  it("PR-R4A: exercises genuine two-connection PostgreSQL FOR UPDATE lock contention on guarded Phase 3", async () => {
    const rpcClient = createMockRpcClient();
    const relayerClient = new OpenZeppelinRelayerClient({
      url: "https://relayer.example.test/v1/transactions",
    });

    const connA = createDatabase(cfg.databaseUrl);
    const connB = createDatabase(cfg.databaseUrl);
    const clientA = await connA.pool.connect();

    try {
      const serviceB = new CoSigningService({
        config: cfg,
        db: connB.db,
        rpcClient,
        relayerClient,
      });
      const { signingRequestId, sessionId } = await seedReadySigningRequest(serviceB);

      let releaseSubmit!: () => void;
      const submitGate = new Promise<void>((resolve) => {
        releaseSubmit = resolve;
      });
      let submitEnteredResolve!: () => void;
      const submitEntered = new Promise<void>((resolve) => {
        submitEnteredResolve = resolve;
      });

      relayerClient.submitSponsored = async () => {
        submitEnteredResolve();
        await submitGate;
        return {
          relayerTransactionId: "oz-contended-phase3",
          txHash: null,
          rawStatus: "pending",
          status: "PENDING",
        };
      };

      let submitSettled = false;
      const submitPromise = serviceB
        .submitTransaction(signingRequestId, {
          channel: "RELAYER",
          sessionId,
        })
        .finally(() => {
          submitSettled = true;
        });

      await submitEntered;

      // Connection A begins a transaction and locks signing_requests FOR UPDATE
      await clientA.query("BEGIN");
      const lockedRows = await clientA.query(
        `SELECT status FROM signing_requests WHERE id = $1 FOR UPDATE`,
        [signingRequestId],
      );
      expect(lockedRows.rows).toHaveLength(1);
      expect(lockedRows.rows[0].status).toBe("SUBMITTED");

      // Release Connection B's HTTP mock so Connection B enters Phase 3 and blocks on FOR UPDATE
      releaseSubmit();

      // Wait deterministically via pg_locks/pg_stat_activity (bounded 5s timeout) until Connection B is genuinely blocked on the row lock
      let observedLockWait = false;
      const deadline = Date.now() + 5_000;
      while (Date.now() < deadline) {
        const waitRes = await conn.pool.query(
          `SELECT 1 FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock' LIMIT 1`,
        );
        if (waitRes.rows.length > 0) {
          observedLockWait = true;
          break;
        }
        await new Promise((r) => setTimeout(r, 20));
      }
      expect(observedLockWait).toBe(true);
      expect(submitSettled).toBe(false);

      const eventsBeforeCommit = await clientA.query(
        `SELECT id FROM audit_events WHERE entity_id = $1`,
        [signingRequestId],
      );

      // Connection A transitions the request to EXECUTED and commits, unblocking Connection B
      const winnerHash = "a".repeat(64);
      await clientA.query(
        `UPDATE transaction_attempts
         SET status = 'SUCCESS', tx_hash = $1, updated_at = NOW()
         WHERE signing_request_id = $2`,
        [winnerHash, signingRequestId],
      );
      await clientA.query(
        `UPDATE signing_requests SET status = 'EXECUTED', updated_at = NOW() WHERE id = $1`,
        [signingRequestId],
      );
      await clientA.query("COMMIT");

      // Connection B resumes, observes EXECUTED after acquiring FOR UPDATE, and makes 0 mutations
      await submitPromise;
      expect(submitSettled).toBe(true);

      const [reqAfter] = await conn.db
        .select()
        .from(signingRequests)
        .where(eq(signingRequests.id, signingRequestId));
      const [attemptAfter] = await conn.db
        .select()
        .from(transactionAttempts)
        .where(eq(transactionAttempts.signingRequestId, signingRequestId));
      const eventsAfter = await conn.db
        .select()
        .from(auditEvents)
        .where(eq(auditEvents.entityId, signingRequestId));

      expect(reqAfter?.status).toBe("EXECUTED");
      expect(attemptAfter?.status).toBe("SUCCESS");
      expect(attemptAfter?.txHash).toBe(winnerHash);
      expect(attemptAfter?.relayerTransactionId).toBeNull();
      expect(eventsAfter).toHaveLength(eventsBeforeCommit.rows.length);
    } finally {
      await clientA.query("ROLLBACK").catch(() => {});
      clientA.release();
      await connA.pool.end();
      await connB.pool.end();
    }
  });

  it("PR-R4A: falls back to legacy session lastAssembledAuthXdrs when attempt assembledAuthXdrs is null, and skips empty recovery arrays safely", async () => {
    const rpcClient = createMockRpcClient();
    const relayerClient = new OpenZeppelinRelayerClient({
      url: "https://relayer.example.test/v1/transactions",
    });
    const service = new CoSigningService({
      config: cfg,
      db: conn.db,
      rpcClient,
      relayerClient,
    });

    // Case A: Legacy pre-0003 row (attempt.assembledAuthXdrs = null, session.lastAssembledAuthXdrs populated)
    const { signingRequestId: legacyReqId, sessionId: legacySessionId } =
      await seedReadySigningRequest(service);

    relayerClient.submitSponsored = async () => {
      throw new RelayerSubmissionError("Timeout", { isAmbiguous: true, httpStatus: 504 });
    };
    await expect(
      service.submitTransaction(legacyReqId, { channel: "RELAYER", sessionId: legacySessionId }),
    ).rejects.toBeInstanceOf(RelayerSubmissionError);

    await conn.db
      .update(transactionAttempts)
      .set({ assembledAuthXdrs: null })
      .where(eq(transactionAttempts.signingRequestId, legacyReqId));

    const [legacyAttempt] = await conn.db
      .select()
      .from(transactionAttempts)
      .where(eq(transactionAttempts.signingRequestId, legacyReqId));
    const [legacySession] = await conn.db
      .select()
      .from(signingSessions)
      .where(eq(signingSessions.id, legacySessionId));
    expect(legacyAttempt?.assembledAuthXdrs).toBeNull();
    expect(Array.isArray(legacySession?.lastAssembledAuthXdrs)).toBe(true);

    const legacyRecoveredId = "oz-legacy-fallback-1";
    const legacyTxHash = "b".repeat(64);
    let legacyRecoveryCalls = 0;
    relayerClient.submitSponsored = async (params) => {
      legacyRecoveryCalls += 1;
      expect(params.idempotencyKey).toBe(legacyAttempt?.idempotencyKey);
      expect("auth" in params && params.auth).toEqual(legacySession?.lastAssembledAuthXdrs);
      return {
        relayerTransactionId: legacyRecoveredId,
        txHash: legacyTxHash,
        rawStatus: "confirmed",
        status: "CONFIRMED",
      };
    };

    const legacyTick = await runWorkerTick({ db: conn.db, rpcClient, relayerClient });
    expect(legacyRecoveryCalls).toBe(1);
    expect(legacyTick.reconciledExecutedRequestIds).toContain(legacyReqId);

    const [legacyAttemptAfter] = await conn.db
      .select()
      .from(transactionAttempts)
      .where(eq(transactionAttempts.signingRequestId, legacyReqId));
    expect(legacyAttemptAfter?.status).toBe("SUCCESS");
    expect(legacyAttemptAfter?.relayerTransactionId).toBe(legacyRecoveredId);

    // Case B: Empty recovery data (assembledAuthXdrs = [], session.lastAssembledAuthXdrs = null) skips safely
    await conn.db.delete(smartAccounts);
    const { signingRequestId: emptyReqId, sessionId: emptySessionId } =
      await seedReadySigningRequest(service);

    relayerClient.submitSponsored = async () => {
      throw new RelayerSubmissionError("Timeout", { isAmbiguous: true, httpStatus: 504 });
    };
    await expect(
      service.submitTransaction(emptyReqId, { channel: "RELAYER", sessionId: emptySessionId }),
    ).rejects.toBeInstanceOf(RelayerSubmissionError);

    await conn.db
      .update(transactionAttempts)
      .set({ assembledAuthXdrs: [] })
      .where(eq(transactionAttempts.signingRequestId, emptyReqId));
    await conn.db
      .update(signingSessions)
      .set({ lastAssembledAuthXdrs: null })
      .where(eq(signingSessions.id, emptySessionId));

    let unexpectedSubmitCalls = 0;
    relayerClient.submitSponsored = async () => {
      unexpectedSubmitCalls += 1;
      throw new Error("Should not submit when recovery auth XDRs are empty");
    };

    const emptyTick = await runWorkerTick({ db: conn.db, rpcClient, relayerClient });
    expect(unexpectedSubmitCalls).toBe(0);
    expect(emptyTick.reconciledExecutedRequestIds).not.toContain(emptyReqId);
    expect(emptyTick.reconciledFailedRequestIds).not.toContain(emptyReqId);

    const [emptyAttemptAfter] = await conn.db
      .select()
      .from(transactionAttempts)
      .where(eq(transactionAttempts.signingRequestId, emptyReqId));
    expect(emptyAttemptAfter?.status).toBe("TIMEOUT");
  });

  it("PR-R4B: applies 0004_relayer_worker_leases.sql cleanly on populated 0003 schema", async () => {
    const migrationsDir = path.resolve(process.cwd(), "src/database/migrations");
    const sql0 = fs.readFileSync(path.join(migrationsDir, "0000_initial.sql"), "utf8");
    const sql1 = fs.readFileSync(path.join(migrationsDir, "0001_audit_checkpoints.sql"), "utf8");
    const sql2 = fs.readFileSync(path.join(migrationsDir, "0002_relayer_persistence.sql"), "utf8");
    const sql3 = fs.readFileSync(
      path.join(migrationsDir, "0003_relayer_recovery_and_leases.sql"),
      "utf8",
    );
    const sql4 = fs.readFileSync(
      path.join(migrationsDir, "0004_relayer_worker_leases.sql"),
      "utf8",
    );

    const client = await conn.pool.connect();
    const schemaName = `pr_r4b_mig_${crypto.randomUUID().replace(/-/g, "")}`;
    try {
      await client.query(`CREATE SCHEMA "${schemaName}"`);
      await client.query(`SET search_path TO "${schemaName}"`);
      await client.query(sql0);
      await client.query(sql1);
      await client.query(sql2);
      await client.query(sql3);
      await client.query(sql4);

      const cols = await client.query(
        `SELECT column_name FROM information_schema.columns
         WHERE table_schema = $1 AND table_name = 'transaction_attempts'
           AND column_name IN ('lease_owner', 'lease_token', 'lease_expires_at')`,
        [schemaName],
      );
      expect(cols.rows).toHaveLength(3);
    } finally {
      await client.query(`SET search_path TO public`).catch(() => {});
      await client.query(`DROP SCHEMA IF EXISTS "${schemaName}" CASCADE`).catch(() => {});
      client.release();
    }
  });

  it("PR-R4B: API acquires api-submit lease blocking worker, clears lease on all three finalizers, and allows worker takeover after expiry/crash", async () => {
    const rpcClient = createMockRpcClient();
    const relayerClient = new OpenZeppelinRelayerClient({
      url: "https://relayer.example.test/v1/transactions",
    });
    const service = new CoSigningService({
      config: cfg,
      db: conn.db,
      rpcClient,
      relayerClient,
    });

    // 1. Active api-submit lease blocks worker during Phase 2 HTTP, then Phase 3 clears lease
    const { signingRequestId: req1, sessionId: sess1 } = await seedReadySigningRequest(service);
    let releaseSubmit!: () => void;
    const submitGate = new Promise<void>((resolve) => {
      releaseSubmit = resolve;
    });
    let submitEnteredResolve!: () => void;
    const submitEntered = new Promise<void>((resolve) => {
      submitEnteredResolve = resolve;
    });

    relayerClient.submitSponsored = async () => {
      submitEnteredResolve();
      await submitGate;
      return {
        relayerTransactionId: "oz-lease-ok-1",
        txHash: null,
        rawStatus: "pending",
        status: "PENDING",
      };
    };

    const submitPromise = service.submitTransaction(req1, {
      channel: "RELAYER",
      sessionId: sess1,
    });
    await submitEntered;

    const [midAttempt] = await conn.db
      .select()
      .from(transactionAttempts)
      .where(eq(transactionAttempts.signingRequestId, req1));
    expect(midAttempt?.leaseOwner).toBe("api-submit");
    expect(midAttempt?.leaseToken).toBeTruthy();
    expect(midAttempt?.leaseExpiresAt).toBeInstanceOf(Date);

    let workerSubmitCalls = 0;
    const workerRelayer = new OpenZeppelinRelayerClient({
      url: "https://relayer.example.test/v1/transactions",
    });
    workerRelayer.submitSponsored = async () => {
      workerSubmitCalls += 1;
      throw new Error("Worker must not submit while api-submit lease is active");
    };
    await runWorkerTick({ db: conn.db, rpcClient, relayerClient: workerRelayer });
    expect(workerSubmitCalls).toBe(0);

    releaseSubmit();
    await submitPromise;

    const [clearedAfterSuccess] = await conn.db
      .select()
      .from(transactionAttempts)
      .where(eq(transactionAttempts.signingRequestId, req1));
    expect(clearedAfterSuccess?.leaseOwner).toBeNull();
    expect(clearedAfterSuccess?.leaseToken).toBeNull();
    expect(clearedAfterSuccess?.leaseExpiresAt).toBeNull();

    // 2. Ambiguous and definitive 400 finalizers also clear lease_* on completion
    await conn.db.delete(smartAccounts);
    const { signingRequestId: reqAmb, sessionId: sessAmb } = await seedReadySigningRequest(service);
    relayerClient.submitSponsored = async () => {
      throw new RelayerSubmissionError("504 timeout", { isAmbiguous: true, httpStatus: 504 });
    };
    await expect(
      service.submitTransaction(reqAmb, { channel: "RELAYER", sessionId: sessAmb }),
    ).rejects.toBeInstanceOf(RelayerSubmissionError);
    const [clearedAfterAmb] = await conn.db
      .select()
      .from(transactionAttempts)
      .where(eq(transactionAttempts.signingRequestId, reqAmb));
    expect(clearedAfterAmb?.status).toBe("TIMEOUT");
    expect(clearedAfterAmb?.leaseOwner).toBeNull();
    expect(clearedAfterAmb?.leaseToken).toBeNull();

    await conn.db.delete(smartAccounts);
    const { signingRequestId: req400, sessionId: sess400 } = await seedReadySigningRequest(service);
    relayerClient.submitSponsored = async () => {
      throw new RelayerSubmissionError("Bad XDR", { isAmbiguous: false, httpStatus: 400 });
    };
    await expect(
      service.submitTransaction(req400, { channel: "RELAYER", sessionId: sess400 }),
    ).rejects.toBeInstanceOf(RelayerSubmissionError);
    const [clearedAfter400] = await conn.db
      .select()
      .from(transactionAttempts)
      .where(eq(transactionAttempts.signingRequestId, req400));
    expect(clearedAfter400?.status).toBe("FAILED");
    expect(clearedAfter400?.leaseOwner).toBeNull();
    expect(clearedAfter400?.leaseToken).toBeNull();

    // 3. API crash after lease acquisition (before or after provider acceptance) -> expired lease taken over by worker
    await conn.db.delete(smartAccounts);
    const { signingRequestId: reqCrash, sessionId: sessCrash } =
      await seedReadySigningRequest(service);
    const crashAttemptId = crypto.randomUUID();
    const crashIdemKey = crypto.randomUUID();
    const crashedToken = crypto.randomUUID();
    await conn.db
      .update(signingRequests)
      .set({ status: "SUBMITTED" })
      .where(eq(signingRequests.id, reqCrash));
    await conn.db.insert(transactionAttempts).values({
      id: crashAttemptId,
      signingRequestId: reqCrash,
      sessionId: sessCrash,
      submissionChannel: "RELAYER",
      status: "SUBMITTED",
      assembledAuthXdrs: ["AAAA"],
      idempotencyKey: crashIdemKey,
      leaseOwner: "api-submit",
      leaseToken: crashedToken,
      leaseExpiresAt: sql`NOW() - interval '2 seconds'`,
    });

    const recoveredHash = "c".repeat(64);
    workerRelayer.submitSponsored = async (params) => {
      expect(params.idempotencyKey).toBe(crashIdemKey);
      return {
        relayerTransactionId: "oz-crash-recovered-1",
        txHash: recoveredHash,
        rawStatus: "confirmed",
        status: "CONFIRMED",
      };
    };
    const tick = await runWorkerTick({ db: conn.db, rpcClient, relayerClient: workerRelayer });
    expect(tick.reconciledExecutedRequestIds).toContain(reqCrash);
  });

  it("PR-R4B: enforces multi-worker race exclusivity, slow-HTTP takeover fencing, duplicate ticks, and lookup-error lease release", async () => {
    const rpcClient = createMockRpcClient();
    const relayerClient = new OpenZeppelinRelayerClient({
      url: "https://relayer.example.test/v1/transactions",
    });
    const service = new CoSigningService({
      config: cfg,
      db: conn.db,
      rpcClient,
      relayerClient,
    });

    const connW1 = createDatabase(cfg.databaseUrl);
    const connW2 = createDatabase(cfg.databaseUrl);
    try {
      // Case A: Two workers race to claim one request (real concurrent PostgreSQL pools)
      const { signingRequestId, sessionId } = await seedReadySigningRequest(service);
      relayerClient.submitSponsored = async () => ({
        relayerTransactionId: "oz-race-1",
        txHash: null,
        rawStatus: "pending",
        status: "PENDING",
      });
      await service.submitTransaction(signingRequestId, { channel: "RELAYER", sessionId });

      let releasePoll!: () => void;
      const pollGate = new Promise<void>((resolve) => {
        releasePoll = resolve;
      });
      let pollCount = 0;
      const w1Client = new OpenZeppelinRelayerClient({
        url: "https://relayer.example.test/v1/transactions",
      });
      const w2Client = new OpenZeppelinRelayerClient({
        url: "https://relayer.example.test/v1/transactions",
      });

      const pollHandler = async () => {
        pollCount += 1;
        await pollGate;
        return {
          status: "CONFIRMED" as const,
          rawStatus: "confirmed",
          txHash: "d".repeat(64),
          ledgerNumber: 100_450,
        };
      };
      w1Client.getTransactionStatus = pollHandler;
      w2Client.getTransactionStatus = pollHandler;

      const tick1Promise = runWorkerTick({
        db: connW1.db,
        rpcClient,
        relayerClient: w1Client,
        workerId: "worker-1",
      });
      // Give worker-1 a brief moment to claim or run concurrently with worker-2
      const tick2Promise = runWorkerTick({
        db: connW2.db,
        rpcClient,
        relayerClient: w2Client,
        workerId: "worker-2",
      });

      // Wait until at least one worker enters getTransactionStatus, then release
      const deadline = Date.now() + 5_000;
      while (pollCount === 0 && Date.now() < deadline) {
        await new Promise((r) => setTimeout(r, 15));
      }
      releasePoll();
      const [res1, res2] = await Promise.all([tick1Promise, tick2Promise]);
      expect(pollCount).toBe(1);
      expect(
        res1.reconciledExecutedRequestIds.length + res2.reconciledExecutedRequestIds.length,
      ).toBe(1);

      // Case B: Slow HTTP lease expiry -> Worker 2 takes over -> stale Worker 1 fenced out (0 rows)
      await conn.db.delete(smartAccounts);
      const { signingRequestId: reqSlow, sessionId: sessSlow } =
        await seedReadySigningRequest(service);
      await service.submitTransaction(reqSlow, { channel: "RELAYER", sessionId: sessSlow });

      let releaseSlowW1!: () => void;
      const slowW1Gate = new Promise<void>((resolve) => {
        releaseSlowW1 = resolve;
      });
      let slowW1EnteredResolve!: () => void;
      const slowW1Entered = new Promise<void>((resolve) => {
        slowW1EnteredResolve = resolve;
      });

      w1Client.getTransactionStatus = async () => {
        slowW1EnteredResolve();
        await slowW1Gate;
        return {
          status: "PENDING",
          rawStatus: "pending",
          txHash: null,
          ledgerNumber: null,
        };
      };
      w2Client.getTransactionStatus = async () => ({
        status: "CONFIRMED",
        rawStatus: "confirmed",
        txHash: "e".repeat(64),
        ledgerNumber: 100_460,
      });

      const slowTick1 = runWorkerTick({
        db: connW1.db,
        rpcClient,
        relayerClient: w1Client,
        workerId: "worker-slow",
      });
      await slowW1Entered;

      // Simulate lease expiration while Worker 1 is stalled in HTTP
      await conn.db
        .update(transactionAttempts)
        .set({ leaseExpiresAt: sql`NOW() - interval '1 second'` })
        .where(eq(transactionAttempts.signingRequestId, reqSlow));

      // Worker 2 takes over expired lease and reconciles EXECUTED
      const takeoverRes = await runWorkerTick({
        db: connW2.db,
        rpcClient,
        relayerClient: w2Client,
        workerId: "worker-takeover",
      });
      expect(takeoverRes.reconciledExecutedRequestIds).toContain(reqSlow);

      // Stale Worker 1 finishes slow HTTP and attempts Phase 3 -> fenced out cleanly
      releaseSlowW1();
      await slowTick1;

      const [slowAttemptAfter] = await conn.db
        .select()
        .from(transactionAttempts)
        .where(eq(transactionAttempts.signingRequestId, reqSlow));
      expect(slowAttemptAfter?.status).toBe("SUCCESS");
      expect(slowAttemptAfter?.lastRelayerStatus).toBe("confirmed");

      // Case C: Lookup error releases worker lease promptly so next tick can recover
      await conn.db.delete(smartAccounts);
      const { signingRequestId: reqErr, sessionId: sessErr } =
        await seedReadySigningRequest(service);
      await service.submitTransaction(reqErr, { channel: "RELAYER", sessionId: sessErr });

      w1Client.getTransactionStatus = async () => {
        throw new Error("Transient 503");
      };
      await runWorkerTick({ db: connW1.db, rpcClient, relayerClient: w1Client, workerId: "w-err" });

      const [afterErr] = await conn.db
        .select()
        .from(transactionAttempts)
        .where(eq(transactionAttempts.signingRequestId, reqErr));
      expect(afterErr?.leaseToken).toBeNull();
      expect(afterErr?.leaseExpiresAt).toBeNull();
    } finally {
      await connW1.pool.end();
      await connW2.pool.end();
    }
  });

  it("PR-R4B: keeps RPC submission compatible without a Relayer lease and never clears another owner's lease on stale Phase 3", async () => {
    const rpcClient = createMockRpcClient();
    const relayerClient = new OpenZeppelinRelayerClient({
      url: "https://relayer.example.test/v1/transactions",
    });
    const service = new CoSigningService({
      config: cfg,
      db: conn.db,
      rpcClient,
      relayerClient,
    });

    // 1. RPC failure path (finalizeFailedSubmissionAttemptCommitted without expectedLeaseToken) works cleanly
    const { signingRequestId: rpcReq, sessionId: rpcSess } = await seedReadySigningRequest(service);
    const assembled = await service.assembleAuthorization(rpcReq, rpcSess);
    const simXdr = buildSimulatedTxXdr(SAMPLE_ACCOUNT_C, 100_500);
    const tx = TransactionBuilder.fromXDR(simXdr, Networks.TESTNET);
    const inv = tx.operations[0] as Operation.InvokeHostFunction;
    const built = new TransactionBuilder(new Account(Keypair.random().publicKey(), "1"), {
      fee: "100000",
      networkPassphrase: Networks.TESTNET,
    })
      .addOperation(
        Operation.invokeHostFunction({
          func: inv.func,
          auth: assembled.assembledAuthEntryXdrs.map((a) =>
            xdr.SorobanAuthorizationEntry.fromXDR(a, "base64"),
          ),
        }),
      )
      .setTimeout(300)
      .build();

    rpcClient.sendSignedTransactionAndPoll = async () => {
      throw new Error("RPC network error");
    };
    await expect(
      service.submitTransaction(rpcReq, {
        channel: "RPC",
        sessionId: rpcSess,
        signedTransactionXdr: built.toXDR(),
      }),
    ).rejects.toThrow("RPC network error");

    const [rpcAttempt] = await conn.db
      .select()
      .from(transactionAttempts)
      .where(eq(transactionAttempts.signingRequestId, rpcReq));
    expect(rpcAttempt?.status).toBe("FAILED");

    // 2. Stale API Phase 3 / ambiguous / 400 finalizer does NOT clear a worker's newer lease_token
    await conn.db.delete(smartAccounts);
    const { signingRequestId: takeReq, sessionId: takeSess } =
      await seedReadySigningRequest(service);
    let releaseApi!: () => void;
    const apiGate = new Promise<void>((resolve) => {
      releaseApi = resolve;
    });
    let apiEnteredResolve!: () => void;
    const apiEntered = new Promise<void>((resolve) => {
      apiEnteredResolve = resolve;
    });
    relayerClient.submitSponsored = async () => {
      apiEnteredResolve();
      await apiGate;
      return {
        relayerTransactionId: "oz-stale-api",
        txHash: null,
        rawStatus: "pending",
        status: "PENDING",
      };
    };

    const apiPromise = service.submitTransaction(takeReq, {
      channel: "RELAYER",
      sessionId: takeSess,
    });
    await apiEntered;

    const workerLeaseToken = crypto.randomUUID();
    await conn.db
      .update(transactionAttempts)
      .set({
        leaseOwner: "worker-new",
        leaseToken: workerLeaseToken,
        leaseExpiresAt: sql`NOW() + interval '30 seconds'`,
      })
      .where(eq(transactionAttempts.signingRequestId, takeReq));

    releaseApi();
    await apiPromise;

    const [attemptAfterStaleApi] = await conn.db
      .select()
      .from(transactionAttempts)
      .where(eq(transactionAttempts.signingRequestId, takeReq));
    expect(attemptAfterStaleApi?.leaseOwner).toBe("worker-new");
    expect(attemptAfterStaleApi?.leaseToken).toBe(workerLeaseToken);
    expect(attemptAfterStaleApi?.relayerTransactionId).toBeNull();
  });

  it("PR-R4C: marks idempotency_gone_404 safely on 404 recovery, stops submitSponsored retries, respects lease fencing, and handles 422 mismatch", async () => {
    const rpcClient = createMockRpcClient();
    const relayerClient = new OpenZeppelinRelayerClient({
      url: "https://relayer.example.test/v1/transactions",
    });
    const service = new CoSigningService({
      config: cfg,
      db: conn.db,
      rpcClient,
      relayerClient,
    });

    // 1. Worker receives 404 during idempotent recovery -> persists idempotency_gone_404, releases lease, stops submitSponsored
    const { signingRequestId, sessionId } = await seedReadySigningRequest(service);
    relayerClient.submitSponsored = async () => {
      throw new RelayerSubmissionError("Gateway timeout", { isAmbiguous: true, httpStatus: 504 });
    };
    await expect(
      service.submitTransaction(signingRequestId, { channel: "RELAYER", sessionId }),
    ).rejects.toBeInstanceOf(RelayerSubmissionError);

    let recoverySubmitCalls = 0;
    relayerClient.submitSponsored = async () => {
      recoverySubmitCalls += 1;
      throw new RelayerSubmissionError("Transaction gone (HTTP 404)", {
        isAmbiguous: true,
        httpStatus: 404,
      });
    };

    const tick1 = await runWorkerTick({ db: conn.db, rpcClient, relayerClient, workerId: "w-404" });
    expect(recoverySubmitCalls).toBe(1);
    expect(tick1.reconciledFailedRequestIds).not.toContain(signingRequestId);

    const [after404] = await conn.db
      .select()
      .from(transactionAttempts)
      .where(eq(transactionAttempts.signingRequestId, signingRequestId));
    expect(after404?.status).toBe("TIMEOUT");
    expect(after404?.lastRelayerStatus).toBe("idempotency_gone_404");
    expect(after404?.leaseOwner).toBeNull();
    expect(after404?.leaseToken).toBeNull();

    // Subsequent tick (simulating worker restart) must NOT call submitSponsored again
    await runWorkerTick({ db: conn.db, rpcClient, relayerClient, workerId: "w-404-restart" });
    expect(recoverySubmitCalls).toBe(1);

    // On-chain / operator reconciliation can still proceed once relayerTransactionId is known
    const confirmedHash = "f".repeat(64);
    await conn.db
      .update(transactionAttempts)
      .set({ relayerTransactionId: "oz-operator-recovered-404" })
      .where(eq(transactionAttempts.id, after404!.id));
    relayerClient.getTransactionStatus = async () => ({
      status: "CONFIRMED",
      rawStatus: "confirmed",
      txHash: confirmedHash,
      ledgerNumber: 100_470,
    });
    const tickReconcile = await runWorkerTick({ db: conn.db, rpcClient, relayerClient });
    expect(tickReconcile.reconciledExecutedRequestIds).toContain(signingRequestId);

    // 2. Stale worker receiving 404 after losing lease does not overwrite newer worker's lease or status
    await conn.db.delete(smartAccounts);
    const { signingRequestId: reqFenced, sessionId: sessFenced } =
      await seedReadySigningRequest(service);
    await expect(
      service.submitTransaction(reqFenced, { channel: "RELAYER", sessionId: sessFenced }),
    ).rejects.toBeInstanceOf(RelayerSubmissionError);

    let releaseSlow404!: () => void;
    const slow404Gate = new Promise<void>((resolve) => {
      releaseSlow404 = resolve;
    });
    let slow404EnteredResolve!: () => void;
    const slow404Entered = new Promise<void>((resolve) => {
      slow404EnteredResolve = resolve;
    });
    relayerClient.submitSponsored = async () => {
      slow404EnteredResolve();
      await slow404Gate;
      throw new RelayerSubmissionError("Late 404", { isAmbiguous: true, httpStatus: 404 });
    };

    const slowTick = runWorkerTick({ db: conn.db, rpcClient, relayerClient, workerId: "w-stale" });
    await slow404Entered;

    const newerToken = crypto.randomUUID();
    await conn.db
      .update(transactionAttempts)
      .set({
        leaseOwner: "w-newer",
        leaseToken: newerToken,
        leaseExpiresAt: sql`NOW() + interval '30 seconds'`,
      })
      .where(eq(transactionAttempts.signingRequestId, reqFenced));

    releaseSlow404();
    await slowTick;

    const [fencedAttempt] = await conn.db
      .select()
      .from(transactionAttempts)
      .where(eq(transactionAttempts.signingRequestId, reqFenced));
    expect(fencedAttempt?.leaseOwner).toBe("w-newer");
    expect(fencedAttempt?.leaseToken).toBe(newerToken);
    expect(fencedAttempt?.lastRelayerStatus).toBe("unknown_outcome");

    // 3. 422 payload mismatch marks FAILED immediately and permits POST /retry
    await conn.db.delete(smartAccounts);
    const { signingRequestId: req422, sessionId: sess422 } = await seedReadySigningRequest(service);
    relayerClient.submitSponsored = async () => {
      throw new RelayerSubmissionError("Payload mismatch (HTTP 422)", {
        isAmbiguous: false,
        httpStatus: 422,
      });
    };
    await expect(
      service.submitTransaction(req422, { channel: "RELAYER", sessionId: sess422 }),
    ).rejects.toBeInstanceOf(RelayerSubmissionError);
    const reopened = await service.reopenFailedSigningRequest(req422, {
      reason: "Reopen after 422 mismatch",
    });
    expect(reopened.status).toBe("READY");
  });

  it("PR-R4D: applies 0005 migration cleanly on populated 0004 schema and preserves existing attempts", async () => {
    const migrationsDir = path.resolve(process.cwd(), "src/database/migrations");
    const sql0 = fs.readFileSync(path.join(migrationsDir, "0000_initial.sql"), "utf8");
    const sql1 = fs.readFileSync(path.join(migrationsDir, "0001_audit_checkpoints.sql"), "utf8");
    const sql2 = fs.readFileSync(path.join(migrationsDir, "0002_relayer_persistence.sql"), "utf8");
    const sql3 = fs.readFileSync(
      path.join(migrationsDir, "0003_relayer_recovery_and_leases.sql"),
      "utf8",
    );
    const sql4 = fs.readFileSync(
      path.join(migrationsDir, "0004_relayer_worker_leases.sql"),
      "utf8",
    );
    const sql5 = fs.readFileSync(
      path.join(migrationsDir, "0005_relayer_retry_scheduling_and_metrics.sql"),
      "utf8",
    );

    const client = await conn.pool.connect();
    const schemaName = `pr_r4d_mig_${crypto.randomUUID().replace(/-/g, "")}`;
    try {
      await client.query(`CREATE SCHEMA "${schemaName}"`);
      await client.query(`SET search_path TO "${schemaName}"`);
      await client.query(sql0);
      await client.query(sql1);
      await client.query(sql2);
      await client.query(sql3);
      await client.query(sql4);

      const accountId = crypto.randomUUID();
      const requestId = crypto.randomUUID();
      const attemptId = crypto.randomUUID();
      await client.query(
        `INSERT INTO smart_accounts (id, contract_id, network_passphrase, label, auth_digest_scheme)
         VALUES ($1, $2, $3, $4, 'preimage-v1')`,
        [accountId, SAMPLE_ACCOUNT_C, Networks.TESTNET, "Pre-0005 Account"],
      );
      await client.query(
        `INSERT INTO signing_requests
          (id, smart_account_id, title, status, required_threshold, min_expiration_ledger, host_function_xdr, invocation_summary, frozen_context_json, frozen_context_hash)
         VALUES ($1, $2, 'Pre-0005 Request', 'SUBMITTED', 1, 100500, 'AAAA', '{}'::jsonb, '{}'::jsonb, $3)`,
        [requestId, accountId, "c".repeat(64)],
      );
      await client.query(
        `INSERT INTO transaction_attempts
          (id, signing_request_id, submission_channel, status, relayer_transaction_id, idempotency_key)
         VALUES ($1, $2, 'RELAYER', 'SUBMITTED', 'oz-pre-0005', 'idem-pre-0005')`,
        [attemptId, requestId],
      );

      await client.query(sql5);

      const upgraded = await client.query(
        `SELECT next_retry_at, retry_count FROM transaction_attempts WHERE id = $1`,
        [attemptId],
      );
      expect(upgraded.rows[0].next_retry_at).toBeNull();
      expect(upgraded.rows[0].retry_count).toBe(0);

      const metricsTbl = await client.query(
        `SELECT table_name FROM information_schema.tables WHERE table_schema = $1 AND table_name = 'relayer_metrics_counters'`,
        [schemaName],
      );
      expect(metricsTbl.rows).toHaveLength(1);
    } finally {
      await client.query(`SET search_path TO public`).catch(() => {});
      await client.query(`DROP SCHEMA IF EXISTS "${schemaName}" CASCADE`).catch(() => {});
      client.release();
    }
  });

  it("PR-R4D: persists initial & worker Retry-After schedules across restarts, isolates rate-limited attempts, and enforces lease fencing on retry scheduling", async () => {
    await conn.db.delete(relayerMetricsCounters);
    const rpcClient = createMockRpcClient();
    const relayerClient = new OpenZeppelinRelayerClient({
      url: "https://relayer.example.test/v1/transactions",
    });
    const service = new CoSigningService({
      config: cfg,
      db: conn.db,
      rpcClient,
      relayerClient,
    });

    // 1. Initial 429 persists next_retry_at & retry_count = 1; worker skips while next_retry_at > NOW(), while unrelated request reconciles
    const { signingRequestId: rateLimitedReq, sessionId: rateLimitedSess } =
      await seedReadySigningRequest(service);
    relayerClient.submitSponsored = async () => {
      throw new RelayerSubmissionError("Rate limited (HTTP 429)", {
        isAmbiguous: true,
        httpStatus: 429,
        retryAfterMs: 30_000,
      });
    };
    await expect(
      service.submitTransaction(rateLimitedReq, {
        channel: "RELAYER",
        sessionId: rateLimitedSess,
      }),
    ).rejects.toBeInstanceOf(RelayerSubmissionError);

    const [afterInit429] = await conn.db
      .select()
      .from(transactionAttempts)
      .where(eq(transactionAttempts.signingRequestId, rateLimitedReq));
    expect(afterInit429?.status).toBe("TIMEOUT");
    expect(afterInit429?.retryCount).toBe(1);
    expect(afterInit429?.nextRetryAt).toBeInstanceOf(Date);
    expect(afterInit429!.nextRetryAt!.getTime()).toBeGreaterThan(Date.now() + 15_000);

    // Seed a second unrelated READY request and submit it cleanly
    const account2 = await service.registerSmartAccount({
      contractId: StrKey.encodeContract(Buffer.alloc(32, 2)),
      label: "Unrelated Vault",
    });
    const kp2 = Keypair.random();
    const pubHex2 = Buffer.from(kp2.rawPublicKey()).toString("hex");
    const req2 = await service.createSigningRequest({
      smartAccountId: account2.id,
      title: "Unrelated Request",
      requiredThreshold: 1,
      contextRuleIds: [0],
      simulatedTransactionXdr: buildSimulatedTxXdr(account2.contractId, 100_500),
      allowWalletMutation: false,
      allowShortExpirationForTest: false,
      participants: [
        {
          signerType: "ED25519_EXTERNAL",
          verifierAddress: ED25519_VERIFIER_C,
          publicKeyHex: pubHex2,
        },
      ],
    });
    const sigHex2 = Buffer.from(
      kp2.sign(Buffer.from(req2.entries[0]!.authDigestHex, "hex")),
    ).toString("hex");
    await service.submitSignature(req2.id, {
      signerType: "ED25519_EXTERNAL",
      authorizationEntryId: req2.entries[0]!.id,
      sessionId: req2.sessions[0]!.id,
      expectedFrozenContextHash: req2.frozenContextHash,
      verifierAddress: ED25519_VERIFIER_C,
      publicKeyHex: pubHex2,
      signatureHex: sigHex2,
    });
    relayerClient.submitSponsored = async () => ({
      relayerTransactionId: "oz-unrelated-ok",
      txHash: null,
      rawStatus: "pending",
      status: "PENDING",
    });
    await service.submitTransaction(req2.id, {
      channel: "RELAYER",
      sessionId: req2.sessions[0]!.id,
    });

    // Worker tick: skips rateLimitedReq (next_retry_at in future), reconciles req2 to EXECUTED
    let rateLimitedRecoveryCalls = 0;
    relayerClient.submitSponsored = async () => {
      rateLimitedRecoveryCalls += 1;
      throw new Error("Should not call submitSponsored before next_retry_at");
    };
    relayerClient.getTransactionStatus = async () => ({
      status: "CONFIRMED",
      rawStatus: "confirmed",
      txHash: "1".repeat(64),
      ledgerNumber: 100_480,
    });
    const tickIsolated = await runWorkerTick({ db: conn.db, rpcClient, relayerClient });
    expect(rateLimitedRecoveryCalls).toBe(0);
    expect(tickIsolated.reconciledExecutedRequestIds).toContain(req2.id);

    // Advance next_retry_at into the past -> worker recovers & schedules another retry on worker 429, then succeeds on next eligible window
    await conn.db
      .update(transactionAttempts)
      .set({ nextRetryAt: sql`NOW() - interval '1 second'` })
      .where(eq(transactionAttempts.id, afterInit429!.id));

    relayerClient.submitSponsored = async () => {
      rateLimitedRecoveryCalls += 1;
      if (rateLimitedRecoveryCalls === 1) {
        throw new RelayerSubmissionError("Worker 429", {
          isAmbiguous: true,
          httpStatus: 429,
          retryAfterMs: 20_000,
        });
      }
      return {
        relayerTransactionId: "oz-after-backoff-1",
        txHash: "2".repeat(64),
        rawStatus: "confirmed",
        status: "CONFIRMED",
      };
    };

    await runWorkerTick({ db: conn.db, rpcClient, relayerClient, workerId: "w-backoff-1" });
    expect(rateLimitedRecoveryCalls).toBe(1);
    const [afterWorker429] = await conn.db
      .select()
      .from(transactionAttempts)
      .where(eq(transactionAttempts.id, afterInit429!.id));
    expect(afterWorker429?.retryCount).toBe(2);
    expect(afterWorker429?.leaseToken).toBeNull();
    expect(afterWorker429!.nextRetryAt!.getTime()).toBeGreaterThan(Date.now() + 10_000);

    // Simulated restart: new worker connection still skips before next_retry_at, then succeeds once elapsed
    const restartedConn = createDatabase(cfg.databaseUrl);
    try {
      await runWorkerTick({
        db: restartedConn.db,
        rpcClient,
        relayerClient,
        workerId: "w-restarted",
      });
      expect(rateLimitedRecoveryCalls).toBe(1);

      await restartedConn.db
        .update(transactionAttempts)
        .set({ nextRetryAt: sql`NOW() - interval '1 second'` })
        .where(eq(transactionAttempts.id, afterInit429!.id));

      const finalTick = await runWorkerTick({
        db: restartedConn.db,
        rpcClient,
        relayerClient,
        workerId: "w-restarted",
      });
      expect(rateLimitedRecoveryCalls).toBe(2);
      expect(finalTick.reconciledExecutedRequestIds).toContain(rateLimitedReq);
    } finally {
      await restartedConn.pool.end();
    }

    // 2. Stale worker cannot schedule retry or release newer worker's lease
    await conn.db.delete(smartAccounts);
    const { signingRequestId: reqFence, sessionId: sessFence } =
      await seedReadySigningRequest(service);
    relayerClient.submitSponsored = async () => ({
      relayerTransactionId: "oz-fence-retry",
      txHash: null,
      rawStatus: "pending",
      status: "PENDING",
    });
    await service.submitTransaction(reqFence, { channel: "RELAYER", sessionId: sessFence });

    let releaseStalePoll!: () => void;
    const stalePollGate = new Promise<void>((resolve) => {
      releaseStalePoll = resolve;
    });
    let stalePollEnteredResolve!: () => void;
    const stalePollEntered = new Promise<void>((resolve) => {
      stalePollEnteredResolve = resolve;
    });
    relayerClient.getTransactionStatus = async () => {
      stalePollEnteredResolve();
      await stalePollGate;
      throw new RelayerSubmissionError("Late 429", {
        isAmbiguous: true,
        httpStatus: 429,
        retryAfterMs: 15_000,
      });
    };

    const staleTickPromise = runWorkerTick({
      db: conn.db,
      rpcClient,
      relayerClient,
      workerId: "w-stale-retry",
    });
    await stalePollEntered;

    const newerLeaseToken = crypto.randomUUID();
    await conn.db
      .update(transactionAttempts)
      .set({
        leaseOwner: "w-newer-owner",
        leaseToken: newerLeaseToken,
        leaseExpiresAt: sql`NOW() + interval '30 seconds'`,
      })
      .where(eq(transactionAttempts.signingRequestId, reqFence));

    releaseStalePoll();
    await staleTickPromise;

    const [fenceCheck] = await conn.db
      .select()
      .from(transactionAttempts)
      .where(eq(transactionAttempts.signingRequestId, reqFence));
    expect(fenceCheck?.leaseOwner).toBe("w-newer-owner");
    expect(fenceCheck?.leaseToken).toBe(newerLeaseToken);
    expect(fenceCheck?.retryCount).toBe(0);
    expect(fenceCheck?.nextRetryAt).toBeNull();

    // 3. Cross-process metrics persisted & Prometheus output contains no high-cardinality labels
    const metricsSnap = await getRelayerOperationalMetrics(conn.db);
    expect(metricsSnap.counters.relayer_rate_limited_total).toBeGreaterThanOrEqual(2);
    expect(metricsSnap.counters.relayer_retry_scheduled_total).toBeGreaterThanOrEqual(2);
    expect(metricsSnap.counters.relayer_reconciliation_success_total).toBeGreaterThanOrEqual(2);
    const promText = formatPrometheusMetrics(metricsSnap);
    expect(promText).toContain("relayer_rate_limited_total");
    expect(promText).not.toContain(rateLimitedReq);
    expect(promText).not.toContain("{");

    // Metrics DB failure must not throw or invalidate business logic
    const brokenDb = {
      insert: () => {
        throw new Error("Simulated metrics DB failure");
      },
    } as unknown as DatabaseConnection["db"];
    await expect(
      incrementRelayerMetrics(brokenDb, { relayer_submission_accepted_total: 1 }),
    ).resolves.toBeUndefined();
  });

  it("PR-R4D: increments relayer_duplicate_conflict_total for clean & unresolved 409 and passes logger to CoSigningService", async () => {
    const rpcClient = createMockRpcClient();
    const relayerClient = new OpenZeppelinRelayerClient({
      url: "https://channels.example.test",
      apiKey: "test-key",
    });

    const warnings: Array<{ obj: unknown; msg?: string }> = [];
    const testLogger = {
      warn(obj: unknown, msg?: string) {
        warnings.push({ obj, msg });
      },
    };
    const service = new CoSigningService({
      config: cfg,
      db: conn.db,
      rpcClient,
      relayerClient,
      logger: testLogger,
    });

    const beforeMetrics = await getRelayerOperationalMetrics(conn.db);

    // 1. Clean 409 recovery -> accepted + duplicateConflict, NOT ambiguous
    const { signingRequestId: cleanReqId, sessionId: cleanSessionId } =
      await seedReadySigningRequest(service);
    relayerClient.submitSponsored = async () => ({
      relayerTransactionId: "oz-clean-409-id",
      txHash: null,
      rawStatus: "pending",
      status: "PENDING",
      duplicateConflict: true,
    });
    const cleanRes = await service.submitTransaction(cleanReqId, {
      channel: "RELAYER",
      sessionId: cleanSessionId,
    });
    expect(cleanRes.status).toBe("SUBMITTED");
    expect(cleanRes.relayerTransactionId).toBe("oz-clean-409-id");

    const afterCleanMetrics = await getRelayerOperationalMetrics(conn.db);
    expect(afterCleanMetrics.counters.relayer_submission_accepted_total).toBe(
      beforeMetrics.counters.relayer_submission_accepted_total + 1,
    );
    expect(afterCleanMetrics.counters.relayer_duplicate_conflict_total).toBe(
      beforeMetrics.counters.relayer_duplicate_conflict_total + 1,
    );
    expect(afterCleanMetrics.counters.relayer_submission_ambiguous_total).toBe(
      beforeMetrics.counters.relayer_submission_ambiguous_total,
    );

    // 2. Unresolved 409 conflict -> ambiguous + duplicateConflict
    await conn.db.delete(smartAccounts);
    const { signingRequestId: unresolvedReqId, sessionId: unresolvedSessionId } =
      await seedReadySigningRequest(service);
    relayerClient.submitSponsored = async () => {
      throw new RelayerSubmissionError("HTTP 409 conflict without id", {
        isAmbiguous: true,
        httpStatus: 409,
      });
    };
    await expect(
      service.submitTransaction(unresolvedReqId, {
        channel: "RELAYER",
        sessionId: unresolvedSessionId,
      }),
    ).rejects.toThrow(RelayerSubmissionError);

    const afterUnresolvedMetrics = await getRelayerOperationalMetrics(conn.db);
    expect(afterUnresolvedMetrics.counters.relayer_submission_ambiguous_total).toBe(
      afterCleanMetrics.counters.relayer_submission_ambiguous_total + 1,
    );
    expect(afterUnresolvedMetrics.counters.relayer_duplicate_conflict_total).toBe(
      afterCleanMetrics.counters.relayer_duplicate_conflict_total + 1,
    );

    // 3. Logger records warning when metrics DB fails without throwing
    const brokenDb = {
      insert: () => {
        throw new Error("Simulated metrics DB error");
      },
    } as unknown as DatabaseConnection["db"];
    await incrementRelayerMetrics(brokenDb, { relayer_duplicate_conflict_total: 1 }, testLogger);
    expect(warnings).toHaveLength(1);
    expect(warnings[0]?.msg).toContain("Failed to persist cross-process relayer metric");
  });
});
