import { Operation, TransactionBuilder, rpc, xdr } from "@stellar/stellar-sdk";
import { BlockchainSubmissionError, ValidationError } from "../../shared/errors.js";
import type { AuthDigestScheme } from "../../shared/types.js";
import { KNOWN_AUTH_DIGEST_SCHEMES } from "./auth-digest.js";

export interface ResimulationResult {
  assembledTransactionXdr: string;
  minResourceFee: string;
  latestLedger: number;
  authEntryCount: number;
}

export interface TransactionLookupOutcome {
  status: "SUCCESS" | "FAILED" | "NOT_FOUND";
  ledgerNumber: number | null;
  errorMessage?: string;
}

/**
 * Maps a raw Soroban RPC getTransaction response into a normalized terminal or pending outcome.
 */
export function parseGetTransactionResponse(
  transactionResponse: rpc.Api.GetTransactionResponse,
): TransactionLookupOutcome {
  if (transactionResponse.status === rpc.Api.GetTransactionStatus.SUCCESS) {
    return {
      status: "SUCCESS",
      ledgerNumber: transactionResponse.ledger ?? null,
    };
  }
  if (transactionResponse.status === rpc.Api.GetTransactionStatus.FAILED) {
    return {
      status: "FAILED",
      ledgerNumber: transactionResponse.ledger ?? null,
      errorMessage: "Transaction execution FAILED on-chain",
    };
  }
  return {
    status: "NOT_FOUND",
    ledgerNumber: null,
  };
}

export interface SubmissionOutcome {
  txHash: string;
  status: "SUCCESS" | "FAILED" | "TIMEOUT";
  ledgerNumber: number | null;
  errorMessage?: string;
}

export class StellarRpcClient {
  readonly server: rpc.Server;
  readonly rpcUrl: string;
  readonly networkPassphrase: string;
  readonly timeoutMs: number;

  constructor(rpcUrl: string, networkPassphrase: string, timeoutMs = 15_000) {
    this.rpcUrl = rpcUrl;
    this.networkPassphrase = networkPassphrase;
    this.timeoutMs = timeoutMs;
    this.server = new rpc.Server(rpcUrl, { allowHttp: rpcUrl.startsWith("http://") });
  }

  private async withTimeout<T>(operationLabel: string, operation: Promise<T>): Promise<T> {
    let timeoutHandle: ReturnType<typeof setTimeout> | undefined;
    const timeoutPromise = new Promise<never>((_resolve, reject) => {
      timeoutHandle = setTimeout(() => {
        reject(
          new BlockchainSubmissionError(
            `Soroban RPC ${operationLabel} timed out after ${this.timeoutMs}ms`,
          ),
        );
      }, this.timeoutMs);
    });

    try {
      return await Promise.race([operation, timeoutPromise]);
    } finally {
      if (timeoutHandle !== undefined) {
        clearTimeout(timeoutHandle);
      }
    }
  }

  async verifyNetworkPassphrase(): Promise<void> {
    const network = await this.withTimeout("getNetwork", this.server.getNetwork());
    if (network.passphrase !== this.networkPassphrase) {
      throw new ValidationError(
        `RPC network passphrase "${network.passphrase}" does not match configured "${this.networkPassphrase}"`,
      );
    }
  }

  async getLatestLedgerSequence(): Promise<number> {
    const latest = await this.withTimeout("getLatestLedger", this.server.getLatestLedger());
    return latest.sequence;
  }

  async getContractWasmHash(contractId: string): Promise<{
    wasmHashHex: string | null;
    inferredScheme: AuthDigestScheme | null;
  }> {
    const data = await this.withTimeout(
      "getContractData",
      this.server.getContractData(contractId, xdr.ScVal.scvLedgerKeyContractInstance()),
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

  async resimulateAndAssemble(params: {
    feePayerAddress: string;
    hostFunctionXdr: string;
    signedAuthEntryXdrs: string[];
    feeStroops?: string;
    timeoutSeconds?: number;
  }): Promise<ResimulationResult> {
    const sourceAccount = await this.withTimeout(
      "getAccount",
      this.server.getAccount(params.feePayerAddress),
    );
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

    const simulation = await this.withTimeout(
      "simulateTransaction",
      this.server.simulateTransaction(rawTx),
    );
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

  /**
   * Performs a single non-blocking Soroban RPC transaction status lookup without polling.
   */
  async getTransactionOutcome(transactionHash: string): Promise<TransactionLookupOutcome> {
    const transactionResponse = await this.withTimeout(
      "getTransaction",
      this.server.getTransaction(transactionHash),
    );
    return parseGetTransactionResponse(transactionResponse);
  }

  async sendSignedTransactionAndPoll(
    signedTxXdr: string,
    maxWaitMs = 45_000,
  ): Promise<SubmissionOutcome> {
    const parsed = TransactionBuilder.fromXdr(signedTxXdr, this.networkPassphrase);
    const sendRes = await this.withTimeout("sendTransaction", this.server.sendTransaction(parsed));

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
      const lookupOutcome = await this.getTransactionOutcome(sendRes.hash);
      if (lookupOutcome.status === "SUCCESS" || lookupOutcome.status === "FAILED") {
        return {
          txHash: sendRes.hash,
          status: lookupOutcome.status,
          ledgerNumber: lookupOutcome.ledgerNumber,
          errorMessage: lookupOutcome.errorMessage,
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
