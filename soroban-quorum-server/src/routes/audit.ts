import type { FastifyPluginAsync, preHandlerAsyncHookHandler } from "fastify";
import { ValidationError } from "../shared/errors.js";
import { listAuditEventsQuerySchema } from "../shared/schemas.js";
import type { CoSigningService } from "../services/co-signing-service.js";

export function createAuditRoutes(
  service: CoSigningService,
  operatorAuthHook: preHandlerAsyncHookHandler,
): FastifyPluginAsync {
  return async (fastifyInstance) => {
    fastifyInstance.get("/v1/audit", { preHandler: operatorAuthHook }, async (request) => {
      const parsedQuery = listAuditEventsQuerySchema.safeParse(request.query);
      if (!parsedQuery.success) {
        throw new ValidationError("Invalid audit feed query parameters", {
          issues: parsedQuery.error.issues,
        });
      }
      return service.listAuditEvents(parsedQuery.data);
    });
  };
}
