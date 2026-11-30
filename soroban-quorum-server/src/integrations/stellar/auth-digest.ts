import { Address, buildAuthorizationEntryPreimage, hash, xdr } from "@stellar/stellar-sdk";
import { AuthorizationIntegrityError, ValidationError } from "../../shared/errors.js";
import type { AuthDigestScheme } from "../../shared/types.js";

/**
 * Canonical OpenZeppelin stellar-accounts builds whose digest scheme is known.
 * Verified against stellar/smart-account-kit/src/kit/auth-digest-scheme.ts:42-52
 * and docs/deployments-stellar-accounts-0.8-2026-10-25.md.
 */
export const KNOWN_AUTH_DIGEST_SCHEMES: Readonly<Record<string, AuthDigestScheme>> = Object.freeze({
  // stellar-contracts@1e513890 (Protocol 27, 2026-07-09)
  "1b5f4534a76322da2ad7c745f6900857a6802b0ca79850c35a03561df997785a": "legacy-concat",
  // stellar-accounts v0.7.3 (GHSA-jpg9-m7w4-c7wc patch, same digest)
  "203e2970d9fed24fb5fca2e0aeebb3c1e4648b76dd6601567178e6474c9fec6f": "legacy-concat",
  // stellar-accounts v0.8.0 (PR #868, AuthDigestPreimage)
  "c514d35ea67eaea9bfc1fb3327854c0c06111bc1ddebd4fe217c504c1004b9e1": "preimage-v1",
});

export interface EntryAuthDigest {
  signaturePayload: Buffer;
  authDigest: Buffer;
  delegatedAuthArgs: xdr.ScVal[];
}

export function resolveKnownSchemeForWasmHash(wasmHashHex: string): AuthDigestScheme | undefined {
  return KNOWN_AUTH_DIGEST_SCHEMES[wasmHashHex.toLowerCase()];
}

export function normalizeExpirationLedger(expiration: number): number {
  if (!Number.isInteger(expiration) || expiration < 0 || expiration > 0xffffffff) {
    throw new ValidationError(`Invalid signatureExpirationLedger (must fit u32): ${expiration}`);
  }
  return expiration;
}

export function getAddressCredentials(
  credentials: xdr.SorobanCredentials,
): xdr.SorobanAddressCredentials {
  switch (credentials.type) {
    case "sorobanCredentialsAddress":
      return credentials.address;
    case "sorobanCredentialsAddressV2":
      return credentials.addressV2;
    case "sorobanCredentialsAddressWithDelegates":
      throw new ValidationError(
        "CAP-71-01 SOROBAN_CREDENTIALS_ADDRESS_WITH_DELEGATES is not supported in Soroban Quorum MVP",
      );
    default:
      throw new ValidationError(
        `Soroban credentials must be address credentials, got ${credentials.type}`,
      );
  }
}

export function getAuthEntryAddress(entry: xdr.SorobanAuthorizationEntry): string {
  const creds = getAddressCredentials(entry.credentials);
  if (
    creds.address.type !== "scAddressTypeAccount" &&
    creds.address.type !== "scAddressTypeContract"
  ) {
    throw new ValidationError(`Unsupported ScAddress credential type: ${creds.address.type}`);
  }
  return Address.fromScAddress(creds.address).toString();
}

export function buildSignaturePayload(
  networkPassphrase: string,
  entry: xdr.SorobanAuthorizationEntry,
  expirationLedger: number,
): Buffer {
  getAddressCredentials(entry.credentials);
  const normalized = normalizeExpirationLedger(expirationLedger);
  const preimage = buildAuthorizationEntryPreimage(entry, normalized, networkPassphrase);
  return Buffer.from(hash(preimage.toXdr()));
}

export function buildLegacyAuthDigest(
  signaturePayload: Buffer,
  contextRuleIds: readonly number[],
): Buffer {
  const ruleIdsXdr = xdr.ScVal.scvVec(
    contextRuleIds.map((id) => xdr.ScVal.scvU32(id)),
  ).toXdr();
  return Buffer.from(hash(Buffer.concat([signaturePayload, Buffer.from(ruleIdsXdr)])));
}

/**
 * AuthDigestPreimage struct as ScMap with symbol keys in exact alphabetical order:
 * account, context_rule_ids, signature_payload.
 */
export function buildAuthDigestPreimage(
  accountContractId: string,
  signaturePayload: Buffer,
  contextRuleIds: readonly number[],
): xdr.ScVal {
  if (signaturePayload.length !== 32) {
    throw new AuthorizationIntegrityError(
      `signaturePayload must be 32 bytes (got ${signaturePayload.length})`,
    );
  }

  return xdr.ScVal.scvMap([
    new xdr.ScMapEntry({
      key: xdr.ScVal.scvSymbol("account"),
      val: xdr.ScVal.scvAddress(Address.fromString(accountContractId).toScAddress()),
    }),
    new xdr.ScMapEntry({
      key: xdr.ScVal.scvSymbol("context_rule_ids"),
      val: xdr.ScVal.scvVec(contextRuleIds.map((id) => xdr.ScVal.scvU32(id))),
    }),
    new xdr.ScMapEntry({
      key: xdr.ScVal.scvSymbol("signature_payload"),
      val: xdr.ScVal.scvBytes(signaturePayload),
    }),
  ]);
}

export function computeEntryAuthDigest(
  networkPassphrase: string,
  entry: xdr.SorobanAuthorizationEntry,
  expirationLedger: number,
  contextRuleIds: readonly number[],
  scheme: AuthDigestScheme,
): EntryAuthDigest {
  const contractId = getAuthEntryAddress(entry);
  const signaturePayload = buildSignaturePayload(networkPassphrase, entry, expirationLedger);

  if (scheme === "legacy-concat") {
    const authDigest = buildLegacyAuthDigest(signaturePayload, contextRuleIds);
    return {
      signaturePayload,
      authDigest,
      delegatedAuthArgs: [xdr.ScVal.scvBytes(authDigest)],
    };
  }

  if (scheme === "preimage-v1") {
    const preimage = buildAuthDigestPreimage(contractId, signaturePayload, contextRuleIds);
    const authDigest = Buffer.from(hash(preimage.toXdr()));
    return {
      signaturePayload,
      authDigest,
      delegatedAuthArgs: [preimage],
    };
  }

  throw new ValidationError(`Unsupported authDigestScheme: ${String(scheme)}`);
}
