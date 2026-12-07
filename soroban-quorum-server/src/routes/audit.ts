import type { FastifyPluginAsync } from "fastify";
import { ValidationError } from "../shared/errors.js";
import { listAuditEventsQuerySchema } from "../shared/schemas.js";
import type { CoSigningService } from "../services/co-signing-service.js";

export function createAuditRoutes(service: CoSigningService): FastifyPluginAsync {
  return async (fastifyInstance) => {
    fastifyInstance.get("/v1/audit", async (request) => {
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
