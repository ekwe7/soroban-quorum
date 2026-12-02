import { describe, expect, it } from "vitest";
import {
  computeParticipantFingerprint,
  findDuplicateFingerprints,
  isStellarSecretSeed,
} from "../../src/utils/signerFingerprint";
import type { ParticipantInputPayload } from "../../src/types/api";

// ── Reusable test fixtures ───────────────────────────────────────────────────

const VALID_CONTRACT_ID_ALPHA = `C${"A".repeat(55)}`;
const VALID_CONTRACT_ID_BETA = `C${"B".repeat(55)}`;
const VALID_ACCOUNT_ADDRESS_ALPHA = `G${"A".repeat(55)}`;
const VALID_ACCOUNT_ADDRESS_BETA = `G${"B".repeat(55)}`;

// A canonical 65-byte (130 hex char) uncompressed P-256 public key (prefix 04 + 64 bytes)
const WEBAUTHN_PUBLIC_KEY_HEX_65_BYTES = `04${"ab".repeat(64)}`;

// Same key with 10 extra credentialId bytes appended (150 hex chars total)
const WEBAUTHN_PUBLIC_KEY_HEX_WITH_CREDENTIAL_ID = `04${"ab".repeat(64)}${"cd".repeat(10)}`;

// A standard Ed25519 public key (32 bytes = 64 hex chars)
const ED25519_PUBLIC_KEY_HEX = "a".repeat(64);

// A Stellar secret seed (S + 55 uppercase base32 chars)
const STELLAR_SECRET_SEED = `S${"A".repeat(55)}`;

// ── computeParticipantFingerprint ────────────────────────────────────────────

