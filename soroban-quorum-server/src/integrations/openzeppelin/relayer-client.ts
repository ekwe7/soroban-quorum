import { z } from "zod";
import { BlockchainSubmissionError, ValidationError } from "../../shared/errors.js";

export interface RelayerSubmissionConfig {
  url: string;
  apiKey?: string;
  relayerId?: string;
  timeoutMs?: number;
}

export type RelayerTransactionStatus =
  "PENDING" | "PROCESSING" | "CONFIRMED" | "FAILED" | "UNKNOWN";

export type RelayerSubmitInput =
  | { func: string; auth: string[]; idempotencyKey?: string; correlationId?: string }
  | {
      transactionXdr: string;
      network: string;
      feeBump?: boolean;
      maxFee?: number;
      idempotencyKey?: string;
      correlationId?: string;
    };

export interface RelayerSubmitResult {
  relayerTransactionId: string;
  txHash: string | null;
  rawStatus: string;
  status: RelayerTransactionStatus;
  duplicateConflict?: boolean;
}

export interface RelayerTransactionStatusOutcome {
  status: RelayerTransactionStatus;
  rawStatus: string;
  txHash: string | null;
  ledgerNumber: number | null;
  errorMessage?: string;
}

export interface RelayerMetricsSnapshot {
  submissionAttempts: number;
  submissionAccepted: number;
  ambiguousOutcomes: number;
  reconciliationAttempts: number;
  duplicateConflicts: number;
  rateLimitedCount: number;
  relayerErrors: number;
}

export class RelayerSubmissionError extends BlockchainSubmissionError {
  readonly isAmbiguous: boolean;
  readonly httpStatus?: number;
  readonly retryAfterMs?: number;

  constructor(
    message: string,
    opts: {
      isAmbiguous: boolean;
      httpStatus?: number;
      retryAfterMs?: number;
      details?: Record<string, unknown>;
    },
  ) {
    super(message, opts.details);
    this.name = "RelayerSubmissionError";
    this.isAmbiguous = opts.isAmbiguous;
    this.httpStatus = opts.httpStatus;
    this.retryAfterMs = opts.retryAfterMs;
  }
}

const relayerTransactionRecordSchema = z
  .object({
    id: z.string().trim().min(1).optional(),
    transactionId: z.string().trim().min(1).optional(),
    hash: z.string().trim().min(1).nullable().optional(),
    txHash: z.string().trim().min(1).nullable().optional(),
    status: z.string().optional(),
    ledger: z.number().int().nonnegative().nullable().optional(),
    ledgerNumber: z.number().int().nonnegative().nullable().optional(),
    statusReason: z.string().nullable().optional(),
    status_reason: z.string().nullable().optional(),
    error: z.string().nullable().optional(),
    errorMessage: z.string().nullable().optional(),
  })
  .passthrough();

const relayerEnvelopeSchema = z
  .object({
    success: z.boolean().optional(),
    data: relayerTransactionRecordSchema.optional(),
    error: z.string().nullable().optional(),
  })
  .merge(relayerTransactionRecordSchema);

const relayerErrorBodySchema = z
  .object({
    error: z.string().optional(),
    message: z.string().optional(),
    statusReason: z.string().optional(),
    status_reason: z.string().optional(),
  })
  .passthrough();

const PENDING_STATUSES = new Set(["pending", "queued", "accepted"]);
const PROCESSING_STATUSES = new Set(["sent", "submitted", "mined", "processing", "broadcast"]);
const CONFIRMED_STATUSES = new Set(["confirmed", "completed", "success"]);
const FAILED_STATUSES = new Set([
  "failed",
  "reverted",
  "expired",
  "cancelled",
  "canceled",
  "rejected",
]);

/**
 * Maps an external OpenZeppelin Relayer / Channels status string into Soroban Quorum's
 * internal lifecycle taxonomy without treating unconfirmed or unknown states as terminal.
 */
export function mapRelayerStatus(rawStatus: string | undefined): {
  status: RelayerTransactionStatus;
  rawStatus: string;
} {
  const trimmed = (rawStatus ?? "").trim();
  const normalized = trimmed.toLowerCase();
  if (PENDING_STATUSES.has(normalized)) {
    return { status: "PENDING", rawStatus: trimmed };
  }
  if (PROCESSING_STATUSES.has(normalized)) {
    return { status: "PROCESSING", rawStatus: trimmed };
  }
  if (CONFIRMED_STATUSES.has(normalized)) {
    return { status: "CONFIRMED", rawStatus: trimmed };
  }
  if (FAILED_STATUSES.has(normalized)) {
    return { status: "FAILED", rawStatus: trimmed };
  }
  return { status: "UNKNOWN", rawStatus: trimmed || "unknown" };
}

