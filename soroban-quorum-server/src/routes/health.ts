import type { FastifyPluginAsync, preHandlerHookHandler } from "fastify";
import { sql } from "drizzle-orm";
import type { QuorumConfig } from "../config/index.js";
import type { QuorumDb } from "../database/index.js";
import type { StellarRpcClient } from "../integrations/stellar/index.js";
import { formatPrometheusMetrics, getRelayerOperationalMetrics } from "../modules/metrics/index.js";
import type { PublicRuntimeConfigDto } from "../shared/types.js";

/**
 * Strips embedded HTTP userinfo, query parameters, and URL fragments from an RPC URL
 * so provider credentials or API tokens never leak through public diagnostics.
 */
export function sanitizePublicRpcUrl(rawServiceUrl: string): string {
  try {
    const parsedServiceUrl = new URL(rawServiceUrl);
    parsedServiceUrl.username = "";
    parsedServiceUrl.password = "";
    parsedServiceUrl.search = "";
    parsedServiceUrl.hash = "";

    const baseWithoutQueryOrHash = rawServiceUrl.split(/[?#]/)[0] ?? "";
    if (parsedServiceUrl.pathname === "/" && !baseWithoutQueryOrHash.endsWith("/")) {
      return parsedServiceUrl.origin;
    }
    return `${parsedServiceUrl.origin}${parsedServiceUrl.pathname}`;
  } catch {
    return "[INVALID_RPC_URL]";
  }
}

/**
 * Maps internal coordinator configuration into the strictly allow-listed public DTO
 * without spreading or blacklisting sensitive runtime fields.
 */
export function buildPublicRuntimeConfig(runtimeConfig: QuorumConfig): PublicRuntimeConfigDto {
  return {
    networkPassphrase: runtimeConfig.stellarNetworkPassphrase,
    sorobanRpcUrl: sanitizePublicRpcUrl(runtimeConfig.sorobanRpcUrl),
    webauthnRpId: runtimeConfig.webauthnRpId,
    authExpirationMinBufferLedgers: runtimeConfig.authExpirationMinBufferLedgers,
    relayerConfigured: Boolean(runtimeConfig.relayerUrl),
    authRequired: Boolean(runtimeConfig.operatorApiToken),
  };
}

export function createHealthRoutes(dependencies: {
  config: QuorumConfig;
  db: QuorumDb;
  rpcClient: StellarRpcClient;
  operatorAuthHook?: preHandlerHookHandler;
}): FastifyPluginAsync {
  return async (fastifyApplication) => {
    fastifyApplication.get("/health", async () => ({
      status: "ok",
      service: "soroban-quorum-api",
      timestamp: new Date().toISOString(),
    }));

    fastifyApplication.get("/ready", async (_request, reply) => {
      try {
        await dependencies.db.execute(sql`SELECT 1`);
        const latestLedgerSequence = await dependencies.rpcClient.getLatestLedgerSequence();
        return {
          status: "ready",
          database: "ok",
          rpcLatestLedger: latestLedgerSequence,
        };
      } catch (readinessError) {
        reply.status(503);
        return {
          status: "not_ready",
          error: readinessError instanceof Error ? readinessError.message : String(readinessError),
        };
      }
    });

    fastifyApplication.get("/v1/config", async (): Promise<PublicRuntimeConfigDto> => {
      return buildPublicRuntimeConfig(dependencies.config);
    });

    fastifyApplication.get(
      "/v1/metrics",
      dependencies.operatorAuthHook ? { preHandler: dependencies.operatorAuthHook } : {},
      async (request, reply) => {
        const snapshot = await getRelayerOperationalMetrics(dependencies.db);
        const acceptHeader = String(request.headers.accept ?? "");
        if (acceptHeader.includes("text/plain")) {
          return reply
            .type("text/plain; version=0.0.4; charset=utf-8")
            .send(formatPrometheusMetrics(snapshot));
        }
        return snapshot;
      },
    );
  };
}
