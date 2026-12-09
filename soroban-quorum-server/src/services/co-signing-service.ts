import crypto from "node:crypto";
import type pino from "pino";
import { TransactionBuilder, xdr } from "@stellar/stellar-sdk";
import { and, asc, count, desc, eq, ilike, inArray, or, sql, type SQL } from "drizzle-orm";
import type { QuorumConfig } from "../config/index.js";
import {
  appendAuditEvent,
  auditEvents,
  authorizationEntries,
  collectedSignatures,
  signingParticipants,
  signingRequests,
  signingSessions,
  smartAccounts,
  transactionAttempts,
  verifyAuditChainFromLatestCheckpoint,
  type QuorumDb,
} from "../database/index.js";
import {
  AuthorizationIntegrityError,
  BlockchainSubmissionError,
  ConflictError,
  ExpiredAuthorizationError,
  NotFoundError,
  QuorumError,
  ValidationError,
} from "../shared/errors.js";
import { escapeLikePattern } from "../shared/schemas.js";
import { incrementRelayerMetrics } from "../modules/metrics/index.js";
import { computeEffectiveRetryDelayMs } from "../workers/retry-schedule.js";
import type {
  AuditEntityType,
  AuthDigestScheme,
  FrozenAuthorizationContext,
  SigningParticipantDto,
  SigningRequestDetailDto,
  SigningRequestStatus,
  SigningRequestSummaryDto,
  SmartAccountDetailDto,
  SmartAccountDto,
  SmartAccountRequestCountsDto,
  SmartAccountWasmInspectionDto,
} from "../shared/types.js";
import {
  assertFrozenContextIntegrity,
  buildWebAuthnSignatureBytes,
  computeEntryAuthDigest,
  computeFrozenContextHash,
  extractFromSimulatedTransaction,
  extractWebAuthnCredentialIdBase64Url,
  fromBase64Url,
  getAuthEntryAddress,
  inspectWalletMutations,
  normalizeUnsignedAuthEntry,
  normalizeWebAuthnPublicKeyHex,
  parseAuthEntryXdr,
  parseHostFunctionXdr,
  signerFingerprint,
  StellarRpcClient,
  summarizeHostFunction,
  verifyDelegatedAuthEntry,
  verifyEd25519ExternalSignature,
  verifyWebAuthnSignature,
  WEBAUTHN_UNCOMPRESSED_PUBLIC_KEY_HEX_LENGTH,
  withUpdatedAddressCredentials,
  writeAuthPayload,
  type ContractSigner,
} from "../integrations/stellar/index.js";
import {
  OpenZeppelinRelayerClient,
  RelayerSubmissionError,
  type RelayerSubmitResult,
} from "../integrations/openzeppelin/index.js";
import { evaluateAccountWasmDrift } from "../workers/expiration-worker.js";

export interface CoSigningServiceDeps {
  config: QuorumConfig;
  db: QuorumDb;
  rpcClient: StellarRpcClient;
  relayerClient?: OpenZeppelinRelayerClient;
  logger?: Pick<pino.Logger, "warn">;
}

type QuorumDatabaseTransaction = Parameters<Parameters<QuorumDb["transaction"]>[0]>[0];

type SignatureSubmissionTransactionResult =
  { expired: true; targetExpirationLedger: number } | { expired: false };

type AuthorizationAssemblyTransactionResult =
  | {
      expired: true;
      shouldPersistExpiration: boolean;
      minExpirationLedger: number;
    }
  | {
      expired: false;
      hostFunctionXdr: string;
      assembledAuthEntryXdrs: string[];
      frozenContextHash: string;
    };

type SubmissionClaimTransactionResult =
  | {
      expired: true;
      shouldPersistExpiration: boolean;
      minExpirationLedger: number;
    }
  | {
      expired: false;
      attemptId: string;
      idempotencyKey: string | null;
      apiLeaseToken: string | null;
      hostFunctionXdr: string;
      assembledAuthEntryXdrs: string[];
      feePayerAddress: string | null;
    };

export class CoSigningService {
  private readonly config: QuorumConfig;
  private readonly db: QuorumDb;
  private readonly rpcClient: StellarRpcClient;
  private readonly relayerClient?: OpenZeppelinRelayerClient;
  private readonly logger?: Pick<pino.Logger, "warn">;

  constructor(deps: CoSigningServiceDeps) {
    this.config = deps.config;
    this.db = deps.db;
    this.rpcClient = deps.rpcClient;
    this.relayerClient = deps.relayerClient;
    this.logger = deps.logger;
  }

  async registerSmartAccount(input: {
    contractId: string;
    label: string;
    networkPassphrase?: string;
    authDigestSchemeOverride?: AuthDigestScheme;
    actor?: string;
  }): Promise<SmartAccountDto> {
    const passphrase = input.networkPassphrase ?? this.config.stellarNetworkPassphrase;
    if (passphrase !== this.config.stellarNetworkPassphrase) {
      throw new ValidationError(
        `Configured server network passphrase is "${this.config.stellarNetworkPassphrase}", got "${passphrase}"`,
      );
    }

    await this.rpcClient.verifyNetworkPassphrase();
    const { wasmHashHex, inferredScheme } = await this.rpcClient.getContractWasmHash(
      input.contractId,
    );

    const authDigestScheme = input.authDigestSchemeOverride ?? inferredScheme;
    if (!authDigestScheme) {
      throw new ValidationError(
        `Contract ${input.contractId} WASM hash ${wasmHashHex ?? "unknown"} is not in KNOWN_AUTH_DIGEST_SCHEMES; supply explicit authDigestSchemeOverride`,
      );
    }

    const now = new Date();
    const id = crypto.randomUUID();

    return this.db.transaction(async (tx) => {
      const existing = await tx
        .select()
        .from(smartAccounts)
        .where(eq(smartAccounts.contractId, input.contractId))
        .limit(1);

      if (existing.some((r) => r.networkPassphrase === passphrase)) {
        throw new ConflictError(
          `Smart account ${input.contractId} is already registered on this network`,
        );
      }

      const [inserted] = await tx
        .insert(smartAccounts)
        .values({
          id,
          networkPassphrase: passphrase,
          contractId: input.contractId,
          label: input.label,
          currentWasmHash: wasmHashHex,
          authDigestScheme,
          schemeOverride: Boolean(input.authDigestSchemeOverride),
          createdAt: now,
          updatedAt: now,
        })
        .returning();

      await appendAuditEvent(tx, {
        entityType: "SMART_ACCOUNT",
        entityId: inserted.id,
        eventType: "SMART_ACCOUNT_REGISTERED",
        actor: input.actor ?? "operator",
        payload: {
          contractId: inserted.contractId,
          networkPassphrase: inserted.networkPassphrase,
          currentWasmHash: inserted.currentWasmHash,
          authDigestScheme: inserted.authDigestScheme,
        },
      });

      return mapSmartAccount(inserted);
    });
  }

  async listSmartAccounts(
    queryOptions: {
      limit?: number;
      offset?: number;
      search?: string;
    } = {},
  ): Promise<{
    accounts: SmartAccountDto[];
    total: number;
    limit: number;
    offset: number;
  }> {
    const resolvedLimit = queryOptions.limit ?? 50;
    const resolvedOffset = queryOptions.offset ?? 0;
    const trimmedSearchTerm = queryOptions.search?.trim();

    const whereCondition = trimmedSearchTerm
      ? (() => {
          const escapedPattern = `%${escapeLikePattern(trimmedSearchTerm)}%`;
          return or(
            ilike(smartAccounts.label, escapedPattern),
            ilike(smartAccounts.contractId, escapedPattern),
          );
        })()
      : undefined;

    const [totalRow] = await this.db
      .select({ totalCount: count() })
      .from(smartAccounts)
      .where(whereCondition);

    const accountRows = await this.db
      .select()
      .from(smartAccounts)
      .where(whereCondition)
      .orderBy(desc(smartAccounts.createdAt))
      .limit(resolvedLimit)
      .offset(resolvedOffset);

    return {
      accounts: accountRows.map(mapSmartAccount),
      total: Number(totalRow?.totalCount ?? 0),
      limit: resolvedLimit,
      offset: resolvedOffset,
    };
  }

  async getSmartAccount(
    smartAccountId: string,
    options?: { inspectWasm?: boolean },
  ): Promise<SmartAccountDetailDto> {
    const [accountRow] = await this.db
      .select()
      .from(smartAccounts)
      .where(eq(smartAccounts.id, smartAccountId));
    if (!accountRow) {
      throw new NotFoundError(`SmartAccount ${smartAccountId} not found`);
    }

    const groupedStatusCounts = await this.db
      .select({
        status: signingRequests.status,
        requestCount: count(),
      })
      .from(signingRequests)
      .where(
        and(
          eq(signingRequests.smartAccountId, smartAccountId),
          inArray(signingRequests.status, ["OPEN", "READY", "SUBMITTED"]),
        ),
      )
      .groupBy(signingRequests.status);

    const requestCounts: SmartAccountRequestCountsDto = {
      open: 0,
      ready: 0,
      submitted: 0,
    };
    for (const statusRow of groupedStatusCounts) {
      const numericCount = Number(statusRow.requestCount);
      if (statusRow.status === "OPEN") {
        requestCounts.open = numericCount;
      } else if (statusRow.status === "READY") {
        requestCounts.ready = numericCount;
      } else if (statusRow.status === "SUBMITTED") {
        requestCounts.submitted = numericCount;
      }
    }

    let wasmInspection: SmartAccountWasmInspectionDto | undefined;
    if (options?.inspectWasm) {
      const liveInspection = await this.rpcClient.getContractWasmHash(accountRow.contractId);
      const driftEvaluation = evaluateAccountWasmDrift(accountRow, liveInspection);
      const driftDetected =
        driftEvaluation.wasmHashChanged ||
        driftEvaluation.knownSchemeChanged ||
        driftEvaluation.upgradedToUnknownWasm ||
        driftEvaluation.overrideRequiresReconfirmation;

      wasmInspection = {
        liveWasmHash: liveInspection.wasmHashHex,
        inferredScheme: liveInspection.inferredScheme,
        driftDetected,
        evaluation: driftEvaluation,
      };
    }

    return {
      ...mapSmartAccount(accountRow),
      requestCounts,
      ...(wasmInspection ? { wasmInspection } : {}),
    };
  }

