import { describe, expect, it } from "vitest";
import {
  isBase64,
  isDigitsOnly,
  isValidAccountAddress,
  isValidContractId,
  isValidEd25519SignatureHex,
  isValidHex64,
  isValidUuid,
  isValidWebAuthnPublicKeyHex,
} from "../../src/utils/validation";

const VALID_CONTRACT_ID = `C${"A".repeat(55)}`;
const VALID_ACCOUNT_ADDRESS = `G${"B".repeat(55)}`;
const VALID_UUID = "550e8400-e29b-41d4-a716-446655440000";

describe("validation helpers", () => {
  it("validates Soroban contract IDs (C...)", () => {
    expect(isValidContractId(VALID_CONTRACT_ID)).toBe(true);
    expect(isValidContractId(VALID_ACCOUNT_ADDRESS)).toBe(false);
    expect(isValidContractId(`C${"A".repeat(54)}`)).toBe(false);
    expect(isValidContractId(`C${"1".repeat(55)}`)).toBe(false);
    expect(isValidContractId(`c${"A".repeat(55)}`)).toBe(false);
  });

  it("validates Stellar account addresses (G...)", () => {
    expect(isValidAccountAddress(VALID_ACCOUNT_ADDRESS)).toBe(true);
    expect(isValidAccountAddress(VALID_CONTRACT_ID)).toBe(false);
    expect(isValidAccountAddress(`G${"A".repeat(56)}`)).toBe(false);
    expect(isValidAccountAddress(`G${"8".repeat(55)}`)).toBe(false);
  });

  it("validates 64-char hex strings and 128-char Ed25519 signatures", () => {
    expect(isValidHex64("aB09".repeat(16))).toBe(true);
    expect(isValidHex64("a".repeat(63))).toBe(false);
    expect(isValidHex64("z".repeat(64))).toBe(false);

    expect(isValidEd25519SignatureHex("f0".repeat(64))).toBe(true);
    expect(isValidEd25519SignatureHex("f0".repeat(32))).toBe(false);
    expect(isValidEd25519SignatureHex("g0".repeat(64))).toBe(false);
  });

  it("validates WebAuthn uncompressed P-256 public key hex (>= 130 even chars starting with 04)", () => {
    const validKey65Bytes = `04${"ab".repeat(64)}`;
    const validKeyWithCredentialSuffix = `04${"ab".repeat(70)}`;

    expect(isValidWebAuthnPublicKeyHex(validKey65Bytes)).toBe(true);
    expect(isValidWebAuthnPublicKeyHex(validKeyWithCredentialSuffix)).toBe(true);
    expect(isValidWebAuthnPublicKeyHex(`02${"ab".repeat(64)}`)).toBe(false);
    expect(isValidWebAuthnPublicKeyHex(`04${"ab".repeat(63)}`)).toBe(false);
    expect(isValidWebAuthnPublicKeyHex(`04${"ab".repeat(64)}a`)).toBe(false);
  });

  it("validates UUIDs, base64 payloads, and digits-only strings", () => {
    expect(isValidUuid(VALID_UUID)).toBe(true);
    expect(isValidUuid("not-a-uuid")).toBe(false);
    expect(isValidUuid("")).toBe(false);

    expect(isBase64("AAAA")).toBe(true);
    expect(isBase64("SGVsbG8=")).toBe(true);
    expect(isBase64("SGVsbG8h")).toBe(true);
    expect(isBase64("")).toBe(false);
    expect(isBase64("ABC")).toBe(false);
    expect(isBase64("not-base64!")).toBe(false);

    expect(isDigitsOnly("100000")).toBe(true);
    expect(isDigitsOnly("0")).toBe(true);
    expect(isDigitsOnly("")).toBe(false);
    expect(isDigitsOnly("-10")).toBe(false);
    expect(isDigitsOnly("12.34")).toBe(false);
  });
});
