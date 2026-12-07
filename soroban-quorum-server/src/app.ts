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
import { createOperatorAuthHook } from "./middleware/auth.js";
import { CoSigningService } from "./services/co-signing-service.js";

export interface BuildAppOptions {
  config: QuorumConfig;
  db: QuorumDb;
  rpcClient: StellarRpcClient;
  relayerClient?: OpenZeppelinRelayerClient;
}

export async function buildApp(opts: BuildAppOptions): Promise<FastifyInstance> {
  const app = Fastify({
    logger: {
      level: opts.config.logLevel,
      redact: ["req.headers.authorization", "res.headers.set-cookie"],
    },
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
  });

  const operatorAuthHook = createOperatorAuthHook(opts.config);

  await app.register(
    createHealthRoutes({
      config: opts.config,
      db: opts.db,
      rpcClient: opts.rpcClient,
    }),
  );
  await app.register(createSmartAccountRoutes(service, operatorAuthHook));
  await app.register(createSigningRequestRoutes(service, operatorAuthHook));
  await app.register(createAuditRoutes(service));

  app.log.debug({ config: redactConfigForLogs(opts.config) }, "Soroban Quorum API initialized");
  return app;
}
