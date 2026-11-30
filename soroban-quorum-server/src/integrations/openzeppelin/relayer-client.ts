import { BlockchainSubmissionError } from "../../shared/errors.js";

export interface RelayerSubmissionConfig {
  url: string;
  apiKey?: string;
}

export class OpenZeppelinRelayerClient {
  readonly url: string;
  private readonly apiKey?: string;

  constructor(cfg: RelayerSubmissionConfig) {
    this.url = cfg.url.replace(/\/+$/, "");
    this.apiKey = cfg.apiKey;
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

    const res = await fetch(this.url, {
      method: "POST",
      headers,
      body: JSON.stringify({
        func: params.func,
        auth: params.auth,
      }),
    });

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
}
