import crypto from "node:crypto";
import { Address, TransactionBuilder, xdr } from "@stellar/stellar-sdk";
import { AuthorizationIntegrityError, ValidationError } from "../../shared/errors.js";
import type { AuthDigestScheme, FrozenAuthorizationContext } from "../../shared/types.js";
import { getAddressCredentials, getAuthEntryAddress } from "./auth-digest.js";

/**
 * Exact set of smart-account mutation functions guarded in smart-account-kit
 * (src/kit/auth-payload.ts:19-31).
 */
export const WALLET_MUTATION_FUNCTIONS: ReadonlySet<string> = new Set([
  "execute",
  "upgrade",
  "add_policy",
  "remove_policy",
  "add_signer",
  "remove_signer",
  "add_context_rule",
  "remove_context_rule",
  "batch_add_signer",
  "update_context_rule_name",
  "update_context_rule_valid_until",
]);

export type ContractSigner =
  | { tag: "Delegated"; values: [string] }
  | { tag: "External"; values: [string, Buffer] };

export interface AuthPayloadData {
  contextRuleIds: number[];
  signers: Array<{ signer: ContractSigner; signatureBytes: Buffer }>;
}

/**
 * Exact Soroban host `metered_map::from_map` ScVal key ordering.
 * Compares discriminant first, then element-wise content bytes (NOT length-prefixed XDR!).
 */
export function compareScVal(a: xdr.ScVal, b: xdr.ScVal): number {
  const aType = xdr.ScValType[a.type].value;
  const bType = xdr.ScValType[b.type].value;
  if (aType !== bType) {
    return aType < bType ? -1 : 1;
  }

  if (a.type === "scvVec" && b.type === "scvVec") {
    const av = a.vec ?? [];
    const bv = b.vec ?? [];
    const len = Math.min(av.length, bv.length);
    for (let i = 0; i < len; i += 1) {
      const cmp = compareScVal(av[i], bv[i]);
      if (cmp !== 0) return cmp;
    }
    return av.length - bv.length;
  }

  if (a.type === "scvMap" && b.type === "scvMap") {
    const am = a.map ?? [];
    const bm = b.map ?? [];
    const len = Math.min(am.length, bm.length);
    for (let i = 0; i < len; i += 1) {
      const keyCmp = compareScVal(am[i].key, bm[i].key);
      if (keyCmp !== 0) return keyCmp;
      const valCmp = compareScVal(am[i].val, bm[i].val);
      if (valCmp !== 0) return valCmp;
    }
    return am.length - bm.length;
  }

  if (a.type === "scvSymbol" && b.type === "scvSymbol") {
    return Buffer.compare(
      Buffer.from(a.sym.toString(), "utf8"),
      Buffer.from(b.sym.toString(), "utf8"),
    );
  }

  if (a.type === "scvString" && b.type === "scvString") {
    return Buffer.compare(
      Buffer.from(a.str.toString(), "utf8"),
      Buffer.from(b.str.toString(), "utf8"),
    );
  }

  if (a.type === "scvBytes" && b.type === "scvBytes") {
    return Buffer.compare(Buffer.from(a.bytes.toBytes()), Buffer.from(b.bytes.toBytes()));
  }

  if (a.type === "scvAddress" && b.type === "scvAddress") {
    return Buffer.compare(Buffer.from(a.address.toXdr()), Buffer.from(b.address.toXdr()));
  }

  return Buffer.compare(Buffer.from(a.toXdr()), Buffer.from(b.toXdr()));
}

export function signerToScVal(signer: ContractSigner): xdr.ScVal {
  if (signer.tag === "Delegated") {
    return xdr.ScVal.scvVec([
      xdr.ScVal.scvSymbol("Delegated"),
      xdr.ScVal.scvAddress(Address.fromString(signer.values[0]).toScAddress()),
    ]);
  }
  return xdr.ScVal.scvVec([
    xdr.ScVal.scvSymbol("External"),
    xdr.ScVal.scvAddress(Address.fromString(signer.values[0]).toScAddress()),
    xdr.ScVal.scvBytes(signer.values[1]),
  ]);
}

