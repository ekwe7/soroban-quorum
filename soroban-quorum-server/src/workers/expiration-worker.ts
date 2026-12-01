import { and, desc, eq, inArray, lte } from "drizzle-orm";
import type pino from "pino";
import {
  appendAuditEvent,
  signingRequests,
  signingSessions,
  smartAccounts,
  transactionAttempts,
  type QuorumDb,
} from "../database/index.js";
import type { StellarRpcClient, TransactionLookupOutcome } from "../integrations/stellar/index.js";

export interface WorkerTickResult {
  latestLedger: number;
  expiredRequestIds: string[];
  invalidatedRequestIds: string[];
  reconciledExecutedRequestIds: string[];
  reconciledFailedRequestIds: string[];
}

interface ResolvedAttemptTransition {
  attemptStatus: "SUCCESS" | "FAILED";
  requestStatus: "EXECUTED" | "FAILED";
  ledgerNumber: number | null;
  errorMessage: string | null;
}

/**
 * Resolves whether a polled transaction outcome triggers a terminal database transition,
 * or returns null if the transaction is still pending prior to minExpirationLedger.
 */
function resolveAttemptTransition(params: {
  lookupOutcome: TransactionLookupOutcome;
  transactionHash: string;
  latestLedger: number;
  minExpirationLedger: number;
}): ResolvedAttemptTransition | null {
  if (params.lookupOutcome.status === "SUCCESS") {
    return {
      attemptStatus: "SUCCESS",
      requestStatus: "EXECUTED",
      ledgerNumber: params.lookupOutcome.ledgerNumber,
      errorMessage: null,
    };
  }

  if (params.lookupOutcome.status === "FAILED") {
    return {
      attemptStatus: "FAILED",
      requestStatus: "FAILED",
      ledgerNumber: params.lookupOutcome.ledgerNumber,
      errorMessage: params.lookupOutcome.errorMessage ?? "Transaction execution FAILED on-chain",
    };
  }

  if (params.latestLedger < params.minExpirationLedger) {
    return null;
  }

  return {
    attemptStatus: "FAILED",
    requestStatus: "FAILED",
    ledgerNumber: null,
    errorMessage: `Submitted transaction ${params.transactionHash} not found on-chain at ledger ${params.latestLedger} (authorization expired at ledger ${params.minExpirationLedger})`,
  };
}

/**
 * Polls SUBMITTED signing requests with non-null txHash values outside database locks and
 * commits terminal EXECUTED or FAILED outcomes under FOR UPDATE idempotency guards.
 */