function extractRelayerErrorDetail(rawText: string): string {
  const trimmed = rawText.trim();
  if (!trimmed) return "";
  try {
    const parsed = relayerErrorBodySchema.safeParse(JSON.parse(trimmed));
    if (parsed.success) {
      const msg =
        parsed.data.statusReason ??
        parsed.data.status_reason ??
        parsed.data.error ??
        parsed.data.message;
      if (msg && msg.trim().length > 0) {
        return msg.trim().slice(0, 300);
      }
    }
  } catch {
    // Non-JSON error body; fall back to bounded plain text below.
  }
  return trimmed.slice(0, 300);
}

export const MAX_RETRY_AFTER_MS = 300_000;

export function parseRetryAfterMs(headerValue: string | null): number | undefined {
  if (!headerValue) return undefined;
  const trimmed = headerValue.trim();
  if (!trimmed) return undefined;
  const seconds = Number(trimmed);
  if (Number.isFinite(seconds)) {
    if (seconds < 0) return undefined;
    return Math.min(MAX_RETRY_AFTER_MS, Math.round(seconds * 1000));
  }
  const dateMs = Date.parse(trimmed);
  if (Number.isFinite(dateMs)) {
    return Math.min(MAX_RETRY_AFTER_MS, Math.max(0, dateMs - Date.now()));
  }
  return undefined;
}

export class OpenZeppelinRelayerClient {
  readonly url: string;
  readonly submitUrl: string;
  readonly statusBaseUrl: string;
  readonly timeoutMs: number;
  private readonly relayerId?: string;
  private readonly apiKey?: string;
  private readonly metrics: RelayerMetricsSnapshot = {
    submissionAttempts: 0,
    submissionAccepted: 0,
    ambiguousOutcomes: 0,
    reconciliationAttempts: 0,
    duplicateConflicts: 0,
    rateLimitedCount: 0,
    relayerErrors: 0,
  };

  constructor(cfg: RelayerSubmissionConfig) {
    this.url = cfg.url.replace(/\/+$/, "");
    this.apiKey = cfg.apiKey;
    this.timeoutMs = cfg.timeoutMs ?? 15_000;

    const trimmedRelayerId = cfg.relayerId?.trim();
    this.relayerId = trimmedRelayerId || undefined;
    if (trimmedRelayerId) {
      const base = `${this.url}/api/v1/relayers/${encodeURIComponent(trimmedRelayerId)}/transactions`;
      this.submitUrl = base;
      this.statusBaseUrl = base;
    } else {
      this.submitUrl = this.url;
      this.statusBaseUrl = this.url;
    }
  }

  getMetricsSnapshot(): RelayerMetricsSnapshot {
    return { ...this.metrics };
  }

  private buildHeaders(opts: {
    includeJsonContentType: boolean;
    idempotencyKey?: string;
    correlationId?: string;
  }): Record<string, string> {
    const headers: Record<string, string> = {
      Accept: "application/json",
    };
    if (opts.includeJsonContentType) {
      headers["Content-Type"] = "application/json";
    }
    if (this.apiKey) {
      headers.Authorization = `Bearer ${this.apiKey}`;
    }
    if (opts.idempotencyKey !== undefined) {
      const trimmedKey = opts.idempotencyKey.trim();
      if (trimmedKey.length < 1 || trimmedKey.length > 255 || !/^[\x20-\x7E]+$/.test(trimmedKey)) {
        throw new ValidationError(
          "Invalid Idempotency-Key: must be 1 to 255 visible ASCII characters",
        );
      }
      headers["Idempotency-Key"] = trimmedKey;
    }
    if (opts.correlationId?.trim()) {
      headers["X-Correlation-Id"] = opts.correlationId.trim();
    }
    return headers;
  }

