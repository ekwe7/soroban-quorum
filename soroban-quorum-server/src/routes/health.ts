import type { FastifyPluginAsync } from "fastify";
import { sql } from "drizzle-orm";
import type { QuorumDb } from "../database/index.js";
import type { StellarRpcClient } from "../integrations/stellar/index.js";

export function createHealthRoutes(deps: {
  db: QuorumDb;
  rpcClient: StellarRpcClient;
}): FastifyPluginAsync {
  return async (app) => {
    app.get("/health", async () => ({
      status: "ok",
      service: "soroban-quorum-api",
      timestamp: new Date().toISOString(),
    }));

    app.get("/ready", async (_req, reply) => {
      try {
        await deps.db.execute(sql`SELECT 1`);
        const latestLedger = await deps.rpcClient.getLatestLedgerSequence();
        return {
          status: "ready",
          database: "ok",
          rpcLatestLedger: latestLedger,
        };
      } catch (err) {
        reply.status(503);
        return {
          status: "not_ready",
          error: err instanceof Error ? err.message : String(err),
        };
      }
    });
  };
}
