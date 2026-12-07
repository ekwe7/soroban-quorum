import { z } from "zod";
import { ValidationError } from "./errors.js";

export const uuidParamSchema = z.object({
  id: z.string().uuid("Route parameter id must be a valid UUID"),
});

export const sessionRouteParamsSchema = z.object({
  id: z.string().uuid("Route parameter id must be a valid UUID"),
  sessionId: z.string().uuid("Route parameter sessionId must be a valid UUID"),
});

/**
 * Validates and extracts a UUID `:id` route parameter, throwing 400 ValidationError on malformed IDs.
 */
export function parseUuidRouteParam(rawParams: unknown): string {
  const parsedParams = uuidParamSchema.safeParse(rawParams);
  if (!parsedParams.success) {
    throw new ValidationError("Invalid UUID route parameter", {
      issues: parsedParams.error.issues,
    });
  }
  return parsedParams.data.id;
}

/**
 * Validates and extracts UUID `:id` and `:sessionId` route parameters, throwing 400 ValidationError on malformed IDs.
 */
export function parseSessionRouteParams(rawParams: unknown): {
  signingRequestId: string;
  sessionId: string;
} {
  const parsedParams = sessionRouteParamsSchema.safeParse(rawParams);
  if (!parsedParams.success) {
    throw new ValidationError("Invalid signing session route parameters", {
      issues: parsedParams.error.issues,
    });
  }
  return {
    signingRequestId: parsedParams.data.id,
    sessionId: parsedParams.data.sessionId,
  };
}

const contractIdSchema = z
  .string()
  .regex(/^C[A-Z2-7]{55}$/, "Must be a valid Stellar Soroban contract ID (C...)");

const accountAddressSchema = z
  .string()
  .regex(/^G[A-Z2-7]{55}$/, "Must be a valid Stellar Ed25519 public key (G...)");

const hex64Schema = z
  .string()
  .regex(/^[0-9a-fA-F]{64}$/, "Must be a 32-byte hex string (64 chars)");

export const participantInputSchema = z.discriminatedUnion("signerType", [
  z.object({
    signerType: z.literal("ED25519_EXTERNAL"),
    verifierAddress: contractIdSchema,
    publicKeyHex: hex64Schema,
    label: z.string().max(100).optional(),
  }),
  z.object({
    signerType: z.literal("WEBAUTHN_EXTERNAL"),
    verifierAddress: contractIdSchema,
    /**
     * Canonical 65-byte uncompressed P-256 public key (0x04...) OR 65-byte key
     * followed by optional credential ID suffix. Stored hex length >= 130 chars.
     */
    publicKeyHex: z
      .string()
      .regex(/^[0-9a-fA-F]{130,}$/, "WebAuthn key must be >= 65 bytes hex")
      .refine((v) => v.length % 2 === 0, "Hex string must have even length"),
    label: z.string().max(100).optional(),
  }),
  z.object({
    signerType: z.literal("DELEGATED_G"),
    accountAddress: accountAddressSchema,
    label: z.string().max(100).optional(),
  }),
]);

export const registerSmartAccountSchema = z.object({
  contractId: contractIdSchema,
  label: z.string().min(1).max(120),
  networkPassphrase: z.string().min(1).optional(),
  authDigestSchemeOverride: z.enum(["legacy-concat", "preimage-v1"]).optional(),
});

export const updateSmartAccountSchema = z
  .object({
    label: z.string().trim().min(1).max(120).optional(),
    authDigestSchemeOverride: z.enum(["legacy-concat", "preimage-v1"]).nullable().optional(),
  })
  .refine(
    (payload) => payload.label !== undefined || payload.authDigestSchemeOverride !== undefined,
    {
      message: "Provide at least one field to update: label or authDigestSchemeOverride",
    },
  );

export const createSigningRequestSchema = z
  .object({
    smartAccountId: z.string().uuid(),
    title: z.string().min(1).max(160),
    description: z.string().max(2000).optional(),
    requiredThreshold: z.coerce.number().int().min(1).max(15),
    contextRuleIds: z.array(z.coerce.number().int().min(0)).min(1),
    signatureExpirationLedger: z.coerce.number().int().min(1).optional(),
    /** Either supply simulatedTransactionXdr OR explicit hostFunctionXdr + authEntryXdrs */
    simulatedTransactionXdr: z.string().min(1).optional(),
    hostFunctionXdr: z.string().min(1).optional(),
    authEntryXdrs: z.array(z.string().min(1)).optional(),
    participants: z.array(participantInputSchema).min(1),
    allowWalletMutation: z.boolean().default(false),
    allowExternalAuthEntries: z.boolean().default(false),
    allowShortExpirationForTest: z.boolean().default(false),
  })
  .refine(
    (v) =>
      Boolean(v.simulatedTransactionXdr) ||
      (Boolean(v.hostFunctionXdr) && Boolean(v.authEntryXdrs?.length)),
    {
      message:
        "Provide either simulatedTransactionXdr or both hostFunctionXdr and non-empty authEntryXdrs",
    },
  );

export const createSigningSessionSchema = z.object({
  createdBy: z.string().max(120).optional(),
});

export const closeSigningSessionSchema = z.object({
  reason: z.string().trim().min(1).max(500).optional(),
});