  async updateSmartAccount(
    smartAccountId: string,
    input: {
      label?: string;
      authDigestSchemeOverride?: AuthDigestScheme | null;
      actor?: string;
    },
  ): Promise<SmartAccountDto> {
    let liveWasmInspection: {
      wasmHashHex: string | null;
      inferredScheme: AuthDigestScheme | null;
    } | null = null;

    if (input.authDigestSchemeOverride === null) {
      const [existingAccount] = await this.db
        .select({
          id: smartAccounts.id,
          contractId: smartAccounts.contractId,
        })
        .from(smartAccounts)
        .where(eq(smartAccounts.id, smartAccountId))
        .limit(1);

      if (!existingAccount) {
        throw new NotFoundError(`SmartAccount ${smartAccountId} not found`);
      }

      const inspectedWasm = await this.rpcClient.getContractWasmHash(existingAccount.contractId);
      if (inspectedWasm.inferredScheme === null) {
        throw new ValidationError(
          `Cannot clear authDigestSchemeOverride because live WASM hash ${inspectedWasm.wasmHashHex ?? "unknown"} is unrecognized; supply an explicit authDigestSchemeOverride instead.`,
          {
            wasmHashHex: inspectedWasm.wasmHashHex,
          },
        );
      }
      liveWasmInspection = inspectedWasm;
    }

    const operatorActor = input.actor ?? "operator";
    const updatedTimestamp = new Date();

    return this.db.transaction(async (transaction) => {
      const [lockedAccount] = await transaction
        .select()
        .from(smartAccounts)
        .where(eq(smartAccounts.id, smartAccountId))
        .for("update");

      if (!lockedAccount) {
        throw new NotFoundError(`SmartAccount ${smartAccountId} not found`);
      }

      const nextLabel = input.label ?? lockedAccount.label;
      let nextAuthDigestScheme: AuthDigestScheme = lockedAccount.authDigestScheme;
      let nextSchemeOverride = lockedAccount.schemeOverride;
      let nextWasmHash = lockedAccount.currentWasmHash;

      if (
        input.authDigestSchemeOverride === "legacy-concat" ||
        input.authDigestSchemeOverride === "preimage-v1"
      ) {
        nextAuthDigestScheme = input.authDigestSchemeOverride;
        nextSchemeOverride = true;
      } else if (input.authDigestSchemeOverride === null && liveWasmInspection?.inferredScheme) {
        nextAuthDigestScheme = liveWasmInspection.inferredScheme;
        nextSchemeOverride = false;
        nextWasmHash = liveWasmInspection.wasmHashHex;
      }

      const effectiveSchemeChanged = nextAuthDigestScheme !== lockedAccount.authDigestScheme;

      const [updatedAccount] = await transaction
        .update(smartAccounts)
        .set({
          label: nextLabel,
          authDigestScheme: nextAuthDigestScheme,
          schemeOverride: nextSchemeOverride,
          currentWasmHash: nextWasmHash,
          updatedAt: updatedTimestamp,
        })
        .where(eq(smartAccounts.id, smartAccountId))
        .returning();

      const invalidatedRequestIds: string[] = [];

      if (effectiveSchemeChanged) {
        const activeRequests = await transaction
          .select({ id: signingRequests.id, status: signingRequests.status })
          .from(signingRequests)
          .where(
            and(
              eq(signingRequests.smartAccountId, smartAccountId),
              inArray(signingRequests.status, ["OPEN", "READY"]),
            ),
          )
          .for("update");

        if (activeRequests.length > 0) {
          const requestIdsToInvalidate = activeRequests.map((requestRow) => requestRow.id);

          await transaction
            .update(signingRequests)
            .set({
              status: "INVALIDATED",
              updatedAt: updatedTimestamp,
            })
            .where(inArray(signingRequests.id, requestIdsToInvalidate));

          await transaction
            .update(signingSessions)
            .set({
              status: "CLOSED",
              closedAt: updatedTimestamp,
            })
            .where(
              and(
                inArray(signingSessions.signingRequestId, requestIdsToInvalidate),
                eq(signingSessions.status, "ACTIVE"),
              ),
            );

          for (const activeRequest of activeRequests) {
            invalidatedRequestIds.push(activeRequest.id);
            await appendAuditEvent(transaction, {
              entityType: "SIGNING_REQUEST",
              entityId: activeRequest.id,
              eventType: "SIGNING_REQUEST_INVALIDATED_SCHEME_OVERRIDE",
              actor: operatorActor,
              payload: {
                smartAccountId,
                previousStatus: activeRequest.status,
                previousScheme: lockedAccount.authDigestScheme,
                newScheme: nextAuthDigestScheme,
                schemeOverride: nextSchemeOverride,
              },
            });
          }
        }
      }

      await appendAuditEvent(transaction, {
        entityType: "SMART_ACCOUNT",
        entityId: smartAccountId,
        eventType: "SMART_ACCOUNT_UPDATED",
        actor: operatorActor,
        payload: {
          previousLabel: lockedAccount.label,
          newLabel: nextLabel,
          previousScheme: lockedAccount.authDigestScheme,
          newScheme: nextAuthDigestScheme,
          previousSchemeOverride: lockedAccount.schemeOverride,
          newSchemeOverride: nextSchemeOverride,
          currentWasmHash: nextWasmHash,
          invalidatedRequestIds,
        },
      });

      return mapSmartAccount(updatedAccount!);
    });
  }

