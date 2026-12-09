import type {
  AuditChainIntegrity,
  AuditEntityType,
  AuthDigestScheme,
  EntryRole,
  FrozenAuthorizationContext,
  SignerType,
  SigningRequestStatus,
  SigningSessionStatus,
  SubmissionChannel,
  TransactionAttemptStatus,
} from "./domain";

export type {
  AuditChainIntegrity,
  AuditEntityType,
  AuthDigestScheme,
  EntryRole,
  FrozenAuthorizationContext,
  FrozenEntrySnapshot,
  SignerType,
  SigningRequestStatus,
  SigningSessionStatus,
  SubmissionChannel,
  TransactionAttemptStatus,
} from "./domain";

export interface HealthResponse {
  status: "ok";
  service: string;
  timestamp: string;
}

export interface ReadyResponse {
  status: "ready" | "not_ready";
  database?: "ok";
  rpcLatestLedger?: number;
  error?: string;
}

export interface PublicRuntimeConfigDto {
  networkPassphrase: string;
  sorobanRpcUrl: string;
  webauthnRpId: string;
  authExpirationMinBufferLedgers: number;
  relayerConfigured: boolean;
  authRequired: boolean;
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

export interface CreateSigningSessionResponse {
  sessionId: string;
  request: SigningRequestDetailDto;
}

export interface CloseSigningSessionResponse {
  sessionId: string;
  signingRequestId: string;
  status: "CLOSED";
  closedAt: string;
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

export interface AuditEventDto {
  id: string;
  seq: number;
  entityType: AuditEntityType;
  entityId: string;
  eventType: string;
  actor: string;
  payload: Record<string, unknown>;
  prevEventHash: string;
  eventHash: string;
  createdAt: string;
}

export interface AuditTrailResponse {
  signingRequestId: string;
  chainIntegrity: AuditChainIntegrity;
  chainValid: boolean;
  total: number;
  limit: number;
  offset: number;
  events: AuditEventDto[];
}

export interface GlobalAuditFeedResponse {
  chainIntegrity: AuditChainIntegrity;
  chainValid: boolean;
  total: number;
  limit: number;
  offset: number;
  events: AuditEventDto[];
}

export interface ApiErrorEnvelope {
  error: {
    code: string;
    message: string;
    details?: Record<string, unknown>;
  };
}

export interface PaginatedSmartAccountsResponse {
  accounts: SmartAccountDto[];
  total: number;
  limit: number;
  offset: number;
}

export interface PaginatedSigningRequestsResponse {
  requests: SigningRequestSummaryDto[];
  total: number;
  limit: number;
  offset: number;
}

export interface AssembleAuthorizationResponse {
  hostFunctionXdr: string;
  assembledAuthEntryXdrs: string[];
  frozenContextHash: string;
}

export interface ResimulateTransactionResponse {
  attemptId: string;
  assembledTransactionXdr: string;
  minResourceFee: string;
  latestLedger: number;
  assembledAuthEntryXdrs: string[];
}

export interface SubmitTransactionResponse {
  attemptId: string;
  txHash: string | null;
  relayerTransactionId?: string | null;
  status: "SUCCESS" | "FAILED" | "TIMEOUT" | "SUBMITTED";
  ledgerNumber: number | null;
  errorMessage?: string;
}

export interface RegisterSmartAccountPayload {
  contractId: string;
  label: string;
  networkPassphrase?: string;
  authDigestSchemeOverride?: AuthDigestScheme;
}

export interface UpdateSmartAccountPayload {
  label?: string;
  authDigestSchemeOverride?: AuthDigestScheme | null;
}

export type ParticipantInputPayload =
  | {
      signerType: "ED25519_EXTERNAL";
      verifierAddress: string;
      publicKeyHex: string;
      label?: string;
    }
  | {
      signerType: "WEBAUTHN_EXTERNAL";
      verifierAddress: string;
      publicKeyHex: string;
      label?: string;
    }
  | {
      signerType: "DELEGATED_G";
      accountAddress: string;
      label?: string;
    };

export interface CreateSigningRequestPayload {
  smartAccountId: string;
  title: string;
  description?: string;
  requiredThreshold: number;
  contextRuleIds: number[];
  signatureExpirationLedger?: number;
  simulatedTransactionXdr?: string;
  hostFunctionXdr?: string;
  authEntryXdrs?: string[];
  participants: ParticipantInputPayload[];
  allowWalletMutation?: boolean;
  allowExternalAuthEntries?: boolean;
  allowShortExpirationForTest?: boolean;
}

export interface CreateSigningSessionPayload {
  createdBy?: string;
}

export interface ReasonActionPayload {
  reason?: string;
}

export type SubmitSignaturePayload =
  | {
      signerType: "ED25519_EXTERNAL";
      authorizationEntryId?: string;
      sessionId?: string;
      expectedFrozenContextHash: string;
      verifierAddress: string;
      publicKeyHex: string;
      signatureHex: string;
    }
  | {
      signerType: "WEBAUTHN_EXTERNAL";
      authorizationEntryId?: string;
      sessionId?: string;
      expectedFrozenContextHash: string;
      verifierAddress: string;
      publicKeyHex: string;
      authenticatorDataBase64Url: string;
      clientDataJsonBase64Url: string;
      signatureBase64Url: string;
    }
  | {
      signerType: "DELEGATED_G";
      authorizationEntryId?: string;
      sessionId?: string;
      expectedFrozenContextHash: string;
      accountAddress: string;
      signedAuthEntryXdr: string;
    };

export interface ResimulatePayload {
  sessionId?: string;
  feePayerAddress: string;
  feeStroops?: string;
}

export type SubmitTransactionPayload =
  | {
      channel: "RPC";
      sessionId?: string;
      signedTransactionXdr: string;
    }
  | {
      channel: "RELAYER";
      sessionId?: string;
    };

export interface ListSmartAccountsQuery {
  limit?: number;
  offset?: number;
  search?: string;
}

export interface ListSigningRequestsQuery {
  limit?: number;
  offset?: number;
  status?: SigningRequestStatus;
  smartAccountId?: string;
  search?: string;
}

export interface AuditTrailQuery {
  limit?: number;
  offset?: number;
  fullVerify?: boolean;
}

export interface GetSmartAccountQuery {
  inspectWasm?: boolean;
}

export interface GlobalAuditFeedQuery {
  entityType?: AuditEntityType;
  entityId?: string;
  eventType?: string;
  actor?: string;
  limit?: number;
  offset?: number;
  fullVerify?: boolean;
}

export type RelayerMetricName =
  | "relayer_submission_accepted_total"
  | "relayer_submission_ambiguous_total"
  | "relayer_submission_rejected_total"
  | "relayer_submission_recovered_total"
  | "relayer_duplicate_conflict_total"
  | "relayer_rate_limited_total"
  | "relayer_retry_scheduled_total"
  | "relayer_retry_delayed_total"
  | "relayer_retry_cap_reached_total"
  | "relayer_idempotency_gone_total"
  | "relayer_reconciliation_success_total"
  | "relayer_reconciliation_failure_total"
  | "relayer_worker_lease_acquired_total"
  | "relayer_worker_claim_conflict_total"
  | "relayer_worker_lease_expired_takeover_total"
  | "relayer_worker_tick_error_total";

export type RelayerGaugeName =
  | "relayer_attempts_submitted_gauge"
  | "relayer_attempts_timeout_gauge"
  | "relayer_attempts_active_lease_gauge"
  | "relayer_attempts_expired_lease_gauge"
  | "relayer_attempts_scheduled_backoff_gauge"
  | "relayer_attempts_idempotency_gone_gauge";

export interface RelayerOperationalMetricsDto {
  timestamp: string;
  counters: Record<RelayerMetricName, number>;
  gauges: Record<RelayerGaugeName, number>;
}
