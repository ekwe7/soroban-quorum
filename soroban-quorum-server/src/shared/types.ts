export type AuthDigestScheme = "legacy-concat" | "preimage-v1";

export type SignerType = "ED25519_EXTERNAL" | "WEBAUTHN_EXTERNAL" | "DELEGATED_G";

export type SigningRequestStatus =
  "OPEN" | "READY" | "SUBMITTED" | "EXECUTED" | "FAILED" | "EXPIRED" | "CANCELLED" | "INVALIDATED";

export type SigningSessionStatus = "ACTIVE" | "COMPLETED" | "EXPIRED" | "CLOSED";

export type EntryRole = "ROOT" | "SUB_INVOCATION";

export type TransactionAttemptStatus =
  "RESIMULATED" | "SUBMITTED" | "SUCCESS" | "FAILED" | "TIMEOUT";

export type SubmissionChannel = "RPC" | "RELAYER";

export type AuditEntityType =
  "SMART_ACCOUNT" | "SIGNING_REQUEST" | "SIGNING_SESSION" | "TRANSACTION_ATTEMPT";

export interface FrozenEntrySnapshot {
  entryIndex: number;
  contractId: string;
  nonce: string;
  signatureExpirationLedger: number;
  contextRuleIds: number[];
  rootInvocationXdr: string;
  authDigestScheme: AuthDigestScheme;
  networkPassphrase: string;
}

export interface FrozenAuthorizationContext {
  networkPassphrase: string;
  smartAccountContractId: string;
  authDigestScheme: AuthDigestScheme;
  entries: FrozenEntrySnapshot[];
}

export interface SmartAccountDto {
  id: string;
  networkPassphrase: string;
  contractId: string;
  label: string;
  currentWasmHash: string | null;
  authDigestScheme: AuthDigestScheme;
  schemeOverride: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface SmartAccountRequestCountsDto {
  open: number;
  ready: number;
  submitted: number;
}

export interface SmartAccountWasmInspectionDto {
  liveWasmHash: string | null;
  inferredScheme: AuthDigestScheme | null;
  driftDetected: boolean;
  evaluation: {
    shouldUpdateAccount: boolean;
    isInitialWasmBaseline: boolean;
    wasmHashChanged: boolean;
    knownSchemeChanged: boolean;
    upgradedToUnknownWasm: boolean;
    overrideRequiresReconfirmation: boolean;
    shouldInvalidateOpenRequests: boolean;
    invalidationReason: string | null;
    nextAuthDigestScheme: AuthDigestScheme;
  };
}

export interface SmartAccountDetailDto extends SmartAccountDto {
  requestCounts: SmartAccountRequestCountsDto;
  wasmInspection?: SmartAccountWasmInspectionDto;
}

export interface SigningRequestSummaryDto {
  id: string;
  smartAccountId: string;
  smartAccountContractId: string;
  title: string;
  status: SigningRequestStatus;
  requiredThreshold: number;
  verifiedSignatureCount: number;
  minExpirationLedger: number;
  isWalletMutation: boolean;
  frozenContextHash: string;
  createdAt: string;
  updatedAt: string;
}

export interface SigningRequestDetailDto extends SigningRequestSummaryDto {
  description: string | null;
  hostFunctionXdr: string;
  invocationSummary: Record<string, unknown>;
  walletMutationFunctions: string[];
  frozenContextJson: FrozenAuthorizationContext;
  entries: AuthorizationEntryDto[];
  participants: SigningParticipantDto[];
  collectedSignatures: CollectedSignatureDto[];
  sessions: SigningSessionDto[];
  attempts: TransactionAttemptDto[];
}

export interface AuthorizationEntryDto {
  id: string;
  entryIndex: number;
  entryRole: EntryRole;
  nonce: string;
  signatureExpirationLedger: number;
  contextRuleIds: number[];
  signaturePayloadHex: string;
  authDigestHex: string;
  rootInvocationXdr: string;
  unsignedEntryXdr: string;
}

export interface SigningParticipantDto {
  id: string;
  signerType: SignerType;
  signerFingerprint: string;
  verifierAddress: string | null;
  publicKeyHex: string | null;
  credentialIdBase64Url: string | null;
  accountAddress: string | null;
  label: string | null;
}

export interface SigningSessionDto {
  id: string;
  signingRequestId: string;
  status: SigningSessionStatus;
  createdBy: string | null;
  lastAssembledAuthXdrs: string[] | null;
  createdAt: string;
  updatedAt: string;
  closedAt: string | null;
}

export interface CollectedSignatureDto {
  id: string;
  authorizationEntryId: string;
  sessionId: string | null;
  signerType: SignerType;
  signerFingerprint: string;
  verifierAddress: string | null;
  publicKeyHex: string | null;
  accountAddress: string | null;
  signatureHex: string | null;
  delegatedEntryXdr: string | null;
  verifiedOffchain: boolean;
  verifiedAt: string;
}

export interface TransactionAttemptDto {
  id: string;
  signingRequestId: string;
  sessionId: string | null;
  submissionChannel: SubmissionChannel;
  status: TransactionAttemptStatus;
  feePayerAddress: string | null;
  assembledTxXdr: string | null;
  txHash: string | null;
  ledgerNumber: number | null;
  errorMessage: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface PublicRuntimeConfigDto {
  networkPassphrase: string;
  sorobanRpcUrl: string;
  webauthnRpId: string;
  authExpirationMinBufferLedgers: number;
  relayerConfigured: boolean;
  authRequired: boolean;
}