  async createSigningRequest(input: {
    smartAccountId: string;
    title: string;
    description?: string;
    requiredThreshold: number;
    contextRuleIds: number[];
    signatureExpirationLedger?: number;
    simulatedTransactionXdr?: string;
    hostFunctionXdr?: string;
    authEntryXdrs?: string[];
    participants: Array<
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
        }
    >;
    allowWalletMutation: boolean;
    allowExternalAuthEntries?: boolean;
    allowShortExpirationForTest: boolean;
    actor?: string;
  }): Promise<SigningRequestDetailDto> {
    const [account] = await this.db
      .select()
      .from(smartAccounts)
      .where(eq(smartAccounts.id, input.smartAccountId));
    if (!account) {
      throw new NotFoundError(`SmartAccount ${input.smartAccountId} not found`);
    }

    if (input.participants.length < input.requiredThreshold) {
      throw new ValidationError(
        `requiredThreshold (${input.requiredThreshold}) exceeds participant count (${input.participants.length})`,
      );
    }

    let hostFunctionXdr: string;
    let hostFunction: xdr.HostFunction;
    let rawAuthEntries: xdr.SorobanAuthorizationEntry[];

    if (input.simulatedTransactionXdr) {
      const extracted = extractFromSimulatedTransaction(
        input.simulatedTransactionXdr,
        account.networkPassphrase,
      );
      hostFunctionXdr = extracted.hostFunctionXdr;
      hostFunction = extracted.hostFunction;
      rawAuthEntries = extracted.authEntries;
    } else {
      hostFunctionXdr = input.hostFunctionXdr!;
      hostFunction = parseHostFunctionXdr(hostFunctionXdr);
      rawAuthEntries = (input.authEntryXdrs ?? []).map(parseAuthEntryXdr);
    }

    const {
      smartAccountEntries: accountEntries,
      externalEntries,
      externalAddresses,
    } = partitionAuthorizationEntriesByAccount(rawAuthEntries, account.contractId);

    const allowExternalAuthEntries = Boolean(input.allowExternalAuthEntries);
    if (externalEntries.length > 0 && !allowExternalAuthEntries) {
      throw new ValidationError(
        `Transaction contains ${externalEntries.length} external SorobanAuthorizationEntry item(s) not targeting registered smart account ${account.contractId}. Re-submit with allowExternalAuthEntries=true to explicitly ignore non-smart-account authorizations.`,
        {
          externalAuthAddresses: externalAddresses,
          externalAuthEntryCount: externalEntries.length,
        },
      );
    }

    if (accountEntries.length === 0) {
      throw new ValidationError(
        `No SorobanAuthorizationEntry targets registered smart account ${account.contractId}`,
      );
    }

    const liveWasm = await this.rpcClient.getContractWasmHash(account.contractId);
    if (
      liveWasm.wasmHashHex &&
      account.currentWasmHash &&
      liveWasm.wasmHashHex !== account.currentWasmHash
    ) {
      throw new AuthorizationIntegrityError(
        `SmartAccount ${account.contractId} WASM hash changed on-chain from ${account.currentWasmHash} to ${liveWasm.wasmHashHex}; re-verify scheme before creating requests`,
      );
    }

    const latestLedger = await this.rpcClient.getLatestLedgerSequence();
    const normalizedEntries = accountEntries.map((item, idx) => {
      const norm = normalizeUnsignedAuthEntry(item.entry, input.signatureExpirationLedger);
      if (!input.allowShortExpirationForTest) {
        const minValid = latestLedger + this.config.authExpirationMinBufferLedgers;
        if (norm.expirationLedger < minValid) {
          throw new ValidationError(
            `signatureExpirationLedger (${norm.expirationLedger}) is below minimum safety buffer (${minValid} = latestLedger ${latestLedger} + ${this.config.authExpirationMinBufferLedgers})`,
          );
        }
      } else if (norm.expirationLedger <= latestLedger) {
        throw new ValidationError(
          `signatureExpirationLedger (${norm.expirationLedger}) must be greater than current ledger (${latestLedger})`,
        );
      }

      const digests = computeEntryAuthDigest(
        account.networkPassphrase,
        norm.unsignedEntry,
        norm.expirationLedger,
        input.contextRuleIds,
        account.authDigestScheme,
      );

      return {
        entryIndex: idx,
        entryRole: (idx === 0 ? "ROOT" : "SUB_INVOCATION") as "ROOT" | "SUB_INVOCATION",
        contractId: norm.contractId,
        nonce: norm.nonce,
        signatureExpirationLedger: norm.expirationLedger,
        contextRuleIds: [...input.contextRuleIds],
        signaturePayloadHex: digests.signaturePayload.toString("hex"),
        authDigestHex: digests.authDigest.toString("hex"),
        rootInvocationXdr: norm.rootInvocationXdr,
        unsignedEntryXdr: norm.unsignedEntryXdr,
      };
    });

    const walletMutations = inspectWalletMutations(
      accountEntries.map((e) => e.entry),
      account.contractId,
    );
    if (walletMutations.length > 0 && !input.allowWalletMutation) {
      throw new ValidationError(
        `Transaction invokes guarded smart-account mutation function(s): ${walletMutations.join(", ")}. Re-submit with allowWalletMutation=true to acknowledge authority changes.`,
        { walletMutations },
      );
    }

    const frozenContext: FrozenAuthorizationContext = {
      networkPassphrase: account.networkPassphrase,
      smartAccountContractId: account.contractId,
      authDigestScheme: account.authDigestScheme,
      entries: normalizedEntries.map((e) => ({
        entryIndex: e.entryIndex,
        contractId: e.contractId,
        nonce: e.nonce,
        signatureExpirationLedger: e.signatureExpirationLedger,
        contextRuleIds: e.contextRuleIds,
        rootInvocationXdr: e.rootInvocationXdr,
        authDigestScheme: account.authDigestScheme,
        networkPassphrase: account.networkPassphrase,
      })),
    };
    const frozenContextHash = computeFrozenContextHash(frozenContext);
    const minExpirationLedger = Math.min(
      ...normalizedEntries.map((e) => e.signatureExpirationLedger),
    );
    const invocationSummary = summarizeHostFunction(hostFunction);

    const requestId = crypto.randomUUID();
    const initialSessionId = crypto.randomUUID();
    const now = new Date();

    await this.db
      .transaction(async (tx) => {
        await tx.insert(signingRequests).values({
          id: requestId,
          smartAccountId: account.id,
          title: input.title,
          description: input.description ?? null,
          status: "OPEN",
          requiredThreshold: input.requiredThreshold,
          minExpirationLedger,
          hostFunctionXdr,
          invocationSummary,
          isWalletMutation: walletMutations.length > 0,
          walletMutationFunctions: walletMutations,
          frozenContextJson: frozenContext,
          frozenContextHash,
          createdAt: now,
          updatedAt: now,
        });

        for (const entry of normalizedEntries) {
          await tx.insert(authorizationEntries).values({
            id: crypto.randomUUID(),
            signingRequestId: requestId,
            entryIndex: entry.entryIndex,
            entryRole: entry.entryRole,
            contractId: entry.contractId,
            nonce: entry.nonce,
            signatureExpirationLedger: entry.signatureExpirationLedger,
            contextRuleIds: entry.contextRuleIds,
            signaturePayloadHex: entry.signaturePayloadHex,
            authDigestHex: entry.authDigestHex,
            rootInvocationXdr: entry.rootInvocationXdr,
            unsignedEntryXdr: entry.unsignedEntryXdr,
            createdAt: now,
          });
        }

        const seenFp = new Set<string>();
        for (const p of input.participants) {
          const fp = signerFingerprint(p);
          if (seenFp.has(fp)) {
            throw new ValidationError(`Duplicate participant signer: ${fp}`);
          }
          seenFp.add(fp);
          await tx.insert(signingParticipants).values({
            id: crypto.randomUUID(),
            signingRequestId: requestId,
            signerType: p.signerType,
            signerFingerprint: fp,
            verifierAddress: p.signerType === "DELEGATED_G" ? null : p.verifierAddress,
            publicKeyHex:
              p.signerType === "DELEGATED_G"
                ? null
                : p.signerType === "WEBAUTHN_EXTERNAL"
                  ? normalizeWebAuthnPublicKeyHex(p.publicKeyHex)
                  : p.publicKeyHex.toLowerCase(),
            accountAddress: p.signerType === "DELEGATED_G" ? p.accountAddress : null,
            label: p.label ?? null,
            createdAt: now,
          });
        }

        await tx.insert(signingSessions).values({
          id: initialSessionId,
          signingRequestId: requestId,
          status: "ACTIVE",
          createdBy: input.actor ?? "initiator",
          lastAssembledAuthXdrs: null,
          createdAt: now,
          updatedAt: now,
          closedAt: null,
        });

        await appendAuditEvent(tx, {
          entityType: "SIGNING_REQUEST",
          entityId: requestId,
          eventType: "SIGNING_REQUEST_CREATED",
          actor: input.actor ?? "initiator",
          payload: {
            smartAccountId: account.id,
            smartAccountContractId: account.contractId,
            frozenContextHash,
            requiredThreshold: input.requiredThreshold,
            minExpirationLedger,
            entryCount: normalizedEntries.length,
            walletMutations,
            allowExternalAuthEntries,
            externalAuthEntryCount: externalEntries.length,
          },
        });
      })
      .catch((databaseError: unknown) => {
        if (isPostgresUniqueViolation(databaseError)) {
          throw new ConflictError(
            "A signing request with this exact frozen authorization context already exists on this SmartAccount",
          );
        }
        throw databaseError;
      });

    return this.getSigningRequest(requestId);
  }

  async listSigningRequests(
    queryOptions: {
      limit?: number;
      offset?: number;
      status?: SigningRequestStatus;
      smartAccountId?: string;
      search?: string;
    } = {},
  ): Promise<{
    requests: SigningRequestSummaryDto[];
    total: number;
    limit: number;
    offset: number;
  }> {
    const resolvedLimit = queryOptions.limit ?? 50;
    const resolvedOffset = queryOptions.offset ?? 0;
    const trimmedSearchTerm = queryOptions.search?.trim();

    const filterConditions: SQL[] = [];
    if (queryOptions.status) {
      filterConditions.push(eq(signingRequests.status, queryOptions.status));
    }
    if (queryOptions.smartAccountId) {
      filterConditions.push(eq(signingRequests.smartAccountId, queryOptions.smartAccountId));
    }
    if (trimmedSearchTerm) {
      const escapedPattern = `%${escapeLikePattern(trimmedSearchTerm)}%`;
      const searchCondition = or(
        ilike(signingRequests.title, escapedPattern),
        ilike(smartAccounts.contractId, escapedPattern),
        ilike(signingRequests.frozenContextHash, escapedPattern),
      );
      if (searchCondition) {
        filterConditions.push(searchCondition);
      }
    }

    const combinedWhereCondition =
      filterConditions.length > 0 ? and(...filterConditions) : undefined;

    const [totalRow] = await this.db
      .select({ totalCount: count() })
      .from(signingRequests)
      .innerJoin(smartAccounts, eq(signingRequests.smartAccountId, smartAccounts.id))
      .where(combinedWhereCondition);

    const requestRows = await this.db
      .select({
        requestRow: signingRequests,
        contractId: smartAccounts.contractId,
      })
      .from(signingRequests)
      .innerJoin(smartAccounts, eq(signingRequests.smartAccountId, smartAccounts.id))
      .where(combinedWhereCondition)
      .orderBy(desc(signingRequests.createdAt))
      .limit(resolvedLimit)
      .offset(resolvedOffset);

    const pageRequestIds = requestRows.map((row) => row.requestRow.id);
    const signerFingerprintsByRequestId = new Map<string, Set<string>>();

    if (pageRequestIds.length > 0) {
      const pageSignatures = await this.db
        .select({
          signingRequestId: collectedSignatures.signingRequestId,
          signerFingerprint: collectedSignatures.signerFingerprint,
        })
        .from(collectedSignatures)
        .where(inArray(collectedSignatures.signingRequestId, pageRequestIds));

      for (const signatureRow of pageSignatures) {
        let signerSet = signerFingerprintsByRequestId.get(signatureRow.signingRequestId);
        if (!signerSet) {
          signerSet = new Set<string>();
          signerFingerprintsByRequestId.set(signatureRow.signingRequestId, signerSet);
        }
        signerSet.add(signatureRow.signerFingerprint);
      }
    }

    return {
      requests: requestRows.map(({ requestRow, contractId }) => ({
        id: requestRow.id,
        smartAccountId: requestRow.smartAccountId,
        smartAccountContractId: contractId,
        title: requestRow.title,
        status: requestRow.status,
        requiredThreshold: requestRow.requiredThreshold,
        verifiedSignatureCount: signerFingerprintsByRequestId.get(requestRow.id)?.size ?? 0,
        minExpirationLedger: requestRow.minExpirationLedger,
        isWalletMutation: requestRow.isWalletMutation,
        frozenContextHash: requestRow.frozenContextHash,
        createdAt: requestRow.createdAt.toISOString(),
        updatedAt: requestRow.updatedAt.toISOString(),
      })),
      total: Number(totalRow?.totalCount ?? 0),
      limit: resolvedLimit,
      offset: resolvedOffset,
    };
  }

  async getSigningRequest(id: string): Promise<SigningRequestDetailDto> {
    const [reqRow] = await this.db.select().from(signingRequests).where(eq(signingRequests.id, id));
    if (!reqRow) {
      throw new NotFoundError(`SigningRequest ${id} not found`);
    }

    const [account] = await this.db
      .select()
      .from(smartAccounts)
      .where(eq(smartAccounts.id, reqRow.smartAccountId));

    const entries = await this.db
      .select()
      .from(authorizationEntries)
      .where(eq(authorizationEntries.signingRequestId, id))
      .orderBy(asc(authorizationEntries.entryIndex));

    const participants = await this.db
      .select()
      .from(signingParticipants)
      .where(eq(signingParticipants.signingRequestId, id));

    const sigs = await this.db
      .select()
      .from(collectedSignatures)
      .where(eq(collectedSignatures.signingRequestId, id))
      .orderBy(asc(collectedSignatures.verifiedAt));

    const sessions = await this.db
      .select()
      .from(signingSessions)
      .where(eq(signingSessions.signingRequestId, id))
      .orderBy(desc(signingSessions.createdAt));

    const attempts = await this.db
      .select()
      .from(transactionAttempts)
      .where(eq(transactionAttempts.signingRequestId, id))
      .orderBy(desc(transactionAttempts.createdAt));

    const uniqueSigners = new Set(sigs.map((s) => s.signerFingerprint));

    return {
      id: reqRow.id,
      smartAccountId: reqRow.smartAccountId,
      smartAccountContractId: account.contractId,
      title: reqRow.title,
      description: reqRow.description,
      status: reqRow.status,
      requiredThreshold: reqRow.requiredThreshold,
      verifiedSignatureCount: uniqueSigners.size,
      minExpirationLedger: reqRow.minExpirationLedger,
      isWalletMutation: reqRow.isWalletMutation,
      walletMutationFunctions: reqRow.walletMutationFunctions,
      hostFunctionXdr: reqRow.hostFunctionXdr,
      invocationSummary: reqRow.invocationSummary,
      frozenContextJson: reqRow.frozenContextJson,
      frozenContextHash: reqRow.frozenContextHash,
      createdAt: reqRow.createdAt.toISOString(),
      updatedAt: reqRow.updatedAt.toISOString(),
      entries: entries.map((e) => ({
        id: e.id,
        entryIndex: e.entryIndex,
        entryRole: e.entryRole,
        nonce: e.nonce,
        signatureExpirationLedger: e.signatureExpirationLedger,
        contextRuleIds: e.contextRuleIds,
        signaturePayloadHex: e.signaturePayloadHex,
        authDigestHex: e.authDigestHex,
        rootInvocationXdr: e.rootInvocationXdr,
        unsignedEntryXdr: e.unsignedEntryXdr,
      })),
      participants: participants.map((participantRow) =>
        this.toSigningParticipantDto(participantRow),
      ),
      collectedSignatures: sigs.map((s) => ({
        id: s.id,
        authorizationEntryId: s.authorizationEntryId,
        sessionId: s.sessionId,
        signerType: s.signerType,
        signerFingerprint: s.signerFingerprint,
        verifierAddress: s.verifierAddress,
        publicKeyHex: s.publicKeyHex,
        accountAddress: s.accountAddress,
        signatureHex: s.signatureHex,
        delegatedEntryXdr: s.delegatedEntryXdr,
        verifiedOffchain: s.verifiedOffchain,
        verifiedAt: s.verifiedAt.toISOString(),
      })),
      sessions: sessions.map((s) => ({
        id: s.id,
        signingRequestId: s.signingRequestId,
        status: s.status,
        createdBy: s.createdBy,
        lastAssembledAuthXdrs: s.lastAssembledAuthXdrs,
        createdAt: s.createdAt.toISOString(),
        updatedAt: s.updatedAt.toISOString(),
        closedAt: s.closedAt ? s.closedAt.toISOString() : null,
      })),
      attempts: attempts.map((a) => ({
        id: a.id,
        signingRequestId: a.signingRequestId,
        sessionId: a.sessionId,
        submissionChannel: a.submissionChannel,
        status: a.status,
        feePayerAddress: a.feePayerAddress,
        assembledTxXdr: a.assembledTxXdr,
        txHash: a.txHash,
        ledgerNumber: a.ledgerNumber,
        errorMessage: a.errorMessage,
        createdAt: a.createdAt.toISOString(),
        updatedAt: a.updatedAt.toISOString(),
      })),
    };
  }

  /**
   * Maps a signing_participants row into the public API DTO, deriving credentialIdBase64Url
   * when trailing WebAuthn credential identifier bytes follow the 65-byte P-256 public key.
   */
  private toSigningParticipantDto(
    participantRow: typeof signingParticipants.$inferSelect,
  ): SigningParticipantDto {
    const credentialIdBase64Url =
      participantRow.signerType === "WEBAUTHN_EXTERNAL"
        ? extractWebAuthnCredentialIdBase64Url(participantRow.publicKeyHex)
        : null;

    return {
      id: participantRow.id,
      signerType: participantRow.signerType,
      signerFingerprint: participantRow.signerFingerprint,
      verifierAddress: participantRow.verifierAddress,
      publicKeyHex: participantRow.publicKeyHex,
      credentialIdBase64Url,
      accountAddress: participantRow.accountAddress,
      label: participantRow.label,
    };
  }

  async createOrGetSigningSession(
    signingRequestId: string,
    createdBy?: string,
  ): Promise<{ sessionId: string; request: SigningRequestDetailDto }> {
    const req = await this.getSigningRequest(signingRequestId);
    if (req.status !== "OPEN" && req.status !== "READY") {
      throw new ConflictError(`Cannot open signing session when request status is ${req.status}`);
    }
    const sessionId = crypto.randomUUID();
    const now = new Date();
    await this.db.transaction(async (tx) => {
      await tx.insert(signingSessions).values({
        id: sessionId,
        signingRequestId,
        status: "ACTIVE",
        createdBy: createdBy ?? "participant",
        lastAssembledAuthXdrs: null,
        createdAt: now,
        updatedAt: now,
        closedAt: null,
      });
      await appendAuditEvent(tx, {
        entityType: "SIGNING_SESSION",
        entityId: signingRequestId,
        eventType: "SIGNING_SESSION_OPENED",
        actor: createdBy ?? "participant",
        payload: { sessionId },
      });
    });

    return { sessionId, request: await this.getSigningRequest(signingRequestId) };
  }

  async closeSigningSession(
    signingRequestId: string,
    sessionId: string,
    options: { reason?: string; actor?: string } = {},
  ): Promise<{
    sessionId: string;
    signingRequestId: string;
    status: "CLOSED";
    closedAt: string;
  }> {
    const operatorActor = options.actor ?? "operator";
    const closedTimestamp = new Date();

    return this.db.transaction(async (transaction) => {
      const [parentRequest] = await transaction
        .select({ id: signingRequests.id })
        .from(signingRequests)
        .where(eq(signingRequests.id, signingRequestId))
        .limit(1);

      if (!parentRequest) {
        throw new NotFoundError(`SigningRequest ${signingRequestId} not found`);
      }

      const [lockedSession] = await transaction
        .select()
        .from(signingSessions)
        .where(eq(signingSessions.id, sessionId))
        .for("update");

      if (!lockedSession || lockedSession.signingRequestId !== signingRequestId) {
        throw new NotFoundError(
          `SigningSession ${sessionId} not found for signing request ${signingRequestId}`,
        );
      }

      if (lockedSession.status !== "ACTIVE") {
        throw new ConflictError(`Cannot close signing session in status ${lockedSession.status}`);
      }

      await transaction
        .update(signingSessions)
        .set({
          status: "CLOSED",
          closedAt: closedTimestamp,
          updatedAt: closedTimestamp,
        })
        .where(eq(signingSessions.id, sessionId));

      await appendAuditEvent(transaction, {
        entityType: "SIGNING_SESSION",
        entityId: sessionId,
        eventType: "SIGNING_SESSION_CLOSED",
        actor: operatorActor,
        payload: {
          signingRequestId,
          reason: options.reason ?? null,
        },
      });

      return {
        sessionId,
        signingRequestId,
        status: "CLOSED" as const,
        closedAt: closedTimestamp.toISOString(),
      };
    });
  }

  /**
   * Ensures an optional sessionId exists in PostgreSQL, belongs to signingRequestId,
   * and currently has status ACTIVE before recording signatures, assembly, or attempts.
   */
  private async assertValidActiveSession(
    databaseTransaction: QuorumDatabaseTransaction,
    signingRequestId: string,
    sessionId?: string,
  ): Promise<void> {
    if (!sessionId) {
      return;
    }

    const [sessionRow] = await databaseTransaction
      .select()
      .from(signingSessions)
      .where(eq(signingSessions.id, sessionId))
      .limit(1);

    if (!sessionRow) {
      throw new NotFoundError(`SigningSession ${sessionId} not found`);
    }

    if (sessionRow.signingRequestId !== signingRequestId) {
      throw new ValidationError(
        `SigningSession ${sessionId} does not belong to SigningRequest ${signingRequestId}`,
      );
    }

    if (sessionRow.status !== "ACTIVE") {
      throw new ConflictError(
        `SigningSession ${sessionId} is ${sessionRow.status} and can no longer be used`,
      );
    }
  }

  /**
   * Commits lazy EXPIRED state transitions across the signing request, active sessions,
   * and audit hash chain in a standalone transaction so domain errors thrown afterward do
   * not roll back expiration persistence.
   */
  private async markRequestExpiredCommitted(
    signingRequestId: string,
    latestLedger: number,
    observedExpirationLedger: number,
    allowedStatuses: ReadonlyArray<"OPEN" | "READY" | "FAILED"> = ["OPEN", "READY"],
  ): Promise<void> {
    await this.db.transaction(async (databaseTransaction) => {
      const [lockedSigningRequest] = await databaseTransaction
        .select()
        .from(signingRequests)
        .where(eq(signingRequests.id, signingRequestId))
        .for("update");

      if (
        !lockedSigningRequest ||
        !allowedStatuses.includes(lockedSigningRequest.status as "OPEN" | "READY" | "FAILED")
      ) {
        return;
      }

      const expirationTimestamp = new Date();
      await databaseTransaction
        .update(signingRequests)
        .set({ status: "EXPIRED", updatedAt: expirationTimestamp })
        .where(eq(signingRequests.id, signingRequestId));

      await databaseTransaction
        .update(signingSessions)
        .set({
          status: "EXPIRED",
          closedAt: expirationTimestamp,
          updatedAt: expirationTimestamp,
        })
        .where(
          and(
            eq(signingSessions.signingRequestId, signingRequestId),
            eq(signingSessions.status, "ACTIVE"),
          ),
        );

      await appendAuditEvent(databaseTransaction, {
        entityType: "SIGNING_REQUEST",
        entityId: signingRequestId,
        eventType: "SIGNING_REQUEST_EXPIRED",
        actor: "system",
        payload: {
          minExpirationLedger: lockedSigningRequest.minExpirationLedger,
          observedExpirationLedger,
          latestLedger,
        },
      });
    });
  }

  async submitSignature(
    signingRequestId: string,
    input:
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
        },
  ): Promise<SigningRequestDetailDto> {
    const latestLedger = await this.rpcClient.getLatestLedgerSequence();

    const submissionTransactionResult: SignatureSubmissionTransactionResult =
      await this.db.transaction(async (databaseTransaction) => {
        const [signingRequestRow] = await databaseTransaction
          .select()
          .from(signingRequests)
          .where(eq(signingRequests.id, signingRequestId))
          .for("update");

        if (!signingRequestRow) {
          throw new NotFoundError(`SigningRequest ${signingRequestId} not found`);
        }

        if (signingRequestRow.status !== "OPEN" && signingRequestRow.status !== "READY") {
          throw new ConflictError(
            `Cannot submit signature when request status is ${signingRequestRow.status}`,
          );
        }

        await this.assertValidActiveSession(databaseTransaction, signingRequestId, input.sessionId);

        if (input.expectedFrozenContextHash.toLowerCase() !== signingRequestRow.frozenContextHash) {
          throw new AuthorizationIntegrityError(
            "Submitted expectedFrozenContextHash does not match server frozen authorization context",
            {
              expected: signingRequestRow.frozenContextHash,
              provided: input.expectedFrozenContextHash,
            },
          );
        }

        const [smartAccount] = await databaseTransaction
          .select()
          .from(smartAccounts)
          .where(eq(smartAccounts.id, signingRequestRow.smartAccountId));

        assertFrozenContextIntegrity(
          signingRequestRow.frozenContextJson,
          signingRequestRow.frozenContextHash,
          smartAccount.authDigestScheme,
          smartAccount.networkPassphrase,
        );

        const entries = await databaseTransaction
          .select()
          .from(authorizationEntries)
          .where(eq(authorizationEntries.signingRequestId, signingRequestId))
          .orderBy(asc(authorizationEntries.entryIndex));

        const targetEntry = input.authorizationEntryId
          ? entries.find(
              (authorizationEntry) => authorizationEntry.id === input.authorizationEntryId,
            )
          : entries[0];
        if (!targetEntry) {
          throw new NotFoundError("Target authorization entry not found for signing request");
        }

        if (latestLedger >= targetEntry.signatureExpirationLedger) {
          return {
            expired: true,
            targetExpirationLedger: targetEntry.signatureExpirationLedger,
          };
        }

        const computedSignerFingerprint = signerFingerprint(input);
        const participants = await databaseTransaction
          .select()
          .from(signingParticipants)
          .where(eq(signingParticipants.signingRequestId, signingRequestId));

        const participant = participants.find(
          (candidateParticipant) =>
            candidateParticipant.signerFingerprint === computedSignerFingerprint,
        );
        if (!participant) {
          throw new AuthorizationIntegrityError(
            `Signer ${computedSignerFingerprint} is not an authorized participant of signing request ${signingRequestId}`,
          );
        }

        const existingSignatures = await databaseTransaction
          .select()
          .from(collectedSignatures)
          .where(eq(collectedSignatures.authorizationEntryId, targetEntry.id));

        if (
          existingSignatures.some(
            (storedSignature) => storedSignature.signerFingerprint === computedSignerFingerprint,
          )
        ) {
          throw new ConflictError(
            `Signer ${computedSignerFingerprint} already signed authorization entry ${targetEntry.id}`,
          );
        }

        const parsedEntry = parseAuthEntryXdr(targetEntry.unsignedEntryXdr);
        const computedDigest = computeEntryAuthDigest(
          smartAccount.networkPassphrase,
          parsedEntry,
          targetEntry.signatureExpirationLedger,
          targetEntry.contextRuleIds,
          smartAccount.authDigestScheme,
        );

        if (computedDigest.authDigest.toString("hex") !== targetEntry.authDigestHex) {
          throw new AuthorizationIntegrityError(
            "Stored authorization entry authDigestHex failed integrity recomputation",
          );
        }

        const verificationTimestamp = new Date();
        if (input.signerType === "ED25519_EXTERNAL") {
          verifyEd25519ExternalSignature({
            publicKeyHex: input.publicKeyHex,
            authDigest: computedDigest.authDigest,
            signatureHex: input.signatureHex,
          });

          await databaseTransaction.insert(collectedSignatures).values({
            id: crypto.randomUUID(),
            authorizationEntryId: targetEntry.id,
            signingRequestId,
            sessionId: input.sessionId ?? null,
            signerType: "ED25519_EXTERNAL",
            signerFingerprint: computedSignerFingerprint,
            verifierAddress: input.verifierAddress,
            publicKeyHex: input.publicKeyHex.toLowerCase(),
            accountAddress: null,
            signatureHex: input.signatureHex.toLowerCase(),
            webauthnAuthDataB64u: null,
            webauthnClientDataB64u: null,
            delegatedEntryXdr: null,
            verifiedOffchain: true,
            verifiedAt: verificationTimestamp,
            createdAt: verificationTimestamp,
          });
        } else if (input.signerType === "WEBAUTHN_EXTERNAL") {
          const verifiedWebAuthn = verifyWebAuthnSignature({
            publicKeyHex: input.publicKeyHex,
            authDigest: computedDigest.authDigest,
            authenticatorDataBase64Url: input.authenticatorDataBase64Url,
            clientDataJsonBase64Url: input.clientDataJsonBase64Url,
            signatureBase64Url: input.signatureBase64Url,
            policy: {
              expectedRpId: this.config.webauthnRpId,
              allowedOrigins: this.config.webauthnAllowedOrigins,
            },
          });

          const normalizedSubmittedPublicKeyHex = normalizeWebAuthnPublicKeyHex(input.publicKeyHex);
          const persistedWebAuthnPublicKeyHex =
            normalizedSubmittedPublicKeyHex.length > WEBAUTHN_UNCOMPRESSED_PUBLIC_KEY_HEX_LENGTH
              ? normalizedSubmittedPublicKeyHex
              : (participant.publicKeyHex ?? verifiedWebAuthn.canonicalPublicKeyHex);

          await databaseTransaction.insert(collectedSignatures).values({
            id: crypto.randomUUID(),
            authorizationEntryId: targetEntry.id,
            signingRequestId,
            sessionId: input.sessionId ?? null,
            signerType: "WEBAUTHN_EXTERNAL",
            signerFingerprint: computedSignerFingerprint,
            verifierAddress: input.verifierAddress,
            publicKeyHex: persistedWebAuthnPublicKeyHex,
            accountAddress: null,
            signatureHex: verifiedWebAuthn.rawLowSSignature.toString("hex"),
            webauthnAuthDataB64u: input.authenticatorDataBase64Url,
            webauthnClientDataB64u: input.clientDataJsonBase64Url,
            delegatedEntryXdr: null,
            verifiedOffchain: true,
            verifiedAt: verificationTimestamp,
            createdAt: verificationTimestamp,
          });
        } else {
          verifyDelegatedAuthEntry({
            signedAuthEntryXdr: input.signedAuthEntryXdr,
            expectedAccountAddress: input.accountAddress,
            smartAccountContractId: smartAccount.contractId,
            expectedDelegatedAuthArgs: computedDigest.delegatedAuthArgs,
            networkPassphrase: smartAccount.networkPassphrase,
            currentLedger: latestLedger,
          });

          await databaseTransaction.insert(collectedSignatures).values({
            id: crypto.randomUUID(),
            authorizationEntryId: targetEntry.id,
            signingRequestId,
            sessionId: input.sessionId ?? null,
            signerType: "DELEGATED_G",
            signerFingerprint: computedSignerFingerprint,
            verifierAddress: null,
            publicKeyHex: null,
            accountAddress: input.accountAddress,
            signatureHex: null,
            webauthnAuthDataB64u: null,
            webauthnClientDataB64u: null,
            delegatedEntryXdr: input.signedAuthEntryXdr,
            verifiedOffchain: true,
            verifiedAt: verificationTimestamp,
            createdAt: verificationTimestamp,
          });
        }

        await appendAuditEvent(databaseTransaction, {
          entityType: "SIGNING_REQUEST",
          entityId: signingRequestId,
          eventType: "SIGNATURE_COLLECTED",
          actor: computedSignerFingerprint,
          payload: {
            authorizationEntryId: targetEntry.id,
            signerType: input.signerType,
            sessionId: input.sessionId ?? null,
          },
        });

        const allRequestSignatures = await databaseTransaction
          .select()
          .from(collectedSignatures)
          .where(eq(collectedSignatures.signingRequestId, signingRequestId));

        const allEntriesReady = entries.every((entryRow) => {
          const entrySignatureCount = new Set(
            allRequestSignatures
              .filter((storedSignature) => storedSignature.authorizationEntryId === entryRow.id)
              .map((storedSignature) => storedSignature.signerFingerprint),
          ).size;
          return entrySignatureCount >= signingRequestRow.requiredThreshold;
        });

        if (allEntriesReady && signingRequestRow.status === "OPEN") {
          await databaseTransaction
            .update(signingRequests)
            .set({ status: "READY", updatedAt: verificationTimestamp })
            .where(eq(signingRequests.id, signingRequestId));

          await appendAuditEvent(databaseTransaction, {
            entityType: "SIGNING_REQUEST",
            entityId: signingRequestId,
            eventType: "SIGNING_REQUEST_READY",
            actor: "system",
            payload: {
              requiredThreshold: signingRequestRow.requiredThreshold,
              collectedCount: allRequestSignatures.length,
            },
          });
        }

        return { expired: false };
      });

    if (submissionTransactionResult.expired) {
      await this.markRequestExpiredCommitted(
        signingRequestId,
        latestLedger,
        submissionTransactionResult.targetExpirationLedger,
      );
      throw new ExpiredAuthorizationError(
        `Authorization entry expired at ledger ${submissionTransactionResult.targetExpirationLedger} (latestLedger=${latestLedger})`,
      );
    }

    return this.getSigningRequest(signingRequestId);
  }

  /**
   * Acquires the row lock on a signing request inside an active transaction, validates
   * readiness and cryptographic integrity, and builds canonical AuthPayload XDR entries.
   */
  private async assembleVerifiedAuthorizationInTransaction(
    databaseTransaction: QuorumDatabaseTransaction,
    signingRequestId: string,
    latestLedger: number,
    sessionId?: string,
    actor?: string,
  ): Promise<AuthorizationAssemblyTransactionResult> {
    const [signingRequestRow] = await databaseTransaction
      .select()
      .from(signingRequests)
      .where(eq(signingRequests.id, signingRequestId))
      .for("update");

    if (!signingRequestRow) {
      throw new NotFoundError(`SigningRequest ${signingRequestId} not found`);
    }

    if (
      signingRequestRow.status === "EXPIRED" ||
      latestLedger >= signingRequestRow.minExpirationLedger
    ) {
      const shouldPersistExpiration =
        signingRequestRow.status === "OPEN" || signingRequestRow.status === "READY";
      return {
        expired: true,
        shouldPersistExpiration,
        minExpirationLedger: signingRequestRow.minExpirationLedger,
      };
    }

    if (signingRequestRow.status !== "READY" && signingRequestRow.status !== "OPEN") {
      throw new ConflictError(`Cannot assemble request in status ${signingRequestRow.status}`);
    }

    await this.assertValidActiveSession(databaseTransaction, signingRequestId, sessionId);

    const assembledAuthEntryXdrs = await this.verifyPersistedSignaturesAndBuildAuthEntries(
      databaseTransaction,
      signingRequestRow,
      latestLedger,
    );

    if (sessionId) {
      await databaseTransaction
        .update(signingSessions)
        .set({ lastAssembledAuthXdrs: assembledAuthEntryXdrs, updatedAt: new Date() })
        .where(eq(signingSessions.id, sessionId));
    }

    await appendAuditEvent(databaseTransaction, {
      entityType: "SIGNING_REQUEST",
      entityId: signingRequestId,
      eventType: "AUTHORIZATION_ASSEMBLED",
      actor: actor ?? "system",
      payload: {
        sessionId: sessionId ?? null,
        assembledCount: assembledAuthEntryXdrs.length,
      },
    });

    return {
      expired: false,
      hostFunctionXdr: signingRequestRow.hostFunctionXdr,
      assembledAuthEntryXdrs,
      frozenContextHash: signingRequestRow.frozenContextHash,
    };
  }

  /**
   * Zero-trust verification of frozen context hash, signer thresholds, and raw
   * persisted cryptographic signatures, returning canonical assembled AuthPayload XDRs.
   */
  private async verifyPersistedSignaturesAndBuildAuthEntries(
    databaseTransaction: QuorumDatabaseTransaction,
    signingRequestRow: typeof signingRequests.$inferSelect,
    latestLedger: number,
  ): Promise<string[]> {
    const [smartAccount] = await databaseTransaction
      .select()
      .from(smartAccounts)
      .where(eq(smartAccounts.id, signingRequestRow.smartAccountId));

    assertFrozenContextIntegrity(
      signingRequestRow.frozenContextJson,
      signingRequestRow.frozenContextHash,
      smartAccount.authDigestScheme,
      smartAccount.networkPassphrase,
    );

    const entries = await databaseTransaction
      .select()
      .from(authorizationEntries)
      .where(eq(authorizationEntries.signingRequestId, signingRequestRow.id))
      .orderBy(asc(authorizationEntries.entryIndex));

    const persistedSignatures = await databaseTransaction
      .select()
      .from(collectedSignatures)
      .where(eq(collectedSignatures.signingRequestId, signingRequestRow.id));

    const assembledEntries: xdr.SorobanAuthorizationEntry[] = [];
    const nestedDelegatedEntries: xdr.SorobanAuthorizationEntry[] = [];

    for (const entryRow of entries) {
      const entrySignatures = persistedSignatures.filter(
        (storedSignature) => storedSignature.authorizationEntryId === entryRow.id,
      );
      if (entrySignatures.length < signingRequestRow.requiredThreshold) {
        throw new ConflictError(
          `Threshold not met for entry ${entryRow.entryIndex}: ${entrySignatures.length}/${signingRequestRow.requiredThreshold}`,
        );
      }

      const unsignedEntry = parseAuthEntryXdr(entryRow.unsignedEntryXdr);
      const computedDigest = computeEntryAuthDigest(
        smartAccount.networkPassphrase,
        unsignedEntry,
        entryRow.signatureExpirationLedger,
        entryRow.contextRuleIds,
        smartAccount.authDigestScheme,
      );

      const signerMapEntries: Array<{ signer: ContractSigner; signatureBytes: Buffer }> = [];

      for (const storedSignature of entrySignatures) {
        if (storedSignature.signerType === "ED25519_EXTERNAL") {
          if (
            !storedSignature.verifierAddress ||
            !storedSignature.publicKeyHex ||
            !storedSignature.signatureHex
          ) {
            throw new AuthorizationIntegrityError("Incomplete persisted Ed25519 signature");
          }
          verifyEd25519ExternalSignature({
            publicKeyHex: storedSignature.publicKeyHex,
            authDigest: computedDigest.authDigest,
            signatureHex: storedSignature.signatureHex,
          });
          signerMapEntries.push({
            signer: {
              tag: "External",
              values: [
                storedSignature.verifierAddress,
                Buffer.from(storedSignature.publicKeyHex, "hex"),
              ],
            },
            signatureBytes: Buffer.from(storedSignature.signatureHex, "hex"),
          });
        } else if (storedSignature.signerType === "WEBAUTHN_EXTERNAL") {
          if (
            !storedSignature.verifierAddress ||
            !storedSignature.publicKeyHex ||
            !storedSignature.signatureHex ||
            !storedSignature.webauthnAuthDataB64u ||
            !storedSignature.webauthnClientDataB64u
          ) {
            throw new AuthorizationIntegrityError("Incomplete persisted WebAuthn signature");
          }
          const verifiedWebAuthn = verifyWebAuthnSignature({
            publicKeyHex: storedSignature.publicKeyHex,
            authDigest: computedDigest.authDigest,
            authenticatorDataBase64Url: storedSignature.webauthnAuthDataB64u,
            clientDataJsonBase64Url: storedSignature.webauthnClientDataB64u,
            signatureBase64Url: Buffer.from(storedSignature.signatureHex, "hex").toString(
              "base64url",
            ),
            policy: {
              expectedRpId: this.config.webauthnRpId,
              allowedOrigins: this.config.webauthnAllowedOrigins,
            },
          });
          signerMapEntries.push({
            signer: {
              tag: "External",
              values: [
                storedSignature.verifierAddress,
                Buffer.from(verifiedWebAuthn.canonicalPublicKeyHex, "hex"),
              ],
            },
            signatureBytes: buildWebAuthnSignatureBytes({
              authenticatorData: fromBase64Url(
                storedSignature.webauthnAuthDataB64u,
                "authenticatorData",
              ),
              clientData: fromBase64Url(storedSignature.webauthnClientDataB64u, "clientDataJSON"),
              signature: Buffer.from(storedSignature.signatureHex, "hex"),
            }),
          });
        } else {
          if (!storedSignature.accountAddress || !storedSignature.delegatedEntryXdr) {
            throw new AuthorizationIntegrityError("Incomplete persisted Delegated signature");
          }
          const verifiedDelegated = verifyDelegatedAuthEntry({
            signedAuthEntryXdr: storedSignature.delegatedEntryXdr,
            expectedAccountAddress: storedSignature.accountAddress,
            smartAccountContractId: smartAccount.contractId,
            expectedDelegatedAuthArgs: computedDigest.delegatedAuthArgs,
            networkPassphrase: smartAccount.networkPassphrase,
            currentLedger: latestLedger,
          });
          signerMapEntries.push({
            signer: { tag: "Delegated", values: [storedSignature.accountAddress] },
            signatureBytes: Buffer.alloc(0),
          });
          nestedDelegatedEntries.push(verifiedDelegated.entry);
        }
      }

      const authPayloadScVal = writeAuthPayload({
        contextRuleIds: entryRow.contextRuleIds,
        signers: signerMapEntries,
      });

      const signedRootEntry = withUpdatedAddressCredentials(unsignedEntry, {
        signatureExpirationLedger: entryRow.signatureExpirationLedger,
        signature: authPayloadScVal,
      });
      assembledEntries.push(signedRootEntry);
    }

    return [...assembledEntries, ...nestedDelegatedEntries].map((authorizationEntry) =>
      Buffer.from(authorizationEntry.toXdr()).toString("base64"),
    );
  }

  async reopenFailedSigningRequest(
    signingRequestId: string,
    options: { reason?: string; actor?: string } = {},
  ): Promise<SigningRequestDetailDto> {
    const latestLedger = await this.rpcClient.getLatestLedgerSequence();
    const operatorActor = options.actor ?? "operator";

    const retryOutcome: { expired: true; minExpirationLedger: number } | { expired: false } =
      await this.db.transaction(async (transaction) => {
        const [lockedRequest] = await transaction
          .select()
          .from(signingRequests)
          .where(eq(signingRequests.id, signingRequestId))
          .for("update");

        if (!lockedRequest) {
          throw new NotFoundError(`SigningRequest ${signingRequestId} not found`);
        }

        if (lockedRequest.status !== "FAILED") {
          throw new ConflictError(
            `Cannot retry signing request in status ${lockedRequest.status}; only FAILED requests can be reopened`,
          );
        }

        const activeInFlightAttempts = await transaction
          .select({ id: transactionAttempts.id })
          .from(transactionAttempts)
          .where(
            and(
              eq(transactionAttempts.signingRequestId, signingRequestId),
              inArray(transactionAttempts.status, ["SUBMITTED", "TIMEOUT"]),
            ),
          )
          .limit(1);

        if (activeInFlightAttempts.length > 0) {
          throw new ConflictError(
            `Cannot retry signing request ${signingRequestId} while an active or timed-out attempt is pending reconciliation`,
          );
        }

        if (latestLedger >= lockedRequest.minExpirationLedger) {
          return {
            expired: true,
            minExpirationLedger: lockedRequest.minExpirationLedger,
          };
        }

        await this.verifyPersistedSignaturesAndBuildAuthEntries(
          transaction,
          lockedRequest,
          latestLedger,
        );

        const reopenedTimestamp = new Date();
        await transaction
          .update(signingRequests)
          .set({
            status: "READY",
            updatedAt: reopenedTimestamp,
          })
          .where(eq(signingRequests.id, signingRequestId));

        await appendAuditEvent(transaction, {
          entityType: "SIGNING_REQUEST",
          entityId: signingRequestId,
          eventType: "SIGNING_REQUEST_REOPENED_FOR_RETRY",
          actor: operatorActor,
          payload: {
            previousStatus: "FAILED",
            reason: options.reason ?? null,
            latestLedger,
          },
        });

        return { expired: false };
      });

    if (retryOutcome.expired) {
      await this.markRequestExpiredCommitted(
        signingRequestId,
        latestLedger,
        retryOutcome.minExpirationLedger,
        ["FAILED"],
      );
      throw new ExpiredAuthorizationError(
        `SigningRequest expired (minExpirationLedger=${retryOutcome.minExpirationLedger}, latestLedger=${latestLedger})`,
      );
    }

    return this.getSigningRequest(signingRequestId);
  }

  async assembleAuthorization(
    signingRequestId: string,
    sessionId?: string,
    actor?: string,
  ): Promise<{
    hostFunctionXdr: string;
    assembledAuthEntryXdrs: string[];
    frozenContextHash: string;
  }> {
    const latestLedger = await this.rpcClient.getLatestLedgerSequence();

    const assemblyTransactionResult: AuthorizationAssemblyTransactionResult =
      await this.db.transaction((databaseTransaction) =>
        this.assembleVerifiedAuthorizationInTransaction(
          databaseTransaction,
          signingRequestId,
          latestLedger,
          sessionId,
          actor,
        ),
      );

    if (assemblyTransactionResult.expired) {
      if (assemblyTransactionResult.shouldPersistExpiration) {
        await this.markRequestExpiredCommitted(
          signingRequestId,
          latestLedger,
          assemblyTransactionResult.minExpirationLedger,
        );
      }
      throw new ExpiredAuthorizationError(
        `SigningRequest expired (minExpirationLedger=${assemblyTransactionResult.minExpirationLedger}, latestLedger=${latestLedger})`,
      );
    }

    return {
      hostFunctionXdr: assemblyTransactionResult.hostFunctionXdr,
      assembledAuthEntryXdrs: assemblyTransactionResult.assembledAuthEntryXdrs,
      frozenContextHash: assemblyTransactionResult.frozenContextHash,
    };
  }

  async resimulateTransaction(
    signingRequestId: string,
    input: {
      sessionId?: string;
      feePayerAddress: string;
      feeStroops?: string;
    },
  ): Promise<{
    attemptId: string;
    assembledTransactionXdr: string;
    minResourceFee: string;
    latestLedger: number;
    assembledAuthEntryXdrs: string[];
  }> {
    const assembled = await this.assembleAuthorization(signingRequestId, input.sessionId);

    const resim = await this.rpcClient.resimulateAndAssemble({
      feePayerAddress: input.feePayerAddress,
      hostFunctionXdr: assembled.hostFunctionXdr,
      signedAuthEntryXdrs: assembled.assembledAuthEntryXdrs,
      feeStroops: input.feeStroops,
    });

    const attemptId = crypto.randomUUID();
    const attemptTimestamp = new Date();
    await this.db.transaction(async (databaseTransaction) => {
      await this.assertValidActiveSession(databaseTransaction, signingRequestId, input.sessionId);

      await databaseTransaction.insert(transactionAttempts).values({
        id: attemptId,
        signingRequestId,
        sessionId: input.sessionId ?? null,
        submissionChannel: "RPC",
        status: "RESIMULATED",
        feePayerAddress: input.feePayerAddress,
        assembledTxXdr: resim.assembledTransactionXdr,
        txHash: null,
        ledgerNumber: resim.latestLedger,
        errorMessage: null,
        createdAt: attemptTimestamp,
        updatedAt: attemptTimestamp,
      });

      await appendAuditEvent(databaseTransaction, {
        entityType: "TRANSACTION_ATTEMPT",
        entityId: signingRequestId,
        eventType: "TRANSACTION_RESIMULATED",
        actor: input.feePayerAddress,
        payload: {
          attemptId,
          minResourceFee: resim.minResourceFee,
          latestLedger: resim.latestLedger,
          authEntryCount: resim.authEntryCount,
        },
      });
    });

    return {
      attemptId,
      assembledTransactionXdr: resim.assembledTransactionXdr,
      minResourceFee: resim.minResourceFee,
      latestLedger: resim.latestLedger,
      assembledAuthEntryXdrs: assembled.assembledAuthEntryXdrs,
    };
  }

  /**
   * Validates that an RPC submission envelope contains one invokeHostFunction operation
   * whose HostFunction and SorobanAuthorizationEntry list match assembled bytes verbatim.
   */
  private validateSubmittedRpcTransactionEnvelope(
    signedTransactionXdr: string,
    expectedHostFunctionXdr: string,
    expectedAuthEntryXdrs: string[],
  ): { feePayerAddress: string } {
    let parsedEnvelope: ReturnType<typeof TransactionBuilder.fromXdr>;
    try {
      parsedEnvelope = TransactionBuilder.fromXdr(
        signedTransactionXdr,
        this.config.stellarNetworkPassphrase,
      );
    } catch (parseError) {
      throw new ValidationError(
        `Invalid signedTransactionXdr envelope: ${parseError instanceof Error ? parseError.message : String(parseError)}`,
      );
    }

    const innerTransaction =
      "innerTransaction" in parsedEnvelope ? parsedEnvelope.innerTransaction : parsedEnvelope;
    if (
      innerTransaction.operations.length !== 1 ||
      innerTransaction.operations[0].type !== "invokeHostFunction"
    ) {
      throw new ValidationError("Submitted transaction must have one invokeHostFunction operation");
    }

    const hostFunctionOperation = innerTransaction.operations[0];
    const submittedHostFunctionXdr = Buffer.from(hostFunctionOperation.func.toXdr()).toString(
      "base64",
    );
    if (submittedHostFunctionXdr !== expectedHostFunctionXdr) {
      throw new AuthorizationIntegrityError(
        "Submitted transaction HostFunction XDR does not match frozen request",
      );
    }

    const submittedAuthEntryXdrs = (hostFunctionOperation.auth ?? []).map((authorizationEntry) =>
      Buffer.from(authorizationEntry.toXdr()).toString("base64"),
    );
    if (
      submittedAuthEntryXdrs.length !== expectedAuthEntryXdrs.length ||
      submittedAuthEntryXdrs.some(
        (submittedEntryXdr, entryPosition) =>
          submittedEntryXdr !== expectedAuthEntryXdrs[entryPosition],
      )
    ) {
      throw new AuthorizationIntegrityError(
        "Submitted transaction auth entries do not match verified assembled entries",
      );
    }

    return { feePayerAddress: innerTransaction.source };
  }

  /**
   * Atomically locks the signing request FOR UPDATE and applies a conditional attempt/request
   * transition only while the request is still SUBMITTED and the attempt is non-terminal.
   * Returns false without mutating or appending an audit event if a worker already finalized it.
   */
  private async applyGuardedAttemptTransitionCommitted(params: {
    signingRequestId: string;
    attemptId: string;
    allowedAttemptStatuses: Array<"SUBMITTED" | "TIMEOUT">;
    expectedLeaseToken?: string | null;
    attemptPatch: Record<string, unknown>;
    requestStatus: "SUBMITTED" | "FAILED";
    auditEventType: string;
    auditActor: string;
    auditPayload: Record<string, unknown>;
  }): Promise<boolean> {
    return this.db.transaction(async (databaseTransaction) => {
      const [lockedRequest] = await databaseTransaction
        .select({ id: signingRequests.id, status: signingRequests.status })
        .from(signingRequests)
        .where(eq(signingRequests.id, params.signingRequestId))
        .for("update")
        .limit(1);

      if (!lockedRequest || lockedRequest.status !== "SUBMITTED") {
        return false;
      }

      const now = new Date();
      const attemptConditions = [
        eq(transactionAttempts.id, params.attemptId),
        inArray(transactionAttempts.status, params.allowedAttemptStatuses),
      ];
      if (params.expectedLeaseToken) {
        attemptConditions.push(eq(transactionAttempts.leaseToken, params.expectedLeaseToken));
      }

      const leaseClearPatch = params.expectedLeaseToken
        ? { leaseOwner: null, leaseToken: null, leaseExpiresAt: null }
        : {};

      const updatedAttempts = await databaseTransaction
        .update(transactionAttempts)
        .set({
          ...params.attemptPatch,
          ...leaseClearPatch,
          updatedAt: now,
        })
        .where(and(...attemptConditions))
        .returning({ id: transactionAttempts.id });

      if (updatedAttempts.length === 0) {
        return false;
      }

      await databaseTransaction
        .update(signingRequests)
        .set({
          status: params.requestStatus,
          updatedAt: now,
        })
        .where(
          and(
            eq(signingRequests.id, params.signingRequestId),
            eq(signingRequests.status, "SUBMITTED"),
          ),
        );

      await appendAuditEvent(databaseTransaction, {
        entityType: "TRANSACTION_ATTEMPT",
        entityId: params.signingRequestId,
        eventType: params.auditEventType,
        actor: params.auditActor,
        payload: params.auditPayload,
      });

      return true;
    });
  }

  /**
   * Marks an active SUBMITTED relayer attempt as TIMEOUT when the outbound submission outcome
   * is ambiguous, preserving SUBMITTED on the signing request until worker reconciliation resolves it.
   */
  private async markRelayerAttemptAmbiguousCommitted(
    signingRequestId: string,
    attemptId: string,
    idempotencyKey: string | null,
    errorMessage: string,
    expectedLeaseToken?: string | null,
    nextRetryDelayMs?: number,
  ): Promise<boolean> {
    const truncatedError = errorMessage.slice(0, 500);
    const hasRetryDelay =
      typeof nextRetryDelayMs === "number" &&
      Number.isFinite(nextRetryDelayMs) &&
      nextRetryDelayMs >= 0;
    const safeDelayMs = hasRetryDelay ? Math.round(nextRetryDelayMs) : undefined;
    return this.applyGuardedAttemptTransitionCommitted({
      signingRequestId,
      attemptId,
      allowedAttemptStatuses: ["SUBMITTED"],
      expectedLeaseToken,
      attemptPatch: {
        status: "TIMEOUT",
        lastRelayerStatus: "unknown_outcome",
        lastReconciledAt: new Date(),
        errorMessage: truncatedError,
        ...(safeDelayMs !== undefined
          ? {
              nextRetryAt: sql`NOW() + (${safeDelayMs} * interval '1 millisecond')`,
              retryCount: 1,
            }
          : {}),
      },
      requestStatus: "SUBMITTED",
      auditEventType: "TRANSACTION_TIMEOUT_RELAYER",
      auditActor: "relayer",
      auditPayload: {
        attemptId,
        idempotencyKey,
        errorMessage: truncatedError,
      },
    });
  }

  private async finalizeFailedSubmissionAttemptCommitted(
    signingRequestId: string,
    attemptId: string,
    auditActor: string,
    transportErrorMessage: string,
    expectedLeaseToken?: string | null,
  ): Promise<boolean> {
    return this.applyGuardedAttemptTransitionCommitted({
      signingRequestId,
      attemptId,
      allowedAttemptStatuses: ["SUBMITTED", "TIMEOUT"],
      expectedLeaseToken,
      attemptPatch: {
        status: "FAILED",
        errorMessage: transportErrorMessage,
      },
      requestStatus: "FAILED",
      auditEventType: "TRANSACTION_FAILED",
      auditActor,
      auditPayload: {
        attemptId,
        txHash: null,
        ledgerNumber: null,
        errorMessage: transportErrorMessage,
      },
    });
  }

  async submitTransaction(
    signingRequestId: string,
    input:
      | { channel: "RPC"; sessionId?: string; signedTransactionXdr: string }
      | { channel: "RELAYER"; sessionId?: string },
  ): Promise<{
    attemptId: string;
    txHash: string | null;
    relayerTransactionId?: string | null;
    status: "SUCCESS" | "FAILED" | "TIMEOUT" | "SUBMITTED";
    ledgerNumber: number | null;
    errorMessage?: string;
  }> {
    if (input.channel === "RELAYER" && !this.relayerClient) {
      throw new ValidationError(
        "RELAYER_URL is not configured; cannot submit via OpenZeppelin Relayer",
      );
    }

    const latestLedger = await this.rpcClient.getLatestLedgerSequence();

    // Phase 1: Atomically lock request, verify readiness/signatures, validate RPC XDR, and claim SUBMITTED.
    const claimTransactionResult: SubmissionClaimTransactionResult = await this.db.transaction(
      async (databaseTransaction) => {
        const assemblyResult = await this.assembleVerifiedAuthorizationInTransaction(
          databaseTransaction,
          signingRequestId,
          latestLedger,
          input.sessionId,
        );

        if (assemblyResult.expired) {
          return assemblyResult;
        }

        const existingSubmittedClaims = await databaseTransaction
          .select({ id: transactionAttempts.id })
          .from(transactionAttempts)
          .where(
            and(
              eq(transactionAttempts.signingRequestId, signingRequestId),
              inArray(transactionAttempts.status, ["SUBMITTED", "TIMEOUT"]),
            ),
          )
          .limit(1);

        if (existingSubmittedClaims.length > 0) {
          throw new ConflictError(
            `A transaction submission attempt is already in progress for signing request ${signingRequestId}`,
          );
        }

        let feePayerAddress: string | null = null;
        if (input.channel === "RPC") {
          const validatedEnvelope = this.validateSubmittedRpcTransactionEnvelope(
            input.signedTransactionXdr,
            assemblyResult.hostFunctionXdr,
            assemblyResult.assembledAuthEntryXdrs,
          );
          feePayerAddress = validatedEnvelope.feePayerAddress;
        }

        const attemptId = crypto.randomUUID();
        const idempotencyKey = input.channel === "RELAYER" ? crypto.randomUUID() : null;
        const apiLeaseToken = input.channel === "RELAYER" ? crypto.randomUUID() : null;
        const apiLeaseMs = this.config.outboundHttpTimeoutMs + 5_000;
        const claimTimestamp = new Date();

        await databaseTransaction
          .update(signingRequests)
          .set({ status: "SUBMITTED", updatedAt: claimTimestamp })
          .where(eq(signingRequests.id, signingRequestId));

        try {
          await databaseTransaction.insert(transactionAttempts).values({
            id: attemptId,
            signingRequestId,
            sessionId: input.sessionId ?? null,
            submissionChannel: input.channel,
            status: "SUBMITTED",
            feePayerAddress,
            assembledTxXdr: input.channel === "RPC" ? input.signedTransactionXdr : null,
            assembledAuthXdrs:
              input.channel === "RELAYER" ? assemblyResult.assembledAuthEntryXdrs : null,
            txHash: null,
            relayerTransactionId: null,
            idempotencyKey,
            lastRelayerStatus: null,
            lastReconciledAt: null,
            leaseOwner: input.channel === "RELAYER" ? "api-submit" : null,
            leaseToken: apiLeaseToken,
            leaseExpiresAt:
              input.channel === "RELAYER"
                ? sql`NOW() + (${apiLeaseMs} * interval '1 millisecond')`
                : null,
            ledgerNumber: null,
            errorMessage: null,
            createdAt: claimTimestamp,
            updatedAt: claimTimestamp,
          });
        } catch (insertError) {
          rethrowIfActiveClaimConflict(insertError, signingRequestId);
        }

        return {
          expired: false,
          attemptId,
          idempotencyKey,
          apiLeaseToken,
          hostFunctionXdr: assemblyResult.hostFunctionXdr,
          assembledAuthEntryXdrs: assemblyResult.assembledAuthEntryXdrs,
          feePayerAddress,
        };
      },
    );

    if (claimTransactionResult.expired) {
      if (claimTransactionResult.shouldPersistExpiration) {
        await this.markRequestExpiredCommitted(
          signingRequestId,
          latestLedger,
          claimTransactionResult.minExpirationLedger,
        );
      }
      throw new ExpiredAuthorizationError(
        `SigningRequest expired (minExpirationLedger=${claimTransactionResult.minExpirationLedger}, latestLedger=${latestLedger})`,
      );
    }

    // Phase 2 & 3 (Relayer): broadcast externally without holding DB locks, then finalize claim.
    if (input.channel === "RELAYER") {
      let relayerResponse: RelayerSubmitResult;
      try {
        relayerResponse = await this.relayerClient!.submitSponsored({
          func: claimTransactionResult.hostFunctionXdr,
          auth: claimTransactionResult.assembledAuthEntryXdrs,
          idempotencyKey: claimTransactionResult.idempotencyKey ?? undefined,
          correlationId: claimTransactionResult.attemptId,
        });
      } catch (broadcastError) {
        const transportErrorMessage =
          broadcastError instanceof Error ? broadcastError.message : String(broadcastError);
        const isAmbiguous =
          broadcastError instanceof RelayerSubmissionError
            ? broadcastError.isAmbiguous
            : !(broadcastError instanceof QuorumError && broadcastError.statusCode < 500);

        if (isAmbiguous) {
          const isRateLimited =
            broadcastError instanceof RelayerSubmissionError && broadcastError.httpStatus === 429;
          const isDuplicateConflict =
            broadcastError instanceof RelayerSubmissionError && broadcastError.httpStatus === 409;
          const scheduleDecision = isRateLimited
            ? computeEffectiveRetryDelayMs({
                retryCount: 0,
                retryAfterMs: broadcastError.retryAfterMs,
              })
            : undefined;
          const persisted = await this.markRelayerAttemptAmbiguousCommitted(
            signingRequestId,
            claimTransactionResult.attemptId,
            claimTransactionResult.idempotencyKey,
            transportErrorMessage,
            claimTransactionResult.apiLeaseToken,
            scheduleDecision?.delayMs,
          );
          if (persisted) {
            await incrementRelayerMetrics(
              this.db,
              {
                relayer_submission_ambiguous_total: 1,
                ...(isDuplicateConflict ? { relayer_duplicate_conflict_total: 1 } : {}),
                ...(isRateLimited
                  ? {
                      relayer_rate_limited_total: 1,
                      relayer_retry_scheduled_total: 1,
                      ...(scheduleDecision?.usedRetryAfter
                        ? { relayer_retry_delayed_total: 1 }
                        : {}),
                    }
                  : {}),
              },
              this.logger,
            );
          }
        } else {
          const persisted = await this.finalizeFailedSubmissionAttemptCommitted(
            signingRequestId,
            claimTransactionResult.attemptId,
            "relayer",
            transportErrorMessage,
            claimTransactionResult.apiLeaseToken,
          );
          if (persisted) {
            await incrementRelayerMetrics(
              this.db,
              {
                relayer_submission_rejected_total: 1,
              },
              this.logger,
            );
          }
        }

        if (broadcastError instanceof QuorumError) {
          throw broadcastError;
        }
        throw new BlockchainSubmissionError(transportErrorMessage);
      }

      const persistedAccept = await this.applyGuardedAttemptTransitionCommitted({
        signingRequestId,
        attemptId: claimTransactionResult.attemptId,
        allowedAttemptStatuses: ["SUBMITTED", "TIMEOUT"],
        expectedLeaseToken: claimTransactionResult.apiLeaseToken,
        attemptPatch: {
          txHash: relayerResponse.txHash,
          relayerTransactionId: relayerResponse.relayerTransactionId,
          lastRelayerStatus: relayerResponse.rawStatus,
          lastReconciledAt: new Date(),
          status: "SUBMITTED",
        },
        requestStatus: "SUBMITTED",
        auditEventType: "TRANSACTION_SUBMITTED_RELAYER",
        auditActor: "relayer",
        auditPayload: {
          attemptId: claimTransactionResult.attemptId,
          txHash: relayerResponse.txHash,
          relayerTransactionId: relayerResponse.relayerTransactionId,
          relayerStatus: relayerResponse.rawStatus,
        },
      });
      if (persistedAccept) {
        await incrementRelayerMetrics(
          this.db,
          {
            relayer_submission_accepted_total: 1,
            ...(relayerResponse.duplicateConflict ? { relayer_duplicate_conflict_total: 1 } : {}),
          },
          this.logger,
        );
      }

      return {
        attemptId: claimTransactionResult.attemptId,
        txHash: relayerResponse.txHash,
        relayerTransactionId: relayerResponse.relayerTransactionId,
        status: "SUBMITTED",
        ledgerNumber: null,
      };
    }

    // Phase 2 & 3 (RPC): broadcast and poll externally without holding DB locks, then finalize claim.
    const auditActor = claimTransactionResult.feePayerAddress ?? "unknown";
    let submissionOutcome: Awaited<ReturnType<StellarRpcClient["sendSignedTransactionAndPoll"]>>;
    try {
      submissionOutcome = await this.rpcClient.sendSignedTransactionAndPoll(
        input.signedTransactionXdr,
      );
    } catch (broadcastError) {
      const transportErrorMessage =
        broadcastError instanceof Error ? broadcastError.message : String(broadcastError);
      await this.finalizeFailedSubmissionAttemptCommitted(
        signingRequestId,
        claimTransactionResult.attemptId,
        auditActor,
        transportErrorMessage,
      );
      if (broadcastError instanceof QuorumError) {
        throw broadcastError;
      }
      throw new BlockchainSubmissionError(transportErrorMessage);
    }

    await this.db.transaction(async (databaseTransaction) => {
      const finalizationTimestamp = new Date();
      await databaseTransaction
        .update(transactionAttempts)
        .set({
          status: submissionOutcome.status,
          txHash: submissionOutcome.txHash,
          ledgerNumber: submissionOutcome.ledgerNumber,
          errorMessage: submissionOutcome.errorMessage ?? null,
          updatedAt: finalizationTimestamp,
        })
        .where(eq(transactionAttempts.id, claimTransactionResult.attemptId));

      await databaseTransaction
        .update(signingRequests)
        .set({
          status:
            submissionOutcome.status === "SUCCESS"
              ? "EXECUTED"
              : submissionOutcome.status === "FAILED"
                ? "FAILED"
                : "SUBMITTED",
          updatedAt: finalizationTimestamp,
        })
        .where(eq(signingRequests.id, signingRequestId));

      if (submissionOutcome.status === "SUCCESS") {
        if (input.sessionId) {
          await databaseTransaction
            .update(signingSessions)
            .set({
              status: "COMPLETED",
              closedAt: finalizationTimestamp,
              updatedAt: finalizationTimestamp,
            })
            .where(
              and(
                eq(signingSessions.id, input.sessionId),
                eq(signingSessions.signingRequestId, signingRequestId),
              ),
            );
        }

        await databaseTransaction
          .update(signingSessions)
          .set({
            status: "CLOSED",
            closedAt: finalizationTimestamp,
            updatedAt: finalizationTimestamp,
          })
          .where(
            and(
              eq(signingSessions.signingRequestId, signingRequestId),
              eq(signingSessions.status, "ACTIVE"),
            ),
          );
      }

      await appendAuditEvent(databaseTransaction, {
        entityType: "TRANSACTION_ATTEMPT",
        entityId: signingRequestId,
        eventType: `TRANSACTION_${submissionOutcome.status}`,
        actor: auditActor,
        payload: {
          attemptId: claimTransactionResult.attemptId,
          txHash: submissionOutcome.txHash,
          ledgerNumber: submissionOutcome.ledgerNumber,
          errorMessage: submissionOutcome.errorMessage ?? null,
        },
      });
    });

    if (submissionOutcome.status === "FAILED") {
      throw new BlockchainSubmissionError(
        submissionOutcome.errorMessage ?? "Transaction failed on-chain",
        {
          txHash: submissionOutcome.txHash,
          ledgerNumber: submissionOutcome.ledgerNumber,
        },
      );
    }

    return {
      attemptId: claimTransactionResult.attemptId,
      txHash: submissionOutcome.txHash,
      status: submissionOutcome.status,
      ledgerNumber: submissionOutcome.ledgerNumber,
      errorMessage: submissionOutcome.errorMessage,
    };
  }

  /**
   * Cancels an OPEN or READY signing request atomically under FOR UPDATE,
   * closes all remaining ACTIVE sessions, and appends a hash-chained audit event.
   */
  async cancelSigningRequest(
    signingRequestId: string,
    input: { reason?: string; actor?: string } = {},
  ): Promise<SigningRequestDetailDto> {
    await this.db.transaction(async (databaseTransaction) => {
      const [lockedRequest] = await databaseTransaction
        .select()
        .from(signingRequests)
        .where(eq(signingRequests.id, signingRequestId))
        .for("update")
        .limit(1);

      if (!lockedRequest) {
        throw new NotFoundError(`SigningRequest ${signingRequestId} not found`);
      }

      if (lockedRequest.status !== "OPEN" && lockedRequest.status !== "READY") {
        throw new ConflictError(`Cannot cancel signing request in status ${lockedRequest.status}`);
      }

      const cancellationTimestamp = new Date();
      await databaseTransaction
        .update(signingRequests)
        .set({ status: "CANCELLED", updatedAt: cancellationTimestamp })
        .where(eq(signingRequests.id, signingRequestId));

      await databaseTransaction
        .update(signingSessions)
        .set({
          status: "CLOSED",
          closedAt: cancellationTimestamp,
          updatedAt: cancellationTimestamp,
        })
        .where(
          and(
            eq(signingSessions.signingRequestId, signingRequestId),
            eq(signingSessions.status, "ACTIVE"),
          ),
        );

      await appendAuditEvent(databaseTransaction, {
        entityType: "SIGNING_REQUEST",
        entityId: signingRequestId,
        eventType: "SIGNING_REQUEST_CANCELLED",
        actor: input.actor ?? "operator",
        payload: {
          previousStatus: lockedRequest.status,
          reason: input.reason ?? null,
        },
      });
    });

    return this.getSigningRequest(signingRequestId);
  }

  async getAuditTrail(
    signingRequestId: string,
    queryOptions: { limit?: number; offset?: number; fullVerify?: boolean } = {},
  ) {
    const resolvedLimit = queryOptions.limit ?? 100;
    const resolvedOffset = queryOptions.offset ?? 0;

    const [existingSigningRequest] = await this.db
      .select({ id: signingRequests.id })
      .from(signingRequests)
      .where(eq(signingRequests.id, signingRequestId))
      .limit(1);
    if (!existingSigningRequest) {
      throw new NotFoundError(`SigningRequest ${signingRequestId} not found`);
    }

    const verification = await verifyAuditChainFromLatestCheckpoint(this.db, {
      fullVerify: queryOptions.fullVerify,
    });
    const chainIntegrity = {
      valid: verification.valid,
      ...(verification.brokenAtSeq !== undefined ? { brokenAtSeq: verification.brokenAtSeq } : {}),
      ...(verification.reason !== undefined ? { reason: verification.reason } : {}),
    };

    const [totalRow] = await this.db
      .select({ totalCount: count() })
      .from(auditEvents)
      .where(eq(auditEvents.entityId, signingRequestId));
    const total = Number(totalRow?.totalCount ?? 0);

    const pagedRows = await this.db
      .select()
      .from(auditEvents)
      .where(eq(auditEvents.entityId, signingRequestId))
      .orderBy(asc(auditEvents.seq))
      .limit(resolvedLimit)
      .offset(resolvedOffset);

    const paginatedEvents = pagedRows.map((auditEventRow) => ({
      id: auditEventRow.id,
      seq: auditEventRow.seq,
      entityType: auditEventRow.entityType,
      entityId: auditEventRow.entityId,
      eventType: auditEventRow.eventType,
      actor: auditEventRow.actor,
      payload: auditEventRow.payload,
      prevEventHash: auditEventRow.prevEventHash,
      eventHash: auditEventRow.eventHash,
      createdAt: auditEventRow.createdAt.toISOString(),
    }));

    return {
      signingRequestId,
      chainIntegrity,
      chainValid: chainIntegrity.valid,
      total,
      limit: resolvedLimit,
      offset: resolvedOffset,
      events: paginatedEvents,
    };
  }

  async listAuditEvents(
    queryOptions: {
      entityType?: AuditEntityType;
      entityId?: string;
      eventType?: string;
      actor?: string;
      limit?: number;
      offset?: number;
      fullVerify?: boolean;
    } = {},
  ) {
    const resolvedLimit = queryOptions.limit ?? 50;
    const resolvedOffset = queryOptions.offset ?? 0;

    const verification = await verifyAuditChainFromLatestCheckpoint(this.db, {
      fullVerify: queryOptions.fullVerify,
    });
    const chainIntegrity = {
      valid: verification.valid,
      ...(verification.brokenAtSeq !== undefined ? { brokenAtSeq: verification.brokenAtSeq } : {}),
      ...(verification.reason !== undefined ? { reason: verification.reason } : {}),
    };

    const filterConditions: SQL[] = [];
    if (queryOptions.entityType) {
      filterConditions.push(eq(auditEvents.entityType, queryOptions.entityType));
    }
    if (queryOptions.entityId) {
      filterConditions.push(eq(auditEvents.entityId, queryOptions.entityId));
    }
    if (queryOptions.eventType) {
      filterConditions.push(eq(auditEvents.eventType, queryOptions.eventType));
    }
    if (queryOptions.actor) {
      filterConditions.push(eq(auditEvents.actor, queryOptions.actor));
    }

    const whereClause = filterConditions.length > 0 ? and(...filterConditions) : undefined;

    const [totalRow] = await this.db
      .select({ totalCount: count() })
      .from(auditEvents)
      .where(whereClause);
    const total = Number(totalRow?.totalCount ?? 0);

    const pagedRows = await this.db
      .select()
      .from(auditEvents)
      .where(whereClause)
      .orderBy(desc(auditEvents.seq))
      .limit(resolvedLimit)
      .offset(resolvedOffset);

    const events = pagedRows.map((auditEventRow) => ({
      id: auditEventRow.id,
      seq: auditEventRow.seq,
      entityType: auditEventRow.entityType,
      entityId: auditEventRow.entityId,
      eventType: auditEventRow.eventType,
      actor: auditEventRow.actor,
      payload: auditEventRow.payload,
      prevEventHash: auditEventRow.prevEventHash,
      eventHash: auditEventRow.eventHash,
      createdAt: auditEventRow.createdAt.toISOString(),
    }));

    return {
      chainIntegrity,
      chainValid: chainIntegrity.valid,
      total,
      limit: resolvedLimit,
      offset: resolvedOffset,
      events,
    };
  }
}