export function parseSignerScVal(value: xdr.ScVal): ContractSigner {
  if (value.type !== "scvVec" || !value.vec || value.vec.length < 2) {
    throw new ValidationError("Signer key is not a valid ScVal vector");
  }
  const tagVal = value.vec[0];
  if (tagVal.type !== "scvSymbol") {
    throw new ValidationError("Signer enum discriminant must be ScSymbol");
  }
  const tag = tagVal.sym.toString();
  if (tag === "Delegated") {
    if (value.vec[1].type !== "scvAddress") {
      throw new ValidationError("Delegated signer missing address");
    }
    return {
      tag: "Delegated",
      values: [Address.fromScAddress(value.vec[1].address).toString()],
    };
  }
  if (tag === "External") {
    if (
      value.vec.length < 3 ||
      value.vec[1].type !== "scvAddress" ||
      value.vec[2].type !== "scvBytes"
    ) {
      throw new ValidationError("External signer missing verifier or key bytes");
    }
    return {
      tag: "External",
      values: [
        Address.fromScAddress(value.vec[1].address).toString(),
        Buffer.from(value.vec[2].bytes.toBytes()),
      ],
    };
  }
  throw new ValidationError(`Unknown Signer variant: ${tag}`);
}

export function writeAuthPayload(payload: AuthPayloadData): xdr.ScVal {
  const dedup = new Map<string, { key: xdr.ScVal; val: xdr.ScVal }>();
  for (const entry of payload.signers) {
    const key = signerToScVal(entry.signer);
    const keyHex = Buffer.from(key.toXdr()).toString("hex");
    dedup.set(keyHex, { key, val: xdr.ScVal.scvBytes(entry.signatureBytes) });
  }

  const signerEntries = Array.from(dedup.values())
    .sort((a, b) => compareScVal(a.key, b.key))
    .map((e) => new xdr.ScMapEntry({ key: e.key, val: e.val }));

  return xdr.ScVal.scvMap([
    new xdr.ScMapEntry({
      key: xdr.ScVal.scvSymbol("context_rule_ids"),
      val: xdr.ScVal.scvVec(payload.contextRuleIds.map((id) => xdr.ScVal.scvU32(id))),
    }),
    new xdr.ScMapEntry({
      key: xdr.ScVal.scvSymbol("signers"),
      val: xdr.ScVal.scvMap(signerEntries),
    }),
  ]);
}

export function buildWebAuthnSignatureBytes(sigData: {
  authenticatorData: Buffer;
  clientData: Buffer;
  signature: Buffer;
}): Buffer {
  return Buffer.from(
    xdr.ScVal.scvMap([
      new xdr.ScMapEntry({
        key: xdr.ScVal.scvSymbol("authenticator_data"),
        val: xdr.ScVal.scvBytes(sigData.authenticatorData),
      }),
      new xdr.ScMapEntry({
        key: xdr.ScVal.scvSymbol("client_data"),
        val: xdr.ScVal.scvBytes(sigData.clientData),
      }),
      new xdr.ScMapEntry({
        key: xdr.ScVal.scvSymbol("signature"),
        val: xdr.ScVal.scvBytes(sigData.signature),
      }),
    ]).toXdr(),
  );
}

export function withUpdatedAddressCredentials(
  entry: xdr.SorobanAuthorizationEntry,
  updates: { signatureExpirationLedger?: number; signature?: xdr.ScVal },
): xdr.SorobanAuthorizationEntry {
  const current = getAddressCredentials(entry.credentials);
  const nextCreds = new xdr.SorobanAddressCredentials({
    address: current.address,
    nonce: current.nonce,
    signatureExpirationLedger:
      updates.signatureExpirationLedger ?? current.signatureExpirationLedger,
    signature: updates.signature ?? current.signature,
  });

  const wrappedCreds =
    entry.credentials.type === "sorobanCredentialsAddressV2"
      ? xdr.SorobanCredentials.sorobanCredentialsAddressV2(nextCreds)
      : xdr.SorobanCredentials.sorobanCredentialsAddress(nextCreds);

  return new xdr.SorobanAuthorizationEntry({
    credentials: wrappedCreds,
    rootInvocation: entry.rootInvocation,
  });
}

