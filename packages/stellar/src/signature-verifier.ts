import crypto from "node:crypto";
import { Keypair, StrKey } from "@stellar/stellar-sdk";
import { AuthorizationIntegrityError, ValidationError } from "@soroban-quorum/shared";

const CLIENT_DATA_MAX_LEN = 1024;
const AUTH_DATA_MIN_LEN = 37;
const FLAG_UP = 0x01;
const FLAG_UV = 0x04;
const FLAG_BE = 0x08;
const FLAG_BS = 0x10;

// secp256r1 / P-256 curve order n and half order n/2 (Soroban secp256r1_verify enforces low-S)
const P256_ORDER = BigInt("0xffffffff00000000ffffffffffffffffbce6faada7179e84f3b9cac2fc632551");
const P256_HALF_ORDER = P256_ORDER >> 1n;

// ASN.1 SPKI prefix for 65-byte uncompressed P-256 key (0x04 || X || Y)
const P256_SPKI_PREFIX = Buffer.from("3059301306072a8648ce3d020106082a8648ce3d030107034200", "hex");

export function toBase64Url(buf: Buffer | Uint8Array): string {
  return Buffer.from(buf).toString("base64url");
}

export function fromBase64Url(input: string, fieldName: string): Buffer {
  try {
    return Buffer.from(input, "base64url");
  } catch {
    throw new ValidationError(`Invalid base64url encoding for ${fieldName}`);
  }
}

export function verifyEd25519ExternalSignature(params: {
  publicKeyHex: string;
  authDigest: Buffer;
  signatureHex: string;
}): void {
  const pkBytes = Buffer.from(params.publicKeyHex, "hex");
  const sigBytes = Buffer.from(params.signatureHex, "hex");
  if (pkBytes.length !== 32 || sigBytes.length !== 64 || params.authDigest.length !== 32) {
    throw new AuthorizationIntegrityError("Invalid Ed25519 key, digest, or signature byte length");
  }
  const kp = Keypair.fromPublicKey(StrKey.encodeEd25519PublicKey(pkBytes));
  if (!kp.verify(params.authDigest, sigBytes)) {
    throw new AuthorizationIntegrityError("Ed25519 signature verification failed against authDigest");
  }
}

/**
 * Normalize either raw 64-byte IEEE P1363 (r||s) OR ASN.1 DER ECDSA signature
 * into canonical low-S 64-byte IEEE P1363 required by Soroban `secp256r1_verify`.
 */
export function normalizeP256SignatureToLowS(sigBytes: Buffer): Buffer {
  let r: Buffer;
  let s: Buffer;

  if (sigBytes.length === 64) {
    r = sigBytes.subarray(0, 32);
    s = sigBytes.subarray(32, 64);
  } else if (sigBytes.length >= 8 && sigBytes[0] === 0x30) {
    // Parse ASN.1 SEQUENCE { INTEGER r, INTEGER s }
    let offset = 2;
    if (sigBytes[1] & 0x80) {
      const lenBytes = sigBytes[1] & 0x7f;
      offset = 2 + lenBytes;
    }
    if (sigBytes[offset] !== 0x02) {
      throw new AuthorizationIntegrityError("Invalid DER ECDSA signature (missing r INTEGER)");
    }
    const rLen = sigBytes[offset + 1];
    const rRaw = sigBytes.subarray(offset + 2, offset + 2 + rLen);
    offset += 2 + rLen;
    if (sigBytes[offset] !== 0x02) {
      throw new AuthorizationIntegrityError("Invalid DER ECDSA signature (missing s INTEGER)");
    }
    const sLen = sigBytes[offset + 1];
    const sRaw = sigBytes.subarray(offset + 2, offset + 2 + sLen);

    r = pad32(rRaw);
    s = pad32(sRaw);
  } else {
    throw new AuthorizationIntegrityError(
      `Unsupported P-256 signature format length (${sigBytes.length} bytes)`,
    );
  }

  let sVal = BigInt("0x" + s.toString("hex"));
  if (sVal === 0n || sVal >= P256_ORDER) {
    throw new AuthorizationIntegrityError("Invalid P-256 signature s scalar");
  }
  if (sVal > P256_HALF_ORDER) {
    sVal = P256_ORDER - sVal;
  }
  const sLowHex = sVal.toString(16).padStart(64, "0");
  return Buffer.concat([r, Buffer.from(sLowHex, "hex")]);
}

function pad32(raw: Buffer): Buffer {
  let trimmed = raw;
  while (trimmed.length > 32 && trimmed[0] === 0x00) {
    trimmed = trimmed.subarray(1);
  }
  if (trimmed.length > 32) {
    throw new AuthorizationIntegrityError("P-256 scalar exceeds 32 bytes");
  }
  if (trimmed.length === 32) return trimmed;
  return Buffer.concat([Buffer.alloc(32 - trimmed.length, 0), trimmed]);
}