/**
 * Partitions extracted Soroban authorization entries into entries targeting the
 * registered SmartAccount versus external contracts/accounts (including source-account
 * credentials without throwing).
 */
export function partitionAuthorizationEntriesByAccount(
  extractedEntries: readonly xdr.SorobanAuthorizationEntry[],
  smartAccountContractId: string,
): {
  smartAccountEntries: Array<{
    entry: xdr.SorobanAuthorizationEntry;
    originalIndex: number;
    credentialAddress: string;
  }>;
  externalEntries: Array<{
    entry: xdr.SorobanAuthorizationEntry;
    originalIndex: number;
    credentialAddress: string;
  }>;
  externalAddresses: string[];
} {
  const smartAccountEntries: Array<{
    entry: xdr.SorobanAuthorizationEntry;
    originalIndex: number;
    credentialAddress: string;
  }> = [];
  const externalEntries: Array<{
    entry: xdr.SorobanAuthorizationEntry;
    originalIndex: number;
    credentialAddress: string;
  }> = [];
  const externalAddressSet = new Set<string>();

  for (let entryIndex = 0; entryIndex < extractedEntries.length; entryIndex += 1) {
    const authorizationEntry = extractedEntries[entryIndex]!;
    const credentialType = authorizationEntry.credentials.type;

    if (credentialType === "sorobanCredentialsSourceAccount") {
      externalEntries.push({
        entry: authorizationEntry,
        originalIndex: entryIndex,
        credentialAddress: "SOURCE_ACCOUNT",
      });
      externalAddressSet.add("SOURCE_ACCOUNT");
      continue;
    }

    const credentialAddress = getAuthEntryAddress(authorizationEntry);
    if (credentialAddress === smartAccountContractId) {
      smartAccountEntries.push({
        entry: authorizationEntry,
        originalIndex: entryIndex,
        credentialAddress,
      });
    } else {
      externalEntries.push({
        entry: authorizationEntry,
        originalIndex: entryIndex,
        credentialAddress,
      });
      externalAddressSet.add(credentialAddress);
    }
  }

  return {
    smartAccountEntries,
    externalEntries,
    externalAddresses: Array.from(externalAddressSet),
  };
}

