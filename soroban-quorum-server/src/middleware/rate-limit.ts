import type { onRequestHookHandler } from "fastify";
import type { QuorumConfig } from "../config/index.js";
import { RateLimitExceededError } from "../shared/errors.js";

interface ClientRateBucket {
  count: number;
  resetAtMs: number;
}

const MAX_TRACKED_CLIENT_BUCKETS = 10_000;
const RATE_LIMIT_EXEMPT_PATHS = new Set(["/health", "/ready"]);

/**
 * Creates a self-cleaning fixed-window per-IP rate limiter hook for Fastify.
 * Exempts liveness/readiness probes and sets standard rate-limit response headers.
 */
export function createRateLimitHook(
  config: Pick<QuorumConfig, "rateLimitMax" | "rateLimitWindowMs">,
): onRequestHookHandler {
  if (config.rateLimitMax === 0) {
    return async () => {};
  }

  const clientBuckets = new Map<string, ClientRateBucket>();

  return async (request, reply) => {
    const requestPath = request.url.split("?")[0] ?? request.url;
    if (RATE_LIMIT_EXEMPT_PATHS.has(requestPath)) {
      return;
    }

    const nowMs = Date.now();
    if (clientBuckets.size > MAX_TRACKED_CLIENT_BUCKETS) {
      for (const [clientKey, bucket] of clientBuckets) {
        if (bucket.resetAtMs <= nowMs) {
          clientBuckets.delete(clientKey);
        }
      }
    }

    const clientKey = request.ip || "unknown";
    const existingBucket = clientBuckets.get(clientKey);

    let activeBucket: ClientRateBucket;
    if (!existingBucket || existingBucket.resetAtMs <= nowMs) {
      activeBucket = {
        count: 1,
        resetAtMs: nowMs + config.rateLimitWindowMs,
      };
      clientBuckets.set(clientKey, activeBucket);
    } else {
      existingBucket.count += 1;
      activeBucket = existingBucket;
    }

    const remainingRequests = Math.max(0, config.rateLimitMax - activeBucket.count);
    reply.header("X-RateLimit-Limit", String(config.rateLimitMax));
    reply.header("X-RateLimit-Remaining", String(remainingRequests));

    if (activeBucket.count > config.rateLimitMax) {
      const retryAfterSeconds = Math.max(1, Math.ceil((activeBucket.resetAtMs - nowMs) / 1000));
      reply.header("Retry-After", String(retryAfterSeconds));
      throw new RateLimitExceededError("Too many requests; please retry later", {
        retryAfterSeconds,
        limit: config.rateLimitMax,
      });
    }
  };
}