export interface WebAuthnPolicy {
  expectedRpId: string;
  allowedOrigins: readonly string[];
}

/**
 * Verify a WebAuthn assertion off-chain matching BOTH:
 * 1. OpenZeppelin `packages/accounts/src/verifiers/webauthn.rs:281-359`
 *    (clientData <= 1024, type=="webauthn.get", challenge==base64url(authDigest),
 *     authData>=37, UP/UV/BE/BS flags, P-256 low-S verification).
 * 2. Off-chain browser defense omitted by webauthn.rs:6-25: strict `origin` and
 *    `rpIdHash == sha256(expectedRpId)` checks.
 */
export function verifyWebAuthnSignature(params: {
  publicKeyHex: string;
  authDigest: Buffer;
  authenticatorDataBase64Url: string;
  clientDataJsonBase64Url: string;
  signatureBase64Url: string;
  policy: WebAuthnPolicy;
}): {
  canonicalPublicKeyHex: string;
  authenticatorData: Buffer;
  clientData: Buffer;
  rawLowSSignature: Buffer;
} {
  const keyBytes = Buffer.from(params.publicKeyHex, "hex");
  if (keyBytes.length < 65 || keyBytes[0] !== 0x04) {
    throw new AuthorizationIntegrityError(
      "WebAuthn public key must start with 65-byte uncompressed secp256r1 point (0x04...)",
    );
  }
  const pubKey65 = keyBytes.subarray(0, 65);

  const authenticatorData = fromBase64Url(params.authenticatorDataBase64Url, "authenticatorData");
  const clientData = fromBase64Url(params.clientDataJsonBase64Url, "clientDataJSON");
  const rawSigInput = fromBase64Url(params.signatureBase64Url, "signature");

  if (clientData.length > CLIENT_DATA_MAX_LEN) {
    throw new AuthorizationIntegrityError(
      `clientDataJSON exceeds maximum ${CLIENT_DATA_MAX_LEN} bytes`,
    );
  }

  let parsedClientData: { type?: unknown; challenge?: unknown; origin?: unknown };
  try {
    parsedClientData = JSON.parse(clientData.toString("utf8"));
  } catch {
    throw new AuthorizationIntegrityError("clientDataJSON is not valid JSON");
  }

  if (parsedClientData.type !== "webauthn.get") {
    throw new AuthorizationIntegrityError(
      `Invalid WebAuthn clientDataJSON.type: ${String(parsedClientData.type)}`,
    );
  }

  const expectedChallenge = toBase64Url(params.authDigest);
  if (parsedClientData.challenge !== expectedChallenge) {
    throw new AuthorizationIntegrityError("WebAuthn challenge does not match authDigest");
  }

  if (
    typeof parsedClientData.origin !== "string" ||
    !params.policy.allowedOrigins.includes(parsedClientData.origin)
  ) {
    throw new AuthorizationIntegrityError(
      `WebAuthn origin ${String(parsedClientData.origin)} is not in allowedOrigins`,
      { allowedOrigins: params.policy.allowedOrigins },
    );
  }

  if (authenticatorData.length < AUTH_DATA_MIN_LEN) {
    throw new AuthorizationIntegrityError("WebAuthn authenticatorData is shorter than 37 bytes");
  }

  const expectedRpIdHash = crypto.createHash("sha256").update(params.policy.expectedRpId).digest();
  if (!authenticatorData.subarray(0, 32).equals(expectedRpIdHash)) {
    throw new AuthorizationIntegrityError("WebAuthn rpIdHash mismatch against configured WEBAUTHN_RP_ID");
  }

  const flags = authenticatorData[32];
  if ((flags & FLAG_UP) === 0) {
    throw new AuthorizationIntegrityError("WebAuthn authenticatorData UP (User Present) flag missing");
  }
  if ((flags & FLAG_UV) === 0) {
    throw new AuthorizationIntegrityError("WebAuthn authenticatorData UV (User Verified) flag missing");
  }
  if ((flags & FLAG_BS) !== 0 && (flags & FLAG_BE) === 0) {
    throw new AuthorizationIntegrityError("WebAuthn invalid BE/BS backup flag combination");
  }

  const rawLowSSignature = normalizeP256SignatureToLowS(rawSigInput);
  const clientDataHash = crypto.createHash("sha256").update(clientData).digest();
  const signedMessage = Buffer.concat([authenticatorData, clientDataHash]);
  const spkiKey = Buffer.concat([P256_SPKI_PREFIX, pubKey65]);

  const ok = crypto.verify(
    "sha256",
    signedMessage,
    { key: spkiKey, format: "der", type: "spki", dsaEncoding: "ieee-p1363" },
    rawLowSSignature,
  );

  if (!ok) {
    throw new AuthorizationIntegrityError("WebAuthn P-256 ECDSA signature verification failed");
  }

  return {
    canonicalPublicKeyHex: pubKey65.toString("hex"),
    authenticatorData,
    clientData,
    rawLowSSignature,
  };
}
