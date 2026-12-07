import crypto from "node:crypto";
import http from "node:http";
import { Address, StrKey, xdr } from "@stellar/stellar-sdk";
import { buildApp } from "../../src/app.js";
import { loadConfig } from "../../src/config/index.js";
import { createDatabase, runMigrations } from "../../src/database/index.js";
import type { StellarRpcClient } from "../../src/integrations/stellar/index.js";

const API_PORT = 3101;
const META_PORT = 3102;
const E2E_OPERATOR_TOKEN = "e2e-operator-secret-token-2026";
const LATEST_LEDGER = 50_000;

function buildSampleAuthEntryXdr(contractId: string): string {
  const authEntry = new xdr.SorobanAuthorizationEntry({
    credentials: xdr.SorobanCredentials.sorobanCredentialsAddress(
      new xdr.SorobanAddressCredentials({
        address: Address.fromString(contractId).toScAddress(),
        nonce: xdr.Int64.fromString("424242"),
        signatureExpirationLedger: LATEST_LEDGER + 500,
        signature: xdr.ScVal.scvVec([]),
      }),
    ),
    rootInvocation: new xdr.SorobanAuthorizedInvocation({
      function: xdr.SorobanAuthorizedFunction.sorobanAuthorizedFunctionTypeContractFn(
        new xdr.InvokeContractArgs({
          contractAddress: Address.fromString(contractId).toScAddress(),
          functionName: "transfer",
          args: [],
        }),
      ),
      subInvocations: [],
    }),
  });

  return authEntry.toXDR("base64");
}

function buildSampleHostFunctionXdr(contractId: string): string {
  const invoke = new xdr.InvokeContractArgs({
    contractAddress: Address.fromString(contractId).toScAddress(),
    functionName: "transfer",
    args: [],
  });
  return xdr.HostFunction.hostFunctionTypeInvokeContract(invoke).toXDR("base64");
}

async function main() {
  const baseCfg = loadConfig();
  await runMigrations(baseCfg.databaseUrl);
  const { pool, db } = createDatabase(baseCfg.databaseUrl);

  const defaultContract = StrKey.encodeContract(crypto.randomBytes(32));
  const sampleAuthXdr = buildSampleAuthEntryXdr(defaultContract);
  const sampleHostFunctionXdr = buildSampleHostFunctionXdr(defaultContract);
  const sampleTxDataXdr = "AAAAAQ==";

  const metaServer = http.createServer((_req, res) => {
    res.setHeader("Content-Type", "application/json");
    res.end(
      JSON.stringify({
        contractId: defaultContract,
        hostFunctionXdr: sampleHostFunctionXdr,
        authEntryXdr: sampleAuthXdr,
      }),
    );
  });
  await new Promise<void>((resolve) => metaServer.listen(META_PORT, "127.0.0.1", resolve));

  const config = {
    ...baseCfg,
    port: API_PORT,
    host: "127.0.0.1",
    corsOrigins: ["http://localhost:5174"],
    webauthnRpId: "localhost",
    webauthnAllowedOrigins: ["http://localhost:5174"],
    operatorApiToken: E2E_OPERATOR_TOKEN,
    allowUnauthenticatedProxyMode: false,
    rateLimitMax: 0,
  };

  const rpcClient = {
    verifyNetworkPassphrase: async () => config.stellarNetworkPassphrase,
    getLatestLedger: async () => LATEST_LEDGER,
    getLatestLedgerSequence: async () => LATEST_LEDGER,
    getContractWasmHash: async () => ({
      wasmHashHex: "e".repeat(64),
      inferredScheme: "preimage-v1" as const,
    }),
    simulateTransaction: async () => ({
      latestLedger: LATEST_LEDGER,
      minResourceFee: "1000",
      transactionDataXdr: sampleTxDataXdr,
      authEntries: [{ index: 0, xdr: sampleAuthXdr }],
    }),
  } as unknown as StellarRpcClient;

  const app = await buildApp({ config, db, rpcClient });

  const shutdown = async () => {
    await app.close();
    await pool.end();
    metaServer.close();
    process.exit(0);
  };
  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);

  await app.listen({ port: API_PORT, host: "127.0.0.1" });
}

main().catch((err) => {
  console.error("E2E backend harness failed:", err);
  process.exit(1);
});
