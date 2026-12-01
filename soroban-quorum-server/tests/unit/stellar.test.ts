import crypto from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  Address,
  Keypair,
  Networks,
  Operation,
  rpc,
  StrKey,
  TransactionBuilder,
  xdr,
} from "@stellar/stellar-sdk";
import {
  buildDelegatedAuthEntry,
  compareScVal,
  computeEntryAuthDigest,
  computeFrozenContextHash,
  extractFromSimulatedTransaction,
  extractWebAuthnCredentialIdBase64Url,
  inspectWalletMutations,
  normalizeP256SignatureToLowS,
  normalizeWebAuthnPublicKeyHex,
  parseAuthEntryXdr,
  parseGetTransactionResponse,
  signDelegatedAuthEntryWithKeypair,
  signerFingerprint,
  signerToScVal,
  StellarRpcClient,
  toBase64Url,
  verifyDelegatedAuthEntry,
  verifyEd25519ExternalSignature,
  verifyWebAuthnSignature,
  writeAuthPayload,
} from "../../src/integrations/stellar/index.js";

const SAMPLE_CONTRACT = StrKey.encodeContract(Buffer.alloc(32, 0xaa));

const VERIFIER_ADDR = StrKey.encodeContract(Buffer.alloc(32, 0xbb));

function makeSampleAuthEntry(nonceVal = "12345", expiration = 5000): xdr.SorobanAuthorizationEntry {
  return new xdr.SorobanAuthorizationEntry({
    credentials: xdr.SorobanCredentials.sorobanCredentialsAddressV2(
      new xdr.SorobanAddressCredentials({
        address: Address.fromString(SAMPLE_CONTRACT).toScAddress(),
        nonce: xdr.Int64.fromString(nonceVal),
        signatureExpirationLedger: expiration,
        signature: xdr.ScVal.scvVoid(),
      }),
    ),
    rootInvocation: new xdr.SorobanAuthorizedInvocation({
      function: xdr.SorobanAuthorizedFunction.sorobanAuthorizedFunctionTypeContractFn(
        new xdr.InvokeContractArgs({
          contractAddress: Address.fromString(VERIFIER_ADDR).toScAddress(),
          functionName: "transfer",
          args: [xdr.ScVal.scvU32(42)],
        }),
      ),
      subInvocations: [],
    }),
  });
}

