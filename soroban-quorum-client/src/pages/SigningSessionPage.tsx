import { useEffect, useMemo, useRef, useState } from "react";
import { Link, useParams } from "react-router-dom";
import { CountdownLedgerChip } from "../components/domain/CountdownLedgerChip";
import { DelegatedSigningPanel } from "../components/domain/DelegatedSigningPanel";
import { Ed25519SigningPanel } from "../components/domain/Ed25519SigningPanel";
import { FrozenContextCard } from "../components/domain/FrozenContextCard";
import { MutationWarningBanner } from "../components/domain/MutationWarningBanner";
import { SignerProgressList } from "../components/domain/SignerProgressList";
import { StatusBadge } from "../components/domain/StatusBadge";
import { WebAuthnSigningPanel } from "../components/domain/WebAuthnSigningPanel";
import { useNodeStatus } from "../context/NodeStatusContext";
import { useOperatorAuth } from "../context/OperatorAuthContext";
import { useSigningRequest } from "../hooks/useSigningRequest";
import { createApiClient } from "../services/api";
import type {
  PublicRuntimeConfigDto,
  SigningRequestDetailDto,
  SigningRequestStatus,
  SigningSessionStatus,
  SubmitSignaturePayload,
} from "../types/api";
import { formatTimestamp, truncateMiddle } from "../utils/formatting";
import { isValidUuid } from "../utils/validation";

export interface SigningSessionClient {
  getSigningRequest: (signingRequestId: string) => Promise<SigningRequestDetailDto>;
  submitSignature: (
    signingRequestId: string,
    payload: SubmitSignaturePayload,
  ) => Promise<SigningRequestDetailDto>;
  getPublicConfig?: () => Promise<PublicRuntimeConfigDto>;
}

export interface SigningSessionPageProps {
  client?: SigningSessionClient;
}

type SignerAdapterTab = "ed25519" | "webauthn" | "delegated";

const SESSION_BADGE_CLASS_BY_STATUS: Record<SigningSessionStatus, string> = {
  ACTIVE: "status-badge status-badge--info",
  COMPLETED: "status-badge status-badge--ready",
  EXPIRED: "status-badge status-badge--danger",
  CLOSED: "status-badge status-badge--muted",
};

const SIGNABLE_REQUEST_STATUSES: ReadonlySet<SigningRequestStatus> = new Set(["OPEN", "READY"]);

