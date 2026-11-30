import { Operation, TransactionBuilder, rpc, xdr } from "@stellar/stellar-sdk";
import { BlockchainSubmissionError, ValidationError, type AuthDigestScheme } from "@soroban-quorum/shared";
import { KNOWN_AUTH_DIGEST_SCHEMES } from "./auth-digest.js";

export interface ResimulationResult {
  assembledTransactionXdr: string;
  minResourceFee: string;
  latestLedger: number;
  authEntryCount: number;
}

export interface SubmissionOutcome {
  txHash: string;
  status: "SUCCESS" | "FAILED" | "TIMEOUT";
  ledgerNumber: number | null;
  errorMessage?: string;
}

export interface RelayerSubmissionConfig {
  url: string;
  apiKey?: string;
}

export class StellarRpcClient {
  readonly server: rpc.Server;
  readonly rpcUrl: string;
  readonly networkPassphrase: string;

  constructor(rpcUrl: string, networkPassphrase: string) {
    this.rpcUrl = rpcUrl;
    this.networkPassphrase = networkPassphrase;
    this.server = new rpc.Server(rpcUrl, { allowHttp: rpcUrl.startsWith("http://") });
  }

  async verifyNetworkPassphrase(): Promise<void> {
    const network = await this.server.getNetwork();
    if (network.passphrase !== this.networkPassphrase) {
      throw new ValidationError(
        `RPC network passphrase "${network.passphrase}" does not match configured "${this.networkPassphrase}"`,
      );
    }
  }

  async getLatestLedgerSequence(): Promise<number> {
    const latest = await this.server.getLatestLedger();
    return latest.sequence;
  }

  /**
   * Read a contract's LedgerKeyContractInstance via RPC to extract the live WASM hash
   * without trusting cached DB state.
   */
  async getContractWasmHash(contractId: string): Promise<{
    wasmHashHex: string | null;
    inferredScheme: AuthDigestScheme | null;
  }> {
    const data = await this.server.getContractData(
      contractId,
      xdr.ScVal.scvLedgerKeyContractInstance(),
    );
    const val = data.val;
    if (val.type !== "contractData") {
      return { wasmHashHex: null, inferredScheme: null };
    }
    const instance = val.contractData.val;
    if (instance.type !== "scvContractInstance") {
      return { wasmHashHex: null, inferredScheme: null };
    }
    const exec = instance.instance.executable;
    if (exec.type !== "contractExecutableWasm") {
      return { wasmHashHex: null, inferredScheme: null };
    }
    const wasmHashHex = Buffer.from(exec.wasmHash.toBytes()).toString("hex").toLowerCase();
    return {
      wasmHashHex,
      inferredScheme: KNOWN_AUTH_DIGEST_SCHEMES[wasmHashHex] ?? null,
    };
  }

  /**
   * Freshly re-simulate and assemble a transaction carrying already-signed
   * `SorobanAuthorizationEntry` items.
   * Mirrors `smart-account-kit/src/kit/tx-ops.ts:500-524` +
   * `js-stellar-sdk/src/rpc/transaction.ts:119-125` (preserves pre-signed auth verbatim).
   */
  async resimulateAndAssemble(params: {
    feePayerAddress: string;
    hostFunctionXdr: string;
    signedAuthEntryXdrs: string[];
    feeStroops?: string;
    timeoutSeconds?: number;
  }): Promise<ResimulationResult> {
    const sourceAccount = await this.server.getAccount(params.feePayerAddress);
    const func = xdr.HostFunction.fromXDR(params.hostFunctionXdr, "base64");
    const auth = params.signedAuthEntryXdrs.map((b64) =>
      xdr.SorobanAuthorizationEntry.fromXDR(b64, "base64"),
    );

    const rawTx = new TransactionBuilder(sourceAccount, {
      fee: params.feeStroops ?? "100000",
      networkPassphrase: this.networkPassphrase,
    })
      .addOperation(
        Operation.invokeHostFunction({
          func,
          auth,
        }),
      )
      .setTimeout(params.timeoutSeconds ?? 300)
      .build();

    const simulation = await this.server.simulateTransaction(rawTx);
    if (!rpc.Api.isSimulationSuccess(simulation)) {
      const errorDetail = "error" in simulation ? simulation.error : "Simulation failed";
      throw new BlockchainSubmissionError(`Transaction re-simulation failed: ${errorDetail}`, {
        simulation,
      });
    }

    const assembled = rpc.assembleTransaction(rawTx, simulation).build();
    return {
      assembledTransactionXdr: assembled.toXDR(),
      minResourceFee: simulation.minResourceFee,
      latestLedger: simulation.latestLedger,
      authEntryCount: auth.length,
    };
  }

  async sendSignedTransactionAndPoll(
    signedTxXdr: string,
    maxWaitMs = 45_000,
  ): Promise<SubmissionOutcome> {
    const parsed = TransactionBuilder.fromXdr(signedTxXdr, this.networkPassphrase);
    const sendRes = await this.server.sendTransaction(parsed);

    if (sendRes.status === "ERROR") {
      return {
        txHash: sendRes.hash,
        status: "FAILED",
        ledgerNumber: null,
        errorMessage: sendRes.errorResult
          ? `Transaction rejected by RPC: ${Buffer.from(sendRes.errorResult.toXDR()).toString("base64")}`
          : "Transaction rejected by RPC (ERROR)",
      };
    }

    const deadline = Date.now() + maxWaitMs;
    while (Date.now() < deadline) {
      const txStatus = await this.server.getTransaction(sendRes.hash);
      if (txStatus.status === rpc.Api.GetTransactionStatus.SUCCESS) {
        return {
          txHash: sendRes.hash,
          status: "SUCCESS",
          ledgerNumber: txStatus.ledger ?? null,
        };
      }
      if (txStatus.status === rpc.Api.GetTransactionStatus.FAILED) {
        return {
          txHash: sendRes.hash,
          status: "FAILED",
          ledgerNumber: txStatus.ledger ?? null,
          errorMessage: "Transaction execution FAILED on-chain",
        };
      }
      await new Promise((resolve) => setTimeout(resolve, 1500));
    }

    return {
      txHash: sendRes.hash,
      status: "TIMEOUT",
      ledgerNumber: null,
      errorMessage: "Timed out waiting for Soroban transaction confirmation",
    };
  }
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