async function reconcileSubmittedRequests(params: {
  db: QuorumDb;
  rpcClient: StellarRpcClient;
  latestLedger: number;
  logger?: pino.Logger;
}): Promise<{
  reconciledExecutedRequestIds: string[];
  reconciledFailedRequestIds: string[];
}> {
  const reconciledExecutedRequestIds: string[] = [];
  const reconciledFailedRequestIds: string[] = [];

  const submittedRequests = await params.db
    .select()
    .from(signingRequests)
    .where(eq(signingRequests.status, "SUBMITTED"));

  for (const submittedRequest of submittedRequests) {
    const [latestAttempt] = await params.db
      .select()
      .from(transactionAttempts)
      .where(eq(transactionAttempts.signingRequestId, submittedRequest.id))
      .orderBy(desc(transactionAttempts.createdAt))
      .limit(1);

    const trimmedTxHash = latestAttempt?.txHash?.trim() ?? "";
    if (
      !latestAttempt ||
      (latestAttempt.status !== "SUBMITTED" && latestAttempt.status !== "TIMEOUT") ||
      trimmedTxHash.length === 0
    ) {
      continue;
    }

    let lookupOutcome: TransactionLookupOutcome;
    try {
      lookupOutcome = await params.rpcClient.getTransactionOutcome(trimmedTxHash);
    } catch (lookupError) {
      params.logger?.warn(
        {
          signingRequestId: submittedRequest.id,
          attemptId: latestAttempt.id,
          txHash: trimmedTxHash,
          error: lookupError instanceof Error ? lookupError.message : String(lookupError),
        },
        "Failed to poll submitted transaction outcome",
      );
      continue;
    }

    const resolvedTransition = resolveAttemptTransition({
      lookupOutcome,
      transactionHash: trimmedTxHash,
      latestLedger: params.latestLedger,
      minExpirationLedger: submittedRequest.minExpirationLedger,
    });
    if (!resolvedTransition) {
      continue;
    }

    const didReconcile = await params.db.transaction(async (databaseTransaction) => {
      const [lockedRequest] = await databaseTransaction
        .select()
        .from(signingRequests)
        .where(eq(signingRequests.id, submittedRequest.id))
        .for("update")
        .limit(1);

      if (!lockedRequest || lockedRequest.status !== "SUBMITTED") {
        return false;
      }

      const reconciliationTimestamp = new Date();
      await databaseTransaction
        .update(transactionAttempts)
        .set({
          status: resolvedTransition.attemptStatus,
          ledgerNumber: resolvedTransition.ledgerNumber,
          errorMessage: resolvedTransition.errorMessage,
          updatedAt: reconciliationTimestamp,
        })
        .where(eq(transactionAttempts.id, latestAttempt.id));

      await databaseTransaction
        .update(signingRequests)
        .set({
          status: resolvedTransition.requestStatus,
          updatedAt: reconciliationTimestamp,
        })
        .where(eq(signingRequests.id, submittedRequest.id));

      if (resolvedTransition.requestStatus === "EXECUTED") {
        if (latestAttempt.sessionId) {
          await databaseTransaction
            .update(signingSessions)
            .set({
              status: "COMPLETED",
              closedAt: reconciliationTimestamp,
              updatedAt: reconciliationTimestamp,
            })
            .where(
              and(
                eq(signingSessions.id, latestAttempt.sessionId),
                eq(signingSessions.status, "ACTIVE"),
              ),
            );
        }

        await databaseTransaction
          .update(signingSessions)
          .set({
            status: "CLOSED",
            closedAt: reconciliationTimestamp,
            updatedAt: reconciliationTimestamp,
          })
          .where(
            and(
              eq(signingSessions.signingRequestId, submittedRequest.id),
              eq(signingSessions.status, "ACTIVE"),
            ),
          );
      }

      await appendAuditEvent(databaseTransaction, {
        entityType: "SIGNING_REQUEST",
        entityId: submittedRequest.id,
        eventType:
          resolvedTransition.requestStatus === "EXECUTED"
            ? "SIGNING_REQUEST_RECONCILED_EXECUTED"
            : "SIGNING_REQUEST_RECONCILED_FAILED",
        actor: "worker",
        payload: {
          attemptId: latestAttempt.id,
          txHash: trimmedTxHash,
          submissionChannel: latestAttempt.submissionChannel,
          previousAttemptStatus: latestAttempt.status,
          ledgerNumber: resolvedTransition.ledgerNumber,
          errorMessage: resolvedTransition.errorMessage,
          latestLedger: params.latestLedger,
        },
      });

      return true;
    });

    if (didReconcile) {
      if (resolvedTransition.requestStatus === "EXECUTED") {
        reconciledExecutedRequestIds.push(submittedRequest.id);
      } else {
        reconciledFailedRequestIds.push(submittedRequest.id);
      }
    }
  }

  return { reconciledExecutedRequestIds, reconciledFailedRequestIds };
}

