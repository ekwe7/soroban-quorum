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

export interface AuditChainIntegrity {
  valid: boolean;
  brokenAtSeq?: number;
  reason?: string;
}
