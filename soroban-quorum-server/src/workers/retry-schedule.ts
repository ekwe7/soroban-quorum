import { MAX_RETRY_AFTER_MS } from "../integrations/openzeppelin/index.js";

export const INITIAL_RETRY_DELAY_MS = 5_000;
export const MAX_RETRY_DELAY_MS = 60_000;
export const MAX_BACKOFF_EXPONENT = 10;
export const RETRY_BUDGET_WARN_THRESHOLD = 10;

export function clampRetryAfterMs(retryAfterMs?: number): number | undefined {
  if (typeof retryAfterMs !== "number" || !Number.isFinite(retryAfterMs) || retryAfterMs < 0) {
    return undefined;
  }
  return Math.min(MAX_RETRY_AFTER_MS, Math.round(retryAfterMs));
}

/**
 * Computes bounded exponential backoff with equal jitter in [base / 2, base].
 */
export function computeBackoffDelayMs(
  retryCount: number,
  randomFn: () => number = Math.random,
): number {
  const safeCount =
    typeof retryCount === "number" && Number.isFinite(retryCount) && retryCount > 0
      ? Math.floor(retryCount)
      : 0;
  const exponent = Math.min(safeCount, MAX_BACKOFF_EXPONENT);
  const baseDelayMs = Math.min(MAX_RETRY_DELAY_MS, INITIAL_RETRY_DELAY_MS * 2 ** exponent);
  const clampedRand = Math.min(1, Math.max(0, randomFn()));
  return Math.floor(baseDelayMs / 2 + clampedRand * (baseDelayMs / 2));
}

export function computeEffectiveRetryDelayMs(params: {
  retryCount: number;
  retryAfterMs?: number;
  randomFn?: () => number;
}): {
  delayMs: number;
  usedRetryAfter: boolean;
  capReached: boolean;
} {
  const safeCount =
    typeof params.retryCount === "number" &&
    Number.isFinite(params.retryCount) &&
    params.retryCount > 0
      ? Math.floor(params.retryCount)
      : 0;
  const backoffMs = computeBackoffDelayMs(safeCount, params.randomFn);
  const clampedRetryAfter = clampRetryAfterMs(params.retryAfterMs);
  if (clampedRetryAfter !== undefined) {
    const delayMs = Math.min(MAX_RETRY_AFTER_MS, Math.max(clampedRetryAfter, backoffMs));
    return {
      delayMs,
      usedRetryAfter: clampedRetryAfter >= backoffMs,
      capReached: safeCount >= RETRY_BUDGET_WARN_THRESHOLD,
    };
  }
  return {
    delayMs: backoffMs,
    usedRetryAfter: false,
    capReached: safeCount >= RETRY_BUDGET_WARN_THRESHOLD,
  };
}