export function inspectWalletMutations(
  entries: readonly xdr.SorobanAuthorizationEntry[],
  smartAccountContractId: string,
): string[] {
  const found = new Set<string>();
  const walk = (invocation: xdr.SorobanAuthorizedInvocation) => {
    const fn = invocation.function;
    if (fn.type === "sorobanAuthorizedFunctionTypeContractFn") {
      const addrType = fn.contractFn.contractAddress.type;
      if (addrType === "scAddressTypeContract" || addrType === "scAddressTypeAccount") {
        const target = Address.fromScAddress(fn.contractFn.contractAddress).toString();
        const name = fn.contractFn.functionName.toString();
        if (target === smartAccountContractId && WALLET_MUTATION_FUNCTIONS.has(name)) {
          found.add(name);
        }
      }
    }
    for (const sub of invocation.subInvocations) {
      walk(sub);
    }
  };

  for (const entry of entries) {
    walk(entry.rootInvocation);
  }
  return Array.from(found).sort();
}

export function summarizeHostFunction(hostFn: xdr.HostFunction): Record<string, unknown> {
  if (hostFn.type === "hostFunctionTypeInvokeContract") {
    const target = Address.fromScAddress(hostFn.invokeContract.contractAddress).toString();
    const fnName = hostFn.invokeContract.functionName.toString();
    return {
      type: "invokeContract",
      contractAddress: target,
      functionName: fnName,
      argCount: hostFn.invokeContract.args.length,
    };
  }
  return { type: hostFn.type };
}

export function extractFromSimulatedTransaction(
  txXdr: string,
  networkPassphrase: string,
): {
  hostFunctionXdr: string;
  hostFunction: xdr.HostFunction;
  authEntries: xdr.SorobanAuthorizationEntry[];
} {
  let tx;
  try {
    tx = TransactionBuilder.fromXdr(txXdr, networkPassphrase);
  } catch (err) {
    throw new ValidationError("Failed to parse simulated transaction XDR for network passphrase", {
      error: err instanceof Error ? err.message : String(err),
    });
  }

  const innerTx = "innerTransaction" in tx ? tx.innerTransaction : tx;
  if (innerTx.operations.length !== 1 || innerTx.operations[0].type !== "invokeHostFunction") {
    throw new ValidationError(
      "Transaction must contain exactly one invokeHostFunction operation",
    );
  }

  const op = innerTx.operations[0];
  return {
    hostFunctionXdr: Buffer.from(op.func.toXdr()).toString("base64"),
    hostFunction: op.func,
    authEntries: op.auth ?? [],
  };
}

export function parseHostFunctionXdr(base64Xdr: string): xdr.HostFunction {
  try {
    return xdr.HostFunction.fromXDR(base64Xdr, "base64");
  } catch (err) {
    throw new ValidationError("Invalid HostFunction base64 XDR", {
      error: err instanceof Error ? err.message : String(err),
    });
  }
}

export function parseAuthEntryXdr(base64Xdr: string): xdr.SorobanAuthorizationEntry {
  try {
    return xdr.SorobanAuthorizationEntry.fromXDR(base64Xdr, "base64");
  } catch (err) {
    throw new ValidationError("Invalid SorobanAuthorizationEntry base64 XDR", {
      error: err instanceof Error ? err.message : String(err),
    });
  }
}

export function normalizeUnsignedAuthEntry(
  entry: xdr.SorobanAuthorizationEntry,
  forcedExpiration?: number,
): {
  contractId: string;
  nonce: string;
  expirationLedger: number;
  rootInvocationXdr: string;
  unsignedEntry: xdr.SorobanAuthorizationEntry;
  unsignedEntryXdr: string;
} {
  const creds = getAddressCredentials(entry.credentials);
  const contractId = getAuthEntryAddress(entry);
  const expirationLedger = forcedExpiration ?? creds.signatureExpirationLedger;
  if (!Number.isInteger(expirationLedger) || expirationLedger <= 0) {
    throw new ValidationError(
      `Authorization entry for ${contractId} has invalid expiration ledger ${expirationLedger}`,
    );
  }
  const unsignedEntry = withUpdatedAddressCredentials(entry, {
    signatureExpirationLedger: expirationLedger,
    signature: xdr.ScVal.scvVoid(),
  });
  return {
    contractId,
    nonce: creds.nonce.toString(),
    expirationLedger,
    rootInvocationXdr: Buffer.from(entry.rootInvocation.toXdr()).toString("base64"),
    unsignedEntry,
    unsignedEntryXdr: Buffer.from(unsignedEntry.toXdr()).toString("base64"),
  };
}

export const WEBAUTHN_UNCOMPRESSED_PUBLIC_KEY_HEX_LENGTH = 130;

