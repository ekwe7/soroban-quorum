import type { FastifyPluginAsync } from "fastify";
import { ValidationError } from "../shared/errors.js";
import { registerSmartAccountSchema } from "../shared/schemas.js";
import type { CoSigningService } from "../services/co-signing-service.js";

export function createSmartAccountRoutes(service: CoSigningService): FastifyPluginAsync {
  return async (app) => {
    app.post("/v1/smart-accounts", async (req, reply) => {
      const parsed = registerSmartAccountSchema.safeParse(req.body);
      if (!parsed.success) {
        throw new ValidationError("Invalid smart account registration payload", {
          issues: parsed.error.issues,
        });
      }
      const created = await service.registerSmartAccount(parsed.data);
      reply.status(201);
      return created;
    });

    app.get("/v1/smart-accounts", async () => ({
      accounts: await service.listSmartAccounts(),
    }));

    app.get<{ Params: { id: string } }>("/v1/smart-accounts/:id", async (req) => {
      return service.getSmartAccount(req.params.id);
    });
  };
}
