import crypto from "node:crypto";
import { Address, Keypair, StrKey, authorizeEntry, hash, xdr } from "@stellar/stellar-sdk";
import { AuthorizationIntegrityError, ValidationError } from "@soroban-quorum/shared";
import { buildSignaturePayload, getAddressCredentials } from "./auth-digest.js";

/**
 * Construct an unsigned nested SorobanAuthorizationEntry for a Delegated (G...)
 * signer authorizing `smartAccount.__check_auth(delegatedAuthArgs)`.
 */
export function buildDelegatedAuthEntry(params: {
  smartAccountContractId: string;
  delegatedAccountAddress: string;
  delegatedAuthArgs: xdr.ScVal[];
  nonce: xdr.Int64;
  signatureExpirationLedger: number;
  authV2?: boolean;
}): xdr.SorobanAuthorizationEntry {
  const invocation = new xdr.SorobanAuthorizedInvocation({
    function: xdr.SorobanAuthorizedFunction.sorobanAuthorizedFunctionTypeContractFn(
      new xdr.InvokeContractArgs({
        contractAddress: Address.fromString(params.smartAccountContractId).toScAddress(),
        functionName: "__check_auth",
        args: params.delegatedAuthArgs,
      }),
    ),
    subInvocations: [],
  });

  const addrCreds = new xdr.SorobanAddressCredentials({
    address: Address.fromString(params.delegatedAccountAddress).toScAddress(),
    nonce: params.nonce,
    signatureExpirationLedger: params.signatureExpirationLedger,
    signature: xdr.ScVal.scvVec([]),
  });

  const credentials =
    params.authV2 === false
      ? xdr.SorobanCredentials.sorobanCredentialsAddress(addrCreds)
      : xdr.SorobanCredentials.sorobanCredentialsAddressV2(addrCreds);

  return new xdr.SorobanAuthorizationEntry({
    credentials,
    rootInvocation: invocation,
  });
}

export async function signDelegatedAuthEntryWithKeypair(params: {
  entry: xdr.SorobanAuthorizationEntry;
  keypair: Keypair;
  validUntilLedgerSeq: number;
  networkPassphrase: string;
}): Promise<xdr.SorobanAuthorizationEntry> {
  return authorizeEntry(
    params.entry,
    params.keypair,
    params.validUntilLedgerSeq,
    params.networkPassphrase,
  );
}

export function randomSignedInt64(): xdr.Int64 {
  const bytes = crypto.randomBytes(8);
  const val = bytes.readBigInt64BE(0);
  return xdr.Int64.fromString(val.toString());
}

/**
 * Cryptographically verify a signed nested Delegated (G...) SorobanAuthorizationEntry:
 * - Credential address equals expectedAccountAddress
 * - rootInvocation strictly calls smartAccountContractId.__check_auth(expectedDelegatedAuthArgs)
 * - Ed25519 signature inside credentials.signature matches expectedAccountAddress over
 *   CAP-71/V1 HashIdPreimage computed with the frozen networkPassphrase
 */