describe("computeParticipantFingerprint", () => {
  describe("ED25519_EXTERNAL", () => {
    it("produces ed25519:<verifierAddress>:<publicKeyHex> in lowercase", () => {
      const fingerprint = computeParticipantFingerprint({
        signerType: "ED25519_EXTERNAL",
        verifierAddress: VALID_CONTRACT_ID_ALPHA,
        publicKeyHex: ED25519_PUBLIC_KEY_HEX.toUpperCase(),
      });

      expect(fingerprint).toBe(
        `ed25519:${VALID_CONTRACT_ID_ALPHA}:${ED25519_PUBLIC_KEY_HEX.toLowerCase()}`,
      );
    });

    it("trims surrounding whitespace from verifierAddress and publicKeyHex", () => {
      const fingerprint = computeParticipantFingerprint({
        signerType: "ED25519_EXTERNAL",
        verifierAddress: `  ${VALID_CONTRACT_ID_ALPHA}  `,
        publicKeyHex: `  ${ED25519_PUBLIC_KEY_HEX}  `,
      });

      expect(fingerprint).toBe(
        `ed25519:${VALID_CONTRACT_ID_ALPHA}:${ED25519_PUBLIC_KEY_HEX}`,
      );
    });

    it("produces the same fingerprint regardless of hex casing", () => {
      const fingerprintFromLower = computeParticipantFingerprint({
        signerType: "ED25519_EXTERNAL",
        verifierAddress: VALID_CONTRACT_ID_ALPHA,
        publicKeyHex: ED25519_PUBLIC_KEY_HEX.toLowerCase(),
      });

      const fingerprintFromUpper = computeParticipantFingerprint({
        signerType: "ED25519_EXTERNAL",
        verifierAddress: VALID_CONTRACT_ID_ALPHA,
        publicKeyHex: ED25519_PUBLIC_KEY_HEX.toUpperCase(),
      });

      expect(fingerprintFromLower).toBe(fingerprintFromUpper);
    });

    it("handles null/undefined verifierAddress and publicKeyHex gracefully", () => {
      const fingerprint = computeParticipantFingerprint({
        signerType: "ED25519_EXTERNAL",
        verifierAddress: null,
        publicKeyHex: null,
      });

      expect(fingerprint).toBe("ed25519::");
    });
  });

  describe("WEBAUTHN_EXTERNAL", () => {
    it("truncates publicKeyHex to the first 130 characters for a 65-byte key", () => {
      const fingerprint = computeParticipantFingerprint({
        signerType: "WEBAUTHN_EXTERNAL",
        verifierAddress: VALID_CONTRACT_ID_ALPHA,
        publicKeyHex: WEBAUTHN_PUBLIC_KEY_HEX_65_BYTES,
      });

      expect(fingerprint).toBe(
        `webauthn:${VALID_CONTRACT_ID_ALPHA}:${WEBAUTHN_PUBLIC_KEY_HEX_65_BYTES.slice(0, 130)}`,
      );

      // 65 bytes = 130 hex chars; full key ends up in fingerprint
      expect(fingerprint.split(":")[2]).toHaveLength(130);
    });

    it("truncates to the first 130 hex chars when key includes trailing credentialId bytes", () => {
      // Key is 150 hex chars (65-byte key + 10-byte credentialId)
      expect(WEBAUTHN_PUBLIC_KEY_HEX_WITH_CREDENTIAL_ID).toHaveLength(150);

      const fingerprint = computeParticipantFingerprint({
        signerType: "WEBAUTHN_EXTERNAL",
        verifierAddress: VALID_CONTRACT_ID_ALPHA,
        publicKeyHex: WEBAUTHN_PUBLIC_KEY_HEX_WITH_CREDENTIAL_ID,
      });

      const canonicalKeyPart = fingerprint.split(":")[2];
      expect(canonicalKeyPart).toHaveLength(130);

      // The fingerprint must NOT include the trailing credentialId bytes
      expect(canonicalKeyPart).toBe(WEBAUTHN_PUBLIC_KEY_HEX_65_BYTES.toLowerCase());
    });

    it("produces the same fingerprint for a 65-byte key with and without trailing credentialId bytes", () => {
      const fingerprintFromExactKey = computeParticipantFingerprint({
        signerType: "WEBAUTHN_EXTERNAL",
        verifierAddress: VALID_CONTRACT_ID_ALPHA,
        publicKeyHex: WEBAUTHN_PUBLIC_KEY_HEX_65_BYTES,
      });

      const fingerprintFromKeyWithCredentialId = computeParticipantFingerprint({
        signerType: "WEBAUTHN_EXTERNAL",
        verifierAddress: VALID_CONTRACT_ID_ALPHA,
        publicKeyHex: WEBAUTHN_PUBLIC_KEY_HEX_WITH_CREDENTIAL_ID,
      });

      expect(fingerprintFromExactKey).toBe(fingerprintFromKeyWithCredentialId);
    });

    it("produces webauthn:<verifierAddress>:<130-char-hex> format", () => {
      const fingerprint = computeParticipantFingerprint({
        signerType: "WEBAUTHN_EXTERNAL",
        verifierAddress: VALID_CONTRACT_ID_ALPHA,
        publicKeyHex: WEBAUTHN_PUBLIC_KEY_HEX_65_BYTES,
      });

      expect(fingerprint.startsWith("webauthn:")).toBe(true);
    });

    it("lowercases the hex prefix before truncating", () => {
      const mixedCaseKey = WEBAUTHN_PUBLIC_KEY_HEX_65_BYTES.toUpperCase();

      const fingerprint = computeParticipantFingerprint({
        signerType: "WEBAUTHN_EXTERNAL",
        verifierAddress: VALID_CONTRACT_ID_ALPHA,
        publicKeyHex: mixedCaseKey,
      });

      const canonicalKeyPart = fingerprint.split(":")[2];
      expect(canonicalKeyPart).toBe(WEBAUTHN_PUBLIC_KEY_HEX_65_BYTES.toLowerCase());
    });
  });

  describe("DELEGATED_G", () => {
    it("produces delegated:<accountAddress> without whitespace", () => {
      const fingerprint = computeParticipantFingerprint({
        signerType: "DELEGATED_G",
        accountAddress: VALID_ACCOUNT_ADDRESS_ALPHA,
      });

      expect(fingerprint).toBe(`delegated:${VALID_ACCOUNT_ADDRESS_ALPHA}`);
    });

    it("trims leading and trailing whitespace from accountAddress", () => {
      const fingerprint = computeParticipantFingerprint({
        signerType: "DELEGATED_G",
        accountAddress: `  ${VALID_ACCOUNT_ADDRESS_ALPHA}  `,
      });

      expect(fingerprint).toBe(`delegated:${VALID_ACCOUNT_ADDRESS_ALPHA}`);
    });

    it("handles null accountAddress gracefully", () => {
      const fingerprint = computeParticipantFingerprint({
        signerType: "DELEGATED_G",
        accountAddress: null,
      });

      expect(fingerprint).toBe("delegated:");
    });

    it("does not include verifierAddress or publicKeyHex in the fingerprint", () => {
      const fingerprint = computeParticipantFingerprint({
        signerType: "DELEGATED_G",
        accountAddress: VALID_ACCOUNT_ADDRESS_ALPHA,
        // These fields are irrelevant for DELEGATED_G
        verifierAddress: VALID_CONTRACT_ID_ALPHA,
        publicKeyHex: ED25519_PUBLIC_KEY_HEX,
      });

      expect(fingerprint).toBe(`delegated:${VALID_ACCOUNT_ADDRESS_ALPHA}`);
      expect(fingerprint).not.toContain(VALID_CONTRACT_ID_ALPHA);
      expect(fingerprint).not.toContain(ED25519_PUBLIC_KEY_HEX);
    });
  });

  describe("fingerprint scheme boundaries", () => {
    it("produces distinct fingerprints for the three signer types given the same address", () => {
      const ed25519Fingerprint = computeParticipantFingerprint({
        signerType: "ED25519_EXTERNAL",
        verifierAddress: VALID_CONTRACT_ID_ALPHA,
        publicKeyHex: ED25519_PUBLIC_KEY_HEX,
      });

      const webAuthnFingerprint = computeParticipantFingerprint({
        signerType: "WEBAUTHN_EXTERNAL",
        verifierAddress: VALID_CONTRACT_ID_ALPHA,
        publicKeyHex: WEBAUTHN_PUBLIC_KEY_HEX_65_BYTES,
      });

      const delegatedFingerprint = computeParticipantFingerprint({
        signerType: "DELEGATED_G",
        accountAddress: VALID_ACCOUNT_ADDRESS_ALPHA,
      });

      expect(ed25519Fingerprint).not.toBe(webAuthnFingerprint);
      expect(ed25519Fingerprint).not.toBe(delegatedFingerprint);
      expect(webAuthnFingerprint).not.toBe(delegatedFingerprint);
    });
  });
});

