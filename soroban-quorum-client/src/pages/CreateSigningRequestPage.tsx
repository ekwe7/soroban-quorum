import { useCallback, useEffect, useId, useMemo, useRef, useState, type FormEvent } from "react";
import { Link, useNavigate, useSearchParams } from "react-router-dom";
import { ParticipantRowBuilder } from "../components/domain/ParticipantRowBuilder";
import { validateParticipantRows } from "../components/domain/ParticipantRowBuilder";
import { ConfirmModal } from "../components/modals/ConfirmModal";
import { MutationConfirmModal } from "../components/modals/MutationConfirmModal";
import { useNodeStatus } from "../context/NodeStatusContext";
import { useOperatorAuth } from "../context/OperatorAuthContext";
import { useCloneRequestDraft } from "../hooks/useCloneRequestDraft";
import { useAsyncAction } from "../hooks/useAsyncAction";
import { createApiClient, fetchAllSmartAccounts } from "../services/api";
import { ApiClientError, normalizeApiError } from "../services/apiErrors";
import type {
  CreateSigningRequestPayload,
  ParticipantInputPayload,
  PublicRuntimeConfigDto,
  SigningRequestDetailDto,
  SmartAccountDto,
} from "../types/api";
import { createEmptyParticipant } from "../components/domain/ParticipantRowBuilder";
import { isBase64, isDigitsOnly, isValidUuid } from "../utils/validation";

// ── Constants ────────────────────────────────────────────────────────────────

const MAX_TITLE_LENGTH = 160;
const MAX_DESCRIPTION_LENGTH = 2000;
const MAX_PARTICIPANT_ROWS = 15;
const DEFAULT_AUTH_EXPIRATION_MIN_BUFFER_LEDGERS = 120;
const SMART_ACCOUNTS_PAGE_LIMIT = 100;

// ── Client interface ─────────────────────────────────────────────────────────

export interface CreateSigningRequestClient {
  listSmartAccounts: (query?: {
    limit?: number;
    offset?: number;
  }) => Promise<{ accounts: SmartAccountDto[]; total: number }>;
  createSigningRequest: (payload: CreateSigningRequestPayload) => Promise<SigningRequestDetailDto>;
  getPublicConfig?: () => Promise<PublicRuntimeConfigDto>;
}

export interface CreateSigningRequestPageProps {
  client?: CreateSigningRequestClient;
}

// ── Authorization source mode ────────────────────────────────────────────────

type AuthorizationSourceMode = "simulatedTransaction" | "manualSplit";

// ── Guard modal state ────────────────────────────────────────────────────────

interface WalletMutationGuardState {
  isOpen: boolean;
  detectedFunctions: string[];
}

interface ExternalAuthGuardState {
  isOpen: boolean;
  externalAddresses: string[];
  externalEntryCount: number;
}

// ── Helpers ──────────────────────────────────────────────────────────────────

function trimBase64Payload(rawInput: string): string {
  return rawInput.trim().replace(/[\r\n\s]+/g, "");
}

function parseContextRuleIdsInput(rawInput: string): number[] | null {
  const trimmed = rawInput.trim();
  if (trimmed.length === 0) {
    return null;
  }
  const tokens = trimmed.split(",").map((token) => token.trim());
  const parsedIds: number[] = [];
  for (const token of tokens) {
    if (!isDigitsOnly(token)) {
      return null;
    }
    const parsed = parseInt(token, 10);
    if (!Number.isFinite(parsed) || parsed < 0) {
      return null;
    }
    parsedIds.push(parsed);
  }
  return parsedIds.length > 0 ? parsedIds : null;
}

function extractWalletMutationFunctions(errorDetails: Record<string, unknown>): string[] {
  const rawMutations = errorDetails["walletMutations"];
  if (!Array.isArray(rawMutations)) {
    return [];
  }
  return rawMutations.filter((item): item is string => typeof item === "string");
}

function extractExternalAuthAddresses(errorDetails: Record<string, unknown>): string[] {
  const rawAddresses = errorDetails["externalAuthAddresses"];
  if (!Array.isArray(rawAddresses)) {
    return [];
  }
  return rawAddresses.filter((item): item is string => typeof item === "string");
}

function extractExternalAuthEntryCount(errorDetails: Record<string, unknown>): number {
  const rawCount = errorDetails["externalAuthEntryCount"];
  return typeof rawCount === "number" ? rawCount : 0;
}

// ── Main component ────────────────────────────────────────────────────────────

