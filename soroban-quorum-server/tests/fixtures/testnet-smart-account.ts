import crypto from "node:crypto";
import {
  Address,
  Asset,
  Keypair,
  Networks,
  Operation,
  TransactionBuilder,
  nativeToScVal,
  rpc,
  xdr,
} from "@stellar/stellar-sdk";
import {
  compareScVal,
  normalizeP256SignatureToLowS,
  signerToScVal,
  toBase64Url,
  type ContractSigner,
} from "../../src/integrations/stellar/index.js";

/**
 * Verified canonical Testnet deployments from
 * `smart-account-kit/docs/deployments-stellar-accounts-0.8-2026-10-25.md`.
 */
export const TESTNET_CONTRACTS = {
  RPC_URL: "https://soroban-testnet.stellar.org",
  NETWORK_PASSPHRASE: Networks.TESTNET,
  WASM_V080: "c514d35ea67eaea9bfc1fb3327854c0c06111bc1ddebd4fe217c504c1004b9e1",
  WASM_V073: "203e2970d9fed24fb5fca2e0aeebb3c1e4648b76dd6601567178e6474c9fec6f",
  ED25519_VERIFIER: "CAAVTMCBXEIBPR64EAASKFXERVPYFZA2JYP5A3BG6PESWEFUJX5IHKN4",
  WEBAUTHN_VERIFIER: "CC7EKIHQP3TN4CARQDND6CEOY2UXLWWC2X5GHTD5NLAT7BG5GPZIOM3F",
  SIMPLE_THRESHOLD_POLICY: "CAZ2WFUDXGX265LOEARFEOYYUL6F4BYWXZLGUAWZNJY3MRFPNLSZVS4S",
  XLM_SAC: "CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC",
} as const;

export async function fundTestnetAccount(publicKey: string): Promise<void> {
  const url = `https://friendbot.stellar.org/?addr=${encodeURIComponent(publicKey)}`;
  let lastErr: unknown;
  for (let attempt = 1; attempt <= 3; attempt += 1) {
    try {
      const res = await fetch(url);
      if (res.ok) return;
      const body = await res.text();
      if (body.includes("createAccountAlreadyExist")) return;
      lastErr = new Error(`Friendbot HTTP ${res.status}: ${body.slice(0, 200)}`);
    } catch (err) {
      lastErr = err;
    }
    await new Promise((r) => setTimeout(r, 1500 * attempt));
  }
  throw lastErr ?? new Error("Friendbot funding failed");
}

export async function submitAndWait(
  server: rpc.Server,
  txXdr: string,
  networkPassphrase = Networks.TESTNET,
): Promise<{ hash: string; ledger: number; resultMetaXdr?: string; returnValue?: xdr.ScVal }> {
  const tx = TransactionBuilder.fromXdr(txXdr, networkPassphrase);
  const sendRes = await server.sendTransaction(tx);
  if (sendRes.status === "ERROR") {
    throw new Error(
      `sendTransaction ERROR: ${sendRes.errorResult ? Buffer.from(sendRes.errorResult.toXDR()).toString("base64") : "unknown"}`,
    );
  }

  for (let i = 0; i < 35; i += 1) {
    const res = await server.getTransaction(sendRes.hash);
    if (res.status === rpc.Api.GetTransactionStatus.SUCCESS) {
      return {
        hash: sendRes.hash,
        ledger: res.ledger,
        resultMetaXdr: res.resultMetaXdr
          ? Buffer.from(res.resultMetaXdr.toXDR()).toString("base64")
          : undefined,
        returnValue: res.returnValue,
      };
    }
    if (res.status === rpc.Api.GetTransactionStatus.FAILED) {
      throw new Error(`Transaction ${sendRes.hash} FAILED at ledger ${res.ledger}`);
    }
    await new Promise((r) => setTimeout(r, 1500));
  }
  throw new Error(`Transaction ${sendRes.hash} timed out`);
}

export async function deployTestnetSmartAccount(params: {
  server: rpc.Server;
  deployer: Keypair;
  wasmHashHex: string;
  threshold: number;
  signers: ContractSigner[];
}): Promise<{ contractId: string; deployTxHash: string; ledger: number }> {
  const account = await params.server.getAccount(params.deployer.publicKey());

  // Dedup & sort policies ScMap (only 1 policy here: SimpleThreshold)
  const policyEntries = [
    new xdr.ScMapEntry({
      key: xdr.ScVal.scvAddress(
        Address.fromString(TESTNET_CONTRACTS.SIMPLE_THRESHOLD_POLICY).toScAddress(),
      ),
      val: xdr.ScVal.scvMap([
        new xdr.ScMapEntry({
          key: xdr.ScVal.scvSymbol("threshold"),
          val: xdr.ScVal.scvU32(params.threshold),
        }),
      ]),
    }),
  ].sort((a, b) => compareScVal(a.key, b.key));

  const signerScVals = params.signers.map(signerToScVal);
  const salt = crypto.randomBytes(32);

  const tx = new TransactionBuilder(account, {
    fee: "1000000",
    networkPassphrase: Networks.TESTNET,
  })
    .addOperation(
      Operation.createCustomContract({
        address: Address.fromString(params.deployer.publicKey()),
        wasmHash: Buffer.from(params.wasmHashHex, "hex"),
        salt,
        constructorArgs: [xdr.ScVal.scvVec(signerScVals), xdr.ScVal.scvMap(policyEntries)],
      }),
    )
    .setTimeout(120)
    .build();

  const prepared = await params.server.prepareTransaction(tx);
  prepared.sign(params.deployer);
  const res = await submitAndWait(params.server, prepared.toXDR(), Networks.TESTNET);

  if (!res.returnValue || res.returnValue.type !== "scvAddress") {
    throw new Error("CreateContractV2 did not return new contract Address");
  }
  const contractId = Address.fromScAddress(res.returnValue.address).toString();
  return { contractId, deployTxHash: res.hash, ledger: res.ledger };
}

