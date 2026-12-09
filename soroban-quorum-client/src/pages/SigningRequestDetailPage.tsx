import { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import { AuthEntryInspector } from "../components/domain/AuthEntryInspector";
import { CopyableIdentifier } from "../components/domain/CopyableIdentifier";
import { CountdownLedgerChip } from "../components/domain/CountdownLedgerChip";
import { FrozenContextCard } from "../components/domain/FrozenContextCard";
import { MutationWarningBanner } from "../components/domain/MutationWarningBanner";
import { SignerProgressList } from "../components/domain/SignerProgressList";
import { StatusBadge } from "../components/domain/StatusBadge";
import { ConfirmModal } from "../components/modals/ConfirmModal";
import { SlideOverDrawer } from "../components/modals/SlideOverDrawer";
import { useNodeStatus } from "../context/NodeStatusContext";
import { useOperatorAuth } from "../context/OperatorAuthContext";
import { useAsyncAction } from "../hooks/useAsyncAction";
import { useCloneRequestDraft } from "../hooks/useCloneRequestDraft";
import { useSigningRequest } from "../hooks/useSigningRequest";
import { createApiClient } from "../services/api";
import { ApiClientError, normalizeApiError } from "../services/apiErrors";
import type {
  AssembleAuthorizationResponse,
  CloseSigningSessionResponse,
  CreateSigningSessionPayload,
  CreateSigningSessionResponse,
  ParticipantInputPayload,
  ReasonActionPayload,
  SigningParticipantDto,
  SigningRequestDetailDto,
  SigningRequestStatus,
  SigningSessionStatus,
} from "../types/api";
import { formatTimestamp, truncateMiddle } from "../utils/formatting";

// ── Client interface ─────────────────────────────────────────────────────────

export interface SigningRequestDetailClient {
  getSigningRequest: (signingRequestId: string) => Promise<SigningRequestDetailDto>;
  createSigningSession: (
    signingRequestId: string,
    body?: CreateSigningSessionPayload,
  ) => Promise<CreateSigningSessionResponse>;
  closeSigningSession: (
    signingRequestId: string,
    sessionId: string,
    body?: ReasonActionPayload,
  ) => Promise<CloseSigningSessionResponse>;
  cancelSigningRequest: (
    signingRequestId: string,
    body?: ReasonActionPayload,
  ) => Promise<SigningRequestDetailDto>;
  retrySigningRequest: (
    signingRequestId: string,
    body?: ReasonActionPayload,
  ) => Promise<SigningRequestDetailDto>;
  assembleAuthorization?: (
    signingRequestId: string,
    sessionId?: string,
  ) => Promise<AssembleAuthorizationResponse>;
}

export interface SigningRequestDetailPageProps {
  client?: SigningRequestDetailClient;
}

type WorkspaceTab = "overview" | "authEntries";

const SESSION_BADGE_CLASS_BY_STATUS: Record<SigningSessionStatus, string> = {
  ACTIVE: "status-badge status-badge--info",
  COMPLETED: "status-badge status-badge--ready",
  EXPIRED: "status-badge status-badge--danger",
  CLOSED: "status-badge status-badge--muted",
};

const CANCELLABLE_STATUSES: ReadonlySet<SigningRequestStatus> = new Set([
  "OPEN",
  "READY",
  "FAILED",
]);

const SESSION_OPENABLE_STATUSES: ReadonlySet<SigningRequestStatus> = new Set(["OPEN", "READY"]);

const CLONABLE_STATUSES: ReadonlySet<SigningRequestStatus> = new Set([
  "EXPIRED",
  "FAILED",
  "CANCELLED",
  "INVALIDATED",
]);

function mapParticipantsToDraftPayload(
  participants: readonly SigningParticipantDto[],
): ParticipantInputPayload[] {
  return participants.map((participant) => {
    const optionalLabel = participant.label ? { label: participant.label } : {};
    if (participant.signerType === "DELEGATED_G") {
      return {
        signerType: "DELEGATED_G",
        accountAddress: participant.accountAddress ?? "",
        ...optionalLabel,
      };
    }
    return {
      signerType: participant.signerType,
      verifierAddress: participant.verifierAddress ?? "",
      publicKeyHex: participant.publicKeyHex ?? "",
      ...optionalLabel,
    };
  });
}

function buildSessionShareUrl(requestId: string, sessionId: string): string {
  const path = `/requests/${requestId}/sessions/${sessionId}`;
  if (typeof window !== "undefined" && window.location?.origin) {
    return `${window.location.origin}${path}`;
  }
  return path;
}

// ── Main component ────────────────────────────────────────────────────────────

export function SigningRequestDetailPage({ client }: SigningRequestDetailPageProps) {
  const { requestId = "" } = useParams();
  const navigate = useNavigate();
  const { rpcLatestLedger, isNodeDegraded } = useNodeStatus();
  const { token, actorLabel, onUnauthorized } = useOperatorAuth();
  const { setDraft } = useCloneRequestDraft();

  const tokenRef = useRef(token);
  const actorLabelRef = useRef(actorLabel);
  tokenRef.current = token;
  actorLabelRef.current = actorLabel;

  const resolvedClient = useMemo((): SigningRequestDetailClient => {
    if (client) {
      return client;
    }
    return createApiClient({
      getCredentials: () => ({
        token: tokenRef.current,
        actorLabel: actorLabelRef.current,
      }),
      onUnauthorized,
    });
  }, [client, onUnauthorized]);

  // ── Modal & UI state ────────────────────────────────────────────────────

  const [activeTab, setActiveTab] = useState<WorkspaceTab>("overview");
  const [actionErrorMessage, setActionErrorMessage] = useState<string | null>(null);
  const [copiedSessionId, setCopiedSessionId] = useState<string | null>(null);

  const [isCancelModalOpen, setIsCancelModalOpen] = useState(false);
  const [cancelReason, setCancelReason] = useState("");

  const [sessionIdToClose, setSessionIdToClose] = useState<string | null>(null);
  const [closeSessionReason, setCloseSessionReason] = useState("");

  const [isRetryModalOpen, setIsRetryModalOpen] = useState(false);
  const [retryReason, setRetryReason] = useState("");
  const [isXdrDrawerOpen, setIsXdrDrawerOpen] = useState(false);

  const fallbackAssembleAuthorization = useCallback(
    (targetRequestId: string, sessionId?: string) => {
      if (resolvedClient.assembleAuthorization) {
        return resolvedClient.assembleAuthorization(targetRequestId, sessionId);
      }
      return createApiClient({
        getCredentials: () => ({
          token: tokenRef.current,
          actorLabel: actorLabelRef.current,
        }),
        onUnauthorized,
      }).assembleAuthorization(targetRequestId, sessionId);
    },
    [onUnauthorized, resolvedClient],
  );

  const copyResetTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => {
    return () => {
      if (copyResetTimerRef.current !== null) {
        clearTimeout(copyResetTimerRef.current);
      }
    };
  }, []);

  const isAnyModalOpen =
    isCancelModalOpen || sessionIdToClose !== null || isRetryModalOpen || isXdrDrawerOpen;

  // ── Data fetching & 15s polling ─────────────────────────────────────────

  const {
    signingRequest,
    isLoading,
    isRefreshing,
    isInvalidUuid,
    isNotFound,
    errorMessage,
    autoRefreshEnabled,
    setAutoRefreshEnabled,
    refresh,
    setSigningRequest,
  } = useSigningRequest({
    requestId,
    client: resolvedClient,
    pausePolling: isAnyModalOpen,
  });

  // ── Shared action error handler ─────────────────────────────────────────

  const handleLifecycleActionError = useCallback(
    async (caughtError: unknown) => {
      if (caughtError instanceof ApiClientError && caughtError.status === 401) {
        onUnauthorized();
        return;
      }

      if (caughtError instanceof ApiClientError && caughtError.status === 410) {
        setActionErrorMessage(
          "This signing request has expired. Reloaded the latest status from the coordinator.",
        );
        await refresh();
        return;
      }

      const normalizedError = normalizeApiError(caughtError);
      setActionErrorMessage(normalizedError.userMessage);
    },
    [onUnauthorized, refresh],
  );

  // ── Actions wrapped in useAsyncAction ───────────────────────────────────

  const { execute: executeStartSession, isPending: isStartingSession } = useAsyncAction(
    useCallback(async () => {
      setActionErrorMessage(null);
      try {
        const createdSession = await resolvedClient.createSigningSession(requestId, {});
        navigate(`/requests/${requestId}/sessions/${createdSession.sessionId}`);
      } catch (caughtError) {
        await handleLifecycleActionError(caughtError);
      }
    }, [handleLifecycleActionError, navigate, requestId, resolvedClient]),
  );

  const { execute: executeCloseSession, isPending: isClosingSession } = useAsyncAction(
    useCallback(async () => {
      if (!sessionIdToClose) {
        return;
      }
      setActionErrorMessage(null);
      try {
        const trimmedReason = closeSessionReason.trim();
        await resolvedClient.closeSigningSession(
          requestId,
          sessionIdToClose,
          trimmedReason.length > 0 ? { reason: trimmedReason } : {},
        );
        setSessionIdToClose(null);
        setCloseSessionReason("");
        await refresh();
      } catch (caughtError) {
        setSessionIdToClose(null);
        await handleLifecycleActionError(caughtError);
      }
    }, [
      closeSessionReason,
      handleLifecycleActionError,
      refresh,
      requestId,
      resolvedClient,
      sessionIdToClose,
    ]),
  );

  const { execute: executeCancelRequest, isPending: isCancellingRequest } = useAsyncAction(
    useCallback(async () => {
      setActionErrorMessage(null);
      try {
        const trimmedReason = cancelReason.trim();
        const updatedRequest = await resolvedClient.cancelSigningRequest(
          requestId,
          trimmedReason.length > 0 ? { reason: trimmedReason } : {},
        );
        setSigningRequest(updatedRequest);
        setIsCancelModalOpen(false);
        setCancelReason("");
      } catch (caughtError) {
        setIsCancelModalOpen(false);
        await handleLifecycleActionError(caughtError);
      }
    }, [cancelReason, handleLifecycleActionError, requestId, resolvedClient, setSigningRequest]),
  );

  const { execute: executeRetryRequest, isPending: isRetryingRequest } = useAsyncAction(
    useCallback(async () => {
      setActionErrorMessage(null);
      try {
        const trimmedReason = retryReason.trim();
        const updatedRequest = await resolvedClient.retrySigningRequest(
          requestId,
          trimmedReason.length > 0 ? { reason: trimmedReason } : {},
        );
        setSigningRequest(updatedRequest);
        setIsRetryModalOpen(false);
        setRetryReason("");
      } catch (caughtError) {
        setIsRetryModalOpen(false);
        await handleLifecycleActionError(caughtError);
      }
    }, [handleLifecycleActionError, requestId, resolvedClient, retryReason, setSigningRequest]),
  );

  const handleCopySessionUrl = useCallback(
    async (sessionId: string) => {
      const shareUrl = buildSessionShareUrl(requestId, sessionId);
      try {
        if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
          await navigator.clipboard.writeText(shareUrl);
        }
        setCopiedSessionId(sessionId);
        if (copyResetTimerRef.current !== null) {
          clearTimeout(copyResetTimerRef.current);
        }
        copyResetTimerRef.current = setTimeout(() => {
          setCopiedSessionId(null);
        }, 2_000);
      } catch {
        // Clipboard may be unavailable in restricted contexts; ignore silently
      }
    },
    [requestId],
  );

  const formIdPrefix = useId();
  const autoRefreshCheckboxId = `${formIdPrefix}-auto-refresh`;
  const cancelReasonInputId = `${formIdPrefix}-cancel-reason`;
  const closeSessionReasonInputId = `${formIdPrefix}-close-session-reason`;
  const retryReasonInputId = `${formIdPrefix}-retry-reason`;

  // ── Recovery states: invalid UUID, 404, loading, error ──────────────────

  if (isInvalidUuid) {
    return (
      <section aria-labelledby="invalid-request-heading">
        <style>{DETAIL_PAGE_STYLES}</style>
        <div className="card detail-recovery-card">
          <span className="status-badge status-badge--danger">Invalid Request ID</span>
          <h1 id="invalid-request-heading" className="text-page-title">
            Invalid Signing Request ID
          </h1>
          <p className="text-body">
            The route parameter <code className="text-mono-code">{requestId}</code> is not a valid
            signing request UUID.
          </p>
          <div className="detail-recovery-actions">
            <Link to="/requests" className="btn btn-primary">
              Back to Signing Requests
            </Link>
          </div>
        </div>
      </section>
    );
  }

  if (isNotFound) {
    return (
      <section aria-labelledby="not-found-request-heading">
        <style>{DETAIL_PAGE_STYLES}</style>
        <div className="card detail-recovery-card">
          <span className="status-badge status-badge--muted">404 Not Found</span>
          <h1 id="not-found-request-heading" className="text-page-title">
            Signing Request Not Found
          </h1>
          <p className="text-body">
            No signing request exists with ID <code className="text-mono-code">{requestId}</code>.
          </p>
          <div className="detail-recovery-actions">
            <Link to="/requests" className="btn btn-primary">
              Back to Signing Requests
            </Link>
          </div>
        </div>
      </section>
    );
  }

  if (isLoading && !signingRequest) {
    return (
      <section aria-label="Loading signing request">
        <style>{DETAIL_PAGE_STYLES}</style>
        <div className="card detail-loading-card" aria-busy="true">
          <div className="skeleton skeleton--title" />
          <div className="skeleton skeleton--block" />
          <div className="skeleton skeleton--block" />
        </div>
      </section>
    );
  }

  if (errorMessage && !signingRequest) {
    return (
      <section aria-labelledby="error-request-heading">
        <style>{DETAIL_PAGE_STYLES}</style>
        <div className="card detail-recovery-card" role="alert">
          <span className="status-badge status-badge--danger">Load Error</span>
          <h1 id="error-request-heading" className="text-page-title">
            Unable to Load Signing Request
          </h1>
          <p className="text-body">{errorMessage}</p>
          <div className="detail-recovery-actions">
            <button type="button" className="btn btn-primary" onClick={() => void refresh()}>
              Retry
            </button>
            <Link to="/requests" className="btn btn-secondary">
              Back to Signing Requests
            </Link>
          </div>
        </div>
      </section>
    );
  }

  if (!signingRequest) {
    return null;
  }

  // ── Derived lifecycle flags ─────────────────────────────────────────────

  const isLedgerExpired =
    rpcLatestLedger !== null && rpcLatestLedger >= signingRequest.minExpirationLedger;

  const canStartSession =
    SESSION_OPENABLE_STATUSES.has(signingRequest.status) &&
    !isLedgerExpired &&
    !isNodeDegraded &&
    !isStartingSession;

  const canCancelRequest = CANCELLABLE_STATUSES.has(signingRequest.status) && !isCancellingRequest;

  const isReadyToExecute = signingRequest.status === "READY";
  const canCloneRequest = CLONABLE_STATUSES.has(signingRequest.status) || isLedgerExpired;

  function handleCloneRequest() {
    if (!signingRequest) {
      return;
    }
    setDraft({
      smartAccountId: signingRequest.smartAccountId,
      title: signingRequest.title,
      description: signingRequest.description ?? "",
      requiredThreshold: signingRequest.requiredThreshold,
      contextRuleIds: signingRequest.entries[0]?.contextRuleIds ?? [],
      hostFunctionXdr: signingRequest.hostFunctionXdr,
      authEntryXdrs: signingRequest.entries.map((entryItem) => entryItem.unsignedEntryXdr),
      participants: mapParticipantsToDraftPayload(signingRequest.participants),
    });
    navigate("/requests/new");
  }

  return (
    <section aria-labelledby="signing-request-detail-heading">
      <style>{DETAIL_PAGE_STYLES}</style>

      {/* ── Confirmation Modals ── */}
      <ConfirmModal
        isOpen={isCancelModalOpen}
        title="Cancel Signing Request"
        confirmLabel="Cancel Signing Request"
        cancelLabel="Keep Request"
        confirmVariant="danger"
        isConfirming={isCancellingRequest}
        preventClose={isCancellingRequest}
        onClose={() => {
          setIsCancelModalOpen(false);
          setCancelReason("");
        }}
        onConfirm={() => void executeCancelRequest()}
      >
        <p className="text-body">
          Cancelling this signing request permanently stops signature collection and closes active
          signing sessions.
        </p>
        <div className="field">
          <label htmlFor={cancelReasonInputId} className="field-label">
            Cancellation Reason (Optional)
          </label>
          <input
            id={cancelReasonInputId}
            type="text"
            className="input"
            value={cancelReason}
            disabled={isCancellingRequest}
            placeholder="Superseded by updated proposal"
            onChange={(changeEvent) => setCancelReason(changeEvent.target.value)}
          />
        </div>
      </ConfirmModal>

      <ConfirmModal
        isOpen={sessionIdToClose !== null}
        title="Revoke Signing Session"
        confirmLabel="Revoke Session"
        cancelLabel="Keep Active"
        confirmVariant="danger"
        isConfirming={isClosingSession}
        preventClose={isClosingSession}
        onClose={() => {
          setSessionIdToClose(null);
          setCloseSessionReason("");
        }}
        onConfirm={() => void executeCloseSession()}
      >
        <p className="text-body">
          Revoking this session closes the co-signer deep link immediately. Already verified
          signatures remain recorded on the request.
        </p>
        <div className="field">
          <label htmlFor={closeSessionReasonInputId} className="field-label">
            Revocation Reason (Optional)
          </label>
          <input
            id={closeSessionReasonInputId}
            type="text"
            className="input"
            value={closeSessionReason}
            disabled={isClosingSession}
            placeholder="Session link rotated"
            onChange={(changeEvent) => setCloseSessionReason(changeEvent.target.value)}
          />
        </div>
      </ConfirmModal>

      <ConfirmModal
        isOpen={isRetryModalOpen}
        title="Reopen Failed Request"
        confirmLabel="Reopen Failed Request"
        cancelLabel="Cancel"
        confirmVariant="primary"
        isConfirming={isRetryingRequest}
        preventClose={isRetryingRequest}
        onClose={() => {
          setIsRetryModalOpen(false);
          setRetryReason("");
        }}
        onConfirm={() => void executeRetryRequest()}
      >
        <p className="text-body">
          Reopening this failed request returns it to an active state so operators can re-assemble,
          re-simulate, and broadcast the outer transaction again.
        </p>
        <div className="field">
          <label htmlFor={retryReasonInputId} className="field-label">
            Retry Note (Optional)
          </label>
          <input
            id={retryReasonInputId}
            type="text"
            className="input"
            value={retryReason}
            disabled={isRetryingRequest}
            placeholder="Retrying after transient RPC timeout"
            onChange={(changeEvent) => setRetryReason(changeEvent.target.value)}
          />
        </div>
      </ConfirmModal>

      {/* ── Page Header ── */}
      <header className="detail-page-header">
        <div className="detail-title-block">
          <div className="detail-badges-row">
            <StatusBadge status={signingRequest.status} />
            <CountdownLedgerChip
              minExpirationLedger={signingRequest.minExpirationLedger}
              rpcLatestLedger={rpcLatestLedger}
            />
          </div>
          <h1 id="signing-request-detail-heading" className="text-page-title">
            {signingRequest.title}
          </h1>
          {signingRequest.description && (
            <p className="text-body detail-description">{signingRequest.description}</p>
          )}
        </div>

        <div className="detail-refresh-controls">
          <label htmlFor={autoRefreshCheckboxId} className="checkbox-label text-meta">
            <input
              id={autoRefreshCheckboxId}
              type="checkbox"
              checked={autoRefreshEnabled}
              onChange={(changeEvent) => setAutoRefreshEnabled(changeEvent.target.checked)}
            />
            Auto-refresh (15s)
          </label>
          <button
            type="button"
            className="btn btn-secondary"
            onClick={() => void refresh()}
            disabled={isRefreshing}
          >
            {isRefreshing ? "Refreshing…" : "Refresh"}
          </button>
        </div>
      </header>

      {/* ── Sub-navigation ── */}
      <nav className="detail-subnav" aria-label="Signing request sections">
        <button
          type="button"
          className={`detail-subnav-item ${activeTab === "overview" ? "detail-subnav-item--active" : ""}`}
          onClick={() => setActiveTab("overview")}
        >
          Overview &amp; Signers
        </button>
        <button
          type="button"
          className={`detail-subnav-item ${activeTab === "authEntries" ? "detail-subnav-item--active" : ""}`}
          onClick={() => setActiveTab("authEntries")}
        >
          Auth Entries ({signingRequest.entries.length})
        </button>
        <Link to={`/requests/${requestId}/execute`} className="detail-subnav-item">
          Assemble &amp; Execute
        </Link>
        <Link to={`/requests/${requestId}/audit`} className="detail-subnav-item">
          Audit Trail
        </Link>
      </nav>

      {/* ── Guard & Lifecycle Banners ── */}
      <div className="detail-banners">
        <MutationWarningBanner
          isWalletMutation={signingRequest.isWalletMutation}
          walletMutationFunctions={signingRequest.walletMutationFunctions}
        />

        {signingRequest.status === "FAILED" && (
          <div className="banner banner--danger detail-lifecycle-banner" role="alert">
            <div>
              <strong>Submission Failed</strong>
              <p className="detail-banner-text">
                The outer transaction attempt failed. Review the error and reopen the request to
                retry submission.
              </p>
            </div>
            <button
              type="button"
              className="btn btn-primary"
              onClick={() => setIsRetryModalOpen(true)}
              disabled={isRetryingRequest}
            >
              Reopen Failed Request
            </button>
          </div>
        )}

        {(signingRequest.status === "EXPIRED" ||
          (isLedgerExpired &&
            signingRequest.status !== "EXECUTED" &&
            signingRequest.status !== "CANCELLED" &&
            signingRequest.status !== "INVALIDATED")) && (
          <div className="banner banner--danger detail-lifecycle-banner" role="alert">
            <div>
              <strong>Authorization Expired</strong>
              <p className="detail-banner-text">
                Ledger #{signingRequest.minExpirationLedger} has passed. New signatures and sessions
                are disabled for this request.
              </p>
            </div>
          </div>
        )}

        {signingRequest.status === "INVALIDATED" && (
          <div className="banner banner--danger detail-lifecycle-banner" role="alert">
            <div>
              <strong>Request Invalidated</strong>
              <p className="detail-banner-text">
                This signing request was invalidated (for example due to SmartAccount WASM or
                context drift) and can no longer be executed.
              </p>
            </div>
          </div>
        )}

        {signingRequest.status === "CANCELLED" && (
          <div className="banner banner--warn detail-lifecycle-banner" role="status">
            <div>
              <strong>Request Cancelled</strong>
              <p className="detail-banner-text">
                This signing request was cancelled by an operator and is now terminal.
              </p>
            </div>
          </div>
        )}

        {actionErrorMessage && (
          <div className="banner banner--danger detail-lifecycle-banner" role="alert">
            <div>
              <strong>Action Failed</strong>
              <p className="detail-banner-text">{actionErrorMessage}</p>
            </div>
          </div>
        )}
      </div>

      {/* ── Primary 8/4 Workspace ── */}
      <SlideOverDrawer
        isOpen={isXdrDrawerOpen}
        title="Inspect Full XDR & Authorization Entries"
        onClose={() => setIsXdrDrawerOpen(false)}
      >
        <AuthEntryInspector
          signingRequestId={signingRequest.id}
          status={signingRequest.status}
          requiredThreshold={signingRequest.requiredThreshold}
          verifiedSignatureCount={signingRequest.verifiedSignatureCount}
          minExpirationLedger={signingRequest.minExpirationLedger}
          rpcLatestLedger={rpcLatestLedger}
          frozenContextHash={signingRequest.frozenContextHash}
          hostFunctionXdr={signingRequest.hostFunctionXdr}
          invocationSummary={signingRequest.invocationSummary}
          entries={signingRequest.entries}
          sessions={signingRequest.sessions}
          assembleAuthorization={fallbackAssembleAuthorization}
          onRefreshRequest={refresh}
          onUnauthorized={onUnauthorized}
        />
      </SlideOverDrawer>

      <div className="detail-workspace-grid">
        <div className="detail-main-column">
          {activeTab === "overview" ? (
            <>
              <div className="detail-overview-toolbar">
                <button
                  type="button"
                  className="btn btn-secondary"
                  onClick={() => setIsXdrDrawerOpen(true)}
                >
                  Inspect Full XDR
                </button>
              </div>

              <SignerProgressList
                requiredThreshold={signingRequest.requiredThreshold}
                verifiedSignatureCount={signingRequest.verifiedSignatureCount}
                participants={signingRequest.participants}
                entries={signingRequest.entries}
                collectedSignatures={signingRequest.collectedSignatures}
              />

              <FrozenContextCard
                smartAccountId={signingRequest.smartAccountId}
                smartAccountContractId={signingRequest.smartAccountContractId}
                frozenContextHash={signingRequest.frozenContextHash}
                frozenContextJson={signingRequest.frozenContextJson}
                entries={signingRequest.entries}
              />
            </>
          ) : (
            <AuthEntryInspector
              signingRequestId={signingRequest.id}
              status={signingRequest.status}
              requiredThreshold={signingRequest.requiredThreshold}
              verifiedSignatureCount={signingRequest.verifiedSignatureCount}
              minExpirationLedger={signingRequest.minExpirationLedger}
              rpcLatestLedger={rpcLatestLedger}
              frozenContextHash={signingRequest.frozenContextHash}
              hostFunctionXdr={signingRequest.hostFunctionXdr}
              invocationSummary={signingRequest.invocationSummary}
              entries={signingRequest.entries}
              sessions={signingRequest.sessions}
              assembleAuthorization={fallbackAssembleAuthorization}
              onRefreshRequest={refresh}
              onUnauthorized={onUnauthorized}
            />
          )}
        </div>

        <aside className="detail-rail-column" aria-label="Coordination actions and sessions">
          {/* ── Actions Card ── */}
          <section className="card detail-rail-card" aria-labelledby="actions-heading">
            <h2 id="actions-heading" className="text-section-title">
              Coordination Actions
            </h2>

            <div className="detail-action-stack">
              <button
                type="button"
                className="btn btn-primary touch-target detail-full-btn"
                onClick={() => void executeStartSession()}
                disabled={!canStartSession}
                aria-busy={isStartingSession}
              >
                {isStartingSession && <span className="btn-spinner" aria-hidden="true" />}
                <span>Start / Open Signing Session</span>
              </button>

              <Link
                to={`/requests/${requestId}/execute`}
                className={`btn touch-target detail-full-btn ${
                  isReadyToExecute ? "btn-primary" : "btn-secondary"
                }`}
              >
                Proceed to Assemble &amp; Execute
              </Link>

              {canCancelRequest && (
                <button
                  type="button"
                  className="btn btn-danger touch-target detail-full-btn"
                  onClick={() => setIsCancelModalOpen(true)}
                  disabled={isCancellingRequest}
                >
                  Cancel Request
                </button>
              )}

              {canCloneRequest && (
                <button
                  type="button"
                  className="btn btn-secondary touch-target detail-full-btn"
                  onClick={handleCloneRequest}
                >
                  Clone as New Request
                </button>
              )}
            </div>
          </section>

          {/* ── Sessions Panel ── */}
          <section className="card detail-rail-card" aria-labelledby="sessions-heading">
            <div className="detail-sessions-header">
              <h2 id="sessions-heading" className="text-section-title">
                Signing Sessions ({signingRequest.sessions.length})
              </h2>
            </div>

            {signingRequest.sessions.length === 0 ? (
              <p className="text-meta">
                No signing sessions opened yet. Start a session to share a co-signer link.
              </p>
            ) : (
              <ul className="detail-sessions-list">
                {signingRequest.sessions.map((sessionItem) => (
                  <li key={sessionItem.id} className="detail-session-item">
                    <div className="detail-session-top">
                      <Link
                        to={`/requests/${requestId}/sessions/${sessionItem.id}`}
                        className="text-mono-code detail-session-id-link"
                        title={sessionItem.id}
                      >
                        {truncateMiddle(sessionItem.id, 8, 4)}
                      </Link>
                      <span className={SESSION_BADGE_CLASS_BY_STATUS[sessionItem.status]}>
                        {sessionItem.status}
                      </span>
                    </div>

                    <div className="text-meta detail-session-meta">
                      <span>By {sessionItem.createdBy ?? "Unknown"}</span>
                      <span>•</span>
                      <span>{formatTimestamp(sessionItem.createdAt)}</span>
                    </div>

                    <div className="detail-session-actions">
                      <button
                        type="button"
                        className="btn btn-secondary detail-session-btn"
                        onClick={() => void handleCopySessionUrl(sessionItem.id)}
                      >
                        {copiedSessionId === sessionItem.id ? "Link Copied" : "Copy Share Link"}
                      </button>

                      {sessionItem.status === "ACTIVE" && (
                        <button
                          type="button"
                          className="btn btn-danger detail-session-btn"
                          onClick={() => setSessionIdToClose(sessionItem.id)}
                          disabled={isClosingSession}
                        >
                          Revoke Session
                        </button>
                      )}
                    </div>
                  </li>
                ))}
              </ul>
            )}

            <div className="detail-request-id-footer">
              <span className="text-meta">Request ID:</span>
              <CopyableIdentifier value={signingRequest.id} kind="hash" truncate />
            </div>
          </section>
        </aside>
      </div>
    </section>
  );
}

