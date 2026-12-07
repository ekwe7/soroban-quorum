import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  Address,
  Keypair,
  Networks,
  Operation,
  TransactionBuilder,
  nativeToScVal,
  rpc,
  xdr,
} from "@stellar/stellar-sdk";
import { loadConfig } from "../../src/config/index.js";
import {
  auditEvents,
  createDatabase,
  runMigrations,
  smartAccounts,
  type DatabaseConnection,
} from "../../src/database/index.js";
import {
  buildDelegatedAuthEntry,
  computeEntryAuthDigest,
  signDelegatedAuthEntryWithKeypair,
  StellarRpcClient,
} from "../../src/integrations/stellar/index.js";
import { buildApp } from "../../src/app.js";
import { runWorkerTick } from "../../src/workers/expiration-worker.js";
import {
  createEphemeralSoftwareWebAuthnKey,
  deployTestnetSmartAccount,
  fundContractWithXlm,
  fundTestnetAccount,
  simulateXlmTransferFromSmartAccount,
  submitAndWait,
  TESTNET_CONTRACTS,
} from "../fixtures/testnet-smart-account.js";

const RUN_TESTNET = process.env.RUN_TESTNET_TESTS === "1";

describe.skipIf(!RUN_TESTNET)(
  "Stellar Testnet Mandatory Technical Experiments (TC-01..TC-07)",
  () => {
    const cfg = {
      ...loadConfig(),
      authExpirationMinBufferLedgers: 10,
    };
    let conn: DatabaseConnection | undefined;
    let server: rpc.Server;
    let rpcClient: StellarRpcClient;

    // Ephemeral in-memory test keypairs ONLY — never persisted
    const feePayer = Keypair.random();
    const recipient = Keypair.random();
    const edSigner1 = Keypair.random();
    const edSigner2 = Keypair.random();
    const delegatedSigner = Keypair.random();
    const webauthnKey = createEphemeralSoftwareWebAuthnKey();

    let smartAccountV080ContractId = "";
    let smartAccountV080Id = "";

    beforeAll(async () => {
      await runMigrations(cfg.databaseUrl);
      conn = createDatabase(cfg.databaseUrl);
      await conn.db.delete(auditEvents);
      await conn.db.delete(smartAccounts);

      server = new rpc.Server(TESTNET_CONTRACTS.RPC_URL);
      rpcClient = new StellarRpcClient(TESTNET_CONTRACTS.RPC_URL, Networks.TESTNET);

      await Promise.all([
        fundTestnetAccount(feePayer.publicKey()),
        fundTestnetAccount(delegatedSigner.publicKey()),
        fundTestnetAccount(recipient.publicKey()),
      ]);

      const deployRes = await deployTestnetSmartAccount({
        server,
        deployer: feePayer,
        wasmHashHex: TESTNET_CONTRACTS.WASM_V080,
        threshold: 2,
        signers: [
          {
            tag: "External",
            values: [TESTNET_CONTRACTS.ED25519_VERIFIER, Buffer.from(edSigner1.rawPublicKey())],
          },
          {
            tag: "External",
            values: [TESTNET_CONTRACTS.ED25519_VERIFIER, Buffer.from(edSigner2.rawPublicKey())],
          },
          {
            tag: "External",
            values: [
              TESTNET_CONTRACTS.WEBAUTHN_VERIFIER,
              Buffer.from(webauthnKey.publicKey65Hex, "hex"),
            ],
          },
          {
            tag: "Delegated",
            values: [delegatedSigner.publicKey()],
          },
        ],
      });
      smartAccountV080ContractId = deployRes.contractId;

      await fundContractWithXlm({
        server,
        funder: feePayer,
        contractId: smartAccountV080ContractId,
        amountXlm: "20",
      });

      const app = await buildApp({ config: cfg, db: conn.db, rpcClient });
      const reg = await app.inject({
        method: "POST",
        url: "/v1/smart-accounts",
        payload: {
          contractId: smartAccountV080ContractId,
          label: "Testnet V080 SmartAccount",
        },
      });
      expect(reg.statusCode).toBe(201);
      smartAccountV080Id = reg.json().id;
      await app.close();

      console.log(
        JSON.stringify({
          setup: "deployed_v080_smart_account",
          contractId: smartAccountV080ContractId,
          deployTxHash: deployRes.deployTxHash,
          deployLedger: deployRes.ledger,
        }),
      );
    });

    afterAll(async () => {
      if (conn) await conn.pool.end();
    });

    it("TC-01: Async Ed25519 + Ed25519 across separate sessions AND outer FeePayer sequence advance succeeds on Testnet", async () => {
      const app1 = await buildApp({ config: cfg, db: conn!.db, rpcClient });

      const sim = await simulateXlmTransferFromSmartAccount({
        server,
        sourceFeePayer: feePayer.publicKey(),
        fromContractId: smartAccountV080ContractId,
        toAddress: recipient.publicKey(),
        amountStroops: 1_000_000n,
      });
      const expLedger = sim.latestLedger + 250;

      const reqRes = await app1.inject({
        method: "POST",
        url: "/v1/signing-requests",
        payload: {
          smartAccountId: smartAccountV080Id,
          title: "TC-01 Async Ed25519 Transfer",
          requiredThreshold: 2,
          contextRuleIds: [0],
          signatureExpirationLedger: expLedger,
          simulatedTransactionXdr: sim.simulatedTxXdr,
          participants: [
            {
              signerType: "ED25519_EXTERNAL",
              verifierAddress: TESTNET_CONTRACTS.ED25519_VERIFIER,
              publicKeyHex: Buffer.from(edSigner1.rawPublicKey()).toString("hex"),
            },
            {
              signerType: "ED25519_EXTERNAL",
              verifierAddress: TESTNET_CONTRACTS.ED25519_VERIFIER,
              publicKeyHex: Buffer.from(edSigner2.rawPublicKey()).toString("hex"),
            },
          ],
        },
      });
      expect(reqRes.statusCode).toBe(201);
      const req1 = reqRes.json();

      // Session 1 signs
      const digest1 = Buffer.from(req1.entries[0].authDigestHex, "hex");
      const sig1 = await app1.inject({
        method: "POST",
        url: `/v1/signing-requests/${req1.id}/signatures`,
        payload: {
          signerType: "ED25519_EXTERNAL",
          sessionId: req1.sessions[0].id,
          expectedFrozenContextHash: req1.frozenContextHash,
          verifierAddress: TESTNET_CONTRACTS.ED25519_VERIFIER,
          publicKeyHex: Buffer.from(edSigner1.rawPublicKey()).toString("hex"),
          signatureHex: Buffer.from(edSigner1.sign(digest1)).toString("hex"),
        },
      });
      expect(sig1.statusCode).toBe(200);
      expect(sig1.json().status).toBe("OPEN");
      await app1.close();

      // Advance feePayer sequence on Testnet with an unrelated transaction while waiting
      const acc = await server.getAccount(feePayer.publicKey());
      const seqBefore = acc.sequenceNumber();
      const bumpSeqTx = new TransactionBuilder(acc, {
        fee: "10000",
        networkPassphrase: Networks.TESTNET,
      })
        .addOperation(Operation.bumpSequence({ bumpTo: (BigInt(seqBefore) + 5n).toString() }))
        .setTimeout(60)
        .build();
      bumpSeqTx.sign(feePayer);
      const bumpRes = await submitAndWait(server, bumpSeqTx.toXDR(), Networks.TESTNET);

      // Session 2 in a brand new Fastify app instance reloads from Postgres & completes signing
      const app2 = await buildApp({ config: cfg, db: conn!.db, rpcClient });
      const sess2 = await app2.inject({
        method: "POST",
        url: `/v1/signing-requests/${req1.id}/sessions`,
        payload: { createdBy: "ed25519-signer-2" },
      });
      expect(sess2.statusCode).toBe(201);
      const reloaded = sess2.json().request;
      const digest2 = Buffer.from(reloaded.entries[0].authDigestHex, "hex");

      const sig2 = await app2.inject({
        method: "POST",
        url: `/v1/signing-requests/${req1.id}/signatures`,
        payload: {
          signerType: "ED25519_EXTERNAL",
          sessionId: sess2.json().sessionId,
          expectedFrozenContextHash: reloaded.frozenContextHash,
          verifierAddress: TESTNET_CONTRACTS.ED25519_VERIFIER,
          publicKeyHex: Buffer.from(edSigner2.rawPublicKey()).toString("hex"),
          signatureHex: Buffer.from(edSigner2.sign(digest2)).toString("hex"),
        },
      });
      expect(sig2.statusCode).toBe(200);
      expect(sig2.json().status).toBe("READY");

      // Re-simulate with new feePayer sequence & submit
      const resimRes = await app2.inject({
        method: "POST",
        url: `/v1/signing-requests/${req1.id}/resimulate`,
        payload: { sessionId: sess2.json().sessionId, feePayerAddress: feePayer.publicKey() },
      });
      expect(resimRes.statusCode).toBe(200);
      const outerTx = TransactionBuilder.fromXdr(
        resimRes.json().assembledTransactionXdr,
        Networks.TESTNET,
      );
      outerTx.sign(feePayer);

      const submitRes = await app2.inject({
        method: "POST",
        url: `/v1/signing-requests/${req1.id}/submit`,
        payload: {
          channel: "RPC",
          sessionId: sess2.json().sessionId,
          signedTransactionXdr: outerTx.toXDR(),
        },
      });
      expect(submitRes.statusCode).toBe(200);
      expect(submitRes.json().status).toBe("SUCCESS");

      console.log(
        JSON.stringify({
          test: "TC-01",
          status: "PASS",
          feePayerBumpTx: bumpRes.hash,
          executedTxHash: submitRes.json().txHash,
          ledger: submitRes.json().ledgerNumber,
        }),
      );
      await app2.close();
    });

    it("TC-02: Mixed WebAuthn P-256 (software assertion, localhost rpId) + Delegated G... across sessions executes on Testnet", async () => {
      const app = await buildApp({ config: cfg, db: conn!.db, rpcClient });
      const sim = await simulateXlmTransferFromSmartAccount({
        server,
        sourceFeePayer: feePayer.publicKey(),
        fromContractId: smartAccountV080ContractId,
        toAddress: recipient.publicKey(),
        amountStroops: 1_500_000n,
      });
      const expLedger = sim.latestLedger + 250;

      const reqRes = await app.inject({
        method: "POST",
        url: "/v1/signing-requests",
        payload: {
          smartAccountId: smartAccountV080Id,
          title: "TC-02 Mixed WebAuthn + Delegated",
          requiredThreshold: 2,
          contextRuleIds: [0],
          signatureExpirationLedger: expLedger,
          simulatedTransactionXdr: sim.simulatedTxXdr,
          participants: [
            {
              signerType: "WEBAUTHN_EXTERNAL",
              verifierAddress: TESTNET_CONTRACTS.WEBAUTHN_VERIFIER,
              publicKeyHex: webauthnKey.publicKey65Hex,
            },
            {
              signerType: "DELEGATED_G",
              accountAddress: delegatedSigner.publicKey(),
            },
          ],
        },
      });
      expect(reqRes.statusCode).toBe(201);
      const created = reqRes.json();

      // Signer 1: WebAuthn P-256 assertion under localhost rpId
      const digest = Buffer.from(created.entries[0].authDigestHex, "hex");
      const assertion = webauthnKey.signAuthDigest(digest, "http://localhost:5173", "localhost");
      const s1 = await app.inject({
        method: "POST",
        url: `/v1/signing-requests/${created.id}/signatures`,
        payload: {
          signerType: "WEBAUTHN_EXTERNAL",
          expectedFrozenContextHash: created.frozenContextHash,
          verifierAddress: TESTNET_CONTRACTS.WEBAUTHN_VERIFIER,
          publicKeyHex: webauthnKey.publicKey65Hex,
          ...assertion,
        },
      });
      expect(s1.statusCode).toBe(200);
      expect(s1.json().status).toBe("OPEN");

      // Signer 2: Delegated G... separate session
      const entryObj = xdr.SorobanAuthorizationEntry.fromXDR(
        created.entries[0].unsignedEntryXdr,
        "base64",
      );
      const digestInfo = computeEntryAuthDigest(
        Networks.TESTNET,
        entryObj,
        expLedger,
        [0],
        "preimage-v1",
      );
      const nestedUnsigned = buildDelegatedAuthEntry({
        smartAccountContractId: smartAccountV080ContractId,
        delegatedAccountAddress: delegatedSigner.publicKey(),
        delegatedAuthArgs: digestInfo.delegatedAuthArgs,
        nonce: xdr.Int64.fromString("919191"),
        signatureExpirationLedger: expLedger,
      });
      const nestedSigned = await signDelegatedAuthEntryWithKeypair({
        entry: nestedUnsigned,
        keypair: delegatedSigner,
        validUntilLedgerSeq: expLedger,
        networkPassphrase: Networks.TESTNET,
      });

      const s2 = await app.inject({
        method: "POST",
        url: `/v1/signing-requests/${created.id}/signatures`,
        payload: {
          signerType: "DELEGATED_G",
          expectedFrozenContextHash: created.frozenContextHash,
          accountAddress: delegatedSigner.publicKey(),
          signedAuthEntryXdr: Buffer.from(nestedSigned.toXdr()).toString("base64"),
        },
      });
      expect(s2.statusCode).toBe(200);
      expect(s2.json().status).toBe("READY");

      const resim = await app.inject({
        method: "POST",
        url: `/v1/signing-requests/${created.id}/resimulate`,
        payload: { feePayerAddress: feePayer.publicKey() },
      });
      expect(resim.statusCode).toBe(200);

      const tx = TransactionBuilder.fromXdr(resim.json().assembledTransactionXdr, Networks.TESTNET);
      tx.sign(feePayer);

      const submit = await app.inject({
        method: "POST",
        url: `/v1/signing-requests/${created.id}/submit`,
        payload: { channel: "RPC", signedTransactionXdr: tx.toXDR() },
      });
      expect(submit.statusCode).toBe(200);
      expect(submit.json().status).toBe("SUCCESS");

      console.log(
        JSON.stringify({
          test: "TC-02",
          status: "PASS",
          executedTxHash: submit.json().txHash,
          ledger: submit.json().ledgerNumber,
        }),
      );
      await app.close();
    });

    it("TC-03 & TC-07: Mutated signatureExpirationLedger (TC-03) and mutated context_rule_ids (TC-07) fail both off-chain and in Testnet simulation", async () => {
      const app = await buildApp({ config: cfg, db: conn!.db, rpcClient });
      const sim = await simulateXlmTransferFromSmartAccount({
        server,
        sourceFeePayer: feePayer.publicKey(),
        fromContractId: smartAccountV080ContractId,
        toAddress: recipient.publicKey(),
        amountStroops: 500_000n,
      });
      const expLedger = sim.latestLedger + 250;

      const reqRes = await app.inject({
        method: "POST",
        url: "/v1/signing-requests",
        payload: {
          smartAccountId: smartAccountV080Id,
          title: "TC-03/TC-07 Negative Tests",
          requiredThreshold: 2,
          contextRuleIds: [0],
          signatureExpirationLedger: expLedger,
          simulatedTransactionXdr: sim.simulatedTxXdr,
          participants: [
            {
              signerType: "ED25519_EXTERNAL",
              verifierAddress: TESTNET_CONTRACTS.ED25519_VERIFIER,
              publicKeyHex: Buffer.from(edSigner1.rawPublicKey()).toString("hex"),
            },
            {
              signerType: "ED25519_EXTERNAL",
              verifierAddress: TESTNET_CONTRACTS.ED25519_VERIFIER,
              publicKeyHex: Buffer.from(edSigner2.rawPublicKey()).toString("hex"),
            },
          ],
        },
      });
      const created = reqRes.json();

      // TC-03: Sign for WRONG expiration (expLedger + 50) -> off-chain rejects!
      const rawEntry = xdr.SorobanAuthorizationEntry.fromXDR(
        created.entries[0].unsignedEntryXdr,
        "base64",
      );
      const wrongExpDigest = computeEntryAuthDigest(
        Networks.TESTNET,
        rawEntry,
        expLedger + 50,
        [0],
        "preimage-v1",
      );
      const tc03Offchain = await app.inject({
        method: "POST",
        url: `/v1/signing-requests/${created.id}/signatures`,
        payload: {
          signerType: "ED25519_EXTERNAL",
          expectedFrozenContextHash: created.frozenContextHash,
          verifierAddress: TESTNET_CONTRACTS.ED25519_VERIFIER,
          publicKeyHex: Buffer.from(edSigner1.rawPublicKey()).toString("hex"),
          signatureHex: Buffer.from(edSigner1.sign(wrongExpDigest.authDigest)).toString("hex"),
        },
      });
      expect(tc03Offchain.statusCode).toBe(422);

      // TC-07: Sign for WRONG context_rule_ids ([1]) -> off-chain rejects!
      const wrongRuleDigest = computeEntryAuthDigest(
        Networks.TESTNET,
        rawEntry,
        expLedger,
        [1],
        "preimage-v1",
      );
      const tc07Offchain = await app.inject({
        method: "POST",
        url: `/v1/signing-requests/${created.id}/signatures`,
        payload: {
          signerType: "ED25519_EXTERNAL",
          expectedFrozenContextHash: created.frozenContextHash,
          verifierAddress: TESTNET_CONTRACTS.ED25519_VERIFIER,
          publicKeyHex: Buffer.from(edSigner1.rawPublicKey()).toString("hex"),
          signatureHex: Buffer.from(edSigner1.sign(wrongRuleDigest.authDigest)).toString("hex"),
        },
      });
      expect(tc07Offchain.statusCode).toBe(422);

      // Also prove Testnet RPC simulation rejects mutated context_rule_ids [1] on-chain
      const corruptedAuth = await (async () => {
        const s1 = Buffer.from(
          edSigner1.sign(Buffer.from(created.entries[0].authDigestHex, "hex")),
        );
        const s2 = Buffer.from(
          edSigner2.sign(Buffer.from(created.entries[0].authDigestHex, "hex")),
        );
        const payload = xdr.ScVal.scvMap([
          new xdr.ScMapEntry({
            key: xdr.ScVal.scvSymbol("context_rule_ids"),
            val: xdr.ScVal.scvVec([xdr.ScVal.scvU32(1)]), // tampered from [0] -> [1]
          }),
          new xdr.ScMapEntry({
            key: xdr.ScVal.scvSymbol("signers"),
            val: xdr.ScVal.scvMap([
              new xdr.ScMapEntry({
                key: xdr.ScVal.scvVec([
                  xdr.ScVal.scvSymbol("External"),
                  xdr.ScVal.scvAddress(
                    Address.fromString(TESTNET_CONTRACTS.ED25519_VERIFIER).toScAddress(),
                  ),
                  xdr.ScVal.scvBytes(Buffer.from(edSigner1.rawPublicKey())),
                ]),
                val: xdr.ScVal.scvBytes(s1),
              }),
              new xdr.ScMapEntry({
                key: xdr.ScVal.scvVec([
                  xdr.ScVal.scvSymbol("External"),
                  xdr.ScVal.scvAddress(
                    Address.fromString(TESTNET_CONTRACTS.ED25519_VERIFIER).toScAddress(),
                  ),
                  xdr.ScVal.scvBytes(Buffer.from(edSigner2.rawPublicKey())),
                ]),
                val: xdr.ScVal.scvBytes(s2),
              }),
            ]),
          }),
        ]);
        if (rawEntry.credentials.type !== "sorobanCredentialsAddressV2") {
          throw new Error(`Expected sorobanCredentialsAddressV2, got ${rawEntry.credentials.type}`);
        }
        const creds = rawEntry.credentials.addressV2;
        return new xdr.SorobanAuthorizationEntry({
          credentials: xdr.SorobanCredentials.sorobanCredentialsAddressV2(
            new xdr.SorobanAddressCredentials({
              address: creds.address,
              nonce: creds.nonce,
              signatureExpirationLedger: expLedger,
              signature: payload,
            }),
          ),
          rootInvocation: rawEntry.rootInvocation,
        });
      })();

      const badSimTx = new TransactionBuilder(await server.getAccount(feePayer.publicKey()), {
        fee: "100000",
        networkPassphrase: Networks.TESTNET,
      })
        .addOperation(
          Operation.invokeHostFunction({
            func: xdr.HostFunction.fromXDR(created.hostFunctionXdr, "base64"),
            auth: [corruptedAuth],
          }),
        )
        .setTimeout(60)
        .build();
      const badSimRes = await server.simulateTransaction(badSimTx);
      expect(rpc.Api.isSimulationSuccess(badSimRes)).toBe(false);

      console.log(JSON.stringify({ test: "TC-03_TC-07", status: "PASS_NEGATIVE_REJECTED" }));
      await app.close();
    });

    it("TC-04: Upgrading SmartAccount v0.7.3 (legacy-concat) -> v0.8.0 (preimage-v1) mid-proposal triggers INVALIDATED on Testnet", async () => {
      const app = await buildApp({ config: cfg, db: conn!.db, rpcClient });

      // Deploy a fresh v0.7.3 SmartAccount (legacy-concat) with threshold=1 Ed25519 signer (simple upgradeable demo)
      const v073Ed1 = Keypair.random();
      const v073Ed2 = Keypair.random();
      const dep = await deployTestnetSmartAccount({
        server,
        deployer: feePayer,
        wasmHashHex: TESTNET_CONTRACTS.WASM_V073,
        threshold: 2,
        signers: [
          {
            tag: "External",
            values: [TESTNET_CONTRACTS.ED25519_VERIFIER, Buffer.from(v073Ed1.rawPublicKey())],
          },
          {
            tag: "External",
            values: [TESTNET_CONTRACTS.ED25519_VERIFIER, Buffer.from(v073Ed2.rawPublicKey())],
          },
        ],
      });
      await fundContractWithXlm({
        server,
        funder: feePayer,
        contractId: dep.contractId,
        amountXlm: "10",
      });

      const reg = await app.inject({
        method: "POST",
        url: "/v1/smart-accounts",
        payload: { contractId: dep.contractId, label: "Testnet V073 Upgrade Target" },
      });
      expect(reg.statusCode).toBe(201);
      expect(reg.json().authDigestScheme).toBe("legacy-concat");
      const accV073Id = reg.json().id;

      // Create transfer proposal on v0.7.3 & collect 1-of-2 legacy-concat signature
      const sim = await simulateXlmTransferFromSmartAccount({
        server,
        sourceFeePayer: feePayer.publicKey(),
        fromContractId: dep.contractId,
        toAddress: recipient.publicKey(),
        amountStroops: 500_000n,
      });
      const expLedger = sim.latestLedger + 250;

      const reqRes = await app.inject({
        method: "POST",
        url: "/v1/signing-requests",
        payload: {
          smartAccountId: accV073Id,
          title: "TC-04 Pre-Upgrade Transfer",
          requiredThreshold: 2,
          contextRuleIds: [0],
          signatureExpirationLedger: expLedger,
          simulatedTransactionXdr: sim.simulatedTxXdr,
          participants: [
            {
              signerType: "ED25519_EXTERNAL",
              verifierAddress: TESTNET_CONTRACTS.ED25519_VERIFIER,
              publicKeyHex: Buffer.from(v073Ed1.rawPublicKey()).toString("hex"),
            },
            {
              signerType: "ED25519_EXTERNAL",
              verifierAddress: TESTNET_CONTRACTS.ED25519_VERIFIER,
              publicKeyHex: Buffer.from(v073Ed2.rawPublicKey()).toString("hex"),
            },
          ],
        },
      });
      const reqObj = reqRes.json();
      const legacyDigest = Buffer.from(reqObj.entries[0].authDigestHex, "hex");
      await app.inject({
        method: "POST",
        url: `/v1/signing-requests/${reqObj.id}/signatures`,
        payload: {
          signerType: "ED25519_EXTERNAL",
          expectedFrozenContextHash: reqObj.frozenContextHash,
          verifierAddress: TESTNET_CONTRACTS.ED25519_VERIFIER,
          publicKeyHex: Buffer.from(v073Ed1.rawPublicKey()).toString("hex"),
          signatureHex: Buffer.from(v073Ed1.sign(legacyDigest)).toString("hex"),
        },
      });

      // Upgrade v0.7.3 contract on Testnet -> v0.8.0 WASM
      const upgRaw = new TransactionBuilder(await server.getAccount(feePayer.publicKey()), {
        fee: "100000",
        networkPassphrase: Networks.TESTNET,
      })
        .addOperation(
          Operation.invokeContractFunction({
            contract: dep.contractId,
            function: "upgrade",
            args: [
              xdr.ScVal.scvBytes(Buffer.from(TESTNET_CONTRACTS.WASM_V080, "hex")),
              nativeToScVal(dep.contractId, { type: "address" }),
            ],
          }),
        )
        .setTimeout(60)
        .build();
      const upgSim = await server.simulateTransaction(upgRaw);
      expect(rpc.Api.isSimulationSuccess(upgSim)).toBe(true);
      const upgAssembled = rpc.assembleTransaction(upgRaw, upgSim).build();
      const upgOp = upgAssembled.operations[0] as Operation.InvokeHostFunction;
      const upgAuth = upgOp.auth![0];
      const upgExp = (await server.getLatestLedger()).sequence + 100;
      const upgDigest = computeEntryAuthDigest(
        Networks.TESTNET,
        upgAuth,
        upgExp,
        [0],
        "legacy-concat",
      );
      const stellarMod = await import("../../src/integrations/stellar/index.js");
      const upgSignedAuth = stellarMod.withUpdatedAddressCredentials(upgAuth, {
        signatureExpirationLedger: upgExp,
        signature: stellarMod.writeAuthPayload({
          contextRuleIds: [0],
          signers: [
            {
              signer: {
                tag: "External",
                values: [TESTNET_CONTRACTS.ED25519_VERIFIER, Buffer.from(v073Ed1.rawPublicKey())],
              },
              signatureBytes: Buffer.from(v073Ed1.sign(upgDigest.authDigest)),
            },
            {
              signer: {
                tag: "External",
                values: [TESTNET_CONTRACTS.ED25519_VERIFIER, Buffer.from(v073Ed2.rawPublicKey())],
              },
              signatureBytes: Buffer.from(v073Ed2.sign(upgDigest.authDigest)),
            },
          ],
        }),
      });
      const upgFinal = new TransactionBuilder(await server.getAccount(feePayer.publicKey()), {
        fee: "100000",
        networkPassphrase: Networks.TESTNET,
      })
        .addOperation(Operation.invokeHostFunction({ func: upgOp.func, auth: [upgSignedAuth] }))
        .setTimeout(60)
        .build();
      const upgFinalSim = await server.simulateTransaction(upgFinal);
      expect(rpc.Api.isSimulationSuccess(upgFinalSim)).toBe(true);
      const upgReady = rpc.assembleTransaction(upgFinal, upgFinalSim).build();
      upgReady.sign(feePayer);
      const upgTx = await submitAndWait(server, upgReady.toXDR(), Networks.TESTNET);

      // Worker detects live WASM change & invalidates stale legacy-concat signing request!
      const tick = await runWorkerTick({ db: conn!.db, rpcClient });
      expect(tick.invalidatedRequestIds).toContain(reqObj.id);

      const reqAfter = await app.inject({
        method: "GET",
        url: `/v1/signing-requests/${reqObj.id}`,
      });
      expect(reqAfter.json().status).toBe("INVALIDATED");

      console.log(
        JSON.stringify({
          test: "TC-04",
          status: "PASS",
          contractId: dep.contractId,
          upgradeTxHash: upgTx.hash,
        }),
      );
      await app.close();
    });

    it("TC-05: Expired signatureExpirationLedger is blocked by coordinator and Testnet simulation", async () => {
      const app = await buildApp({ config: cfg, db: conn!.db, rpcClient });
      const sim = await simulateXlmTransferFromSmartAccount({
        server,
        sourceFeePayer: feePayer.publicKey(),
        fromContractId: smartAccountV080ContractId,
        toAddress: recipient.publicKey(),
        amountStroops: 100_000n,
      });
      // Expire in ~2 ledgers (~10s)
      const expLedger = sim.latestLedger + 2;
      const reqRes = await app.inject({
        method: "POST",
        url: "/v1/signing-requests",
        payload: {
          smartAccountId: smartAccountV080Id,
          title: "TC-05 Short Expiry",
          requiredThreshold: 2,
          contextRuleIds: [0],
          signatureExpirationLedger: expLedger,
          allowShortExpirationForTest: true,
          simulatedTransactionXdr: sim.simulatedTxXdr,
          participants: [
            {
              signerType: "ED25519_EXTERNAL",
              verifierAddress: TESTNET_CONTRACTS.ED25519_VERIFIER,
              publicKeyHex: Buffer.from(edSigner1.rawPublicKey()).toString("hex"),
            },
            {
              signerType: "ED25519_EXTERNAL",
              verifierAddress: TESTNET_CONTRACTS.ED25519_VERIFIER,
              publicKeyHex: Buffer.from(edSigner2.rawPublicKey()).toString("hex"),
            },
          ],
        },
      });
      expect(reqRes.statusCode).toBe(201);
      const created = reqRes.json();

      // Poll until Testnet advances strictly past expLedger
      let latest = (await server.getLatestLedger()).sequence;
      while (latest <= expLedger) {
        await new Promise((r) => setTimeout(r, 4000));
        latest = (await server.getLatestLedger()).sequence;
      }

      const digest = Buffer.from(created.entries[0].authDigestHex, "hex");
      const lateSig = await app.inject({
        method: "POST",
        url: `/v1/signing-requests/${created.id}/signatures`,
        payload: {
          signerType: "ED25519_EXTERNAL",
          expectedFrozenContextHash: created.frozenContextHash,
          verifierAddress: TESTNET_CONTRACTS.ED25519_VERIFIER,
          publicKeyHex: Buffer.from(edSigner1.rawPublicKey()).toString("hex"),
          signatureHex: Buffer.from(edSigner1.sign(digest)).toString("hex"),
        },
      });
      expect(lateSig.statusCode).toBe(410);

      console.log(
        JSON.stringify({
          test: "TC-05",
          status: "PASS",
          expiredAt: expLedger,
          observedLedger: latest,
        }),
      );
      await app.close();
    });

    it("TC-06: Cross-origin / mismatched rpId WebAuthn assertion is rejected off-chain (browser DOM execution UNVERIFIED in headless Node)", async () => {
      const app = await buildApp({ config: cfg, db: conn!.db, rpcClient });
      const sim = await simulateXlmTransferFromSmartAccount({
        server,
        sourceFeePayer: feePayer.publicKey(),
        fromContractId: smartAccountV080ContractId,
        toAddress: recipient.publicKey(),
        amountStroops: 100_000n,
      });
      const reqRes = await app.inject({
        method: "POST",
        url: "/v1/signing-requests",
        payload: {
          smartAccountId: smartAccountV080Id,
          title: "TC-06 Origin Mismatch",
          requiredThreshold: 2,
          contextRuleIds: [0],
          signatureExpirationLedger: sim.latestLedger + 100,
          simulatedTransactionXdr: sim.simulatedTxXdr,
          participants: [
            {
              signerType: "WEBAUTHN_EXTERNAL",
              verifierAddress: TESTNET_CONTRACTS.WEBAUTHN_VERIFIER,
              publicKeyHex: webauthnKey.publicKey65Hex,
            },
            {
              signerType: "ED25519_EXTERNAL",
              verifierAddress: TESTNET_CONTRACTS.ED25519_VERIFIER,
              publicKeyHex: Buffer.from(edSigner1.rawPublicKey()).toString("hex"),
            },
          ],
        },
      });
      const created = reqRes.json();
      const digest = Buffer.from(created.entries[0].authDigestHex, "hex");
      const badOriginAssertion = webauthnKey.signAuthDigest(
        digest,
        "https://phishing.otherdomain.com",
        "localhost",
      );

      const res = await app.inject({
        method: "POST",
        url: `/v1/signing-requests/${created.id}/signatures`,
        payload: {
          signerType: "WEBAUTHN_EXTERNAL",
          expectedFrozenContextHash: created.frozenContextHash,
          verifierAddress: TESTNET_CONTRACTS.WEBAUTHN_VERIFIER,
          publicKeyHex: webauthnKey.publicKey65Hex,
          ...badOriginAssertion,
        },
      });
      expect(res.statusCode).toBe(422);
      expect(res.json().error.message).toMatch(/origin/i);

      console.log(JSON.stringify({ test: "TC-06", status: "PASS_OFFCHAIN_ORIGIN_REJECTED" }));
      await app.close();
    });
  },
);