export async function runWorkerTick(deps: {
  db: QuorumDb;
  rpcClient: StellarRpcClient;
  logger?: pino.Logger;
}): Promise<WorkerTickResult> {
  const latestLedger = await deps.rpcClient.getLatestLedgerSequence();
  const expiredRequestIds: string[] = [];
  const invalidatedRequestIds: string[] = [];

  await deps.db.transaction(async (tx) => {
    const expiredRows = await tx
      .select()
      .from(signingRequests)
      .where(
        and(
          inArray(signingRequests.status, ["OPEN", "READY"]),
          lte(signingRequests.minExpirationLedger, latestLedger),
        ),
      )
      .for("update", { skipLocked: true });

    const now = new Date();
    for (const row of expiredRows) {
      await tx
        .update(signingRequests)
        .set({ status: "EXPIRED", updatedAt: now })
        .where(eq(signingRequests.id, row.id));

      await tx
        .update(signingSessions)
        .set({ status: "EXPIRED", closedAt: now, updatedAt: now })
        .where(
          and(
            eq(signingSessions.signingRequestId, row.id),
            eq(signingSessions.status, "ACTIVE"),
          ),
        );

      await appendAuditEvent(tx, {
        entityType: "SIGNING_REQUEST",
        entityId: row.id,
        eventType: "SIGNING_REQUEST_EXPIRED",
        actor: "worker",
        payload: {
          minExpirationLedger: row.minExpirationLedger,
          latestLedger,
        },
      });
      expiredRequestIds.push(row.id);
    }
  });

  const accounts = await deps.db.select().from(smartAccounts);
  for (const acc of accounts) {
    try {
      const live = await deps.rpcClient.getContractWasmHash(acc.contractId);
      if (!live.wasmHashHex || live.wasmHashHex === acc.currentWasmHash) {
        continue;
      }

      const schemeChanged =
        live.inferredScheme !== null && live.inferredScheme !== acc.authDigestScheme;

      await deps.db.transaction(async (tx) => {
        const now = new Date();
        await tx
          .update(smartAccounts)
          .set({
            currentWasmHash: live.wasmHashHex,
            authDigestScheme:
              schemeChanged && live.inferredScheme ? live.inferredScheme : acc.authDigestScheme,
            updatedAt: now,
          })
          .where(eq(smartAccounts.id, acc.id));

        await appendAuditEvent(tx, {
          entityType: "SMART_ACCOUNT",
          entityId: acc.id,
          eventType: "SMART_ACCOUNT_WASM_CHANGED",
          actor: "worker",
          payload: {
            previousWasmHash: acc.currentWasmHash,
            newWasmHash: live.wasmHashHex,
            previousScheme: acc.authDigestScheme,
            newScheme: live.inferredScheme ?? acc.authDigestScheme,
          },
        });

        if (schemeChanged) {
          const openRows = await tx
            .select()
            .from(signingRequests)
            .where(
              and(
                eq(signingRequests.smartAccountId, acc.id),
                inArray(signingRequests.status, ["OPEN", "READY"]),
              ),
            )
            .for("update");

          for (const reqRow of openRows) {
            await tx
              .update(signingRequests)
              .set({ status: "INVALIDATED", updatedAt: now })
              .where(eq(signingRequests.id, reqRow.id));

            await tx
              .update(signingSessions)
              .set({ status: "CLOSED", closedAt: now, updatedAt: now })
              .where(
                and(
                  eq(signingSessions.signingRequestId, reqRow.id),
                  eq(signingSessions.status, "ACTIVE"),
                ),
              );

            await appendAuditEvent(tx, {
              entityType: "SIGNING_REQUEST",
              entityId: reqRow.id,
              eventType: "SIGNING_REQUEST_INVALIDATED_SCHEME_DRIFT",
              actor: "worker",
              payload: {
                previousScheme: acc.authDigestScheme,
                newScheme: live.inferredScheme,
                newWasmHash: live.wasmHashHex,
              },
            });
            invalidatedRequestIds.push(reqRow.id);
          }
        }
      });
    } catch (err) {
      deps.logger?.warn(
        { contractId: acc.contractId, err: err instanceof Error ? err.message : String(err) },
        "Failed live WASM inspection for smart account",
      );
    }
  }

  const { reconciledExecutedRequestIds, reconciledFailedRequestIds } =
    await reconcileSubmittedRequests({
      db: deps.db,
      rpcClient: deps.rpcClient,
      latestLedger,
      logger: deps.logger,
    });

  return {
    latestLedger,
    expiredRequestIds,
    invalidatedRequestIds,
    reconciledExecutedRequestIds,
    reconciledFailedRequestIds,
  };
}
