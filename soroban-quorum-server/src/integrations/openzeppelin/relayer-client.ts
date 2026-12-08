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
  | { func: string; auth: string[] }
  | { transactionXdr: string; network: string; feeBump?: boolean; maxFee?: number };

export interface RelayerSubmitResult {
  relayerTransactionId: string;
  txHash: string | null;
  rawStatus: string;
  status: RelayerTransactionStatus;
}

export interface RelayerTransactionStatusOutcome {
  status: RelayerTransactionStatus;
  rawStatus: string;
  txHash: string | null;
  ledgerNumber: number | null;
  errorMessage?: string;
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

export class OpenZeppelinRelayerClient {
  readonly url: string;
  readonly submitUrl: string;
  readonly statusBaseUrl: string;
  readonly timeoutMs: number;
  private readonly apiKey?: string;

  constructor(cfg: RelayerSubmissionConfig) {
    this.url = cfg.url.replace(/\/+$/, "");
    this.apiKey = cfg.apiKey;
    this.timeoutMs = cfg.timeoutMs ?? 15_000;

    const trimmedRelayerId = cfg.relayerId?.trim();
    if (trimmedRelayerId) {
      const base = `${this.url}/api/v1/relayers/${encodeURIComponent(trimmedRelayerId)}/transactions`;
      this.submitUrl = base;
      this.statusBaseUrl = base;
    } else {
      this.submitUrl = this.url;
      this.statusBaseUrl = this.url;
    }
  }

  private buildHeaders(includeJsonContentType: boolean): Record<string, string> {
    const headers: Record<string, string> = {
      Accept: "application/json",
    };
    if (includeJsonContentType) {
      headers["Content-Type"] = "application/json";
    }
    if (this.apiKey) {
      headers.Authorization = `Bearer ${this.apiKey}`;
    }
    return headers;
  }

  /**
   * Submits a Soroban transaction via OpenZeppelin Channels (`{ func, auth }`) or
   * Relayer REST API (`{ transaction_xdr, network, fee_bump }`).
   * Validates that a distinct relayer transaction ID (`data.id` or `transactionId`) is returned
   * and never fabricates a Stellar `txHash` from the relayer ID.
   */
  async submitSponsored(params: RelayerSubmitInput): Promise<RelayerSubmitResult> {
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
        headers: this.buildHeaders(true),
        body: JSON.stringify(requestPayload),
        signal: AbortSignal.timeout(this.timeoutMs),
      });
    } catch (networkError) {
      const errorMessage =
        networkError instanceof Error ? networkError.message : String(networkError);
      throw new BlockchainSubmissionError(
        `OpenZeppelin Relayer submission failed: ${errorMessage.slice(0, 300)}`,
      );
    }

    if (!res.ok) {
      const rawText = await res.text().catch(() => "");
      const detail = extractRelayerErrorDetail(rawText);
      const suffix = detail ? `: ${detail}` : "";
      if (res.status === 401 || res.status === 403) {
        throw new BlockchainSubmissionError(
          `OpenZeppelin Relayer authentication failed (HTTP ${res.status})${suffix}`,
        );
      }
      if (res.status === 429) {
        throw new BlockchainSubmissionError(
          `OpenZeppelin Relayer rate limited (HTTP 429)${suffix}`,
        );
      }
      throw new BlockchainSubmissionError(
        `OpenZeppelin Relayer returned HTTP ${res.status}${suffix}`,
      );
    }

    let rawJson: unknown;
    try {
      rawJson = await res.json();
    } catch {
      throw new BlockchainSubmissionError("OpenZeppelin Relayer returned malformed JSON response");
    }

    const parsed = relayerEnvelopeSchema.safeParse(rawJson);
    if (!parsed.success) {
      throw new BlockchainSubmissionError(
        "OpenZeppelin Relayer returned malformed submission response",
      );
    }

    const record = parsed.data.data ?? parsed.data;
    const relayerTransactionId = record.id ?? record.transactionId;
    if (!relayerTransactionId) {
      throw new BlockchainSubmissionError(
        "OpenZeppelin Relayer response did not include relayer transaction ID",
      );
    }

    const txHash = record.hash ?? record.txHash ?? null;
    const mappedStatus = mapRelayerStatus(record.status ?? "pending");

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
  ): Promise<RelayerTransactionStatusOutcome> {
    const trimmedId = relayerTransactionId.trim();
    if (!trimmedId) {
      throw new ValidationError("relayerTransactionId is required for status lookup");
    }

    const statusUrl = `${this.statusBaseUrl}/${encodeURIComponent(trimmedId)}`;
    let response: Response;
    try {
      response = await fetch(statusUrl, {
        method: "GET",
        headers: this.buildHeaders(false),
        signal: AbortSignal.timeout(this.timeoutMs),
      });
    } catch (networkError) {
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
      const rawText = await response.text().catch(() => "");
      const detail = extractRelayerErrorDetail(rawText);
      const suffix = detail ? `: ${detail}` : "";
      if (response.status === 404) {
        throw new BlockchainSubmissionError(
          `OpenZeppelin Relayer transaction not found (HTTP 404)${suffix}`,
        );
      }
      if (response.status === 429) {
        throw new BlockchainSubmissionError(
          `OpenZeppelin Relayer status check rate limited (HTTP 429)${suffix}`,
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
      throw new BlockchainSubmissionError(
        "OpenZeppelin Relayer status check returned malformed JSON response",
      );
    }

    const parsed = relayerEnvelopeSchema.safeParse(rawJson);
    if (!parsed.success) {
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