/**
 * Normalizes a WebAuthn uncompressed P-256 public key hex string while preserving any
 * trailing credentialId bytes (`0x04 || x || y || credentialId`).
 */
export function normalizeWebAuthnPublicKeyHex(publicKeyHex: string): string {
  const normalizedHex = publicKeyHex.trim().toLowerCase();
  if (
    normalizedHex.length < WEBAUTHN_UNCOMPRESSED_PUBLIC_KEY_HEX_LENGTH ||
    normalizedHex.length % 2 !== 0 ||
    !/^[0-9a-f]+$/.test(normalizedHex) ||
    !normalizedHex.startsWith("04")
  ) {
    throw new ValidationError(
      "WebAuthn publicKeyHex must be even-length hexadecimal starting with 65-byte uncompressed P-256 prefix 0x04",
    );
  }
  return normalizedHex;
}

/**
 * Extracts the optional trailing credentialId bytes from a full WebAuthn publicKeyHex
 * descriptor as unpadded base64url for browser navigator.credentials.get allowCredentials.
 */
export function extractWebAuthnCredentialIdBase64Url(
  publicKeyHex: string | null | undefined,
): string | null {
  if (!publicKeyHex) {
    return null;
  }
  const normalizedHex = publicKeyHex.trim().toLowerCase();
  if (
    normalizedHex.length <= WEBAUTHN_UNCOMPRESSED_PUBLIC_KEY_HEX_LENGTH ||
    normalizedHex.length % 2 !== 0 ||
    !/^[0-9a-f]+$/.test(normalizedHex)
  ) {
    return null;
  }
  const credentialIdHex = normalizedHex.slice(WEBAUTHN_UNCOMPRESSED_PUBLIC_KEY_HEX_LENGTH);
  return Buffer.from(credentialIdHex, "hex").toString("base64url");
}

export function signerFingerprint(input: {
  signerType: "ED25519_EXTERNAL" | "WEBAUTHN_EXTERNAL" | "DELEGATED_G";
  verifierAddress?: string | null;
  publicKeyHex?: string | null;
  accountAddress?: string | null;
}): string {
  if (input.signerType === "DELEGATED_G") {
    return `delegated:${input.accountAddress}`;
  }
  if (input.signerType === "WEBAUTHN_EXTERNAL") {
    const canonical65 = (input.publicKeyHex ?? "")
      .trim()
      .toLowerCase()
      .slice(0, WEBAUTHN_UNCOMPRESSED_PUBLIC_KEY_HEX_LENGTH);
    return `webauthn:${input.verifierAddress}:${canonical65}`;
  }
  return `ed25519:${input.verifierAddress}:${(input.publicKeyHex ?? "").toLowerCase()}`;
}

export function computeFrozenContextHash(context: FrozenAuthorizationContext): string {
  const canonical = JSON.stringify({
    networkPassphrase: context.networkPassphrase,
    smartAccountContractId: context.smartAccountContractId,
    authDigestScheme: context.authDigestScheme,
    entries: [...context.entries]
      .sort((a, b) => a.entryIndex - b.entryIndex)
      .map((e) => ({
        entryIndex: e.entryIndex,
        contractId: e.contractId,
        nonce: e.nonce,
        signatureExpirationLedger: e.signatureExpirationLedger,
        contextRuleIds: [...e.contextRuleIds],
        rootInvocationXdr: e.rootInvocationXdr,
        authDigestScheme: e.authDigestScheme,
        networkPassphrase: e.networkPassphrase,
      })),
  });
  return crypto.createHash("sha256").update(canonical).digest("hex");
}

export function assertFrozenContextIntegrity(
  context: FrozenAuthorizationContext,
  expectedHash: string,
  expectedScheme: AuthDigestScheme,
  expectedPassphrase: string,
): void {
  if (context.networkPassphrase !== expectedPassphrase) {
    throw new AuthorizationIntegrityError("Network passphrase mismatch on frozen context");
  }
  if (context.authDigestScheme !== expectedScheme) {
    throw new AuthorizationIntegrityError("Auth digest scheme mismatch on frozen context");
  }
  const actual = computeFrozenContextHash(context);
  if (actual !== expectedHash.toLowerCase()) {
    throw new AuthorizationIntegrityError("Frozen authorization context integrity check failed", {
      expectedHash,
      actual,
    });
  }
}