export async function fundContractWithXlm(params: {
  server: rpc.Server;
  funder: Keypair;
  contractId: string;
  amountXlm: string;
}): Promise<string> {
  const account = await params.server.getAccount(params.funder.publicKey());
  const tx = new TransactionBuilder(account, {
    fee: "1000000",
    networkPassphrase: Networks.TESTNET,
  })
    .addOperation(
      Operation.invokeContractFunction({
        contract: TESTNET_CONTRACTS.XLM_SAC,
        function: "transfer",
        args: [
          nativeToScVal(params.funder.publicKey(), { type: "address" }),
          nativeToScVal(params.contractId, { type: "address" }),
          nativeToScVal(BigInt(Math.floor(Number(params.amountXlm) * 10_000_000)), {
            type: "i128",
          }),
        ],
      }),
    )
    .setTimeout(120)
    .build();
  const prepared = await params.server.prepareTransaction(tx);
  prepared.sign(params.funder);
  const res = await submitAndWait(params.server, prepared.toXDR(), Networks.TESTNET);
  void Asset;
  return res.hash;
}

export async function simulateXlmTransferFromSmartAccount(params: {
  server: rpc.Server;
  sourceFeePayer: string;
  fromContractId: string;
  toAddress: string;
  amountStroops: bigint;
}): Promise<{
  simulatedTxXdr: string;
  hostFunctionXdr: string;
  authEntryXdrs: string[];
  latestLedger: number;
}> {
  const account = await params.server.getAccount(params.sourceFeePayer);
  const op = Operation.invokeContractFunction({
    contract: TESTNET_CONTRACTS.XLM_SAC,
    function: "transfer",
    args: [
      nativeToScVal(params.fromContractId, { type: "address" }),
      nativeToScVal(params.toAddress, { type: "address" }),
      nativeToScVal(params.amountStroops, { type: "i128" }),
    ],
  });

  const rawTx = new TransactionBuilder(account, {
    fee: "100000",
    networkPassphrase: Networks.TESTNET,
  })
    .addOperation(op)
    .setTimeout(120)
    .build();

  const sim = await params.server.simulateTransaction(rawTx);
  if (!rpc.Api.isSimulationSuccess(sim)) {
    throw new Error(`Simulation failed: ${"error" in sim ? sim.error : "unknown"}`);
  }

  const assembled = rpc.assembleTransaction(rawTx, sim).build();
  const invokeOp = assembled.operations[0] as Operation.InvokeHostFunction;
  return {
    simulatedTxXdr: assembled.toXDR(),
    hostFunctionXdr: Buffer.from(invokeOp.func.toXdr()).toString("base64"),
    authEntryXdrs: (invokeOp.auth ?? []).map((a) => Buffer.from(a.toXdr()).toString("base64")),
    latestLedger: sim.latestLedger,
  };
}

/**
 * Software P-256 fixture helper strictly confined to test fixtures.
 * Never used in production paths.
 */
export function createEphemeralSoftwareWebAuthnKey(): {
  publicKey65Hex: string;
  signAuthDigest: (
    authDigest: Buffer,
    origin: string,
    rpId: string,
  ) => {
    authenticatorDataBase64Url: string;
    clientDataJsonBase64Url: string;
    signatureBase64Url: string;
  };
} {
  const { publicKey, privateKey } = crypto.generateKeyPairSync("ec", { namedCurve: "prime256v1" });
  const spki = publicKey.export({ format: "der", type: "spki" });
  const pub65 = spki.subarray(spki.length - 65);

  return {
    publicKey65Hex: pub65.toString("hex"),
    signAuthDigest: (authDigest: Buffer, origin: string, rpId: string) => {
      const rpIdHash = crypto.createHash("sha256").update(rpId).digest();
      const flags = Buffer.from([0x05]); // UP (0x01) + UV (0x04)
      const signCount = Buffer.alloc(4);
      const authData = Buffer.concat([rpIdHash, flags, signCount]);
      const clientData = Buffer.from(
        JSON.stringify({
          type: "webauthn.get",
          challenge: toBase64Url(authDigest),
          origin,
        }),
        "utf8",
      );
      const clientDataHash = crypto.createHash("sha256").update(clientData).digest();
      const derSig = crypto.sign("sha256", Buffer.concat([authData, clientDataHash]), privateKey);
      const lowS = normalizeP256SignatureToLowS(derSig);
      return {
        authenticatorDataBase64Url: authData.toString("base64url"),
        clientDataJsonBase64Url: clientData.toString("base64url"),
        signatureBase64Url: lowS.toString("base64url"),
      };
    },
  };
}