  /**
   * Submits a Soroban transaction via OpenZeppelin Channels (`{ func, auth }`) or
   * Relayer REST API (`{ transaction_xdr, network, fee_bump }`), forwarding `Idempotency-Key`
   * and classifying ambiguous outcomes (timeout, network error, 409, 429, 5xx) separately
   * from definitive client rejections (400/401/403/422).
   */
  async submitSponsored(params: RelayerSubmitInput): Promise<RelayerSubmitResult> {
    if (this.relayerId && "func" in params) {
      throw new ValidationError(
        "OpenZeppelin Relayer REST endpoint (RELAYER_ID configured) requires { transactionXdr, network } and does not accept Channels { func, auth } payloads",
      );
    }

    const headers = this.buildHeaders({
      includeJsonContentType: true,
      idempotencyKey: params.idempotencyKey,
      correlationId: params.correlationId,
    });

    this.metrics.submissionAttempts += 1;

    const requestPayload =
      "func" in params
        ? { func: params.func, auth: params.auth }
        : {
            transaction_xdr: params.transactionXdr,
            network: params.network,
            fee_bump: params.feeBump ?? true,
            ...(params.maxFee !== undefined ? { max_fee: params.maxFee } : {}),
          };

    let res: Response;
    try {
      res = await fetch(this.submitUrl, {
        method: "POST",
        headers,
        body: JSON.stringify(requestPayload),
        signal: AbortSignal.timeout(this.timeoutMs),
      });
    } catch (networkError) {
      this.metrics.ambiguousOutcomes += 1;
      this.metrics.relayerErrors += 1;
      const errorMessage =
        networkError instanceof Error ? networkError.message : String(networkError);
      throw new RelayerSubmissionError(
        `OpenZeppelin Relayer submission failed: ${errorMessage.slice(0, 300)}`,
        { isAmbiguous: true },
      );
    }

    if (!res.ok) {
      this.metrics.relayerErrors += 1;
      const rawText = await res.text().catch(() => "");
      const detail = extractRelayerErrorDetail(rawText);
      const suffix = detail ? `: ${detail}` : "";

      if (res.status === 409) {
        this.metrics.duplicateConflicts += 1;
        // If the relayer returned an existing transaction record on 409, recover it cleanly without marking ambiguous.
        try {
          const parsed409 = relayerEnvelopeSchema.safeParse(JSON.parse(rawText));
          if (parsed409.success) {
            const record409 = parsed409.data.data ?? parsed409.data;
            const existingId = record409.id ?? record409.transactionId;
            if (existingId) {
              const mapped409 = mapRelayerStatus(record409.status ?? "pending");
              this.metrics.submissionAccepted += 1;
              return {
                relayerTransactionId: existingId,
                txHash: record409.hash ?? record409.txHash ?? null,
                rawStatus: mapped409.rawStatus,
                status: mapped409.status,
                duplicateConflict: true,
              };
            }
          }
        } catch {
          // 409 body did not contain JSON transaction record; fall through to ambiguous error.
        }
        this.metrics.ambiguousOutcomes += 1;
        throw new RelayerSubmissionError(
          `OpenZeppelin Relayer idempotency conflict (HTTP 409)${suffix}`,
          { isAmbiguous: true, httpStatus: 409 },
        );
      }

      if (res.status === 404 && params.idempotencyKey !== undefined) {
        this.metrics.ambiguousOutcomes += 1;
        throw new RelayerSubmissionError(
          `OpenZeppelin Relayer idempotency record or transaction not found (HTTP 404)${suffix}`,
          { isAmbiguous: true, httpStatus: 404 },
        );
      }

      if (res.status === 422) {
        throw new RelayerSubmissionError(
          `OpenZeppelin Relayer payload mismatch or unprocessable entity (HTTP 422)${suffix}`,
          { isAmbiguous: false, httpStatus: 422 },
        );
      }

      if (res.status === 429) {
        this.metrics.rateLimitedCount += 1;
        this.metrics.ambiguousOutcomes += 1;
        const retryAfterMs = parseRetryAfterMs(res.headers.get("retry-after"));
        throw new RelayerSubmissionError(`OpenZeppelin Relayer rate limited (HTTP 429)${suffix}`, {
          isAmbiguous: true,
          httpStatus: 429,
          retryAfterMs,
        });
      }

      if (res.status >= 500) {
        this.metrics.ambiguousOutcomes += 1;
        throw new RelayerSubmissionError(
          `OpenZeppelin Relayer returned HTTP ${res.status}${suffix}`,
          { isAmbiguous: true, httpStatus: res.status },
        );
      }

      if (res.status === 401 || res.status === 403) {
        throw new RelayerSubmissionError(
          `OpenZeppelin Relayer authentication failed (HTTP ${res.status})${suffix}`,
          { isAmbiguous: false, httpStatus: res.status },
        );
      }

      throw new RelayerSubmissionError(
        `OpenZeppelin Relayer returned HTTP ${res.status}${suffix}`,
        { isAmbiguous: false, httpStatus: res.status },
      );
    }

    let rawJson: unknown;
    try {
      rawJson = await res.json();
    } catch {
      this.metrics.ambiguousOutcomes += 1;
      this.metrics.relayerErrors += 1;
      throw new RelayerSubmissionError("OpenZeppelin Relayer returned malformed JSON response", {
        isAmbiguous: true,
        httpStatus: res.status,
      });
    }

    const parsed = relayerEnvelopeSchema.safeParse(rawJson);
    if (!parsed.success) {
      this.metrics.ambiguousOutcomes += 1;
      this.metrics.relayerErrors += 1;
      throw new RelayerSubmissionError(
        "OpenZeppelin Relayer returned malformed submission response",
        { isAmbiguous: true, httpStatus: res.status },
      );
    }

    const record = parsed.data.data ?? parsed.data;
    const relayerTransactionId = record.id ?? record.transactionId;
    if (!relayerTransactionId) {
      this.metrics.ambiguousOutcomes += 1;
      this.metrics.relayerErrors += 1;
      throw new RelayerSubmissionError(
        "OpenZeppelin Relayer response did not include relayer transaction ID",
        { isAmbiguous: true, httpStatus: res.status },
      );
    }

    const txHash = record.hash ?? record.txHash ?? null;
    const mappedStatus = mapRelayerStatus(record.status ?? "pending");
    this.metrics.submissionAccepted += 1;

    return {
      relayerTransactionId,
      txHash,
      rawStatus: mappedStatus.rawStatus,
      status: mappedStatus.status,
    };
  }