describe("@soroban-quorum/stellar", () => {
  it("sorts AuthPayload signer keys in Soroban host order (content before length)", () => {
    // 65-byte key starting with 0x00 vs 32-byte key starting with 0x01:
    // Naive XDR length-prefixed sort puts 32-byte (0x20) before 65-byte (0x41).
    // Soroban host compares content bytes directly: 0x00... < 0x01...
    const key65 = Buffer.concat([Buffer.from([0x00]), Buffer.alloc(64, 0x04)]);
    const key32 = Buffer.concat([Buffer.from([0x01]), Buffer.alloc(31, 0x02)]);

    const sc65 = signerToScVal({ tag: "External", values: [VERIFIER_ADDR, key65] });
    const sc32 = signerToScVal({ tag: "External", values: [VERIFIER_ADDR, key32] });

    expect(compareScVal(sc65, sc32)).toBeLessThan(0);

    const encoded = writeAuthPayload({
      contextRuleIds: [0],
      signers: [
        { signer: { tag: "External", values: [VERIFIER_ADDR, key32] }, signatureBytes: Buffer.alloc(64, 1) },
        { signer: { tag: "External", values: [VERIFIER_ADDR, key65] }, signatureBytes: Buffer.alloc(64, 2) },
      ],
    });
    if (encoded.type !== "scvMap" || !encoded.map) throw new Error("expected map");
    const signersEntry = encoded.map.find(
      (e) => e.key.type === "scvSymbol" && e.key.sym.toString() === "signers",
    )!;
    if (signersEntry.val.type !== "scvMap" || !signersEntry.val.map) throw new Error("expected map");
    const firstKeyVec = signersEntry.val.map[0].key;
    if (firstKeyVec.type !== "scvVec" || !firstKeyVec.vec?.[2] || firstKeyVec.vec[2].type !== "scvBytes") {
      throw new Error("expected external signer key");
    }
    const firstKeyBytes = firstKeyVec.vec[2].bytes.toBytes();
    expect(firstKeyBytes.length).toBe(65);
  });

  it("computes distinct preimage-v1 vs legacy-concat digests and verifies Ed25519", () => {
    const entry = makeSampleAuthEntry("999", 8000);
    const preimageRes = computeEntryAuthDigest(
      Networks.TESTNET,
      entry,
      8000,
      [0],
      "preimage-v1",
    );
    const legacyRes = computeEntryAuthDigest(
      Networks.TESTNET,
      entry,
      8000,
      [0],
      "legacy-concat",
    );

    expect(preimageRes.signaturePayload.equals(legacyRes.signaturePayload)).toBe(true);
    expect(preimageRes.authDigest.equals(legacyRes.authDigest)).toBe(false);

    const kp = Keypair.random();
    const sig = kp.sign(preimageRes.authDigest);

    expect(() =>
      verifyEd25519ExternalSignature({
        publicKeyHex: Buffer.from(kp.rawPublicKey()).toString("hex"),
        authDigest: preimageRes.authDigest,
        signatureHex: Buffer.from(sig).toString("hex"),
      }),
    ).not.toThrow();

    // Tamper signature -> must reject
    const badSig = Buffer.from(sig);
    badSig[0] ^= 0xff;
    expect(() =>
      verifyEd25519ExternalSignature({
        publicKeyHex: Buffer.from(kp.rawPublicKey()).toString("hex"),
        authDigest: preimageRes.authDigest,
        signatureHex: badSig.toString("hex"),
      }),
    ).toThrow(/failed/);
  });

  it("verifies WebAuthn P-256 assertions and enforces off-chain origin and rpIdHash", () => {
    const entry = makeSampleAuthEntry("111", 9000);
    const { authDigest } = computeEntryAuthDigest(
      Networks.TESTNET,
      entry,
      9000,
      [0],
      "preimage-v1",
    );

    const { publicKey, privateKey } = crypto.generateKeyPairSync("ec", {
      namedCurve: "prime256v1",
    });
    const spki = publicKey.export({ format: "der", type: "spki" });
    // Last 65 bytes of P-256 SPKI DER are uncompressed 0x04 || X || Y
    const pub65 = spki.subarray(spki.length - 65);

    const rpId = "localhost";
    const rpIdHash = crypto.createHash("sha256").update(rpId).digest();
    const flags = Buffer.from([0x05]); // UP (0x01) + UV (0x04)
    const signCount = Buffer.alloc(4);
    const authData = Buffer.concat([rpIdHash, flags, signCount]);

    const clientData = Buffer.from(
      JSON.stringify({
        type: "webauthn.get",
        challenge: toBase64Url(authDigest),
        origin: "http://localhost:5173",
      }),
      "utf8",
    );
    const clientDataHash = crypto.createHash("sha256").update(clientData).digest();
    const derSig = crypto.sign("sha256", Buffer.concat([authData, clientDataHash]), privateKey);
    const lowS = normalizeP256SignatureToLowS(derSig);

    expect(() =>
      verifyWebAuthnSignature({
        publicKeyHex: pub65.toString("hex"),
        authDigest,
        authenticatorDataBase64Url: authData.toString("base64url"),
        clientDataJsonBase64Url: clientData.toString("base64url"),
        signatureBase64Url: lowS.toString("base64url"),
        policy: {
          expectedRpId: "localhost",
          allowedOrigins: ["http://localhost:5173"],
        },
      }),
    ).not.toThrow();

    // Phishing origin must fail off-chain even though on-chain webauthn.rs omits it
    expect(() =>
      verifyWebAuthnSignature({
        publicKeyHex: pub65.toString("hex"),
        authDigest,
        authenticatorDataBase64Url: authData.toString("base64url"),
        clientDataJsonBase64Url: clientData.toString("base64url"),
        signatureBase64Url: lowS.toString("base64url"),
        policy: {
          expectedRpId: "localhost",
          allowedOrigins: ["https://quorum.otherdomain.com"],
        },
      }),
    ).toThrow(/origin/i);

    // Mismatched rpId must fail
    expect(() =>
      verifyWebAuthnSignature({
        publicKeyHex: pub65.toString("hex"),
        authDigest,
        authenticatorDataBase64Url: authData.toString("base64url"),
        clientDataJsonBase64Url: clientData.toString("base64url"),
        signatureBase64Url: lowS.toString("base64url"),
        policy: {
          expectedRpId: "other.example",
          allowedOrigins: ["http://localhost:5173"],
        },
      }),
    ).toThrow(/rpIdHash/i);
  });

  it("constructs and verifies nested Delegated G... __check_auth entries", async () => {
    const entry = makeSampleAuthEntry("222", 10000);
    const { delegatedAuthArgs } = computeEntryAuthDigest(
      Networks.TESTNET,
      entry,
      10000,
      [0],
      "preimage-v1",
    );
    const kp = Keypair.random();
    const unsignedDelegated = buildDelegatedAuthEntry({
      smartAccountContractId: SAMPLE_CONTRACT,
      delegatedAccountAddress: kp.publicKey(),
      delegatedAuthArgs,
      nonce: xdr.Int64.fromString("55555"),
      signatureExpirationLedger: 10000,
    });

    const signed = await signDelegatedAuthEntryWithKeypair({
      entry: unsignedDelegated,
      keypair: kp,
      validUntilLedgerSeq: 10000,
      networkPassphrase: Networks.TESTNET,
    });

    const signedXdr = Buffer.from(signed.toXdr()).toString("base64");
    expect(() =>
      verifyDelegatedAuthEntry({
        signedAuthEntryXdr: signedXdr,
        expectedAccountAddress: kp.publicKey(),
        smartAccountContractId: SAMPLE_CONTRACT,
        expectedDelegatedAuthArgs: delegatedAuthArgs,
        networkPassphrase: Networks.TESTNET,
        currentLedger: 9999,
      }),
    ).not.toThrow();

    // Expired delegation must reject
    expect(() =>
      verifyDelegatedAuthEntry({
        signedAuthEntryXdr: signedXdr,
        expectedAccountAddress: kp.publicKey(),
        smartAccountContractId: SAMPLE_CONTRACT,
        expectedDelegatedAuthArgs: delegatedAuthArgs,
        networkPassphrase: Networks.TESTNET,
        currentLedger: 10000,
      }),
    ).toThrow(/expired/);
  });

  it("detects WALLET_MUTATION_FUNCTIONS and rejects ADDRESS_WITH_DELEGATES", () => {
    const mutationEntry = new xdr.SorobanAuthorizationEntry({
      credentials: xdr.SorobanCredentials.sorobanCredentialsAddressV2(
        new xdr.SorobanAddressCredentials({
          address: Address.fromString(SAMPLE_CONTRACT).toScAddress(),
          nonce: xdr.Int64.fromString("1"),
          signatureExpirationLedger: 500,
          signature: xdr.ScVal.scvVoid(),
        }),
      ),
      rootInvocation: new xdr.SorobanAuthorizedInvocation({
        function: xdr.SorobanAuthorizedFunction.sorobanAuthorizedFunctionTypeContractFn(
          new xdr.InvokeContractArgs({
            contractAddress: Address.fromString(SAMPLE_CONTRACT).toScAddress(),
            functionName: "add_signer",
            args: [],
          }),
        ),
        subInvocations: [],
      }),
    });

    expect(inspectWalletMutations([mutationEntry], SAMPLE_CONTRACT)).toEqual(["add_signer"]);

    const delegatesEntry = new xdr.SorobanAuthorizationEntry({
      credentials: xdr.SorobanCredentials.sorobanCredentialsAddressWithDelegates(
        new xdr.SorobanAddressCredentialsWithDelegates({
          addressCredentials: new xdr.SorobanAddressCredentials({
            address: Address.fromString(SAMPLE_CONTRACT).toScAddress(),
            nonce: xdr.Int64.fromString("1"),
            signatureExpirationLedger: 500,
            signature: xdr.ScVal.scvVoid(),
          }),
          delegates: [],
        }),
      ),
      rootInvocation: mutationEntry.rootInvocation,
    });
    const b64 = Buffer.from(delegatesEntry.toXdr()).toString("base64");
    const parsed = parseAuthEntryXdr(b64);
    expect(() =>
      computeEntryAuthDigest(Networks.TESTNET, parsed, 500, [0], "preimage-v1"),
    ).toThrow(/ADDRESS_WITH_DELEGATES/);
  });

  it("extracts hostFunction and auth entries from simulated transaction XDR and detects frozen hash drift", () => {
    const entry = makeSampleAuthEntry("777", 12000);
    const src = Keypair.random();
    const tx = new TransactionBuilder(
      {
        accountId: () => src.publicKey(),
        sequenceNumber: () => "1",
        incrementSequenceNumber: () => {},
      },
      { fee: "100", networkPassphrase: Networks.TESTNET },
    )
      .addOperation(
        Operation.invokeHostFunction({
          func: xdr.HostFunction.hostFunctionTypeInvokeContract(
            new xdr.InvokeContractArgs({
              contractAddress: Address.fromString(VERIFIER_ADDR).toScAddress(),
              functionName: "transfer",
              args: [xdr.ScVal.scvU32(42)],
            }),
          ),
          auth: [entry],
        }),
      )
      .setTimeout(30)
      .build();

    const extracted = extractFromSimulatedTransaction(tx.toXDR(), Networks.TESTNET);
    expect(extracted.authEntries).toHaveLength(1);

    const ctx1 = {
      networkPassphrase: Networks.TESTNET,
      smartAccountContractId: SAMPLE_CONTRACT,
      authDigestScheme: "preimage-v1" as const,
      entries: [
        {
          entryIndex: 0,
          contractId: SAMPLE_CONTRACT,
          nonce: "777",
          signatureExpirationLedger: 12000,
          contextRuleIds: [0],
          rootInvocationXdr: Buffer.from(entry.rootInvocation.toXdr()).toString("base64"),
          authDigestScheme: "preimage-v1" as const,
          networkPassphrase: Networks.TESTNET,
        },
      ],
    };

    const hashA = computeFrozenContextHash(ctx1);
    const ctxMutatedExp = structuredClone(ctx1);
    ctxMutatedExp.entries[0].signatureExpirationLedger = 12001;
    expect(computeFrozenContextHash(ctxMutatedExp)).not.toBe(hashA);
  });

  it("preserves WebAuthn credentialId bytes during normalization, keeps fingerprint canonical, and verifies using first 65 bytes", () => {
    const authEntry = makeSampleAuthEntry("333", 11000);
    const { authDigest } = computeEntryAuthDigest(
      Networks.TESTNET,
      authEntry,
      11000,
      [0],
      "preimage-v1",
    );

    const { publicKey, privateKey } = crypto.generateKeyPairSync("ec", {
      namedCurve: "prime256v1",
    });
    const spkiKeyBuffer = publicKey.export({ format: "der", type: "spki" });
    const uncompressedPublicKey65 = spkiKeyBuffer.subarray(spkiKeyBuffer.length - 65);
    const publicKey65Hex = uncompressedPublicKey65.toString("hex");
    const credentialIdBytes = Buffer.from("webauthn-credential-identifier-bytes", "utf8");
    const combinedPublicKeyAndCredentialHex =
      publicKey65Hex + credentialIdBytes.toString("hex");

    expect(normalizeWebAuthnPublicKeyHex(`  ${combinedPublicKeyAndCredentialHex.toUpperCase()}  `)).toBe(
      combinedPublicKeyAndCredentialHex,
    );
    expect(() => normalizeWebAuthnPublicKeyHex("abcd")).toThrow(/65-byte uncompressed P-256/);
    expect(() => normalizeWebAuthnPublicKeyHex(`02${"aa".repeat(64)}`)).toThrow(
      /65-byte uncompressed P-256/,
    );

    expect(extractWebAuthnCredentialIdBase64Url(publicKey65Hex)).toBeNull();
    expect(extractWebAuthnCredentialIdBase64Url(combinedPublicKeyAndCredentialHex)).toBe(
      credentialIdBytes.toString("base64url"),
    );

    const fingerprintFrom65 = signerFingerprint({
      signerType: "WEBAUTHN_EXTERNAL",
      verifierAddress: VERIFIER_ADDR,
      publicKeyHex: publicKey65Hex,
    });
    const fingerprintFromCombined = signerFingerprint({
      signerType: "WEBAUTHN_EXTERNAL",
      verifierAddress: VERIFIER_ADDR,
      publicKeyHex: combinedPublicKeyAndCredentialHex.toUpperCase(),
    });
    expect(fingerprintFromCombined).toBe(fingerprintFrom65);

    const rpIdHash = crypto.createHash("sha256").update("localhost").digest();
    const authenticatorData = Buffer.concat([rpIdHash, Buffer.from([0x05]), Buffer.alloc(4)]);
    const clientData = Buffer.from(
      JSON.stringify({
        type: "webauthn.get",
        challenge: toBase64Url(authDigest),
        origin: "http://localhost:5173",
      }),
      "utf8",
    );
    const clientDataHash = crypto.createHash("sha256").update(clientData).digest();
    const derSignature = crypto.sign(
      "sha256",
      Buffer.concat([authenticatorData, clientDataHash]),
      privateKey,
    );
    const lowSSignature = normalizeP256SignatureToLowS(derSignature);

    const verifiedResult = verifyWebAuthnSignature({
      publicKeyHex: combinedPublicKeyAndCredentialHex,
      authDigest,
      authenticatorDataBase64Url: authenticatorData.toString("base64url"),
      clientDataJsonBase64Url: clientData.toString("base64url"),
      signatureBase64Url: lowSSignature.toString("base64url"),
      policy: {
        expectedRpId: "localhost",
        allowedOrigins: ["http://localhost:5173"],
      },
    });
    expect(verifiedResult.canonicalPublicKeyHex).toBe(publicKey65Hex);
  });

  it("maps Soroban RPC getTransaction responses across SUCCESS, FAILED, and NOT_FOUND", async () => {
    const rpcClient = new StellarRpcClient(
      "https://soroban-testnet.stellar.org",
      Networks.TESTNET,
    );
    const stubbedServer = rpcClient.server as unknown as {
      getTransaction: (hash: string) => Promise<rpc.Api.GetTransactionResponse>;
    };

    const successOutcome = parseGetTransactionResponse({
      status: rpc.Api.GetTransactionStatus.SUCCESS,
      ledger: 501234,
    } as rpc.Api.GetTransactionResponse);
    expect(successOutcome).toEqual({
      status: "SUCCESS",
      ledgerNumber: 501234,
    });

    stubbedServer.getTransaction = async () =>
      ({
        status: rpc.Api.GetTransactionStatus.FAILED,
        ledger: 501235,
      }) as rpc.Api.GetTransactionResponse;

    const failedOutcome = await rpcClient.getTransactionOutcome("a".repeat(64));
    expect(failedOutcome).toEqual({
      status: "FAILED",
      ledgerNumber: 501235,
      errorMessage: "Transaction execution FAILED on-chain",
    });

    stubbedServer.getTransaction = async () =>
      ({
        status: rpc.Api.GetTransactionStatus.NOT_FOUND,
      }) as rpc.Api.GetTransactionResponse;

    const pendingOutcome = await rpcClient.getTransactionOutcome("b".repeat(64));
    expect(pendingOutcome).toEqual({
      status: "NOT_FOUND",
      ledgerNumber: null,
    });
  });
});
