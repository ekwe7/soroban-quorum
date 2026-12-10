import type { FastifyPluginAsync, preHandlerAsyncHookHandler } from "fastify";
import { ValidationError } from "../shared/errors.js";
import {
  getSmartAccountQuerySchema,
  listSmartAccountsQuerySchema,
  parseUuidRouteParam,
  registerSmartAccountSchema,
  updateSmartAccountSchema,
} from "../shared/schemas.js";
import type { CoSigningService } from "../services/co-signing-service.js";

export function createSmartAccountRoutes(
  service: CoSigningService,
  operatorAuthHook: preHandlerAsyncHookHandler,
): FastifyPluginAsync {
  return async (fastifyInstance) => {
    fastifyInstance.post(
      "/v1/smart-accounts",
      { preHandler: operatorAuthHook },
      async (request, reply) => {
        const parsedPayload = registerSmartAccountSchema.safeParse(request.body);
        if (!parsedPayload.success) {
          throw new ValidationError("Invalid smart account registration payload", {
            issues: parsedPayload.error.issues,
          });
        }
        const createdAccount = await service.registerSmartAccount({
          ...parsedPayload.data,
          actor: request.operatorActor,
        });
        reply.status(201);
        return createdAccount;
      },
    );

    fastifyInstance.get("/v1/smart-accounts", { preHandler: operatorAuthHook }, async (request) => {
      const parsedQuery = listSmartAccountsQuerySchema.safeParse(request.query);
      if (!parsedQuery.success) {
        throw new ValidationError("Invalid smart accounts query parameters", {
          issues: parsedQuery.error.issues,
        });
      }
      return service.listSmartAccounts(parsedQuery.data);
    });

    fastifyInstance.get<{ Params: { id: string } }>(
      "/v1/smart-accounts/:id",
      { preHandler: operatorAuthHook },
      async (request) => {
        const smartAccountId = parseUuidRouteParam(request.params);
        const parsedQuery = getSmartAccountQuerySchema.safeParse(request.query);
        if (!parsedQuery.success) {
          throw new ValidationError("Invalid smart account detail query parameters", {
            issues: parsedQuery.error.issues,
          });
        }
        return service.getSmartAccount(smartAccountId, {
          inspectWasm: parsedQuery.data.inspectWasm,
        });
      },
    );

    fastifyInstance.patch<{ Params: { id: string } }>(
      "/v1/smart-accounts/:id",
      { preHandler: operatorAuthHook },
      async (request) => {
        const smartAccountId = parseUuidRouteParam(request.params);
        const parsedPayload = updateSmartAccountSchema.safeParse(request.body);
        if (!parsedPayload.success) {
          throw new ValidationError("Invalid smart account update payload", {
            issues: parsedPayload.error.issues,
          });
        }
        return service.updateSmartAccount(smartAccountId, {
          ...parsedPayload.data,
          actor: request.operatorActor,
        });
      },
    );
  };
}