// ── Styles ────────────────────────────────────────────────────────────────────

const DETAIL_PAGE_STYLES = `
.detail-page-header {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: var(--space-4);
  margin-bottom: var(--space-4);
  flex-wrap: wrap;
}

.detail-title-block {
  display: flex;
  flex-direction: column;
  gap: var(--space-2);
  min-width: 0;
  flex: 1;
}

.detail-badges-row {
  display: flex;
  align-items: center;
  gap: var(--space-2);
  flex-wrap: wrap;
}

.detail-description {
  margin: 0;
  color: var(--text-secondary);
}

.detail-refresh-controls {
  display: flex;
  align-items: center;
  gap: var(--space-3);
  flex-shrink: 0;
}

.detail-subnav {
  display: flex;
  align-items: center;
  gap: var(--space-2);
  border-bottom: 1px solid var(--border-default);
  margin-bottom: var(--space-5);
  overflow-x: auto;
}

.detail-subnav-item {
  padding: var(--space-2) var(--space-3);
  font-size: var(--text-body-size);
  font-weight: 500;
  color: var(--text-secondary);
  background: transparent;
  border: none;
  border-bottom: 2px solid transparent;
  cursor: pointer;
  text-decoration: none;
  white-space: nowrap;
}

.detail-subnav-item:hover {
  color: var(--text-primary);
}

.detail-subnav-item--active {
  color: var(--brand-primary);
  border-bottom-color: var(--brand-primary);
}

.detail-banners {
  display: flex;
  flex-direction: column;
  gap: var(--space-3);
  margin-bottom: var(--space-5);
}

.detail-lifecycle-banner {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--space-4);
  flex-wrap: wrap;
}

.detail-banner-text {
  margin: var(--space-1) 0 0;
}

.detail-workspace-grid {
  display: grid;
  grid-template-columns: minmax(0, 8fr) minmax(280px, 4fr);
  gap: var(--space-6);
  align-items: start;
}

.detail-main-column,
.detail-rail-column {
  display: flex;
  flex-direction: column;
  gap: var(--space-5);
  min-width: 0;
}

.detail-overview-toolbar {
  display: flex;
  justify-content: flex-end;
}

.detail-rail-card {
  display: flex;
  flex-direction: column;
  gap: var(--space-4);
}

.detail-action-stack {
  display: flex;
  flex-direction: column;
  gap: var(--space-2);
}

.detail-full-btn {
  width: 100%;
  justify-content: center;
}

.detail-sessions-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--space-2);
}

.detail-sessions-list {
  list-style: none;
  margin: 0;
  padding: 0;
  display: flex;
  flex-direction: column;
  gap: var(--space-3);
}

.detail-session-item {
  border: 1px solid var(--border-default);
  border-radius: var(--radius-control);
  padding: var(--space-3);
  display: flex;
  flex-direction: column;
  gap: var(--space-2);
}

.detail-session-top {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--space-2);
}

.detail-session-id-link {
  color: var(--brand-primary);
  text-decoration: none;
  font-weight: 500;
}

.detail-session-id-link:hover {
  text-decoration: underline;
}

.detail-session-meta {
  display: flex;
  align-items: center;
  gap: var(--space-2);
  flex-wrap: wrap;
}

.detail-session-actions {
  display: flex;
  align-items: center;
  gap: var(--space-2);
  flex-wrap: wrap;
}

.detail-session-btn {
  padding: var(--space-1) var(--space-2);
  font-size: var(--text-meta-size);
}

.detail-request-id-footer {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--space-2);
  padding-top: var(--space-3);
  border-top: 1px solid var(--border-default);
  flex-wrap: wrap;
}

.detail-auth-entries-section {
  display: flex;
  flex-direction: column;
  gap: var(--space-4);
}

.detail-entry-xdr-card {
  display: flex;
  flex-direction: column;
  gap: var(--space-2);
  padding-top: var(--space-3);
  border-top: 1px solid var(--border-default);
}

.detail-recovery-card {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: var(--space-3);
  max-width: 560px;
}

.detail-recovery-actions {
  display: flex;
  gap: var(--space-3);
  flex-wrap: wrap;
}

.detail-loading-card {
  display: flex;
  flex-direction: column;
  gap: var(--space-4);
}

.skeleton--title {
  height: 32px;
  width: 60%;
  border-radius: var(--radius-control);
  background-color: var(--bg-subtle);
}

.skeleton--block {
  height: 160px;
  width: 100%;
  border-radius: var(--radius-control);
  background-color: var(--bg-subtle);
}

.card {
  background-color: var(--bg-surface);
  border: 1px solid var(--border-default);
  border-radius: var(--radius-card);
  padding: var(--space-5);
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

.checkbox-label {
  display: inline-flex;
  align-items: center;
  gap: var(--space-2);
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

.btn:disabled {
  opacity: 0.5;
  cursor: not-allowed;
}

.btn-primary {
  background-color: var(--brand-primary);
  color: #fff;
}

.btn-primary:hover:not(:disabled) {
  background-color: var(--brand-hover);
}

.btn-secondary {
  background-color: var(--bg-subtle);
  color: var(--text-primary);
  border: 1px solid var(--border-default);
}

.btn-danger {
  background-color: var(--danger-primary);
  color: #fff;
}

.btn-danger:hover:not(:disabled) {
  background-color: var(--danger-hover);
}

.touch-target {
  min-height: 44px;
}

@media (max-width: 1023px) {
  .detail-workspace-grid {
    grid-template-columns: minmax(0, 1fr);
  }
}
`;
