import type { ParticipantInputPayload, SignerType } from "../types/api";

const WEBAUTHN_CANONICAL_PUBLIC_KEY_HEX_LENGTH = 130;
const STELLAR_SECRET_SEED_PATTERN = /^S[A-Z2-7]{55}$/;

export interface ParticipantFingerprintInput {
  signerType: SignerType;
  verifierAddress?: string | null;
  publicKeyHex?: string | null;
  accountAddress?: string | null;
}

/**
 * Computes the canonical signer fingerprint matching
 * `soroban-quorum-server/src/integrations/stellar/auth-payload.ts`.
 */
export function computeParticipantFingerprint(participant: ParticipantFingerprintInput): string {
  if (participant.signerType === "DELEGATED_G") {
    return `delegated:${(participant.accountAddress ?? "").trim()}`;
  }

  const trimmedVerifierAddress = (participant.verifierAddress ?? "").trim();
  const normalizedPublicKeyHex = (participant.publicKeyHex ?? "").trim().toLowerCase();

  if (participant.signerType === "WEBAUTHN_EXTERNAL") {
    const canonicalPrefixHex = normalizedPublicKeyHex.slice(
      0,
      WEBAUTHN_CANONICAL_PUBLIC_KEY_HEX_LENGTH,
    );
    return `webauthn:${trimmedVerifierAddress}:${canonicalPrefixHex}`;
  }

  return `ed25519:${trimmedVerifierAddress}:${normalizedPublicKeyHex}`;
}

export function isStellarSecretSeed(candidate: string): boolean {
  return STELLAR_SECRET_SEED_PATTERN.test(candidate.trim());
}

function hasFingerprintIdentityInputs(participant: ParticipantFingerprintInput): boolean {
  if (participant.signerType === "DELEGATED_G") {
    return (participant.accountAddress ?? "").trim().length > 0;
  }
  return (
    (participant.verifierAddress ?? "").trim().length > 0 &&
    (participant.publicKeyHex ?? "").trim().length > 0
  );
}

/**
 * Returns a map of normalized signer fingerprints that appear more than once across
 * populated participant entries, mapped to the 0-based row indices where they occur.
 */
export function findDuplicateFingerprints(
  participants: readonly (ParticipantInputPayload | ParticipantFingerprintInput)[],
): Map<string, number[]> {
  const rowIndicesByFingerprint = new Map<string, number[]>();

  participants.forEach((participant, rowIndex) => {
    if (!hasFingerprintIdentityInputs(participant)) {
      return;
    }

    const fingerprint = computeParticipantFingerprint(participant);
    const existingIndices = rowIndicesByFingerprint.get(fingerprint);
    if (existingIndices) {
      existingIndices.push(rowIndex);
    } else {
      rowIndicesByFingerprint.set(fingerprint, [rowIndex]);
    }
  });

  const duplicateFingerprints = new Map<string, number[]>();
  for (const [fingerprint, rowIndices] of rowIndicesByFingerprint.entries()) {
    if (rowIndices.length > 1) {
      duplicateFingerprints.set(fingerprint, rowIndices);
    }
  }

  return duplicateFingerprints;
}