  /**
   * Polls OpenZeppelin Relayer for the current lifecycle status of a submitted transaction
   * using its relayer transaction ID (`data.id` / `transactionId`).
   * Returns PENDING on transient 5xx responses; classifies HTTP 404 as missing transaction error.
   */
  async getTransactionStatus(
    relayerTransactionId: string,
    opts?: { correlationId?: string },
  ): Promise<RelayerTransactionStatusOutcome> {
    const trimmedId = relayerTransactionId.trim();
    if (!trimmedId) {
      throw new ValidationError("relayerTransactionId is required for status lookup");
    }

    this.metrics.reconciliationAttempts += 1;
    const statusUrl = `${this.statusBaseUrl}/${encodeURIComponent(trimmedId)}`;
    let response: Response;
    try {
      response = await fetch(statusUrl, {
        method: "GET",
        headers: this.buildHeaders({
          includeJsonContentType: false,
          correlationId: opts?.correlationId,
        }),
        signal: AbortSignal.timeout(this.timeoutMs),
      });
    } catch (networkError) {
      this.metrics.relayerErrors += 1;
      const errorMessage =
        networkError instanceof Error ? networkError.message : String(networkError);
      throw new BlockchainSubmissionError(
        `OpenZeppelin Relayer status request failed: ${errorMessage.slice(0, 300)}`,
      );
    }

    if (response.status >= 500) {
      return {
        status: "PENDING",
        rawStatus: `http_${response.status}`,
        txHash: null,
        ledgerNumber: null,
      };
    }

    if (!response.ok) {
      this.metrics.relayerErrors += 1;
      const rawText = await response.text().catch(() => "");
      const detail = extractRelayerErrorDetail(rawText);
      const suffix = detail ? `: ${detail}` : "";
      if (response.status === 404) {
        throw new BlockchainSubmissionError(
          `OpenZeppelin Relayer transaction not found (HTTP 404)${suffix}`,
        );
      }
      if (response.status === 429) {
        this.metrics.rateLimitedCount += 1;
        const retryAfterMs = parseRetryAfterMs(response.headers.get("retry-after"));
        throw new RelayerSubmissionError(
          `OpenZeppelin Relayer status check rate limited (HTTP 429)${suffix}`,
          { isAmbiguous: true, httpStatus: 429, retryAfterMs },
        );
      }
      throw new BlockchainSubmissionError(
        `OpenZeppelin Relayer status check returned HTTP ${response.status}${suffix}`,
      );
    }

    let rawJson: unknown;
    try {
      rawJson = await response.json();
    } catch {
      this.metrics.relayerErrors += 1;
      throw new BlockchainSubmissionError(
        "OpenZeppelin Relayer status check returned malformed JSON response",
      );
    }

    const parsed = relayerEnvelopeSchema.safeParse(rawJson);
    if (!parsed.success) {
      this.metrics.relayerErrors += 1;
      throw new BlockchainSubmissionError(
        "OpenZeppelin Relayer status check returned malformed response",
      );
    }

    const payload = parsed.data.data ?? parsed.data;
    const mapped = mapRelayerStatus(payload.status);
    const resolvedTxHash = payload.hash ?? payload.txHash ?? null;
    const resolvedLedger = payload.ledger ?? payload.ledgerNumber ?? null;
    const resolvedError =
      payload.statusReason ??
      payload.status_reason ??
      payload.errorMessage ??
      payload.error ??
      parsed.data.error ??
      undefined;

    if (mapped.status === "FAILED") {
      return {
        status: "FAILED",
        rawStatus: mapped.rawStatus,
        txHash: resolvedTxHash,
        ledgerNumber: resolvedLedger,
        errorMessage: resolvedError ?? `Relayer transaction ${mapped.rawStatus}`,
      };
    }

    return {
      status: mapped.status,
      rawStatus: mapped.rawStatus,
      txHash: resolvedTxHash,
      ledgerNumber: resolvedLedger,
    };
  }
}
