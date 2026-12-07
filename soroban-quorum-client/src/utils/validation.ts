const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const CONTRACT_ID_PATTERN = /^C[A-Z2-7]{55}$/;
const ACCOUNT_ADDRESS_PATTERN = /^G[A-Z2-7]{55}$/;
const HEX_64_PATTERN = /^[0-9a-fA-F]{64}$/;
const ED25519_SIGNATURE_HEX_PATTERN = /^[0-9a-fA-F]{128}$/;
const WEBAUTHN_UNCOMPRESSED_KEY_HEX_PATTERN = /^04[0-9a-fA-F]{128,}$/;
const DIGITS_ONLY_PATTERN = /^\d+$/;
const BASE64_PATTERN = /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/;

export function isValidUuid(candidate: string): boolean {
  return UUID_PATTERN.test(candidate);
}

export function isValidContractId(candidate: string): boolean {
  return CONTRACT_ID_PATTERN.test(candidate);
}

export function isValidAccountAddress(candidate: string): boolean {
  return ACCOUNT_ADDRESS_PATTERN.test(candidate);
}

export function isValidHex64(candidate: string): boolean {
  return HEX_64_PATTERN.test(candidate);
}

export function isValidEd25519SignatureHex(candidate: string): boolean {
  return ED25519_SIGNATURE_HEX_PATTERN.test(candidate);
}

export function isValidWebAuthnPublicKeyHex(candidate: string): boolean {
  return (
    candidate.length >= 130 &&
    candidate.length % 2 === 0 &&
    WEBAUTHN_UNCOMPRESSED_KEY_HEX_PATTERN.test(candidate)
  );
}

export function isDigitsOnly(candidate: string): boolean {
  return DIGITS_ONLY_PATTERN.test(candidate);
}

export function isBase64(candidate: string): boolean {
  return candidate.length > 0 && candidate.length % 4 === 0 && BASE64_PATTERN.test(candidate);
}