export function SigningSessionPage({ client }: SigningSessionPageProps) {
  const { requestId = "", sessionId = "" } = useParams();
  const { rpcLatestLedger, isNodeDegraded } = useNodeStatus();
  const { token, actorLabel, onUnauthorized } = useOperatorAuth();

  const tokenRef = useRef(token);
  const actorLabelRef = useRef(actorLabel);
  tokenRef.current = token;
  actorLabelRef.current = actorLabel;

  const resolvedClient = useMemo((): SigningSessionClient => {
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

  const [selectedAdapterTab, setSelectedAdapterTab] = useState<SignerAdapterTab>("ed25519");
  const [webauthnRpId, setWebauthnRpId] = useState<string | undefined>(undefined);

  useEffect(() => {
    let isCancelled = false;
    async function loadWebAuthnConfig() {
      if (!resolvedClient.getPublicConfig) {
        return;
      }
      try {
        const publicConfig = await resolvedClient.getPublicConfig();
        if (!isCancelled && publicConfig?.webauthnRpId) {
          setWebauthnRpId(publicConfig.webauthnRpId);
        }
      } catch {
        // Optional config hint; browser defaults rpId to current origin hostname
      }
    }
    void loadWebAuthnConfig();
    return () => {
      isCancelled = true;
    };
  }, [resolvedClient]);

  const isRequestIdValidUuid = isValidUuid(requestId);
  const isSessionIdValidUuid = isValidUuid(sessionId);
  const areRouteParamsValid = isRequestIdValidUuid && isSessionIdValidUuid;

  const {
    signingRequest,
    isLoading,
    isInvalidUuid,
    isNotFound,
    errorMessage,
    refresh,
    setSigningRequest,
  } = useSigningRequest({
    requestId: areRouteParamsValid ? requestId : "",
    client: resolvedClient,
  });

  // ── Recovery states ─────────────────────────────────────────────────────

  if (!areRouteParamsValid || isInvalidUuid) {
    return (
      <section aria-labelledby="invalid-session-heading">
        <style>{SIGNING_SESSION_PAGE_STYLES}</style>
        <div className="card session-recovery-card">
          <span className="status-badge status-badge--danger">Invalid Session Route</span>
          <h1 id="invalid-session-heading" className="text-page-title">
            Invalid Signing Session ID
          </h1>
          <p className="text-body">
            The route parameters (<code className="text-mono-code">{requestId}</code> /{" "}
            <code className="text-mono-code">{sessionId}</code>) must be valid UUIDs.
          </p>
          <div className="session-recovery-actions">
            {isRequestIdValidUuid && (
              <Link to={`/requests/${requestId}`} className="btn btn-primary">
                Back to Signing Request
              </Link>
            )}
            <Link to="/requests" className="btn btn-secondary">
              Back to Signing Requests
            </Link>
          </div>
        </div>
      </section>
    );
  }

  if (isNotFound) {
    return (
      <section aria-labelledby="not-found-session-heading">
        <style>{SIGNING_SESSION_PAGE_STYLES}</style>
        <div className="card session-recovery-card">
          <span className="status-badge status-badge--muted">404 Not Found</span>
          <h1 id="not-found-session-heading" className="text-page-title">
            Signing Request Not Found
          </h1>
          <p className="text-body">
            No signing request exists with ID <code className="text-mono-code">{requestId}</code>.
          </p>
          <Link to="/requests" className="btn btn-primary">
            Back to Signing Requests
          </Link>
        </div>
      </section>
    );
  }

  if (isLoading && !signingRequest) {
    return (
      <section aria-label="Loading signing session">
        <style>{SIGNING_SESSION_PAGE_STYLES}</style>
        <div className="card session-loading-card" aria-busy="true">
          <div className="skeleton skeleton--title" />
          <div className="skeleton skeleton--block" />
        </div>
      </section>
    );
  }

  if (errorMessage && !signingRequest) {
    return (
      <section aria-labelledby="error-session-heading">
        <style>{SIGNING_SESSION_PAGE_STYLES}</style>
        <div className="card session-recovery-card" role="alert">
          <span className="status-badge status-badge--danger">Load Error</span>
          <h1 id="error-session-heading" className="text-page-title">
            Unable to Load Signing Session
          </h1>
          <p className="text-body">{errorMessage}</p>
          <div className="session-recovery-actions">
            <button type="button" className="btn btn-primary" onClick={() => void refresh()}>
              Retry
            </button>
            <Link to={`/requests/${requestId}`} className="btn btn-secondary">
              Back to Request
            </Link>
          </div>
        </div>
      </section>
    );
  }

  if (!signingRequest) {
    return null;
  }

  const activeSession =
    signingRequest.sessions.find((sessionItem) => sessionItem.id === sessionId) ?? null;

  if (!activeSession) {
    return (
      <section aria-labelledby="missing-session-heading">
        <style>{SIGNING_SESSION_PAGE_STYLES}</style>
        <div className="card session-recovery-card">
          <span className="status-badge status-badge--muted">404 Not Found</span>
          <h1 id="missing-session-heading" className="text-page-title">
            Signing Session Not Found
          </h1>
          <p className="text-body">
            Session <code className="text-mono-code">{sessionId}</code> does not exist on this
            signing request.
          </p>
          <Link to={`/requests/${requestId}`} className="btn btn-primary">
            Back to Signing Request
          </Link>
        </div>
      </section>
    );
  }

  const isLedgerExpired =
    rpcLatestLedger !== null && rpcLatestLedger >= signingRequest.minExpirationLedger;
  const isSessionActive = activeSession.status === "ACTIVE";
  const isRequestSignable = SIGNABLE_REQUEST_STATUSES.has(signingRequest.status);
  const isSigningDisabled =
    !isSessionActive || !isRequestSignable || isLedgerExpired || isNodeDegraded;

  return (
    <section aria-labelledby="signing-session-heading">
      <style>{SIGNING_SESSION_PAGE_STYLES}</style>

      <header className="session-page-header">
        <div className="session-title-block">
          <div className="session-badges-row">
            <span className={SESSION_BADGE_CLASS_BY_STATUS[activeSession.status]}>
              Session: {activeSession.status}
            </span>
            <StatusBadge status={signingRequest.status} />
            <CountdownLedgerChip
              minExpirationLedger={signingRequest.minExpirationLedger}
              rpcLatestLedger={rpcLatestLedger}
            />
          </div>
          <h1 id="signing-session-heading" className="text-page-title">
            {signingRequest.title}
          </h1>
          <p className="text-meta session-meta-line">
            Session <code className="text-mono-code">{truncateMiddle(activeSession.id, 8, 4)}</code>{" "}
            • Created {formatTimestamp(activeSession.createdAt)}
          </p>
        </div>

        <Link to={`/requests/${requestId}`} className="btn btn-secondary">
          Back to Request Workspace
        </Link>
      </header>

      <div className="session-banners">
        <MutationWarningBanner
          isWalletMutation={signingRequest.isWalletMutation}
          walletMutationFunctions={signingRequest.walletMutationFunctions}
        />

        {!isSessionActive && (
          <div className="banner banner--warn" role="alert">
            <strong>Signing Session Locked ({activeSession.status})</strong>
            <p className="session-banner-text">
              This signing session is {activeSession.status.toLowerCase()} and no longer accepts new
              signatures. Return to the request workspace to open a new active session.
            </p>
          </div>
        )}

        {isSessionActive && (!isRequestSignable || isLedgerExpired) && (
          <div className="banner banner--danger" role="alert">
            <strong>Signatures Closed</strong>
            <p className="session-banner-text">
              This signing request is{" "}
              {isLedgerExpired ? "expired" : signingRequest.status.toLowerCase()} and no longer
              accepts new signatures.
            </p>
          </div>
        )}

        {isNodeDegraded && (
          <div className="banner banner--danger" role="alert">
            <strong>Coordinator Node Degraded</strong>
            <p className="session-banner-text">
              Signature submission is disabled until Soroban RPC readiness recovers.
            </p>
          </div>
        )}
      </div>

      <div className="session-workspace-grid">
        <div className="session-main-column">
          <section className="card session-signer-card" aria-labelledby="submit-signature-heading">
            <div className="session-signer-header">
              <h2 id="submit-signature-heading" className="text-section-title">
                Submit Co-Signer Signature
              </h2>
              <div className="session-adapter-tabs" role="tablist" aria-label="Signing methods">
                <button
                  type="button"
                  role="tab"
                  aria-selected={selectedAdapterTab === "ed25519"}
                  className={`session-adapter-tab ${
                    selectedAdapterTab === "ed25519" ? "session-adapter-tab--active" : ""
                  }`}
                  onClick={() => setSelectedAdapterTab("ed25519")}
                >
                  Ed25519 External
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={selectedAdapterTab === "webauthn"}
                  className={`session-adapter-tab ${
                    selectedAdapterTab === "webauthn" ? "session-adapter-tab--active" : ""
                  }`}
                  onClick={() => setSelectedAdapterTab("webauthn")}
                >
                  WebAuthn Passkey
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={selectedAdapterTab === "delegated"}
                  className={`session-adapter-tab ${
                    selectedAdapterTab === "delegated" ? "session-adapter-tab--active" : ""
                  }`}
                  onClick={() => setSelectedAdapterTab("delegated")}
                >
                  Delegated Account
                </button>
              </div>
            </div>

            {selectedAdapterTab === "ed25519" && (
              <Ed25519SigningPanel
                signingRequestId={signingRequest.id}
                sessionId={activeSession.id}
                frozenContextHash={signingRequest.frozenContextHash}
                authDigestScheme={signingRequest.frozenContextJson.authDigestScheme}
                participants={signingRequest.participants}
                entries={signingRequest.entries}
                isSigningDisabled={isSigningDisabled}
                submitSignature={resolvedClient.submitSignature}
                onSignatureSubmitted={setSigningRequest}
                onRefreshRequest={refresh}
                onUnauthorized={onUnauthorized}
              />
            )}

            {selectedAdapterTab === "webauthn" && (
              <WebAuthnSigningPanel
                signingRequestId={signingRequest.id}
                sessionId={activeSession.id}
                frozenContextHash={signingRequest.frozenContextHash}
                authDigestScheme={signingRequest.frozenContextJson.authDigestScheme}
                webauthnRpId={webauthnRpId}
                participants={signingRequest.participants}
                entries={signingRequest.entries}
                isSigningDisabled={isSigningDisabled}
                submitSignature={resolvedClient.submitSignature}
                onSignatureSubmitted={setSigningRequest}
                onRefreshRequest={refresh}
                onUnauthorized={onUnauthorized}
              />
            )}

            {selectedAdapterTab === "delegated" && (
              <DelegatedSigningPanel
                signingRequestId={signingRequest.id}
                sessionId={activeSession.id}
                frozenContextHash={signingRequest.frozenContextHash}
                participants={signingRequest.participants}
                entries={signingRequest.entries}
                isSigningDisabled={isSigningDisabled}
                submitSignature={resolvedClient.submitSignature}
                onSignatureSubmitted={setSigningRequest}
                onRefreshRequest={refresh}
                onUnauthorized={onUnauthorized}
              />
            )}
          </section>

          <FrozenContextCard
            smartAccountId={signingRequest.smartAccountId}
            smartAccountContractId={signingRequest.smartAccountContractId}
            frozenContextHash={signingRequest.frozenContextHash}
            frozenContextJson={signingRequest.frozenContextJson}
            entries={signingRequest.entries}
          />
        </div>

        <aside className="session-rail-column" aria-label="Quorum progress">
          <SignerProgressList
            requiredThreshold={signingRequest.requiredThreshold}
            verifiedSignatureCount={signingRequest.verifiedSignatureCount}
            participants={signingRequest.participants}
            entries={signingRequest.entries}
            collectedSignatures={signingRequest.collectedSignatures}
          />
        </aside>
      </div>
    </section>
  );
}

const SIGNING_SESSION_PAGE_STYLES = `
.session-page-header {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: var(--space-4);
  margin-bottom: var(--space-4);
  flex-wrap: wrap;
}

.session-title-block {
  display: flex;
  flex-direction: column;
  gap: var(--space-2);
  min-width: 0;
  flex: 1;
}

.session-badges-row {
  display: flex;
  align-items: center;
  gap: var(--space-2);
  flex-wrap: wrap;
}

.session-meta-line {
  margin: 0;
  color: var(--text-secondary);
}

.session-banners {
  display: flex;
  flex-direction: column;
  gap: var(--space-3);
  margin-bottom: var(--space-5);
}

.session-banner-text {
  margin: var(--space-1) 0 0;
}

.session-workspace-grid {
  display: grid;
  grid-template-columns: minmax(0, 7fr) minmax(280px, 5fr);
  gap: var(--space-6);
  align-items: start;
}

.session-main-column,
.session-rail-column {
  display: flex;
  flex-direction: column;
  gap: var(--space-5);
  min-width: 0;
}

.session-signer-card {
  display: flex;
  flex-direction: column;
  gap: var(--space-4);
}

.session-signer-header {
  display: flex;
  flex-direction: column;
  gap: var(--space-3);
}

.session-adapter-tabs {
  display: flex;
  align-items: center;
  gap: var(--space-2);
  flex-wrap: wrap;
}

.session-adapter-tab {
  padding: var(--space-1) var(--space-3);
  border: 1px solid var(--border-default);
  border-radius: var(--radius-control);
  background-color: var(--bg-subtle);
  color: var(--text-secondary);
  font-size: var(--text-meta-size);
  font-weight: 500;
  cursor: pointer;
}

.session-adapter-tab--active {
  background-color: var(--brand-primary);
  border-color: var(--brand-primary);
  color: #fff;
}

.session-placeholder-panel {
  padding: var(--space-4);
  background-color: var(--bg-subtle);
  border: 1px solid var(--border-default);
  border-radius: var(--radius-control);
}

.session-recovery-card {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: var(--space-3);
  max-width: 560px;
}

.session-recovery-actions {
  display: flex;
  gap: var(--space-3);
  flex-wrap: wrap;
}

.session-loading-card {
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

.field-hint {
  margin: 0;
}

.field-error {
  margin: 0;
  color: var(--status-danger-fg);
  font-size: var(--text-meta-size);
}

.select,
.textarea {
  padding: var(--space-2) var(--space-3);
  border: 1px solid var(--border-strong);
  border-radius: var(--radius-control);
  background-color: var(--bg-surface);
  color: var(--text-primary);
  font-size: var(--text-body-size);
  line-height: var(--text-body-line);
  width: 100%;
}

.select {
  min-height: 40px;
}

.textarea--mono {
  font-family: var(--font-mono);
  font-size: var(--text-mono-code-size);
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
}

.btn:disabled {
  opacity: 0.5;
  cursor: not-allowed;
}

.btn-primary {
  background-color: var(--brand-primary);
  color: #fff;
}

.btn-secondary {
  background-color: var(--bg-subtle);
  color: var(--text-primary);
  border: 1px solid var(--border-default);
}

.touch-target {
  min-height: 44px;
}

@media (max-width: 1023px) {
  .session-workspace-grid {
    grid-template-columns: minmax(0, 1fr);
  }
}
`;
