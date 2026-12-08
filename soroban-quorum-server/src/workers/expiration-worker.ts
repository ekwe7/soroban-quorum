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
import {
  OpenZeppelinRelayerClient,
  RelayerSubmissionError,
} from "../integrations/openzeppelin/index.js";
import type { AuthDigestScheme } from "../shared/types.js";

export interface WorkerTickResult {
  latestLedger: number;
  expiredRequestIds: string[];
  invalidatedRequestIds: string[];
  reconciledExecutedRequestIds: string[];
  reconciledFailedRequestIds: string[];
}

export type WasmDriftInvalidationReason =
  "KNOWN_SCHEME_CHANGE" | "UNKNOWN_WASM_UPGRADE" | "SCHEME_OVERRIDE_RECONFIRM_REQUIRED";

export interface AccountWasmDriftEvaluation {
  shouldUpdateAccount: boolean;
  isInitialWasmBaseline: boolean;
  wasmHashChanged: boolean;
  knownSchemeChanged: boolean;
  upgradedToUnknownWasm: boolean;
  overrideRequiresReconfirmation: boolean;
  shouldInvalidateOpenRequests: boolean;
  invalidationReason: WasmDriftInvalidationReason | null;
  nextAuthDigestScheme: AuthDigestScheme;
}

/**
 * Evaluates live contract WASM inspection results against stored SmartAccount metadata.
 * Hydrates null initial baselines safely without spurious invalidation on override accounts,
 * while conservatively invalidating open/ready requests on unknown WASM upgrades,
 * known digest scheme changes, or any WASM upgrade while schemeOverride is enabled.
 */
