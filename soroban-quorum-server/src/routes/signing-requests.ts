import type { FastifyPluginAsync, preHandlerAsyncHookHandler } from "fastify";
import { ValidationError } from "../shared/errors.js";
import {
  assembleRequestSchema,
  cancelSigningRequestSchema,
  closeSigningSessionSchema,
  createSigningRequestSchema,
  createSigningSessionSchema,
  getAuditTrailQuerySchema,
  listSigningRequestsQuerySchema,
  parseSessionRouteParams,
  parseUuidRouteParam,
  resimulateRequestSchema,
  retrySigningRequestSchema,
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

    fastifyInstance.get(
      "/v1/signing-requests",
      { preHandler: operatorAuthHook },
      async (request) => {
        const parsedQuery = listSigningRequestsQuerySchema.safeParse(request.query);
        if (!parsedQuery.success) {
          throw new ValidationError("Invalid signing requests query parameters", {
            issues: parsedQuery.error.issues,
          });
        }
        return service.listSigningRequests(parsedQuery.data);
      },
    );

    fastifyInstance.get<{ Params: { id: string } }>("/v1/signing-requests/:id", async (request) => {
      const signingRequestId = parseUuidRouteParam(request.params);
      return service.getSigningRequest(signingRequestId);
    });

    fastifyInstance.post<{ Params: { id: string } }>(
      "/v1/signing-requests/:id/sessions",
      { preHandler: operatorAuthHook },
      async (request, reply) => {
        const signingRequestId = parseUuidRouteParam(request.params);
        const parsedPayload = createSigningSessionSchema.safeParse(request.body ?? {});
        if (!parsedPayload.success) {
          throw new ValidationError("Invalid session payload", {
            issues: parsedPayload.error.issues,
          });
        }
        const createdSession = await service.createOrGetSigningSession(
          signingRequestId,
          parsedPayload.data.createdBy ?? request.operatorActor,
        );
        reply.status(201);
        return createdSession;
      },
    );

    fastifyInstance.post<{ Params: { id: string; sessionId: string } }>(
      "/v1/signing-requests/:id/sessions/:sessionId/close",
      { preHandler: operatorAuthHook },
      async (request) => {
        const { signingRequestId, sessionId } = parseSessionRouteParams(request.params);
        const parsedPayload = closeSigningSessionSchema.safeParse(request.body ?? {});
        if (!parsedPayload.success) {
          throw new ValidationError("Invalid close session payload", {
            issues: parsedPayload.error.issues,
          });
        }
        return service.closeSigningSession(signingRequestId, sessionId, {
          reason: parsedPayload.data.reason,
          actor: request.operatorActor,
        });
      },
    );

    fastifyInstance.post<{ Params: { id: string } }>(
      "/v1/signing-requests/:id/signatures",
      async (request) => {
        const signingRequestId = parseUuidRouteParam(request.params);
        const parsedPayload = submitSignatureSchema.safeParse(request.body);
        if (!parsedPayload.success) {
          throw new ValidationError("Invalid signature submission payload", {
            issues: parsedPayload.error.issues,
          });
        }
        return service.submitSignature(signingRequestId, parsedPayload.data);
      },
    );

    fastifyInstance.post<{ Params: { id: string } }>(
      "/v1/signing-requests/:id/assemble",
      { preHandler: operatorAuthHook },
      async (request) => {
        const signingRequestId = parseUuidRouteParam(request.params);
        const parsedPayload = assembleRequestSchema.safeParse(request.body ?? {});
        if (!parsedPayload.success) {
          throw new ValidationError("Invalid assemble payload", {
            issues: parsedPayload.error.issues,
          });
        }
        return service.assembleAuthorization(
          signingRequestId,
          parsedPayload.data.sessionId,
          request.operatorActor,
        );
      },
    );

    fastifyInstance.post<{ Params: { id: string } }>(
      "/v1/signing-requests/:id/resimulate",
      { preHandler: operatorAuthHook },
      async (request) => {
        const signingRequestId = parseUuidRouteParam(request.params);
        const parsedPayload = resimulateRequestSchema.safeParse(request.body);
        if (!parsedPayload.success) {
          throw new ValidationError("Invalid resimulate payload", {
            issues: parsedPayload.error.issues,
          });
        }
        return service.resimulateTransaction(signingRequestId, parsedPayload.data);
      },
    );

    fastifyInstance.post<{ Params: { id: string } }>(
      "/v1/signing-requests/:id/submit",
      { preHandler: operatorAuthHook },
      async (request) => {
        const signingRequestId = parseUuidRouteParam(request.params);
        const parsedPayload = submitRequestSchema.safeParse(request.body);
        if (!parsedPayload.success) {
          throw new ValidationError("Invalid submit payload", {
            issues: parsedPayload.error.issues,
          });
        }
        return service.submitTransaction(signingRequestId, parsedPayload.data);
      },
    );

    fastifyInstance.post<{ Params: { id: string } }>(
      "/v1/signing-requests/:id/cancel",
      { preHandler: operatorAuthHook },
      async (request) => {
        const signingRequestId = parseUuidRouteParam(request.params);
        const parsedPayload = cancelSigningRequestSchema.safeParse(request.body ?? {});
        if (!parsedPayload.success) {
          throw new ValidationError("Invalid cancel payload", {
            issues: parsedPayload.error.issues,
          });
        }
        return service.cancelSigningRequest(signingRequestId, {
          reason: parsedPayload.data.reason,
          actor: request.operatorActor,
        });
      },
    );

    fastifyInstance.post<{ Params: { id: string } }>(
      "/v1/signing-requests/:id/retry",
      { preHandler: operatorAuthHook },
      async (request) => {
        const signingRequestId = parseUuidRouteParam(request.params);
        const parsedPayload = retrySigningRequestSchema.safeParse(request.body ?? {});
        if (!parsedPayload.success) {
          throw new ValidationError("Invalid retry payload", {
            issues: parsedPayload.error.issues,
          });
        }
        return service.reopenFailedSigningRequest(signingRequestId, {
          reason: parsedPayload.data.reason,
          actor: request.operatorActor,
        });
      },
    );

    fastifyInstance.get<{ Params: { id: string } }>(
      "/v1/signing-requests/:id/audit",
      { preHandler: operatorAuthHook },
      async (request) => {
        const signingRequestId = parseUuidRouteParam(request.params);
        const parsedQuery = getAuditTrailQuerySchema.safeParse(request.query);
        if (!parsedQuery.success) {
          throw new ValidationError("Invalid audit trail query parameters", {
            issues: parsedQuery.error.issues,
          });
        }
        return service.getAuditTrail(signingRequestId, parsedQuery.data);
      },
    );
  };
}