// ── isStellarSecretSeed ──────────────────────────────────────────────────────

describe("isStellarSecretSeed", () => {
  it("identifies valid S... secret seed strings", () => {
    expect(isStellarSecretSeed(STELLAR_SECRET_SEED)).toBe(true);
  });

  it("identifies secret seeds that contain trailing whitespace after trimming", () => {
    expect(isStellarSecretSeed(`  ${STELLAR_SECRET_SEED}  `)).toBe(true);
  });

  it("does not flag G... account addresses as secret seeds", () => {
    expect(isStellarSecretSeed(VALID_ACCOUNT_ADDRESS_ALPHA)).toBe(false);
  });

  it("does not flag C... contract IDs as secret seeds", () => {
    expect(isStellarSecretSeed(VALID_CONTRACT_ID_ALPHA)).toBe(false);
  });

  it("does not flag hex strings as secret seeds", () => {
    expect(isStellarSecretSeed(ED25519_PUBLIC_KEY_HEX)).toBe(false);
  });

  it("does not flag a string starting with S that is too short", () => {
    expect(isStellarSecretSeed(`S${"A".repeat(10)}`)).toBe(false);
  });

  it("does not flag a string starting with S that contains digits outside base32", () => {
    // Base32 uses A-Z and 2-7; digits 0, 1, 8, 9 are invalid
    expect(isStellarSecretSeed(`S${"0".repeat(55)}`)).toBe(false);
  });

  it("does not flag empty string", () => {
    expect(isStellarSecretSeed("")).toBe(false);
  });
});

// ── findDuplicateFingerprints ────────────────────────────────────────────────