export const submitSignatureSchema = z.discriminatedUnion("signerType", [
  z.object({
    signerType: z.literal("ED25519_EXTERNAL"),
    authorizationEntryId: z.string().uuid().optional(),
    sessionId: z.string().uuid().optional(),
    expectedFrozenContextHash: hex64Schema,
    verifierAddress: contractIdSchema,
    publicKeyHex: hex64Schema,
    /** Raw 64-byte Ed25519 signature over authDigest as 128-char hex */
    signatureHex: z.string().regex(/^[0-9a-fA-F]{128}$/, "Ed25519 signature must be 64 bytes hex"),
  }),
  z.object({
    signerType: z.literal("WEBAUTHN_EXTERNAL"),
    authorizationEntryId: z.string().uuid().optional(),
    sessionId: z.string().uuid().optional(),
    expectedFrozenContextHash: hex64Schema,
    verifierAddress: contractIdSchema,
    publicKeyHex: z
      .string()
      .regex(/^[0-9a-fA-F]{130,}$/, "WebAuthn public key must be >= 65 bytes hex")
      .refine((v) => v.length % 2 === 0, "Hex string must have even length"),
    authenticatorDataBase64Url: z.string().min(1),
    clientDataJsonBase64Url: z.string().min(1),
    /** Raw 64-byte IEEE P1363 (r||s) or DER signature encoded base64url */
    signatureBase64Url: z.string().min(1),
  }),
  z.object({
    signerType: z.literal("DELEGATED_G"),
    authorizationEntryId: z.string().uuid().optional(),
    sessionId: z.string().uuid().optional(),
    expectedFrozenContextHash: hex64Schema,
    accountAddress: accountAddressSchema,
    /** Complete base64 SorobanAuthorizationEntry authorizing __check_auth(delegatedAuthArgs) */
    signedAuthEntryXdr: z.string().min(1),
  }),
]);

export const assembleRequestSchema = z.object({
  sessionId: z.string().uuid().optional(),
});

export const resimulateRequestSchema = z.object({
  sessionId: z.string().uuid().optional(),
  feePayerAddress: accountAddressSchema,
  feeStroops: z.string().regex(/^\d+$/).default("100000"),
});

export const submitRequestSchema = z.discriminatedUnion("channel", [
  z.object({
    channel: z.literal("RPC"),
    sessionId: z.string().uuid().optional(),
    /** TransactionEnvelope XDR signed by the external fee payer (never stored private key!) */
    signedTransactionXdr: z.string().min(1),
  }),
  z.object({
    channel: z.literal("RELAYER"),
    sessionId: z.string().uuid().optional(),
  }),
]);

export const cancelSigningRequestSchema = z.object({
  reason: z.string().trim().min(1).max(500).optional(),
});

export const retrySigningRequestSchema = z.object({
  reason: z.string().trim().min(1).max(500).optional(),
});

export const signingRequestStatusSchema = z.enum([
  "OPEN",
  "READY",
  "SUBMITTED",
  "EXECUTED",
  "FAILED",
  "EXPIRED",
  "CANCELLED",
  "INVALIDATED",
]);

const optionalSearchQuerySchema = z.preprocess((rawValue) => {
  if (typeof rawValue !== "string") {
    return rawValue;
  }
  const trimmedValue = rawValue.trim();
  return trimmedValue.length === 0 ? undefined : trimmedValue;
}, z.string().max(160).optional());

export const listSmartAccountsQuerySchema = z.object({
  limit: z.coerce.number().int().min(1).max(100).default(50),
  offset: z.coerce.number().int().min(0).default(0),
  search: optionalSearchQuerySchema,
});

export const getSmartAccountQuerySchema = z.object({
  inspectWasm: z
    .union([z.boolean(), z.enum(["true", "false"])])
    .optional()
    .transform((rawFlag) => rawFlag === true || rawFlag === "true"),
});

export const listSigningRequestsQuerySchema = z.object({
  limit: z.coerce.number().int().min(1).max(100).default(50),
  offset: z.coerce.number().int().min(0).default(0),
  status: signingRequestStatusSchema.optional(),
  smartAccountId: z.string().uuid("smartAccountId must be a valid UUID").optional(),
  search: optionalSearchQuerySchema,
});

export const getAuditTrailQuerySchema = z.object({
  limit: z.coerce.number().int().min(1).max(200).default(100),
  offset: z.coerce.number().int().min(0).default(0),
  fullVerify: z
    .enum(["true", "false"])
    .transform((v) => v === "true")
    .optional(),
});

const optionalFilterTextSchema = (maxLength: number) =>
  z.preprocess((rawValue) => {
    if (typeof rawValue !== "string") {
      return rawValue;
    }
    const trimmedValue = rawValue.trim();
    return trimmedValue.length === 0 ? undefined : trimmedValue;
  }, z.string().max(maxLength).optional());

export const listAuditEventsQuerySchema = z.object({
  entityType: z
    .enum(["SMART_ACCOUNT", "SIGNING_REQUEST", "SIGNING_SESSION", "TRANSACTION_ATTEMPT"])
    .optional(),
  entityId: z.string().uuid("entityId must be a valid UUID").optional(),
  eventType: optionalFilterTextSchema(120),
  actor: optionalFilterTextSchema(160),
  limit: z.coerce.number().int().min(1).max(200).default(50),
  offset: z.coerce.number().int().min(0).default(0),
  fullVerify: z
    .enum(["true", "false"])
    .transform((v) => v === "true")
    .optional(),
});

/**
 * Escapes PostgreSQL LIKE/ILIKE wildcard characters (%, _, \) so user search
 * terms are matched literally inside parameterized patterns.
 */
export function escapeLikePattern(rawSearchTerm: string): string {
  return rawSearchTerm.replace(/[\\%_]/g, (matchedCharacter) => `\\${matchedCharacter}`);
}