export function CreateSigningRequestPage({ client }: CreateSigningRequestPageProps) {
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const { rpcLatestLedger, isNodeDegraded } = useNodeStatus();
  const { token, actorLabel, onUnauthorized } = useOperatorAuth();
  const { draft, clearDraft } = useCloneRequestDraft();

  const tokenRef = useRef(token);
  const actorLabelRef = useRef(actorLabel);
  tokenRef.current = token;
  actorLabelRef.current = actorLabel;

  const resolvedClient = useMemo((): CreateSigningRequestClient => {
    if (client) {
      return client;
    }
    const authenticatedApiClient = createApiClient({
      getCredentials: () => ({
        token: tokenRef.current,
        actorLabel: actorLabelRef.current,
      }),
      onUnauthorized,
    });
    return authenticatedApiClient;
  }, [client, onUnauthorized]);

  // ── State: smart accounts list ──────────────────────────────────────────

  const [smartAccounts, setSmartAccounts] = useState<SmartAccountDto[]>([]);
  const [isLoadingAccounts, setIsLoadingAccounts] = useState(true);
  const [accountsLoadError, setAccountsLoadError] = useState<string | null>(null);
  const [configMinBufferLedgers, setConfigMinBufferLedgers] = useState<number>(
    DEFAULT_AUTH_EXPIRATION_MIN_BUFFER_LEDGERS,
  );

  const isMountedRef = useRef(true);
  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
    };
  }, []);

  const loadInitialData = useCallback(
    async (isCancelledCheck?: () => boolean) => {
      setIsLoadingAccounts(true);
      setAccountsLoadError(null);
      try {
        const [accountsResponse, configResponse] = await Promise.allSettled([
          fetchAllSmartAccounts(
            (query) => resolvedClient.listSmartAccounts(query),
            SMART_ACCOUNTS_PAGE_LIMIT,
          ),
          resolvedClient.getPublicConfig?.(),
        ]);

        if (!isMountedRef.current || isCancelledCheck?.()) {
          return;
        }

        if (accountsResponse.status === "fulfilled") {
          setSmartAccounts(accountsResponse.value);
        } else {
          const normalizedError = normalizeApiError(accountsResponse.reason);
          setAccountsLoadError(normalizedError.userMessage);
        }

        if (
          configResponse.status === "fulfilled" &&
          configResponse.value?.authExpirationMinBufferLedgers
        ) {
          setConfigMinBufferLedgers(configResponse.value.authExpirationMinBufferLedgers);
        }
      } finally {
        if (isMountedRef.current && !isCancelledCheck?.()) {
          setIsLoadingAccounts(false);
        }
      }
    },
    [resolvedClient],
  );

  useEffect(() => {
    let isCancelled = false;
    void loadInitialData(() => isCancelled);
    return () => {
      isCancelled = true;
    };
  }, [loadInitialData]);

  // ── State: form fields ──────────────────────────────────────────────────

  const querySmartAccountId = searchParams.get("smartAccountId") ?? "";
  const preselectedAccountId = isValidUuid(querySmartAccountId) ? querySmartAccountId : "";

  const [selectedSmartAccountId, setSelectedSmartAccountId] = useState<string>(() => {
    if (draft?.smartAccountId) {
      return draft.smartAccountId;
    }
    return preselectedAccountId;
  });

  const [titleValue, setTitleValue] = useState<string>(draft?.title ?? "");
  const [descriptionValue, setDescriptionValue] = useState<string>(draft?.description ?? "");
  const [authorizationSourceMode, setAuthorizationSourceMode] = useState<AuthorizationSourceMode>(
    () => (draft?.hostFunctionXdr ? "manualSplit" : "simulatedTransaction"),
  );
  const [simulatedTransactionXdrValue, setSimulatedTransactionXdrValue] = useState<string>("");
  const [hostFunctionXdrValue, setHostFunctionXdrValue] = useState<string>(
    draft?.hostFunctionXdr ?? "",
  );
  const [authEntryXdrsValue, setAuthEntryXdrsValue] = useState<string>(
    draft ? draft.authEntryXdrs.join("\n") : "",
  );
  const [contextRuleIdsInputValue, setContextRuleIdsInputValue] = useState<string>(
    draft ? draft.contextRuleIds.join(", ") : "",
  );
  const [signatureExpirationLedgerValue, setSignatureExpirationLedgerValue] = useState<string>("");
  const [allowShortExpirationForTest, setAllowShortExpirationForTest] = useState<boolean>(false);
  const [requiredThresholdValue, setRequiredThresholdValue] = useState<string>(
    draft ? String(draft.requiredThreshold) : "1",
  );
  const [participants, setParticipants] = useState<ParticipantInputPayload[]>(() => {
    if (draft && draft.participants.length > 0) {
      return draft.participants;
    }
    return [createEmptyParticipant("ED25519_EXTERNAL")];
  });

  // ── Draft sync: apply draft values after mount ──────────────────────────
  // The DraftPreloader in tests calls setDraft() inside a useEffect, which runs
  // after the first render. The useState initializers above have already fired
  // with draft=null at that point. This effect re-applies the draft once it
  // becomes available so form fields reflect the cloned values.
  const hasAppliedDraftRef = useRef(false);
  useEffect(() => {
    if (!draft || hasAppliedDraftRef.current) {
      return;
    }
    hasAppliedDraftRef.current = true;
    if (draft.smartAccountId) {
      setSelectedSmartAccountId(draft.smartAccountId);
    }
    if (draft.title) {
      setTitleValue(draft.title);
    }
    if (draft.description) {
      setDescriptionValue(draft.description);
    }
    if (draft.hostFunctionXdr) {
      setHostFunctionXdrValue(draft.hostFunctionXdr);
      setAuthorizationSourceMode("manualSplit");
    }
    if (draft.authEntryXdrs.length > 0) {
      setAuthEntryXdrsValue(draft.authEntryXdrs.join("\n"));
    }
    if (draft.contextRuleIds.length > 0) {
      setContextRuleIdsInputValue(draft.contextRuleIds.join(", "));
    }
    if (draft.requiredThreshold) {
      setRequiredThresholdValue(String(draft.requiredThreshold));
    }
    if (draft.participants.length > 0) {
      setParticipants(draft.participants);
    }
  }, [draft]);

  // ── State: validation & submission ─────────────────────────────────────

  const [showAllValidationErrors, setShowAllValidationErrors] = useState(false);
  const [inlineErrorMessage, setInlineErrorMessage] = useState<string | null>(null);
  const [inlineErrorCode, setInlineErrorCode] = useState<string | null>(null);
  const [duplicateRequestId, setDuplicateRequestId] = useState<string | null>(null);
  const [wasmDriftAccountId, setWasmDriftAccountId] = useState<string | null>(null);

  // ── State: guard modals ─────────────────────────────────────────────────

  const [walletMutationGuard, setWalletMutationGuard] = useState<WalletMutationGuardState>({
    isOpen: false,
    detectedFunctions: [],
  });
  const [externalAuthGuard, setExternalAuthGuard] = useState<ExternalAuthGuardState>({
    isOpen: false,
    externalAddresses: [],
    externalEntryCount: 0,
  });

  // ── Form derivations ────────────────────────────────────────────────────

  const selectedAccount = useMemo(
    () => smartAccounts.find((account) => account.id === selectedSmartAccountId) ?? null,
    [smartAccounts, selectedSmartAccountId],
  );

  const trimmedSimulatedXdr = trimBase64Payload(simulatedTransactionXdrValue);
  const trimmedHostFunctionXdr = trimBase64Payload(hostFunctionXdrValue);
  const parsedContextRuleIds = parseContextRuleIdsInput(contextRuleIdsInputValue);
  const requiredThresholdNumber = parseInt(requiredThresholdValue, 10);
  const signatureExpirationLedgerNumber =
    signatureExpirationLedgerValue.trim().length > 0
      ? parseInt(signatureExpirationLedgerValue.trim(), 10)
      : undefined;

  const parsedAuthEntryXdrs = useMemo(
    () =>
      authEntryXdrsValue
        .split("\n")
        .map((line) => trimBase64Payload(line))
        .filter((line) => line.length > 0),
    [authEntryXdrsValue],
  );

  const minimumRecommendedExpirationLedger =
    rpcLatestLedger !== null ? rpcLatestLedger + configMinBufferLedgers : null;

  // ── Validation checks ───────────────────────────────────────────────────

  const isAccountSelected = selectedSmartAccountId.length > 0;
  const isTitleValid =
    titleValue.trim().length >= 1 && titleValue.trim().length <= MAX_TITLE_LENGTH;
  const isDescriptionValid = descriptionValue.length <= MAX_DESCRIPTION_LENGTH;
  const isContextRuleIdsValid = parsedContextRuleIds !== null;

  const isSimulatedXdrValid =
    authorizationSourceMode === "simulatedTransaction"
      ? trimmedSimulatedXdr.length > 0 && isBase64(trimmedSimulatedXdr)
      : true;

  const isHostFunctionXdrValid =
    authorizationSourceMode === "manualSplit"
      ? trimmedHostFunctionXdr.length > 0 && isBase64(trimmedHostFunctionXdr)
      : true;

  const isAuthEntryXdrsValid =
    authorizationSourceMode === "manualSplit"
      ? parsedAuthEntryXdrs.every((entryXdr) => isBase64(entryXdr))
      : true;

  const isParticipantsValid = validateParticipantRows(participants);

  const isRequiredThresholdValid =
    Number.isFinite(requiredThresholdNumber) &&
    requiredThresholdNumber >= 1 &&
    requiredThresholdNumber <= Math.min(MAX_PARTICIPANT_ROWS, participants.length);

  const isFormValid =
    isAccountSelected &&
    isTitleValid &&
    isDescriptionValid &&
    isContextRuleIdsValid &&
    isSimulatedXdrValid &&
    isHostFunctionXdrValid &&
    isAuthEntryXdrsValid &&
    isParticipantsValid &&
    isRequiredThresholdValid;

  // ── Build payload ───────────────────────────────────────────────────────

  const buildCreateSigningRequestPayload = useCallback(
    (
      overrides: {
        allowWalletMutation?: boolean;
        allowExternalAuthEntries?: boolean;
      } = {},
    ): CreateSigningRequestPayload => {
      const basePayload: CreateSigningRequestPayload = {
        smartAccountId: selectedSmartAccountId,
        title: titleValue.trim(),
        description: descriptionValue.trim().length > 0 ? descriptionValue.trim() : undefined,
        requiredThreshold: requiredThresholdNumber,
        contextRuleIds: parsedContextRuleIds ?? [],
        participants,
        ...(allowShortExpirationForTest ? { allowShortExpirationForTest: true } : {}),
        ...(overrides.allowWalletMutation ? { allowWalletMutation: true } : {}),
        ...(overrides.allowExternalAuthEntries ? { allowExternalAuthEntries: true } : {}),
      };

      if (
        signatureExpirationLedgerNumber !== undefined &&
        Number.isFinite(signatureExpirationLedgerNumber)
      ) {
        basePayload.signatureExpirationLedger = signatureExpirationLedgerNumber;
      }

      if (authorizationSourceMode === "simulatedTransaction") {
        basePayload.simulatedTransactionXdr = trimmedSimulatedXdr;
      } else {
        basePayload.hostFunctionXdr = trimmedHostFunctionXdr;
        if (parsedAuthEntryXdrs.length > 0) {
          basePayload.authEntryXdrs = parsedAuthEntryXdrs;
        }
      }

      return basePayload;
    },
    [
      selectedSmartAccountId,
      titleValue,
      descriptionValue,
      requiredThresholdNumber,
      parsedContextRuleIds,
      participants,
      allowShortExpirationForTest,
      signatureExpirationLedgerNumber,
      authorizationSourceMode,
      trimmedSimulatedXdr,
      trimmedHostFunctionXdr,
      parsedAuthEntryXdrs,
    ],
  );

  // ── Submission logic ────────────────────────────────────────────────────

  async function executeCreateRequest(payload: CreateSigningRequestPayload): Promise<void> {
    setInlineErrorMessage(null);
    setInlineErrorCode(null);
    setDuplicateRequestId(null);
    setWasmDriftAccountId(null);

    try {
      const createdRequest = await resolvedClient.createSigningRequest(payload);
      clearDraft();
      navigate(`/requests/${createdRequest.id}`);
    } catch (caughtError) {
      if (!(caughtError instanceof ApiClientError)) {
        setInlineErrorMessage("An unexpected error occurred. Please try again.");
        return;
      }

      if (caughtError.status === 401) {
        onUnauthorized();
        return;
      }

      if (caughtError.status === 400 && caughtError.details) {
        const detectedMutationFunctions = extractWalletMutationFunctions(caughtError.details);
        if (detectedMutationFunctions.length > 0) {
          setWalletMutationGuard({
            isOpen: true,
            detectedFunctions: detectedMutationFunctions,
          });
          return;
        }

        const detectedExternalAddresses = extractExternalAuthAddresses(caughtError.details);
        if (detectedExternalAddresses.length > 0) {
          setExternalAuthGuard({
            isOpen: true,
            externalAddresses: detectedExternalAddresses,
            externalEntryCount: extractExternalAuthEntryCount(caughtError.details),
          });
          return;
        }
      }

      if (caughtError.status === 409) {
        const rawConflictId = caughtError.details?.["signingRequestId"];
        const conflictRequestId =
          typeof rawConflictId === "string" && isValidUuid(rawConflictId) ? rawConflictId : null;
        setDuplicateRequestId(conflictRequestId);
        setInlineErrorMessage(
          "A signing request with this exact authorization context already exists.",
        );
        setInlineErrorCode("CONFLICT");
        return;
      }

      if (caughtError.status === 422) {
        setWasmDriftAccountId(selectedSmartAccountId);
        setInlineErrorMessage(
          "Authorization integrity error: the SmartAccount's WASM may have been upgraded since the transaction was simulated.",
        );
        setInlineErrorCode("AUTHORIZATION_INTEGRITY_ERROR");
        return;
      }

      setInlineErrorMessage(caughtError.message || "Failed to create signing request.");
      setInlineErrorCode(caughtError.code ?? null);
    }
  }

  const { execute: submitCreate, isPending: isSubmitting } = useAsyncAction(
    useCallback(
      (payload: CreateSigningRequestPayload) => executeCreateRequest(payload),
      [resolvedClient, navigate, clearDraft, onUnauthorized, selectedSmartAccountId],
    ),
  );

  function handleFormSubmit(submitEvent: FormEvent<HTMLFormElement>) {
    submitEvent.preventDefault();

    if (!isFormValid) {
      setShowAllValidationErrors(true);
      return;
    }

    void submitCreate(buildCreateSigningRequestPayload());
  }

  // ── Guard modal handlers ─────────────────────────────────────────────────

  const { execute: submitWithMutationAllowed, isPending: isMutationResubmitting } = useAsyncAction(
    useCallback(
      () => executeCreateRequest(buildCreateSigningRequestPayload({ allowWalletMutation: true })),
      [
        buildCreateSigningRequestPayload,
        resolvedClient,
        navigate,
        clearDraft,
        onUnauthorized,
        selectedSmartAccountId,
      ],
    ),
  );

  const { execute: submitWithExternalAuthAllowed, isPending: isExternalAuthResubmitting } =
    useAsyncAction(
      useCallback(
        () =>
          executeCreateRequest(
            buildCreateSigningRequestPayload({ allowExternalAuthEntries: true }),
          ),
        [
          buildCreateSigningRequestPayload,
          resolvedClient,
          navigate,
          clearDraft,
          onUnauthorized,
          selectedSmartAccountId,
        ],
      ),
    );

  function handleMutationGuardAcknowledge() {
    setWalletMutationGuard((previous) => ({ ...previous, isOpen: false }));
    void submitWithMutationAllowed();
  }

  function handleExternalAuthGuardConfirm() {
    setExternalAuthGuard((previous) => ({ ...previous, isOpen: false }));
    void submitWithExternalAuthAllowed();
  }

  // ── IDs for accessible labels ────────────────────────────────────────────

  const formIdPrefix = useId();
  const accountSelectId = `${formIdPrefix}-account`;
  const titleInputId = `${formIdPrefix}-title`;
  const descriptionTextareaId = `${formIdPrefix}-description`;
  const simulatedXdrModeId = `${formIdPrefix}-mode-simulated`;
  const manualSplitModeId = `${formIdPrefix}-mode-manual`;
  const simulatedXdrInputId = `${formIdPrefix}-simulated-xdr`;
  const hostFunctionXdrInputId = `${formIdPrefix}-host-function-xdr`;
  const authEntryXdrsInputId = `${formIdPrefix}-auth-entry-xdrs`;
  const contextRuleIdsInputId = `${formIdPrefix}-context-rule-ids`;
  const signatureExpirationLedgerInputId = `${formIdPrefix}-expiration-ledger`;
  const allowShortExpirationCheckboxId = `${formIdPrefix}-short-expiration`;
  const requiredThresholdInputId = `${formIdPrefix}-required-threshold`;

  // ── Render: error state if accounts failed to load ──────────────────────

  if (!isLoadingAccounts && accountsLoadError) {
    return (
      <section aria-labelledby="create-request-heading">
        <style>{CREATE_REQUEST_PAGE_STYLES}</style>
        <div className="page-header">
          <div>
            <h1 id="create-request-heading" className="text-page-title">
              New Signing Request
            </h1>
            <p className="text-body">Propose a new authorization freeze for a SmartAccount.</p>
          </div>
        </div>
        <div className="card create-request-empty-state" role="alert">
          <strong>Unable to Load SmartAccounts</strong>
          <p className="text-body">{accountsLoadError}</p>
          <button type="button" className="btn btn-primary" onClick={() => void loadInitialData()}>
            Retry
          </button>
        </div>
      </section>
    );
  }

  // ── Render: empty state blocker if no accounts ───────────────────────────

  if (!isLoadingAccounts && smartAccounts.length === 0) {
    return (
      <section aria-labelledby="create-request-heading">
        <style>{CREATE_REQUEST_PAGE_STYLES}</style>
        <div className="page-header">
          <div>
            <h1 id="create-request-heading" className="text-page-title">
              New Signing Request
            </h1>
            <p className="text-body">Propose a new authorization freeze for a SmartAccount.</p>
          </div>
        </div>
        <div className="card create-request-empty-state">
          <p className="text-body">
            No SmartAccounts are registered yet. Register a SmartAccount before creating a signing
            request.
          </p>
          <Link to="/accounts?register=1" className="btn btn-primary">
            Register SmartAccount
          </Link>
        </div>
      </section>
    );
  }

  // ── Render: main form ───────────────────────────────────────────────────

  const isAnySubmitting = isSubmitting || isMutationResubmitting || isExternalAuthResubmitting;
  const isSubmitDisabled = isNodeDegraded || isAnySubmitting || isLoadingAccounts;

  return (
    <section aria-labelledby="create-request-heading">
      <style>{CREATE_REQUEST_PAGE_STYLES}</style>

      <MutationConfirmModal
        isOpen={walletMutationGuard.isOpen}
        walletMutationFunctions={walletMutationGuard.detectedFunctions}
        isConfirming={isMutationResubmitting}
        onClose={() => setWalletMutationGuard((previous) => ({ ...previous, isOpen: false }))}
        onAcknowledgeAndResubmit={handleMutationGuardAcknowledge}
      />

      <ConfirmModal
        isOpen={externalAuthGuard.isOpen}
        title="External Auth Entries Detected"
        confirmLabel="Allow External Entries & Resubmit"
        cancelLabel="Cancel"
        confirmVariant="primary"
        isConfirming={isExternalAuthResubmitting}
        onClose={() => setExternalAuthGuard((previous) => ({ ...previous, isOpen: false }))}
        onConfirm={handleExternalAuthGuardConfirm}
      >
        <div className="banner banner--warn" role="alert">
          <strong>Non-SmartAccount authorization entries detected</strong>
          <p className="external-auth-warning-text">
            {externalAuthGuard.externalEntryCount} authorization{" "}
            {externalAuthGuard.externalEntryCount === 1 ? "entry" : "entries"} in this transaction
            belong to external contracts that are not this SmartAccount. The coordinator will ignore
            these entries — only SmartAccount authorization entries will be frozen.
          </p>
        </div>
        {externalAuthGuard.externalAddresses.length > 0 && (
          <div>
            <p className="text-meta external-auth-addresses-label">External contract addresses:</p>
            <ul className="external-auth-address-list" aria-label="External contract addresses">
              {externalAuthGuard.externalAddresses.map((address) => (
                <li key={address} className="text-mono-code external-auth-address-item">
                  {address}
                </li>
              ))}
            </ul>
          </div>
        )}
        <p className="text-body">
          Resubmit with <code>allowExternalAuthEntries: true</code> to proceed and ignore these
          entries, or cancel to revise the transaction.
        </p>
      </ConfirmModal>

      <div className="page-header">
        <div>
          <h1 id="create-request-heading" className="text-page-title">
            New Signing Request
          </h1>
          <p className="text-body create-request-subtitle">
            Freeze an authorization context, assign participants, and set the quorum threshold.
          </p>
        </div>
        {isNodeDegraded && (
          <span className="status-badge status-badge--danger" role="alert">
            Node Degraded — Submission Blocked
          </span>
        )}
      </div>

      <form
        className="create-request-layout"
        onSubmit={handleFormSubmit}
        noValidate
        aria-label="Create Signing Request"
      >
        <div className="create-request-form-column">
          {/* ── Section 1: Target & Metadata ── */}
          <fieldset className="create-request-fieldset">
            <legend className="create-request-legend">1. Target Account & Metadata</legend>

            <div className="field">
              <label htmlFor={accountSelectId} className="field-label">
                SmartAccount <span aria-hidden="true">*</span>
              </label>
              {isLoadingAccounts ? (
                <div className="skeleton skeleton--input" aria-busy="true" />
              ) : (
                <select
                  id={accountSelectId}
                  className="select"
                  value={selectedSmartAccountId}
                  onChange={(changeEvent) => setSelectedSmartAccountId(changeEvent.target.value)}
                  disabled={isAnySubmitting}
                  aria-required="true"
                  aria-invalid={showAllValidationErrors && !isAccountSelected}
                >
                  <option value="">— Select a SmartAccount —</option>
                  {smartAccounts.map((account) => (
                    <option key={account.id} value={account.id}>
                      {account.label} ({account.contractId.slice(0, 8)}…)
                    </option>
                  ))}
                </select>
              )}
              {showAllValidationErrors && !isAccountSelected && (
                <p className="field-error" role="alert">
                  Please select a SmartAccount.
                </p>
              )}
            </div>

            {selectedAccount && (
              <div className="create-request-account-meta text-meta">
                <span>Contract:</span>
                <code className="text-mono-code">{selectedAccount.contractId}</code>
                <span>Scheme:</span>
                <code className="text-mono-code">{selectedAccount.authDigestScheme}</code>
              </div>
            )}

            <div className="field">
              <label htmlFor={titleInputId} className="field-label">
                Title <span aria-hidden="true">*</span>
              </label>
              <input
                id={titleInputId}
                type="text"
                className="input"
                maxLength={MAX_TITLE_LENGTH}
                value={titleValue}
                disabled={isAnySubmitting}
                placeholder="Weekly Treasury Transfer Batch"
                aria-required="true"
                aria-invalid={showAllValidationErrors && !isTitleValid}
                onChange={(changeEvent) => setTitleValue(changeEvent.target.value)}
              />
              <p className="field-hint text-meta">
                {titleValue.trim().length} / {MAX_TITLE_LENGTH} characters
              </p>
              {showAllValidationErrors && !isTitleValid && (
                <p className="field-error" role="alert">
                  Title must be between 1 and {MAX_TITLE_LENGTH} characters.
                </p>
              )}
            </div>

            <div className="field">
              <label htmlFor={descriptionTextareaId} className="field-label">
                Description (Optional)
              </label>
              <textarea
                id={descriptionTextareaId}
                className="textarea"
                rows={3}
                maxLength={MAX_DESCRIPTION_LENGTH}
                value={descriptionValue}
                disabled={isAnySubmitting}
                placeholder="Describe the purpose of this signing request…"
                aria-invalid={showAllValidationErrors && !isDescriptionValid}
                onChange={(changeEvent) => setDescriptionValue(changeEvent.target.value)}
              />
              <p className="field-hint text-meta">
                {descriptionValue.length} / {MAX_DESCRIPTION_LENGTH} characters
              </p>
            </div>
          </fieldset>

          {/* ── Section 2: Authorization Source & Window ── */}
          <fieldset className="create-request-fieldset">
            <legend className="create-request-legend">2. Authorization Source &amp; Window</legend>

            <div
              className="field"
              role="group"
              aria-labelledby={`${formIdPrefix}-source-mode-label`}
            >
              <span id={`${formIdPrefix}-source-mode-label`} className="field-label">
                Authorization Source
              </span>
              <div className="create-request-radio-group">
                <label className="radio-label" htmlFor={simulatedXdrModeId}>
                  <input
                    id={simulatedXdrModeId}
                    type="radio"
                    name={`${formIdPrefix}-source-mode`}
                    value="simulatedTransaction"
                    checked={authorizationSourceMode === "simulatedTransaction"}
                    disabled={isAnySubmitting}
                    onChange={() => setAuthorizationSourceMode("simulatedTransaction")}
                  />
                  Simulated Transaction XDR
                </label>
                <label className="radio-label" htmlFor={manualSplitModeId}>
                  <input
                    id={manualSplitModeId}
                    type="radio"
                    name={`${formIdPrefix}-source-mode`}
                    value="manualSplit"
                    checked={authorizationSourceMode === "manualSplit"}
                    disabled={isAnySubmitting}
                    onChange={() => setAuthorizationSourceMode("manualSplit")}
                  />
                  Manual Split (Host Function + Auth Entries)
                </label>
              </div>
            </div>

            {authorizationSourceMode === "simulatedTransaction" ? (
              <div className="field">
                <label htmlFor={simulatedXdrInputId} className="field-label">
                  Simulated Transaction XDR <span aria-hidden="true">*</span>
                </label>
                <textarea
                  id={simulatedXdrInputId}
                  className="textarea textarea--mono"
                  rows={4}
                  value={simulatedTransactionXdrValue}
                  disabled={isAnySubmitting}
                  placeholder="Paste base64-encoded simulated transaction XDR…"
                  aria-required="true"
                  aria-invalid={showAllValidationErrors && !isSimulatedXdrValid}
                  onChange={(changeEvent) =>
                    setSimulatedTransactionXdrValue(changeEvent.target.value)
                  }
                />
                <p className="field-hint text-meta">
                  Whitespace and newlines are stripped automatically.
                </p>
                {showAllValidationErrors && !isSimulatedXdrValid && (
                  <p className="field-error" role="alert">
                    Simulated Transaction XDR must be a valid base64-encoded string.
                  </p>
                )}
              </div>
            ) : (
              <>
                <div className="field">
                  <label htmlFor={hostFunctionXdrInputId} className="field-label">
                    Host Function XDR <span aria-hidden="true">*</span>
                  </label>
                  <textarea
                    id={hostFunctionXdrInputId}
                    className="textarea textarea--mono"
                    rows={3}
                    value={hostFunctionXdrValue}
                    disabled={isAnySubmitting}
                    placeholder="Paste base64-encoded host function XDR…"
                    aria-required="true"
                    aria-invalid={showAllValidationErrors && !isHostFunctionXdrValid}
                    onChange={(changeEvent) => setHostFunctionXdrValue(changeEvent.target.value)}
                  />
                  {showAllValidationErrors && !isHostFunctionXdrValid && (
                    <p className="field-error" role="alert">
                      Host Function XDR must be a valid base64-encoded string.
                    </p>
                  )}
                </div>
                <div className="field">
                  <label htmlFor={authEntryXdrsInputId} className="field-label">
                    Authorization Entry XDRs (one per line, optional)
                  </label>
                  <textarea
                    id={authEntryXdrsInputId}
                    className="textarea textarea--mono"
                    rows={4}
                    value={authEntryXdrsValue}
                    disabled={isAnySubmitting}
                    placeholder={"AAAA...\nAAAA..."}
                    aria-invalid={showAllValidationErrors && !isAuthEntryXdrsValid}
                    onChange={(changeEvent) => setAuthEntryXdrsValue(changeEvent.target.value)}
                  />
                  <p className="field-hint text-meta">
                    One base64-encoded authorization entry XDR per line.
                  </p>
                  {showAllValidationErrors && !isAuthEntryXdrsValid && (
                    <p className="field-error" role="alert">
                      Each Authorization Entry XDR must be a valid base64-encoded string.
                    </p>
                  )}
                </div>
              </>
            )}

            <div className="create-request-two-col">
              <div className="field">
                <label htmlFor={contextRuleIdsInputId} className="field-label">
                  Context Rule IDs <span aria-hidden="true">*</span>
                </label>
                <input
                  id={contextRuleIdsInputId}
                  type="text"
                  className="input"
                  value={contextRuleIdsInputValue}
                  disabled={isAnySubmitting}
                  placeholder="1, 2, 3"
                  aria-required="true"
                  aria-invalid={showAllValidationErrors && !isContextRuleIdsValid}
                  onChange={(changeEvent) => setContextRuleIdsInputValue(changeEvent.target.value)}
                />
                <p className="field-hint text-meta">
                  Comma-separated non-negative integers (e.g. 1, 2).
                </p>
                {showAllValidationErrors && !isContextRuleIdsValid && (
                  <p className="field-error" role="alert">
                    At least one valid non-negative integer context rule ID is required.
                  </p>
                )}
              </div>

              <div className="field">
                <label htmlFor={signatureExpirationLedgerInputId} className="field-label">
                  Signature Expiration Ledger (Optional)
                </label>
                <input
                  id={signatureExpirationLedgerInputId}
                  type="number"
                  className="input"
                  min={rpcLatestLedger ?? 1}
                  value={signatureExpirationLedgerValue}
                  disabled={isAnySubmitting}
                  placeholder={
                    minimumRecommendedExpirationLedger !== null
                      ? String(minimumRecommendedExpirationLedger)
                      : "e.g. 3200000"
                  }
                  onChange={(changeEvent) =>
                    setSignatureExpirationLedgerValue(changeEvent.target.value)
                  }
                />
                {minimumRecommendedExpirationLedger !== null && (
                  <p className="field-hint text-meta">
                    Minimum recommended: <strong>{minimumRecommendedExpirationLedger}</strong>{" "}
                    (current ledger + {configMinBufferLedgers} buffer)
                  </p>
                )}
              </div>
            </div>

            <div className="field">
              <label className="checkbox-label" htmlFor={allowShortExpirationCheckboxId}>
                <input
                  id={allowShortExpirationCheckboxId}
                  type="checkbox"
                  checked={allowShortExpirationForTest}
                  disabled={isAnySubmitting}
                  onChange={(changeEvent) =>
                    setAllowShortExpirationForTest(changeEvent.target.checked)
                  }
                />
                Allow short expiration (non-production testing only)
              </label>
              <p className="field-hint text-meta">
                Bypasses the minimum expiration buffer check on the server. Never use in production.
              </p>
            </div>
          </fieldset>

          {/* ── Section 3: Participants & Quorum ── */}
          <fieldset className="create-request-fieldset">
            <legend className="create-request-legend">
              3. Participants &amp; Quorum Threshold
            </legend>

            <div className="field">
              <label htmlFor={requiredThresholdInputId} className="field-label">
                Required Threshold (M of N) <span aria-hidden="true">*</span>
              </label>
              <input
                id={requiredThresholdInputId}
                type="number"
                className="input create-request-threshold-input"
                min={1}
                max={Math.min(MAX_PARTICIPANT_ROWS, participants.length)}
                value={requiredThresholdValue}
                disabled={isAnySubmitting}
                aria-required="true"
                aria-invalid={showAllValidationErrors && !isRequiredThresholdValid}
                onChange={(changeEvent) => setRequiredThresholdValue(changeEvent.target.value)}
              />
              <p className="field-hint text-meta">
                Must be between 1 and {Math.min(MAX_PARTICIPANT_ROWS, participants.length)} (number
                of configured participants).
              </p>
              {showAllValidationErrors && !isRequiredThresholdValid && (
                <p className="field-error" role="alert">
                  Required threshold must be between 1 and the number of participants (
                  {participants.length}).
                </p>
              )}
            </div>

            <ParticipantRowBuilder
              participants={participants}
              onChange={setParticipants}
              disabled={isAnySubmitting}
              showValidationErrors={showAllValidationErrors}
            />
          </fieldset>

          {/* ── Inline error display ── */}
          {inlineErrorMessage && (
            <div className="banner banner--danger create-request-error-banner" role="alert">
              <strong>
                {inlineErrorCode === "CONFLICT"
                  ? "Duplicate Request"
                  : inlineErrorCode === "AUTHORIZATION_INTEGRITY_ERROR"
                    ? "Authorization Integrity Error"
                    : "Submission Failed"}
              </strong>
              <p className="create-request-error-text">{inlineErrorMessage}</p>
              {inlineErrorCode === "CONFLICT" && duplicateRequestId && (
                <Link
                  to={`/requests/${duplicateRequestId}`}
                  className="btn btn-secondary create-request-error-action"
                >
                  View Existing Request
                </Link>
              )}
              {inlineErrorCode === "CONFLICT" && !duplicateRequestId && (
                <Link to="/requests" className="btn btn-secondary create-request-error-action">
                  View Existing Requests
                </Link>
              )}
              {inlineErrorCode === "AUTHORIZATION_INTEGRITY_ERROR" && wasmDriftAccountId && (
                <Link
                  to={`/accounts/${wasmDriftAccountId}`}
                  className="btn btn-secondary create-request-error-action"
                >
                  Inspect SmartAccount
                </Link>
              )}
            </div>
          )}
        </div>

        {/* ── Summary Rail ── */}
        <aside className="create-request-summary-rail" aria-label="Pre-freeze checklist">
          <div className="card create-request-summary-card">
            <h2 className="text-section-title">Pre-freeze Checklist</h2>

            <dl className="create-request-checklist">
              <div className="checklist-row">
                <dt className="text-meta checklist-label">Target Account</dt>
                <dd className="checklist-value">
                  {selectedAccount ? (
                    <span className="status-badge status-badge--ready">
                      {selectedAccount.label}
                    </span>
                  ) : (
                    <span className="status-badge status-badge--muted">Not selected</span>
                  )}
                </dd>
              </div>

              <div className="checklist-row">
                <dt className="text-meta checklist-label">Auth Digest Scheme</dt>
                <dd className="checklist-value">
                  {selectedAccount ? (
                    <code className="text-mono-code">{selectedAccount.authDigestScheme}</code>
                  ) : (
                    <span className="text-meta">—</span>
                  )}
                </dd>
              </div>

              <div className="checklist-row">
                <dt className="text-meta checklist-label">Threshold M of N</dt>
                <dd className="checklist-value">
                  <code className="text-mono-code">
                    {isRequiredThresholdValid
                      ? `${requiredThresholdNumber} of ${participants.length}`
                      : "—"}
                  </code>
                </dd>
              </div>

              <div className="checklist-row">
                <dt className="text-meta checklist-label">Expiration Margin</dt>
                <dd className="checklist-value">
                  {minimumRecommendedExpirationLedger !== null ? (
                    <span className="text-meta">
                      Min ledger: {minimumRecommendedExpirationLedger}
                    </span>
                  ) : (
                    <span className="text-meta">Ledger unknown</span>
                  )}
                </dd>
              </div>

              <div className="checklist-row">
                <dt className="text-meta checklist-label">Auth Source</dt>
                <dd className="checklist-value">
                  <span className="status-badge status-badge--muted">
                    {authorizationSourceMode === "simulatedTransaction"
                      ? "Simulated XDR"
                      : "Manual Split"}
                  </span>
                </dd>
              </div>

              <div className="checklist-row">
                <dt className="text-meta checklist-label">Participants</dt>
                <dd className="checklist-value">
                  <code className="text-mono-code">{participants.length}</code>
                </dd>
              </div>
            </dl>

            <button
              type="submit"
              className="btn btn-primary create-request-submit-button touch-target"
              disabled={isSubmitDisabled}
              aria-busy={isAnySubmitting}
            >
              {isAnySubmitting && <span className="btn-spinner" aria-hidden="true" />}
              <span>{isAnySubmitting ? "Creating Request…" : "Create Signing Request"}</span>
            </button>

            {isNodeDegraded && (
              <p className="text-meta create-request-degraded-note" role="note">
                Submit is disabled while the node is degraded.
              </p>
            )}
          </div>
        </aside>
      </form>
    </section>
  );
}

