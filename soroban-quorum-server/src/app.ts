import Fastify, { type FastifyInstance } from "fastify";
import cors from "@fastify/cors";
import { redactConfigForLogs, type QuorumConfig } from "./config/index.js";
import type { QuorumDb } from "./database/index.js";
import { QuorumError } from "./shared/errors.js";
import type { StellarRpcClient } from "./integrations/stellar/index.js";
import type { OpenZeppelinRelayerClient } from "./integrations/openzeppelin/index.js";
import { createHealthRoutes } from "./routes/health.js";
import { createSmartAccountRoutes } from "./routes/smart-accounts.js";
import { createSigningRequestRoutes } from "./routes/signing-requests.js";
import { createAuditRoutes } from "./routes/audit.js";
import { LOG_REDACT_PATHS } from "./worker.js";
import { createOperatorAuthHook } from "./middleware/auth.js";
import { createRateLimitHook } from "./middleware/rate-limit.js";
import { CoSigningService } from "./services/co-signing-service.js";

export interface BuildAppOptions {
  config: QuorumConfig;
  db: QuorumDb;
  rpcClient: StellarRpcClient;
  relayerClient?: OpenZeppelinRelayerClient;
}

export async function buildApp(opts: BuildAppOptions): Promise<FastifyInstance> {
  const app = Fastify({
    bodyLimit: opts.config.bodyLimitBytes,
    trustProxy: opts.config.trustProxy,
    logger: {
      level: opts.config.logLevel,
      redact: LOG_REDACT_PATHS,
    },
  });

  app.addHook("onRequest", createRateLimitHook(opts.config));

  app.addHook("onSend", async (request, reply) => {
    reply.header("X-Content-Type-Options", "nosniff");
    reply.header("X-Frame-Options", "DENY");
    reply.header("Referrer-Policy", "no-referrer");
    const requestPath = request.url.split("?")[0] ?? request.url;
    if (requestPath.startsWith("/v1/")) {
      reply.header("Cache-Control", "no-store");
    }
  });

  await app.register(cors, {
    origin:
      opts.config.corsOrigins.length === 1 && opts.config.corsOrigins[0] === "*"
        ? true
        : opts.config.corsOrigins,
  });

  app.setErrorHandler((error, _req, reply) => {
    if (error instanceof QuorumError) {
      return reply.status(error.statusCode).send({
        error: {
          code: error.code,
          message: error.message,
          details: error.details,
        },
      });
    }

    const status = (error as { statusCode?: number }).statusCode ?? 500;
    const msg = error instanceof Error ? error.message : String(error);
    app.log.error({ err: error }, "Unhandled API error");
    return reply.status(status).send({
      error: {
        code: "INTERNAL_ERROR",
        message: status >= 500 ? "Internal server error" : msg,
      },
    });
  });

  const service = new CoSigningService({
    config: opts.config,
    db: opts.db,
    rpcClient: opts.rpcClient,
    relayerClient: opts.relayerClient,
    logger: app.log,
  });

  const operatorAuthHook = createOperatorAuthHook(opts.config);

  await app.register(
    createHealthRoutes({
      config: opts.config,
      db: opts.db,
      rpcClient: opts.rpcClient,
      operatorAuthHook,
    }),
  );
  await app.register(createSmartAccountRoutes(service, operatorAuthHook));
  await app.register(createSigningRequestRoutes(service, operatorAuthHook));
  await app.register(createAuditRoutes(service, operatorAuthHook));

  app.log.debug({ config: redactConfigForLogs(opts.config) }, "Soroban Quorum API initialized");
  return app;
}
