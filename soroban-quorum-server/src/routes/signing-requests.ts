import type { FastifyPluginAsync } from "fastify";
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

export function createSigningRequestRoutes(service: CoSigningService): FastifyPluginAsync {
  return async (app) => {
    app.post("/v1/signing-requests", async (req, reply) => {
      const parsed = createSigningRequestSchema.safeParse(req.body);
      if (!parsed.success) {
        throw new ValidationError("Invalid signing request payload", {
          issues: parsed.error.issues,
        });
      }
      const created = await service.createSigningRequest(parsed.data);
      reply.status(201);
      return created;
    });

    app.get("/v1/signing-requests", async () => ({
      requests: await service.listSigningRequests(),
    }));

    app.get<{ Params: { id: string } }>("/v1/signing-requests/:id", async (req) => {
      return service.getSigningRequest(req.params.id);
    });

    app.post<{ Params: { id: string } }>("/v1/signing-requests/:id/sessions", async (req, reply) => {
      const parsed = createSigningSessionSchema.safeParse(req.body ?? {});
      if (!parsed.success) {
        throw new ValidationError("Invalid session payload", { issues: parsed.error.issues });
      }
      const res = await service.createOrGetSigningSession(req.params.id, parsed.data.createdBy);
      reply.status(201);
      return res;
    });

    app.post<{ Params: { id: string } }>("/v1/signing-requests/:id/signatures", async (req) => {
      const parsed = submitSignatureSchema.safeParse(req.body);
      if (!parsed.success) {
        throw new ValidationError("Invalid signature submission payload", {
          issues: parsed.error.issues,
        });
      }
      return service.submitSignature(req.params.id, parsed.data);
    });

    app.post<{ Params: { id: string } }>("/v1/signing-requests/:id/assemble", async (req) => {
      const parsed = assembleRequestSchema.safeParse(req.body ?? {});
      if (!parsed.success) {
        throw new ValidationError("Invalid assemble payload", { issues: parsed.error.issues });
      }
      return service.assembleAuthorization(req.params.id, parsed.data.sessionId);
    });

    app.post<{ Params: { id: string } }>("/v1/signing-requests/:id/resimulate", async (req) => {
      const parsed = resimulateRequestSchema.safeParse(req.body);
      if (!parsed.success) {
        throw new ValidationError("Invalid resimulate payload", { issues: parsed.error.issues });
      }
      return service.resimulateTransaction(req.params.id, parsed.data);
    });

    app.post<{ Params: { id: string } }>("/v1/signing-requests/:id/submit", async (req) => {
      const parsed = submitRequestSchema.safeParse(req.body);
      if (!parsed.success) {
        throw new ValidationError("Invalid submit payload", { issues: parsed.error.issues });
      }
      return service.submitTransaction(req.params.id, parsed.data);
    });

    app.get<{ Params: { id: string } }>("/v1/signing-requests/:id/audit", async (req) => {
      return service.getAuditTrail(req.params.id);
    });
  };
}
