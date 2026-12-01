import type { FastifyPluginAsync, preHandlerAsyncHookHandler } from "fastify";
import { ValidationError } from "../shared/errors.js";
import {
  assembleRequestSchema,
  createSigningRequestSchema,
  createSigningSessionSchema,
  resimulateRequestSchema,
  submitRequestSchema,
  submitSignatureSchema,
} from "../shared/schemas.js";
import type { CoSigningService } from "../services/co-signing-service.js";

export function createSigningRequestRoutes(
  service: CoSigningService,
  operatorAuthHook: preHandlerAsyncHookHandler,
): FastifyPluginAsync {
  return async (fastifyInstance) => {
    fastifyInstance.post(
      "/v1/signing-requests",
      { preHandler: operatorAuthHook },
      async (request, reply) => {
        const parsedPayload = createSigningRequestSchema.safeParse(request.body);
        if (!parsedPayload.success) {
          throw new ValidationError("Invalid signing request payload", {
            issues: parsedPayload.error.issues,
          });
        }
        const createdRequest = await service.createSigningRequest({
          ...parsedPayload.data,
          actor: request.operatorActor,
        });
        reply.status(201);
        return createdRequest;
      },
    );

    fastifyInstance.get("/v1/signing-requests", async () => ({
      requests: await service.listSigningRequests(),
    }));

    fastifyInstance.get<{ Params: { id: string } }>(
      "/v1/signing-requests/:id",
      async (request) => {
        return service.getSigningRequest(request.params.id);
      },
    );

    fastifyInstance.post<{ Params: { id: string } }>(
      "/v1/signing-requests/:id/sessions",
      { preHandler: operatorAuthHook },
      async (request, reply) => {
        const parsedPayload = createSigningSessionSchema.safeParse(request.body ?? {});
        if (!parsedPayload.success) {
          throw new ValidationError("Invalid session payload", {
            issues: parsedPayload.error.issues,
          });
        }
        const createdSession = await service.createOrGetSigningSession(
          request.params.id,
          parsedPayload.data.createdBy ?? request.operatorActor,
        );
        reply.status(201);
        return createdSession;
      },
    );

    fastifyInstance.post<{ Params: { id: string } }>(
      "/v1/signing-requests/:id/signatures",
      async (request) => {
        const parsedPayload = submitSignatureSchema.safeParse(request.body);
        if (!parsedPayload.success) {
          throw new ValidationError("Invalid signature submission payload", {
            issues: parsedPayload.error.issues,
          });
        }
        return service.submitSignature(request.params.id, parsedPayload.data);
      },
    );

    fastifyInstance.post<{ Params: { id: string } }>(
      "/v1/signing-requests/:id/assemble",
      { preHandler: operatorAuthHook },
      async (request) => {
        const parsedPayload = assembleRequestSchema.safeParse(request.body ?? {});
        if (!parsedPayload.success) {
          throw new ValidationError("Invalid assemble payload", {
            issues: parsedPayload.error.issues,
          });
        }
        return service.assembleAuthorization(
          request.params.id,
          parsedPayload.data.sessionId,
          request.operatorActor,
        );
      },
    );

    fastifyInstance.post<{ Params: { id: string } }>(
      "/v1/signing-requests/:id/resimulate",
      { preHandler: operatorAuthHook },
      async (request) => {
        const parsedPayload = resimulateRequestSchema.safeParse(request.body);
        if (!parsedPayload.success) {
          throw new ValidationError("Invalid resimulate payload", {
            issues: parsedPayload.error.issues,
          });
        }
        return service.resimulateTransaction(request.params.id, parsedPayload.data);
      },
    );

    fastifyInstance.post<{ Params: { id: string } }>(
      "/v1/signing-requests/:id/submit",
      { preHandler: operatorAuthHook },
      async (request) => {
        const parsedPayload = submitRequestSchema.safeParse(request.body);
        if (!parsedPayload.success) {
          throw new ValidationError("Invalid submit payload", {
            issues: parsedPayload.error.issues,
          });
        }
        return service.submitTransaction(request.params.id, parsedPayload.data);
      },
    );

    fastifyInstance.get<{ Params: { id: string } }>(
      "/v1/signing-requests/:id/audit",
      async (request) => {
        return service.getAuditTrail(request.params.id);
      },
    );
  };
}