describe("findDuplicateFingerprints", () => {
  it("returns an empty map when all participants have distinct fingerprints", () => {
    const participants: ParticipantInputPayload[] = [
      {
        signerType: "ED25519_EXTERNAL",
        verifierAddress: VALID_CONTRACT_ID_ALPHA,
        publicKeyHex: ED25519_PUBLIC_KEY_HEX,
      },
      {
        signerType: "DELEGATED_G",
        accountAddress: VALID_ACCOUNT_ADDRESS_ALPHA,
      },
    ];

    const duplicates = findDuplicateFingerprints(participants);

    expect(duplicates.size).toBe(0);
  });

  it("returns an empty map for a single participant", () => {
    const participants: ParticipantInputPayload[] = [
      {
        signerType: "ED25519_EXTERNAL",
        verifierAddress: VALID_CONTRACT_ID_ALPHA,
        publicKeyHex: ED25519_PUBLIC_KEY_HEX,
      },
    ];

    const duplicates = findDuplicateFingerprints(participants);

    expect(duplicates.size).toBe(0);
  });

  it("returns an empty map for an empty array", () => {
    const duplicates = findDuplicateFingerprints([]);

    expect(duplicates.size).toBe(0);
  });

  it("detects two ED25519_EXTERNAL participants with identical verifier + key", () => {
    const participants: ParticipantInputPayload[] = [
      {
        signerType: "ED25519_EXTERNAL",
        verifierAddress: VALID_CONTRACT_ID_ALPHA,
        publicKeyHex: ED25519_PUBLIC_KEY_HEX,
      },
      {
        signerType: "ED25519_EXTERNAL",
        verifierAddress: VALID_CONTRACT_ID_ALPHA,
        publicKeyHex: ED25519_PUBLIC_KEY_HEX,
      },
    ];

    const duplicates = findDuplicateFingerprints(participants);

    expect(duplicates.size).toBe(1);
    const [duplicateFingerprint, duplicateRowIndices] = [...duplicates.entries()][0];
    expect(duplicateFingerprint).toBe(
      `ed25519:${VALID_CONTRACT_ID_ALPHA}:${ED25519_PUBLIC_KEY_HEX}`,
    );
    expect(duplicateRowIndices).toEqual([0, 1]);
  });

  it("detects two WEBAUTHN_EXTERNAL participants that resolve to the same 130-char fingerprint even when one has trailing credentialId bytes", () => {
    const participants: ParticipantInputPayload[] = [
      {
        signerType: "WEBAUTHN_EXTERNAL",
        verifierAddress: VALID_CONTRACT_ID_ALPHA,
        publicKeyHex: WEBAUTHN_PUBLIC_KEY_HEX_65_BYTES,
      },
      {
        signerType: "WEBAUTHN_EXTERNAL",
        verifierAddress: VALID_CONTRACT_ID_ALPHA,
        // Same 65-byte key with 10 extra credentialId bytes appended
        publicKeyHex: WEBAUTHN_PUBLIC_KEY_HEX_WITH_CREDENTIAL_ID,
      },
    ];

    const duplicates = findDuplicateFingerprints(participants);

    expect(duplicates.size).toBe(1);
    const duplicateRowIndices = [...duplicates.values()][0];
    expect(duplicateRowIndices).toEqual([0, 1]);
  });

  it("detects two DELEGATED_G participants with the same account address", () => {
    const participants: ParticipantInputPayload[] = [
      {
        signerType: "DELEGATED_G",
        accountAddress: VALID_ACCOUNT_ADDRESS_ALPHA,
      },
      {
        signerType: "DELEGATED_G",
        accountAddress: VALID_ACCOUNT_ADDRESS_ALPHA,
      },
    ];

    const duplicates = findDuplicateFingerprints(participants);

    expect(duplicates.size).toBe(1);
    const [duplicateFingerprint, duplicateRowIndices] = [...duplicates.entries()][0];
    expect(duplicateFingerprint).toBe(`delegated:${VALID_ACCOUNT_ADDRESS_ALPHA}`);
    expect(duplicateRowIndices).toEqual([0, 1]);
  });

  it("includes the row index of every duplicate occurrence, not just the first pair", () => {
    const participants: ParticipantInputPayload[] = [
      {
        signerType: "DELEGATED_G",
        accountAddress: VALID_ACCOUNT_ADDRESS_ALPHA,
      },
      {
        signerType: "DELEGATED_G",
        accountAddress: VALID_ACCOUNT_ADDRESS_ALPHA,
      },
      {
        signerType: "DELEGATED_G",
        accountAddress: VALID_ACCOUNT_ADDRESS_ALPHA,
      },
    ];

    const duplicates = findDuplicateFingerprints(participants);

    expect(duplicates.size).toBe(1);
    const duplicateRowIndices = [...duplicates.values()][0];
    expect(duplicateRowIndices).toEqual([0, 1, 2]);
  });

  it("reports multiple independent duplicate groups when present", () => {
    const participants: ParticipantInputPayload[] = [
      {
        signerType: "ED25519_EXTERNAL",
        verifierAddress: VALID_CONTRACT_ID_ALPHA,
        publicKeyHex: ED25519_PUBLIC_KEY_HEX,
      },
      {
        signerType: "ED25519_EXTERNAL",
        verifierAddress: VALID_CONTRACT_ID_ALPHA,
        publicKeyHex: ED25519_PUBLIC_KEY_HEX,
      },
      {
        signerType: "DELEGATED_G",
        accountAddress: VALID_ACCOUNT_ADDRESS_ALPHA,
      },
      {
        signerType: "DELEGATED_G",
        accountAddress: VALID_ACCOUNT_ADDRESS_ALPHA,
      },
    ];

    const duplicates = findDuplicateFingerprints(participants);

    expect(duplicates.size).toBe(2);
  });

  it("skips rows that have no populated identity fields", () => {
    const participants: ParticipantInputPayload[] = [
      {
        signerType: "ED25519_EXTERNAL",
        verifierAddress: "",
        publicKeyHex: "",
      },
      {
        signerType: "ED25519_EXTERNAL",
        verifierAddress: "",
        publicKeyHex: "",
      },
    ];

    // Both rows are empty; neither should count as a populated fingerprint
    const duplicates = findDuplicateFingerprints(participants);

    expect(duplicates.size).toBe(0);
  });

  it("does not conflate ED25519_EXTERNAL and WEBAUTHN_EXTERNAL for the same verifier and key prefix", () => {
    // Both types use the same verifier and a 64-char hex key
    const participants: ParticipantInputPayload[] = [
      {
        signerType: "ED25519_EXTERNAL",
        verifierAddress: VALID_CONTRACT_ID_ALPHA,
        publicKeyHex: ED25519_PUBLIC_KEY_HEX,
      },
      {
        signerType: "WEBAUTHN_EXTERNAL",
        verifierAddress: VALID_CONTRACT_ID_ALPHA,
        // The WebAuthn key starts with 04 + 64 bytes, so the first 64 chars will differ
        publicKeyHex: WEBAUTHN_PUBLIC_KEY_HEX_65_BYTES,
      },
    ];

    const duplicates = findDuplicateFingerprints(participants);

    expect(duplicates.size).toBe(0);
  });

  it("does not flag distinct DELEGATED_G accounts as duplicates", () => {
    const participants: ParticipantInputPayload[] = [
      {
        signerType: "DELEGATED_G",
        accountAddress: VALID_ACCOUNT_ADDRESS_ALPHA,
      },
      {
        signerType: "DELEGATED_G",
        accountAddress: VALID_ACCOUNT_ADDRESS_BETA,
      },
    ];

    const duplicates = findDuplicateFingerprints(participants);

    expect(duplicates.size).toBe(0);
  });

  it("does not flag distinct ED25519_EXTERNAL participants with different verifier addresses as duplicates", () => {
    const participants: ParticipantInputPayload[] = [
      {
        signerType: "ED25519_EXTERNAL",
        verifierAddress: VALID_CONTRACT_ID_ALPHA,
        publicKeyHex: ED25519_PUBLIC_KEY_HEX,
      },
      {
        signerType: "ED25519_EXTERNAL",
        verifierAddress: VALID_CONTRACT_ID_BETA,
        publicKeyHex: ED25519_PUBLIC_KEY_HEX,
      },
    ];

    const duplicates = findDuplicateFingerprints(participants);

    expect(duplicates.size).toBe(0);
  });
});
