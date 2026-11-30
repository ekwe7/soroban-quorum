import path from "node:path";
import { fileURLToPath } from "node:url";
import { and, eq, inArray, lte } from "drizzle-orm";
import pino from "pino";
import { loadConfig, redactConfigForLogs } from "@soroban-quorum/config";
import {
  appendAuditEvent,
  createDatabase,
  signingRequests,
  signingSessions,
  smartAccounts,
  type QuorumDb,
} from "@soroban-quorum/database";
import { StellarRpcClient } from "@soroban-quorum/stellar";

export interface WorkerTickResult {
  latestLedger: number;
  expiredRequestIds: string[];
  invalidatedRequestIds: string[];
}

/**
 * Idempotent background worker tick:
 * 1. Marks OPEN/READY requests whose `minExpirationLedger <= latestLedger` as EXPIRED.
 * 2. Verifies registered SmartAccount live WASM hashes via RPC; if an account upgrades
 *    to a different `authDigestScheme` while requests are open, invalidates affected requests.
 */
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

  // Check for WASM hash / authDigestScheme upgrades on accounts that have active requests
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

async function main() {
  const config = loadConfig();
  const logger = pino({ level: config.logLevel });
  const { pool, db } = createDatabase(config.databaseUrl);
  const rpcClient = new StellarRpcClient(config.sorobanRpcUrl, config.stellarNetworkPassphrase);

  logger.info(
    { config: redactConfigForLogs(config) },
    "Soroban Quorum worker started",
  );

  let running = true;
  const shutdown = async () => {
    running = false;
    await pool.end();
    process.exit(0);
  };
  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);

  do {
    try {
      const res = await runWorkerTick({ db, rpcClient, logger });
      logger.info(res, "Worker tick complete");
    } catch (err) {
      logger.error({ err: err instanceof Error ? err.message : String(err) }, "Worker tick failed");
    }
    if (config.workerRunOnce) break;
    await new Promise((resolve) => setTimeout(resolve, config.workerPollIntervalMs));
  } while (running);

  await pool.end();
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  main().catch((err) => {
    console.error("Worker crashed:", err);
    process.exit(1);
  });
}