// ── Styles ────────────────────────────────────────────────────────────────────

const CREATE_REQUEST_PAGE_STYLES = `
.page-header {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: var(--space-4);
  margin-bottom: var(--space-6);
  flex-wrap: wrap;
}

.create-request-subtitle {
  margin: var(--space-1) 0 0;
}

.create-request-layout {
  display: grid;
  grid-template-columns: minmax(0, 1fr) 280px;
  gap: var(--space-6);
  align-items: start;
}

.create-request-form-column {
  display: flex;
  flex-direction: column;
  gap: var(--space-5);
  min-width: 0;
}

.create-request-fieldset {
  margin: 0;
  padding: var(--space-5);
  border: 1px solid var(--border-default);
  border-radius: var(--radius-card);
  background-color: var(--bg-surface);
  display: flex;
  flex-direction: column;
  gap: var(--space-4);
}

.create-request-legend {
  padding: 0 var(--space-2);
  font-size: var(--text-section-title-size);
  line-height: var(--text-section-title-line);
  font-weight: var(--text-section-title-weight);
  color: var(--text-primary);
}

.create-request-account-meta {
  display: flex;
  flex-wrap: wrap;
  gap: var(--space-2);
  align-items: center;
  padding: var(--space-2) var(--space-3);
  background-color: var(--bg-subtle);
  border-radius: var(--radius-control);
  border: 1px solid var(--border-default);
}

.create-request-radio-group {
  display: flex;
  flex-direction: column;
  gap: var(--space-2);
  margin-top: var(--space-1);
}

.create-request-two-col {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: var(--space-4);
}

.create-request-threshold-input {
  max-width: 120px;
}

.create-request-summary-rail {
  position: sticky;
  top: var(--space-4);
}

.create-request-summary-card {
  background-color: var(--bg-surface);
  border: 1px solid var(--border-default);
  border-radius: var(--radius-card);
  padding: var(--space-5);
  display: flex;
  flex-direction: column;
  gap: var(--space-4);
}

.create-request-checklist {
  margin: 0;
  display: flex;
  flex-direction: column;
  gap: var(--space-3);
}

.checklist-row {
  display: flex;
  flex-direction: column;
  gap: var(--space-1);
}

.checklist-label {
  color: var(--text-secondary);
}

.checklist-value {
  margin: 0;
}

.create-request-submit-button {
  width: 100%;
  justify-content: center;
}

.create-request-degraded-note {
  text-align: center;
  margin: 0;
}

.create-request-empty-state {
  display: flex;
  flex-direction: column;
  gap: var(--space-4);
  align-items: flex-start;
  max-width: 480px;
  background-color: var(--bg-surface);
  border: 1px solid var(--border-default);
  border-radius: var(--radius-card);
  padding: var(--space-5);
}

.create-request-error-banner {
  display: flex;
  flex-direction: column;
  gap: var(--space-2);
}

.create-request-error-text {
  margin: 0;
  font-size: var(--text-body-size);
}

.create-request-error-action {
  align-self: flex-start;
}

.external-auth-warning-text {
  margin: var(--space-2) 0 0;
  font-size: var(--text-body-size);
  line-height: var(--text-body-line);
}

.external-auth-addresses-label {
  margin: 0 0 var(--space-2);
}

.external-auth-address-list {
  list-style: none;
  margin: 0 0 var(--space-3);
  padding: 0;
  display: flex;
  flex-direction: column;
  gap: var(--space-1);
}

.external-auth-address-item {
  font-size: var(--text-mono-code-size);
}

.field {
  display: flex;
  flex-direction: column;
  gap: var(--space-1);
}

.field-label {
  font-size: var(--text-meta-size);
  line-height: var(--text-meta-line);
  font-weight: var(--text-meta-weight);
  color: var(--text-primary);
}

.field-hint {
  margin: 0;
}

.field-error {
  margin: 0;
  color: var(--status-danger-fg);
  font-size: var(--text-meta-size);
  line-height: var(--text-meta-line);
}

.radio-label {
  display: flex;
  align-items: center;
  gap: var(--space-2);
  font-size: var(--text-body-size);
  line-height: var(--text-body-line);
  cursor: pointer;
}

.checkbox-label {
  display: flex;
  align-items: flex-start;
  gap: var(--space-2);
  font-size: var(--text-body-size);
  line-height: var(--text-body-line);
  cursor: pointer;
}

.banner {
  padding: var(--space-3) var(--space-4);
  border-radius: var(--radius-control);
  font-size: var(--text-body-size);
  line-height: var(--text-body-line);
}

.banner--danger {
  background-color: var(--status-danger-bg);
  color: var(--status-danger-fg);
  border: 1px solid var(--status-danger-fg);
}

.banner--warn {
  background-color: var(--status-warn-bg);
  color: var(--status-warn-fg);
  border: 1px solid var(--status-warn-fg);
}

.card {
  background-color: var(--bg-surface);
  border: 1px solid var(--border-default);
  border-radius: var(--radius-card);
  padding: var(--space-5);
}

.select {
  padding: var(--space-2) var(--space-3);
  border: 1px solid var(--border-strong);
  border-radius: var(--radius-control);
  background-color: var(--bg-surface);
  color: var(--text-primary);
  font-size: var(--text-body-size);
  line-height: var(--text-body-line);
  min-height: 40px;
  width: 100%;
}

.input {
  padding: var(--space-2) var(--space-3);
  border: 1px solid var(--border-strong);
  border-radius: var(--radius-control);
  background-color: var(--bg-surface);
  color: var(--text-primary);
  font-size: var(--text-body-size);
  line-height: var(--text-body-line);
  min-height: 40px;
  width: 100%;
}

.input--mono, .textarea--mono {
  font-family: var(--font-mono);
  font-size: var(--text-mono-code-size);
}

.textarea {
  padding: var(--space-2) var(--space-3);
  border: 1px solid var(--border-strong);
  border-radius: var(--radius-control);
  background-color: var(--bg-surface);
  color: var(--text-primary);
  font-size: var(--text-body-size);
  line-height: var(--text-body-line);
  resize: vertical;
  width: 100%;
}

.btn {
  display: inline-flex;
  align-items: center;
  gap: var(--space-2);
  padding: var(--space-2) var(--space-4);
  border-radius: var(--radius-control);
  font-size: var(--text-body-size);
  font-weight: 500;
  cursor: pointer;
  border: none;
  text-decoration: none;
  transition: background-color 0.1s ease;
}

.btn:disabled { opacity: 0.5; cursor: not-allowed; }

.btn-primary { background-color: var(--brand-primary); color: #fff; }
.btn-primary:hover:not(:disabled) { background-color: var(--brand-hover); }
.btn-secondary { background-color: var(--bg-subtle); color: var(--text-primary); border: 1px solid var(--border-default); }
.btn-danger { background-color: var(--danger-primary); color: #fff; }
.btn-danger:hover:not(:disabled) { background-color: var(--danger-hover); }
.btn-ghost { background-color: transparent; color: var(--text-secondary); }

.touch-target { min-height: 44px; }

.skeleton--input {
  height: 40px;
  border-radius: var(--radius-control);
  background-color: var(--bg-subtle);
  animation: skeleton-pulse 1.5s ease-in-out infinite;
  width: 100%;
}

@keyframes skeleton-pulse {
  0%, 100% { opacity: 1; }
  50% { opacity: 0.5; }
}

@media (max-width: 1023px) {
  .create-request-layout {
    grid-template-columns: minmax(0, 1fr);
  }

  .create-request-summary-rail {
    position: static;
    order: -1;
  }

  .create-request-two-col {
    grid-template-columns: minmax(0, 1fr);
  }
}
`;
