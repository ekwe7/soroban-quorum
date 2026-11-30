import { and, eq, inArray, lte } from "drizzle-orm";
import type pino from "pino";
import {
  appendAuditEvent,
  signingRequests,
  signingSessions,
  smartAccounts,
  type QuorumDb,
} from "../database/index.js";
import type { StellarRpcClient } from "../integrations/stellar/index.js";

export interface WorkerTickResult {
  latestLedger: number;
  expiredRequestIds: string[];
  invalidatedRequestIds: string[];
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

  return { latestLedger, expiredRequestIds, invalidatedRequestIds };
}