export function evaluateAccountWasmDrift(
  accountRow: Pick<
    typeof smartAccounts.$inferSelect,
    "currentWasmHash" | "authDigestScheme" | "schemeOverride"
  >,
  liveInspection: {
    wasmHashHex: string | null;
    inferredScheme: AuthDigestScheme | null;
  },
): AccountWasmDriftEvaluation {
  if (!liveInspection.wasmHashHex || liveInspection.wasmHashHex === accountRow.currentWasmHash) {
    return {
      shouldUpdateAccount: false,
      isInitialWasmBaseline: false,
      wasmHashChanged: false,
      knownSchemeChanged: false,
      upgradedToUnknownWasm: false,
      overrideRequiresReconfirmation: false,
      shouldInvalidateOpenRequests: false,
      invalidationReason: null,
      nextAuthDigestScheme: accountRow.authDigestScheme,
    };
  }

  const isInitialWasmBaseline = accountRow.currentWasmHash === null;
  const wasmHashChanged = !isInitialWasmBaseline;
  const knownSchemeChanged =
    liveInspection.inferredScheme !== null &&
    liveInspection.inferredScheme !== accountRow.authDigestScheme;
  const upgradedToUnknownWasm = wasmHashChanged && liveInspection.inferredScheme === null;
  const overrideRequiresReconfirmation = wasmHashChanged && accountRow.schemeOverride;

  if (isInitialWasmBaseline) {
    const shouldInvalidateOpenRequests = !accountRow.schemeOverride && knownSchemeChanged;
    const nextAuthDigestScheme =
      shouldInvalidateOpenRequests && liveInspection.inferredScheme
        ? liveInspection.inferredScheme
        : accountRow.authDigestScheme;

    return {
      shouldUpdateAccount: true,
      isInitialWasmBaseline,
      wasmHashChanged,
      knownSchemeChanged,
      upgradedToUnknownWasm,
      overrideRequiresReconfirmation,
      shouldInvalidateOpenRequests,
      invalidationReason: shouldInvalidateOpenRequests ? "KNOWN_SCHEME_CHANGE" : null,
      nextAuthDigestScheme,
    };
  }

  const shouldInvalidateOpenRequests =
    knownSchemeChanged || upgradedToUnknownWasm || overrideRequiresReconfirmation;

  let invalidationReason: WasmDriftInvalidationReason | null = null;
  if (upgradedToUnknownWasm) {
    invalidationReason = "UNKNOWN_WASM_UPGRADE";
  } else if (knownSchemeChanged) {
    invalidationReason = "KNOWN_SCHEME_CHANGE";
  } else if (overrideRequiresReconfirmation) {
    invalidationReason = "SCHEME_OVERRIDE_RECONFIRM_REQUIRED";
  }

  const nextAuthDigestScheme =
    knownSchemeChanged && liveInspection.inferredScheme
      ? liveInspection.inferredScheme
      : accountRow.authDigestScheme;

  return {
    shouldUpdateAccount: true,
    isInitialWasmBaseline,
    wasmHashChanged,
    knownSchemeChanged,
    upgradedToUnknownWasm,
    overrideRequiresReconfirmation,
    shouldInvalidateOpenRequests,
    invalidationReason,
    nextAuthDigestScheme,
  };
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
 * Records non-terminal relayer polling evidence only while the attempt remains in an active
 * (`SUBMITTED` or `TIMEOUT`) state so concurrent terminal reconciliations cannot be clobbered.
 */
export async function persistPendingRelayerCheck(params: {
  db: QuorumDb;
  attemptId: string;
  relayerStatus: string;
  resolvedTxHash?: string;
  now?: Date;
}): Promise<boolean> {
  const checkTimestamp = params.now ?? new Date();
  const updatedRows = await params.db
    .update(transactionAttempts)
    .set({
      ...(params.resolvedTxHash ? { txHash: params.resolvedTxHash } : {}),
      lastRelayerStatus: params.relayerStatus,
      lastReconciledAt: checkTimestamp,
      updatedAt: checkTimestamp,
    })
    .where(
      and(
        eq(transactionAttempts.id, params.attemptId),
        inArray(transactionAttempts.status, ["SUBMITTED", "TIMEOUT"]),
      ),
    )
    .returning({ id: transactionAttempts.id });
  return updatedRows.length > 0;
}

/**
 * Polls SUBMITTED signing requests with non-null txHash values outside database locks and
 * commits terminal EXECUTED or FAILED outcomes under FOR UPDATE idempotency guards.
 */
async function reconcileSubmittedRequests(params: {
  db: QuorumDb;
  rpcClient: StellarRpcClient;
  relayerClient?: OpenZeppelinRelayerClient;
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
    const trimmedRelayerTxId = latestAttempt?.relayerTransactionId?.trim() ?? "";
    const trimmedIdempotencyKey = latestAttempt?.idempotencyKey?.trim() ?? "";
    let relayerPollIdentifier = trimmedRelayerTxId || trimmedTxHash;
    const isRelayerAttempt = latestAttempt?.submissionChannel === "RELAYER";
    const hasAttemptAuthXdrs =
      Array.isArray(latestAttempt?.assembledAuthXdrs) && latestAttempt.assembledAuthXdrs.length > 0;
    const canIdempotentRecover =
      isRelayerAttempt &&
      Boolean(params.relayerClient) &&
      relayerPollIdentifier.length === 0 &&
      trimmedIdempotencyKey.length > 0 &&
      (hasAttemptAuthXdrs || Boolean(latestAttempt?.sessionId));

    if (
      !latestAttempt ||
      (latestAttempt.status !== "SUBMITTED" && latestAttempt.status !== "TIMEOUT") ||
      (isRelayerAttempt
        ? relayerPollIdentifier.length === 0 && !canIdempotentRecover
        : trimmedTxHash.length === 0)
    ) {
      continue;
    }

    let lookupOutcome: TransactionLookupOutcome;
    let resolvedTxHash = trimmedTxHash;
    let reconciledRelayerStatus: string | null = null;
    let recoveredRelayerTxId: string | null = null;
    try {
      if (isRelayerAttempt && params.relayerClient && relayerPollIdentifier.length === 0) {
        // Crash/timeout recovery before relayerTransactionId was persisted: re-submit idempotently
        // using the persisted idempotencyKey and durable attempt auth XDRs (falling back to session XDRs for legacy rows).
        let authXdrs: string[] | null = hasAttemptAuthXdrs
          ? (latestAttempt.assembledAuthXdrs as string[])
          : null;
        if (!authXdrs && latestAttempt.sessionId) {
          const [sessionRow] = await params.db
            .select({ lastAssembledAuthXdrs: signingSessions.lastAssembledAuthXdrs })
            .from(signingSessions)
            .where(eq(signingSessions.id, latestAttempt.sessionId))
            .limit(1);
          authXdrs = Array.isArray(sessionRow?.lastAssembledAuthXdrs)
            ? (sessionRow.lastAssembledAuthXdrs as string[])
            : null;
        }
        if (!authXdrs || authXdrs.length === 0) {
          continue;
        }
        try {
          const recovered = await params.relayerClient.submitSponsored({
            func: submittedRequest.hostFunctionXdr,
            auth: authXdrs,
            idempotencyKey: trimmedIdempotencyKey,
            correlationId: latestAttempt.id,
          });
          recoveredRelayerTxId = recovered.relayerTransactionId;
          relayerPollIdentifier = recovered.relayerTransactionId;
          reconciledRelayerStatus = recovered.rawStatus || recovered.status;
          if (recovered.txHash) {
            resolvedTxHash = recovered.txHash;
          }
          if (recovered.status === "CONFIRMED") {
            lookupOutcome = { status: "SUCCESS", ledgerNumber: null };
          } else if (recovered.status === "FAILED") {
            lookupOutcome = {
              status: "FAILED",
              ledgerNumber: null,
              errorMessage: "Relayer FAILED",
            };
          } else {
            lookupOutcome = { status: "NOT_FOUND", ledgerNumber: null };
          }
        } catch (recoveryError) {
          if (recoveryError instanceof RelayerSubmissionError && !recoveryError.isAmbiguous) {
            reconciledRelayerStatus = "rejected";
            lookupOutcome = {
              status: "FAILED",
              ledgerNumber: null,
              errorMessage: recoveryError.message,
            };
          } else {
            throw recoveryError;
          }
        }
      } else if (isRelayerAttempt && params.relayerClient) {
        const relayerStatus = await params.relayerClient.getTransactionStatus(
          relayerPollIdentifier,
          { correlationId: latestAttempt.id },
        );
        reconciledRelayerStatus = relayerStatus.rawStatus || relayerStatus.status;
        const relayerResolvedHash = relayerStatus.txHash?.trim();
        if (relayerResolvedHash) {
          resolvedTxHash = relayerResolvedHash;
        }
        if (relayerStatus.status === "CONFIRMED") {
          lookupOutcome = {
            status: "SUCCESS",
            ledgerNumber: relayerStatus.ledgerNumber ?? null,
          };
        } else if (relayerStatus.status === "FAILED") {
          lookupOutcome = {
            status: "FAILED",
            ledgerNumber: relayerStatus.ledgerNumber ?? null,
            errorMessage: relayerStatus.errorMessage ?? "Relayer transaction FAILED",
          };
        } else {
          // PENDING, PROCESSING, and UNKNOWN keep polling without destructive FAILED transition.
          lookupOutcome = {
            status: "NOT_FOUND",
            ledgerNumber: relayerStatus.ledgerNumber ?? null,
          };
        }
      } else {
        lookupOutcome = await params.rpcClient.getTransactionOutcome(trimmedTxHash);
      }
    } catch (lookupError) {
      params.logger?.warn(
        {
          signingRequestId: submittedRequest.id,
          attemptId: latestAttempt.id,
          txHash: trimmedTxHash,
          submissionChannel: latestAttempt.submissionChannel,
          error: lookupError instanceof Error ? lookupError.message : String(lookupError),
        },
        "Failed to poll submitted transaction outcome",
      );
      continue;
    }

    const resolvedTransition = resolveAttemptTransition({
      lookupOutcome,
      transactionHash: resolvedTxHash || relayerPollIdentifier,
      latestLedger: params.latestLedger,
      minExpirationLedger: submittedRequest.minExpirationLedger,
    });
    if (!resolvedTransition) {
      if (isRelayerAttempt && (reconciledRelayerStatus || recoveredRelayerTxId)) {
        if (recoveredRelayerTxId) {
          const checkTimestamp = new Date();
          await params.db
            .update(transactionAttempts)
            .set({
              relayerTransactionId: recoveredRelayerTxId,
              ...(resolvedTxHash ? { txHash: resolvedTxHash } : {}),
              status: "SUBMITTED",
              lastRelayerStatus: reconciledRelayerStatus ?? "pending",
              lastReconciledAt: checkTimestamp,
              updatedAt: checkTimestamp,
            })
            .where(
              and(
                eq(transactionAttempts.id, latestAttempt.id),
                inArray(transactionAttempts.status, ["SUBMITTED", "TIMEOUT"]),
              ),
            );
        } else if (reconciledRelayerStatus) {
          await persistPendingRelayerCheck({
            db: params.db,
            attemptId: latestAttempt.id,
            relayerStatus: reconciledRelayerStatus,
            resolvedTxHash: resolvedTxHash || undefined,
          });
        }
      }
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
          ...(recoveredRelayerTxId ? { relayerTransactionId: recoveredRelayerTxId } : {}),
          txHash: resolvedTxHash || null,
          ...(reconciledRelayerStatus
            ? {
                lastRelayerStatus: reconciledRelayerStatus,
                lastReconciledAt: reconciliationTimestamp,
              }
            : {}),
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
          txHash: resolvedTxHash,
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
  relayerClient?: OpenZeppelinRelayerClient;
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
          and(eq(signingSessions.signingRequestId, row.id), eq(signingSessions.status, "ACTIVE")),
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

  const registeredAccounts = await deps.db.select().from(smartAccounts);
  for (const accountRow of registeredAccounts) {
    try {
      const liveInspection = await deps.rpcClient.getContractWasmHash(accountRow.contractId);
      const driftEvaluation = evaluateAccountWasmDrift(accountRow, liveInspection);
      if (!driftEvaluation.shouldUpdateAccount || !liveInspection.wasmHashHex) {
        continue;
      }

      const observedWasmHashHex = liveInspection.wasmHashHex;
      await deps.db.transaction(async (databaseTransaction) => {
        const driftTimestamp = new Date();
        await databaseTransaction
          .update(smartAccounts)
          .set({
            currentWasmHash: observedWasmHashHex,
            authDigestScheme: driftEvaluation.nextAuthDigestScheme,
            updatedAt: driftTimestamp,
          })
          .where(eq(smartAccounts.id, accountRow.id));

        await appendAuditEvent(databaseTransaction, {
          entityType: "SMART_ACCOUNT",
          entityId: accountRow.id,
          eventType: "SMART_ACCOUNT_WASM_CHANGED",
          actor: "worker",
          payload: {
            previousWasmHash: accountRow.currentWasmHash,
            newWasmHash: observedWasmHashHex,
            previousScheme: accountRow.authDigestScheme,
            newScheme: driftEvaluation.nextAuthDigestScheme,
            wasmChanged: driftEvaluation.wasmHashChanged,
            inferredScheme: liveInspection.inferredScheme,
            schemeOverride: accountRow.schemeOverride,
            invalidatedOpenRequests: driftEvaluation.shouldInvalidateOpenRequests,
            invalidationReason: driftEvaluation.invalidationReason,
          },
        });

        if (driftEvaluation.shouldInvalidateOpenRequests) {
          const openOrReadyRequests = await databaseTransaction
            .select()
            .from(signingRequests)
            .where(
              and(
                eq(signingRequests.smartAccountId, accountRow.id),
                inArray(signingRequests.status, ["OPEN", "READY"]),
              ),
            )
            .for("update");

          for (const affectedRequest of openOrReadyRequests) {
            await databaseTransaction
              .update(signingRequests)
              .set({ status: "INVALIDATED", updatedAt: driftTimestamp })
              .where(eq(signingRequests.id, affectedRequest.id));

            await databaseTransaction
              .update(signingSessions)
              .set({ status: "CLOSED", closedAt: driftTimestamp, updatedAt: driftTimestamp })
              .where(
                and(
                  eq(signingSessions.signingRequestId, affectedRequest.id),
                  eq(signingSessions.status, "ACTIVE"),
                ),
              );

            await appendAuditEvent(databaseTransaction, {
              entityType: "SIGNING_REQUEST",
              entityId: affectedRequest.id,
              eventType: "SIGNING_REQUEST_INVALIDATED_SCHEME_DRIFT",
              actor: "worker",
              payload: {
                reason: driftEvaluation.invalidationReason,
                previousWasmHash: accountRow.currentWasmHash,
                newWasmHash: observedWasmHashHex,
                previousScheme: accountRow.authDigestScheme,
                newScheme: liveInspection.inferredScheme,
                inferredScheme: liveInspection.inferredScheme,
                schemeOverride: accountRow.schemeOverride,
              },
            });
            invalidatedRequestIds.push(affectedRequest.id);
          }
        }
      });
    } catch (inspectionError) {
      deps.logger?.warn(
        {
          contractId: accountRow.contractId,
          error:
            inspectionError instanceof Error ? inspectionError.message : String(inspectionError),
        },
        "Failed live WASM inspection for smart account",
      );
    }
  }

  const { reconciledExecutedRequestIds, reconciledFailedRequestIds } =
    await reconcileSubmittedRequests({
      db: deps.db,
      rpcClient: deps.rpcClient,
      relayerClient: deps.relayerClient,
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