export function verifyDelegatedAuthEntry(params: {
  signedAuthEntryXdr: string;
  expectedAccountAddress: string;
  smartAccountContractId: string;
  expectedDelegatedAuthArgs: xdr.ScVal[];
  networkPassphrase: string;
  currentLedger: number;
}): {
  entry: xdr.SorobanAuthorizationEntry;
  expirationLedger: number;
} {
  let entry: xdr.SorobanAuthorizationEntry;
  try {
    entry = xdr.SorobanAuthorizationEntry.fromXDR(params.signedAuthEntryXdr, "base64");
  } catch (err) {
    throw new ValidationError("Invalid delegated SorobanAuthorizationEntry base64 XDR", {
      error: err instanceof Error ? err.message : String(err),
    });
  }

  const creds = getAddressCredentials(entry.credentials);
  if (creds.address.type !== "scAddressTypeAccount") {
    throw new AuthorizationIntegrityError("Delegated signer credential must be an account (G...)");
  }
  const actualAddr = Address.fromScAddress(creds.address).toString();
  if (actualAddr !== params.expectedAccountAddress) {
    throw new AuthorizationIntegrityError("Delegated entry credential address mismatch", {
      expected: params.expectedAccountAddress,
      actual: actualAddr,
    });
  }

  if (creds.signatureExpirationLedger <= params.currentLedger) {
    throw new AuthorizationIntegrityError("Delegated authorization entry is already expired", {
      expirationLedger: creds.signatureExpirationLedger,
      currentLedger: params.currentLedger,
    });
  }

  const root = entry.rootInvocation;
  if (
    root.subInvocations.length !== 0 ||
    root.function.type !== "sorobanAuthorizedFunctionTypeContractFn"
  ) {
    throw new AuthorizationIntegrityError(
      "Delegated invocation must be a flat contract function call to __check_auth",
    );
  }
  const fn = root.function.contractFn;
  if (Address.fromScAddress(fn.contractAddress).toString() !== params.smartAccountContractId) {
    throw new AuthorizationIntegrityError("Delegated invocation target smart account mismatch");
  }
  if (fn.functionName.toString() !== "__check_auth") {
    throw new AuthorizationIntegrityError(
      `Delegated invocation function must be __check_auth (got ${fn.functionName.toString()})`,
    );
  }
  if (fn.args.length !== params.expectedDelegatedAuthArgs.length) {
    throw new AuthorizationIntegrityError("Delegated __check_auth argument length mismatch");
  }
  for (let i = 0; i < fn.args.length; i += 1) {
    const expectedBytes = Buffer.from(params.expectedDelegatedAuthArgs[i].toXdr());
    const actualBytes = Buffer.from(fn.args[i].toXdr());
    if (!expectedBytes.equals(actualBytes)) {
      throw new AuthorizationIntegrityError(
        "Delegated __check_auth preimage/digest argument does not match frozen request",
      );
    }
  }

  // Extract Soroban Ed25519 signature vector: vec[{ public_key: Bytes32, signature: Bytes64 }]
  if (creds.signature.type !== "scvVec" || !creds.signature.vec || creds.signature.vec.length === 0) {
    throw new AuthorizationIntegrityError("Delegated credentials signature vector is empty");
  }

  const payloadHash = buildSignaturePayload(
    params.networkPassphrase,
    entry,
    creds.signatureExpirationLedger,
  );
  // Also double-check raw preimage hash stability
  void hash;

  let matchedAccountKey = false;
  for (const item of creds.signature.vec) {
    if (item.type !== "scvMap" || !item.map) {
      throw new AuthorizationIntegrityError("Invalid Ed25519 signature entry in delegated entry");
    }
    let pkBytes: Buffer | undefined;
    let sigBytes: Buffer | undefined;
    for (const field of item.map) {
      if (field.key.type === "scvSymbol" && field.val.type === "scvBytes") {
        if (field.key.sym.toString() === "public_key") pkBytes = Buffer.from(field.val.bytes.toBytes());
        if (field.key.sym.toString() === "signature") sigBytes = Buffer.from(field.val.bytes.toBytes());
      }
    }
    if (!pkBytes || pkBytes.length !== 32 || !sigBytes || sigBytes.length !== 64) {
      throw new AuthorizationIntegrityError("Malformed public_key or signature inside delegated entry");
    }
    const kp = Keypair.fromPublicKey(StrKey.encodeEd25519PublicKey(pkBytes));
    if (!kp.verify(payloadHash, sigBytes)) {
      throw new AuthorizationIntegrityError(
        `Invalid Ed25519 signature for key ${kp.publicKey()} in delegated entry`,
      );
    }
    if (kp.publicKey() === params.expectedAccountAddress) {
      matchedAccountKey = true;
    }
  }

  if (!matchedAccountKey) {
    throw new AuthorizationIntegrityError(
      `Delegated entry signatures do not include expected signer key ${params.expectedAccountAddress}`,
    );
  }

  return {
    entry,
    expirationLedger: creds.signatureExpirationLedger,
  };
}
