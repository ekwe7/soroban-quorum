import crypto from "node:crypto";
import type { FastifyRequest, preHandlerAsyncHookHandler } from "fastify";
import type { QuorumConfig } from "../config/index.js";
import { UnauthorizedError } from "../shared/errors.js";

declare module "fastify" {
  interface FastifyRequest {
    operatorActor?: string;
  }
}

const MAX_ACTOR_HEADER_LENGTH = 128;

/**
 * Compares an expected and provided secret token in constant time by hashing both
 * inputs with SHA-256 so buffer lengths always match before calling timingSafeEqual.
 */
export function verifyBearerTokenConstantTime(
  expectedToken: string,
  providedToken: string,
): boolean {
  if (expectedToken.length === 0 || providedToken.length === 0) {
    return false;
  }
  const expectedDigest = crypto.createHash("sha256").update(expectedToken, "utf8").digest();
  const providedDigest = crypto.createHash("sha256").update(providedToken, "utf8").digest();
  return crypto.timingSafeEqual(expectedDigest, providedDigest);
}

/**
 * Extracts the raw token from an HTTP Authorization header using the Bearer scheme.
 */
export function extractBearerToken(
  authorizationHeader: string | string[] | undefined,
): string | null {
  const headerValue = Array.isArray(authorizationHeader)
    ? authorizationHeader[0]
    : authorizationHeader;
  if (!headerValue) {
    return null;
  }

  const trimmedHeader = headerValue.trim();
  const separatorIndex = trimmedHeader.search(/\s+/);
  if (separatorIndex === -1) {
    return null;
  }

  const scheme = trimmedHeader.slice(0, separatorIndex);
  const credentials = trimmedHeader.slice(separatorIndex).trim();
  if (scheme.toLowerCase() !== "bearer" || credentials.length === 0) {
    return null;
  }

  return credentials;
}

/**
 * Resolves the optional x-quorum-actor identity header for audit trail attribution,
 * trimming whitespace and bounding length.
 */
export function resolveAuthenticatedActorHeader(
  actorHeader: string | string[] | undefined,
): string | undefined {
  const rawActor = Array.isArray(actorHeader) ? actorHeader[0] : actorHeader;
  if (!rawActor) {
    return undefined;
  }

  const trimmedActor = rawActor.trim();
  if (trimmedActor.length === 0) {
    return undefined;
  }

  return trimmedActor.slice(0, MAX_ACTOR_HEADER_LENGTH);
}

/**
 * Creates a Fastify preHandler hook that enforces constant-time Bearer token
 * authentication when OPERATOR_API_TOKEN is configured and resolves actor attribution.
 */
export function createOperatorAuthHook(
  authConfig: Pick<QuorumConfig, "operatorApiToken" | "allowUnauthenticatedProxyMode">,
): preHandlerAsyncHookHandler {
  return async (request: FastifyRequest): Promise<void> => {
    const resolvedActorHeader = resolveAuthenticatedActorHeader(request.headers["x-quorum-actor"]);

    if (authConfig.operatorApiToken) {
      const providedToken = extractBearerToken(request.headers.authorization);
      if (
        !providedToken ||
        !verifyBearerTokenConstantTime(authConfig.operatorApiToken, providedToken)
      ) {
        throw new UnauthorizedError("Valid Authorization: Bearer token is required");
      }
      request.operatorActor = resolvedActorHeader ?? "operator";
      return;
    }

    if (authConfig.allowUnauthenticatedProxyMode) {
      request.operatorActor = resolvedActorHeader;
    }
  };
}