/**
 * Detects a PostgreSQL unique-constraint violation (SQLSTATE 23505), checking the thrown error
 * and its nested Drizzle `cause` chain. When `expectedConstraint` is provided, returns true only
 * if that exact constraint name caused the violation.
 */
function isPostgresUniqueViolation(databaseError: unknown, expectedConstraint?: string): boolean {
  let currentError: unknown = databaseError;
  for (let causeDepth = 0; causeDepth < 5 && currentError; causeDepth += 1) {
    const pgError = currentError as { code?: unknown; constraint?: unknown };
    if (pgError.code === "23505") {
      return expectedConstraint ? pgError.constraint === expectedConstraint : true;
    }
    currentError = (currentError as { cause?: unknown }).cause;
  }
  return false;
}

/**
 * Translates only active-claim unique violations (`tx_attempts_one_active_per_request_idx`)
 * into `ConflictError`; preserves and rethrows any other database error untouched.
 */
export function rethrowIfActiveClaimConflict(
  databaseError: unknown,
  signingRequestId: string,
): never {
  if (isPostgresUniqueViolation(databaseError, "tx_attempts_one_active_per_request_idx")) {
    throw new ConflictError(
      `A transaction submission attempt is already in progress for signing request ${signingRequestId}`,
    );
  }
  throw databaseError;
}

function mapSmartAccount(row: typeof smartAccounts.$inferSelect): SmartAccountDto {
  return {
    id: row.id,
    networkPassphrase: row.networkPassphrase,
    contractId: row.contractId,
    label: row.label,
    currentWasmHash: row.currentWasmHash,
    authDigestScheme: row.authDigestScheme,
    schemeOverride: row.schemeOverride,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}
