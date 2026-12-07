import { BlockchainSubmissionError } from "../../shared/errors.js";

export interface RelayerSubmissionConfig {
  url: string;
  apiKey?: string;
  timeoutMs?: number;
}

export type RelayerTransactionStatus = "PENDING" | "CONFIRMED" | "FAILED";

export interface RelayerTransactionStatusOutcome {
  status: RelayerTransactionStatus;
  txHash?: string;
  ledgerNumber?: number | null;
  errorMessage?: string;
}

interface RelayerStatusPayload {
  status?: string;
  hash?: string;
  txHash?: string;
  transactionId?: string;
  ledger?: number;
  ledgerNumber?: number;
  statusReason?: string;
  error?: string;
  errorMessage?: string;
}

export class OpenZeppelinRelayerClient {
  readonly url: string;
  readonly timeoutMs: number;
  private readonly apiKey?: string;

  constructor(cfg: RelayerSubmissionConfig) {
    this.url = cfg.url.replace(/\/+$/, "");
    this.apiKey = cfg.apiKey;
    this.timeoutMs = cfg.timeoutMs ?? 15_000;
  }

  async submitSponsored(params: {
    func: string;
    auth: string[];
  }): Promise<{ txHash: string; transactionId?: string }> {
    const headers: Record<string, string> = {
      "Content-Type": "application/json",
    };
    if (this.apiKey) {
      headers.Authorization = `Bearer ${this.apiKey}`;
    }

    let res: Response;
    try {
      res = await fetch(this.url, {
        method: "POST",
        headers,
        body: JSON.stringify({
          func: params.func,
          auth: params.auth,
        }),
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
      const text = await res.text().catch(() => "");
      throw new BlockchainSubmissionError(
        `OpenZeppelin Relayer returned HTTP ${res.status}: ${text.slice(0, 300)}`,
      );
    }

    const body = (await res.json()) as {
      data?: { hash?: string; transactionId?: string };
      hash?: string;
      transactionId?: string;
    };
    const txHash = body.data?.hash ?? body.hash ?? body.data?.transactionId ?? body.transactionId;
    if (!txHash) {
      throw new BlockchainSubmissionError("Relayer response did not include transaction hash");
    }
    return {
      txHash,
      transactionId: body.data?.transactionId ?? body.transactionId,
    };
  }

  /**
   * Polls OpenZeppelin Relayer for the current lifecycle status of a submitted transaction.
   * Returns PENDING on 404 or transient 5xx responses so the worker retries on the next tick.
   */
  async getTransactionStatus(
    relayerTransactionId: string,
  ): Promise<RelayerTransactionStatusOutcome> {
    const headers: Record<string, string> = {
      Accept: "application/json",
    };
    if (this.apiKey) {
      headers.Authorization = `Bearer ${this.apiKey}`;
    }

    const statusUrl = `${this.url}/${encodeURIComponent(relayerTransactionId)}`;
    let response: Response;
    try {
      response = await fetch(statusUrl, {
        method: "GET",
        headers,
        signal: AbortSignal.timeout(this.timeoutMs),
      });
    } catch (networkError) {
      const errorMessage =
        networkError instanceof Error ? networkError.message : String(networkError);
      throw new BlockchainSubmissionError(
        `OpenZeppelin Relayer status request failed: ${errorMessage.slice(0, 300)}`,
      );
    }

    if (response.status === 404 || response.status >= 500) {
      return { status: "PENDING" };
    }

    if (!response.ok) {
      const responseText = await response.text().catch(() => "");
      throw new BlockchainSubmissionError(
        `OpenZeppelin Relayer status check returned HTTP ${response.status}: ${responseText.slice(0, 300)}`,
      );
    }

    const responseBody = (await response.json()) as {
      data?: RelayerStatusPayload;
    } & RelayerStatusPayload;
    const payload: RelayerStatusPayload = responseBody.data ?? responseBody;
    const normalizedStatus = String(payload.status ?? "")
      .trim()
      .toLowerCase();
    const resolvedTxHash = payload.hash ?? payload.txHash ?? undefined;
    const resolvedLedger =
      typeof payload.ledger === "number"
        ? payload.ledger
        : typeof payload.ledgerNumber === "number"
          ? payload.ledgerNumber
          : null;
    const resolvedError = payload.statusReason ?? payload.errorMessage ?? payload.error;

    if (
      normalizedStatus === "confirmed" ||
      normalizedStatus === "mined" ||
      normalizedStatus === "completed" ||
      normalizedStatus === "success"
    ) {
      return {
        status: "CONFIRMED",
        txHash: resolvedTxHash,
        ledgerNumber: resolvedLedger,
      };
    }

    if (
      normalizedStatus === "failed" ||
      normalizedStatus === "reverted" ||
      normalizedStatus === "expired" ||
      normalizedStatus === "cancelled" ||
      normalizedStatus === "rejected"
    ) {
      return {
        status: "FAILED",
        txHash: resolvedTxHash,
        ledgerNumber: resolvedLedger,
        errorMessage: resolvedError ?? `Relayer transaction ${normalizedStatus}`,
      };
    }

    return {
      status: "PENDING",
      txHash: resolvedTxHash,
      ledgerNumber: resolvedLedger,
    };
  }
}
