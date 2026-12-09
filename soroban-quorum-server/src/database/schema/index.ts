import {
  bigint,
  boolean,
  integer,
  jsonb,
  pgTable,
  text,
  timestamp,
  unique,
  uuid,
} from "drizzle-orm/pg-core";
import type {
  AuthDigestScheme,
  EntryRole,
  FrozenAuthorizationContext,
  SignerType,
  SigningRequestStatus,
  SigningSessionStatus,
  SubmissionChannel,
  TransactionAttemptStatus,
} from "../../shared/types.js";

export const smartAccounts = pgTable(
  "smart_accounts",
  {
    id: uuid("id").primaryKey(),
    networkPassphrase: text("network_passphrase").notNull(),
    contractId: text("contract_id").notNull(),
    label: text("label").notNull(),
    currentWasmHash: text("current_wasm_hash"),
    authDigestScheme: text("auth_digest_scheme").$type<AuthDigestScheme>().notNull(),
    schemeOverride: boolean("scheme_override").notNull().default(false),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [unique("smart_accounts_network_contract_unique").on(t.networkPassphrase, t.contractId)],
);

export const signingRequests = pgTable(
  "signing_requests",
  {
    id: uuid("id").primaryKey(),
    smartAccountId: uuid("smart_account_id")
      .notNull()
      .references(() => smartAccounts.id, { onDelete: "cascade" }),
    title: text("title").notNull(),
    description: text("description"),
    status: text("status").$type<SigningRequestStatus>().notNull(),
    requiredThreshold: integer("required_threshold").notNull(),
    minExpirationLedger: integer("min_expiration_ledger").notNull(),
    hostFunctionXdr: text("host_function_xdr").notNull(),
    invocationSummary: jsonb("invocation_summary").$type<Record<string, unknown>>().notNull(),
    isWalletMutation: boolean("is_wallet_mutation").notNull().default(false),
    walletMutationFunctions: jsonb("wallet_mutation_functions").$type<string[]>().notNull(),
    frozenContextJson: jsonb("frozen_context_json").$type<FrozenAuthorizationContext>().notNull(),
    frozenContextHash: text("frozen_context_hash").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique("signing_requests_account_frozen_unique").on(t.smartAccountId, t.frozenContextHash),
  ],
);

export const authorizationEntries = pgTable(
  "authorization_entries",
  {
    id: uuid("id").primaryKey(),
    signingRequestId: uuid("signing_request_id")
      .notNull()
      .references(() => signingRequests.id, { onDelete: "cascade" }),
    entryIndex: integer("entry_index").notNull(),
    entryRole: text("entry_role").$type<EntryRole>().notNull(),
    contractId: text("contract_id").notNull(),
    nonce: text("nonce").notNull(),
    signatureExpirationLedger: integer("signature_expiration_ledger").notNull(),
    contextRuleIds: jsonb("context_rule_ids").$type<number[]>().notNull(),
    signaturePayloadHex: text("signature_payload_hex").notNull(),
    authDigestHex: text("auth_digest_hex").notNull(),
    rootInvocationXdr: text("root_invocation_xdr").notNull(),
    unsignedEntryXdr: text("unsigned_entry_xdr").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [unique("auth_entries_request_idx_unique").on(t.signingRequestId, t.entryIndex)],
);

export const signingParticipants = pgTable(
  "signing_participants",
  {
    id: uuid("id").primaryKey(),
    signingRequestId: uuid("signing_request_id")
      .notNull()
      .references(() => signingRequests.id, { onDelete: "cascade" }),
    signerType: text("signer_type").$type<SignerType>().notNull(),
    signerFingerprint: text("signer_fingerprint").notNull(),
    verifierAddress: text("verifier_address"),
    publicKeyHex: text("public_key_hex"),
    accountAddress: text("account_address"),
    label: text("label"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [unique("participants_request_fp_unique").on(t.signingRequestId, t.signerFingerprint)],
);

export const signingSessions = pgTable("signing_sessions", {
  id: uuid("id").primaryKey(),
  signingRequestId: uuid("signing_request_id")
    .notNull()
    .references(() => signingRequests.id, { onDelete: "cascade" }),
  status: text("status").$type<SigningSessionStatus>().notNull(),
  createdBy: text("created_by"),
  lastAssembledAuthXdrs: jsonb("last_assembled_auth_xdrs").$type<string[] | null>(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  closedAt: timestamp("closed_at", { withTimezone: true }),
});

export const collectedSignatures = pgTable(
  "collected_signatures",
  {
    id: uuid("id").primaryKey(),
    authorizationEntryId: uuid("authorization_entry_id")
      .notNull()
      .references(() => authorizationEntries.id, { onDelete: "cascade" }),
    signingRequestId: uuid("signing_request_id")
      .notNull()
      .references(() => signingRequests.id, { onDelete: "cascade" }),
    sessionId: uuid("session_id").references(() => signingSessions.id, { onDelete: "set null" }),
    signerType: text("signer_type").$type<SignerType>().notNull(),
    signerFingerprint: text("signer_fingerprint").notNull(),
    verifierAddress: text("verifier_address"),
    publicKeyHex: text("public_key_hex"),
    accountAddress: text("account_address"),
    signatureHex: text("signature_hex"),
    webauthnAuthDataB64u: text("webauthn_auth_data_b64u"),
    webauthnClientDataB64u: text("webauthn_client_data_b64u"),
    delegatedEntryXdr: text("delegated_entry_xdr"),
    verifiedOffchain: boolean("verified_offchain").notNull().default(true),
    verifiedAt: timestamp("verified_at", { withTimezone: true }).notNull().defaultNow(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [unique("collected_sigs_entry_fp_unique").on(t.authorizationEntryId, t.signerFingerprint)],
);

export const transactionAttempts = pgTable("transaction_attempts", {
  id: uuid("id").primaryKey(),
  signingRequestId: uuid("signing_request_id")
    .notNull()
    .references(() => signingRequests.id, { onDelete: "cascade" }),
  sessionId: uuid("session_id").references(() => signingSessions.id, { onDelete: "set null" }),
  submissionChannel: text("submission_channel").$type<SubmissionChannel>().notNull(),
  status: text("status").$type<TransactionAttemptStatus>().notNull(),
  feePayerAddress: text("fee_payer_address"),
  assembledTxXdr: text("assembled_tx_xdr"),
  assembledAuthXdrs: jsonb("assembled_auth_xdrs").$type<string[] | null>(),
  txHash: text("tx_hash"),
  relayerTransactionId: text("relayer_transaction_id"),
  idempotencyKey: text("idempotency_key"),
  lastRelayerStatus: text("last_relayer_status"),
  lastReconciledAt: timestamp("last_reconciled_at", { withTimezone: true }),
  leaseOwner: text("lease_owner"),
  leaseToken: uuid("lease_token"),
  leaseExpiresAt: timestamp("lease_expires_at", { withTimezone: true }),
  nextRetryAt: timestamp("next_retry_at", { withTimezone: true }),
  retryCount: integer("retry_count").notNull().default(0),
  ledgerNumber: integer("ledger_number"),
  errorMessage: text("error_message"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

export const auditEvents = pgTable("audit_events", {
  id: uuid("id").primaryKey(),
  seq: bigint("seq", { mode: "number" }).generatedAlwaysAsIdentity().notNull(),
  entityType: text("entity_type").notNull(),
  entityId: text("entity_id").notNull(),
  eventType: text("event_type").notNull(),
  actor: text("actor").notNull(),
  payload: jsonb("payload").$type<Record<string, unknown>>().notNull(),
  prevEventHash: text("prev_event_hash").notNull(),
  eventHash: text("event_hash").notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

export const auditCheckpoints = pgTable("audit_checkpoints", {
  id: uuid("id").primaryKey(),
  checkpointSeq: bigint("checkpoint_seq", { mode: "number" }).notNull().unique(),
  eventHash: text("event_hash").notNull(),
  verifiedAt: timestamp("verified_at", { withTimezone: true }).notNull().defaultNow(),
});

export const relayerMetricsCounters = pgTable("relayer_metrics_counters", {
  metricName: text("metric_name").primaryKey(),
  metricValue: bigint("metric_value", { mode: "number" }).notNull().default(0),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});
