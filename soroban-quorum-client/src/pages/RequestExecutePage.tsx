import { useCallback, useEffect, useId, useMemo, useRef, useState, type FormEvent } from "react";
import { Link, useParams } from "react-router-dom";
import { CopyableIdentifier } from "../components/domain/CopyableIdentifier";
import { CountdownLedgerChip } from "../components/domain/CountdownLedgerChip";
import { MutationWarningBanner } from "../components/domain/MutationWarningBanner";
import { StatusBadge } from "../components/domain/StatusBadge";
import { XdrViewer } from "../components/domain/XdrViewer";
import { ConfirmModal } from "../components/modals/ConfirmModal";
import { useNodeStatus } from "../context/NodeStatusContext";
import { useOperatorAuth } from "../context/OperatorAuthContext";
import { useAsyncAction } from "../hooks/useAsyncAction";
import { useSigningRequest } from "../hooks/useSigningRequest";
import { createApiClient } from "../services/api";
import { ApiClientError, normalizeApiError } from "../services/apiErrors";
import type {
  AssembleAuthorizationResponse,
  PublicRuntimeConfigDto,
  ResimulatePayload,
  ResimulateTransactionResponse,
  SigningRequestDetailDto,
  SubmissionChannel,
  SubmitTransactionPayload,
  SubmitTransactionResponse,
} from "../types/api";
import { formatTimestamp, truncateMiddle } from "../utils/formatting";
import { isBase64, isDigitsOnly, isValidAccountAddress } from "../utils/validation";

export interface RequestExecuteClient {
  getSigningRequest: (signingRequestId: string) => Promise<SigningRequestDetailDto>;
  assembleAuthorization: (
    signingRequestId: string,
    sessionId?: string,
  ) => Promise<AssembleAuthorizationResponse>;
  resimulateTransaction: (
    signingRequestId: string,
    payload: ResimulatePayload,
  ) => Promise<ResimulateTransactionResponse>;
  submitTransaction: (
    signingRequestId: string,
    payload: SubmitTransactionPayload,
  ) => Promise<SubmitTransactionResponse>;
  getPublicConfig?: () => Promise<PublicRuntimeConfigDto>;
}

export interface RequestExecutePageProps {
  client?: RequestExecuteClient;
}

function trimBase64Payload(rawInput: string): string {
  return rawInput.trim().replace(/[\r\n\s]+/g, "");
}

/**
 * Assemble, Re-Simulate & Execute Console (`Page 11`, `/requests/:requestId/execute`).
 * Guides operators through the 3-step outer transaction pipeline:
 * 1. Assemble AuthPayload (`POST .../assemble`)
 * 2. Re-Simulate Outer Transaction (`POST .../resimulate`)
 * 3. Broadcast Transaction via RPC or Relayer (`POST .../submit`)
 */
export function RequestExecutePage({ client }: RequestExecutePageProps) {
  const { requestId = "" } = useParams();
  const { rpcLatestLedger, isNodeDegraded } = useNodeStatus();
  const { token, actorLabel, onUnauthorized } = useOperatorAuth();

  const tokenRef = useRef(token);
  const actorLabelRef = useRef(actorLabel);
  tokenRef.current = token;
  actorLabelRef.current = actorLabel;

  const resolvedClient = useMemo((): RequestExecuteClient => {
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

  // ── Runtime config (relayerConfigured) ──────────────────────────────────

  const [relayerConfigured, setRelayerConfigured] = useState<boolean>(false);

  useEffect(() => {
    let isCancelled = false;
    async function loadRuntimeConfig() {
      if (!resolvedClient.getPublicConfig) {
        return;
      }
      try {
        const publicConfig = await resolvedClient.getPublicConfig();
        if (!isCancelled && publicConfig) {
          setRelayerConfigured(Boolean(publicConfig.relayerConfigured));
        }
      } catch {
        // Default relayerConfigured to false if config fetch fails
      }
    }
    void loadRuntimeConfig();
    return () => {
      isCancelled = true;
    };
  }, [resolvedClient]);

  // ── Pipeline state ──────────────────────────────────────────────────────

  const [assembledResult, setAssembledResult] = useState<AssembleAuthorizationResponse | null>(
    null,
  );
  const [resimulateResult, setResimulateResult] = useState<ResimulateTransactionResponse | null>(
    null,
  );
  const [submitResult, setSubmitResult] = useState<SubmitTransactionResponse | null>(null);

  const [selectedSessionId, setSelectedSessionId] = useState<string>("");
  const [feePayerAddressInput, setFeePayerAddressInput] = useState<string>("");
  const [feeStroopsInput, setFeeStroopsInput] = useState<string>("");
  const [submissionChannel, setSubmissionChannel] = useState<SubmissionChannel>("RPC");
  const [signedTransactionXdrInput, setSignedTransactionXdrInput] = useState<string>("");

  const [resimulateValidationError, setResimulateValidationError] = useState<string | null>(null);
  const [submitValidationError, setSubmitValidationError] = useState<string | null>(null);
  const [pipelineErrorMessage, setPipelineErrorMessage] = useState<string | null>(null);
  const [pipelineErrorTitle, setPipelineErrorTitle] = useState<string>("Execution Error");
  const [isBroadcastConfirmOpen, setIsBroadcastConfirmOpen] = useState<boolean>(false);

  // ── Request data & polling ──────────────────────────────────────────────

  const { signingRequest, isLoading, isInvalidUuid, isNotFound, errorMessage, refresh } =
    useSigningRequest({
      requestId,
      client: resolvedClient,
      pausePolling: isBroadcastConfirmOpen,
    });

  useEffect(() => {
    if (!relayerConfigured && submissionChannel === "RELAYER") {
      setSubmissionChannel("RPC");
    }
  }, [relayerConfigured, submissionChannel]);

  useEffect(() => {
    if (!signingRequest || selectedSessionId.length > 0) {
      return;
    }
    const activeSession = signingRequest.sessions.find(
      (sessionItem) => sessionItem.status === "ACTIVE",
    );
    if (activeSession) {
      setSelectedSessionId(activeSession.id);
    }
  }, [selectedSessionId, signingRequest]);

  // Reconcile local submission feedback against background polling updates so stale
  // "Awaiting On-Chain Confirmation" banners are replaced once EXECUTED or FAILED arrives.
  const reconciledSubmitResult = useMemo<SubmitTransactionResponse | null>(() => {
    if (!submitResult) {
      return null;
    }

    const matchingAttempt = signingRequest?.attempts.find(
      (attemptItem) => attemptItem.id === submitResult.attemptId,
    );

    if (matchingAttempt) {
      const attemptStatus = matchingAttempt.status;
      if (
        attemptStatus === "SUCCESS" ||
        attemptStatus === "FAILED" ||
        attemptStatus === "TIMEOUT" ||
        attemptStatus === "SUBMITTED"
      ) {
        return {
          attemptId: matchingAttempt.id,
          txHash: matchingAttempt.txHash ?? submitResult.txHash,
          relayerTransactionId: submitResult.relayerTransactionId,
          status: attemptStatus,
          ledgerNumber: matchingAttempt.ledgerNumber ?? submitResult.ledgerNumber,
          errorMessage: matchingAttempt.errorMessage ?? submitResult.errorMessage,
        };
      }
    }

    if (signingRequest?.status === "EXECUTED" && submitResult.status !== "SUCCESS") {
      return {
        ...submitResult,
        status: "SUCCESS",
      };
    }

    if (signingRequest?.status === "FAILED" && submitResult.status !== "FAILED") {
      return {
        ...submitResult,
        status: "FAILED",
      };
    }

    if (
      (signingRequest?.status === "EXPIRED" ||
        signingRequest?.status === "CANCELLED" ||
        signingRequest?.status === "INVALIDATED") &&
      (submitResult.status === "SUBMITTED" || submitResult.status === "TIMEOUT")
    ) {
      return null;
    }

    return submitResult;
  }, [signingRequest, submitResult]);

  // ── Shared pipeline error handler ───────────────────────────────────────

  const handlePipelineError = useCallback(
    async (caughtError: unknown) => {
      if (caughtError instanceof ApiClientError && caughtError.status === 401) {
        onUnauthorized();
        return;
      }

      if (caughtError instanceof ApiClientError && caughtError.status === 410) {
        setPipelineErrorTitle("Authorization Expired");
        setPipelineErrorMessage(
          "This signing request has expired. Reloaded the latest status from the coordinator.",
        );
        await refresh();
        return;
      }

      if (
        caughtError instanceof ApiClientError &&
        (caughtError.status === 422 || caughtError.code === "AUTHORIZATION_INTEGRITY_ERROR")
      ) {
        setPipelineErrorTitle("Authorization Integrity Error");
        setPipelineErrorMessage(
          caughtError.message ||
            "Authorization integrity check failed. Inspect the SmartAccount and frozen context.",
        );
        return;
      }

      if (caughtError instanceof ApiClientError && caughtError.status === 502) {
        setPipelineErrorTitle("Upstream Network Error (502)");
        setPipelineErrorMessage(
          caughtError.message ||
            "Soroban RPC or Relayer upstream request failed. Review attempt logs and retry.",
        );
        await refresh();
        return;
      }

      const normalizedError = normalizeApiError(caughtError);
      setPipelineErrorTitle("Execution Error");
      setPipelineErrorMessage(normalizedError.userMessage);
    },
    [onUnauthorized, refresh],
  );

  // ── Step 1: Assemble ────────────────────────────────────────────────────

  const { execute: executeAssemble, isPending: isAssembling } = useAsyncAction(
    useCallback(async () => {
      setPipelineErrorMessage(null);
      try {
        const response = await resolvedClient.assembleAuthorization(
          requestId,
          selectedSessionId.length > 0 ? selectedSessionId : undefined,
        );
        setAssembledResult(response);
      } catch (caughtError) {
        await handlePipelineError(caughtError);
      }
    }, [handlePipelineError, requestId, resolvedClient, selectedSessionId]),
  );

  // ── Step 2: Re-Simulate ─────────────────────────────────────────────────

  const trimmedFeePayerAddress = feePayerAddressInput.trim();
  const trimmedFeeStroops = feeStroopsInput.trim();

  const { execute: executeResimulate, isPending: isResimulating } = useAsyncAction(
    useCallback(async () => {
      setPipelineErrorMessage(null);
      setResimulateValidationError(null);

      try {
        const response = await resolvedClient.resimulateTransaction(requestId, {
          feePayerAddress: trimmedFeePayerAddress,
          ...(trimmedFeeStroops.length > 0 ? { feeStroops: trimmedFeeStroops } : {}),
          ...(selectedSessionId.length > 0 ? { sessionId: selectedSessionId } : {}),
        });
        setResimulateResult(response);
        await refresh();
      } catch (caughtError) {
        await handlePipelineError(caughtError);
      }
    }, [
      handlePipelineError,
      refresh,
      requestId,
      resolvedClient,
      selectedSessionId,
      trimmedFeePayerAddress,
      trimmedFeeStroops,
    ]),
  );

  function handleResimulateSubmit(submitEvent: FormEvent<HTMLFormElement>) {
    submitEvent.preventDefault();

    if (!isValidAccountAddress(trimmedFeePayerAddress)) {
      setResimulateValidationError(
        "Fee payer address must be a valid Stellar G... public key (56 characters).",
      );
      return;
    }

    if (trimmedFeeStroops.length > 0 && !isDigitsOnly(trimmedFeeStroops)) {
      setResimulateValidationError("Fee stroops must be a positive integer.");
      return;
    }

    setResimulateValidationError(null);
    void executeResimulate();
  }

  // ── Step 3: Submit / Broadcast ──────────────────────────────────────────

  const trimmedSignedTransactionXdr = trimBase64Payload(signedTransactionXdrInput);

  const { execute: executeBroadcast, isPending: isBroadcasting } = useAsyncAction(
    useCallback(async () => {
      setPipelineErrorMessage(null);
      setSubmitValidationError(null);

      const payload: SubmitTransactionPayload =
        submissionChannel === "RPC"
          ? {
              channel: "RPC",
              signedTransactionXdr: trimmedSignedTransactionXdr,
              ...(selectedSessionId.length > 0 ? { sessionId: selectedSessionId } : {}),
            }
          : {
              channel: "RELAYER",
              ...(selectedSessionId.length > 0 ? { sessionId: selectedSessionId } : {}),
            };

      try {
        const response = await resolvedClient.submitTransaction(requestId, payload);
        setSubmitResult(response);
        setIsBroadcastConfirmOpen(false);
        await refresh();
      } catch (caughtError) {
        setIsBroadcastConfirmOpen(false);
        await handlePipelineError(caughtError);
      }
    }, [
      handlePipelineError,
      refresh,
      requestId,
      resolvedClient,
      selectedSessionId,
      submissionChannel,
      trimmedSignedTransactionXdr,
    ]),
  );

  function handleOpenBroadcastConfirm(submitEvent: FormEvent<HTMLFormElement>) {
    submitEvent.preventDefault();

    if (
      submissionChannel === "RPC" &&
      (trimmedSignedTransactionXdr.length === 0 || !isBase64(trimmedSignedTransactionXdr))
    ) {
      setSubmitValidationError(
        "Signed Transaction XDR must be a valid base64-encoded envelope for RPC broadcast.",
      );
      return;
    }

    if (submissionChannel === "RELAYER" && !relayerConfigured) {
      setSubmitValidationError("Relayer channel is not configured on this coordinator.");
      return;
    }

    setSubmitValidationError(null);
    setIsBroadcastConfirmOpen(true);
  }

  // ── IDs ─────────────────────────────────────────────────────────────────

  const formIdPrefix = useId();
  const sessionSelectId = `${formIdPrefix}-session`;
  const feePayerInputId = `${formIdPrefix}-fee-payer`;
  const feeStroopsInputId = `${formIdPrefix}-fee-stroops`;
  const rpcChannelRadioId = `${formIdPrefix}-channel-rpc`;
  const relayerChannelRadioId = `${formIdPrefix}-channel-relayer`;
  const signedTxXdrInputId = `${formIdPrefix}-signed-tx-xdr`;

  // ── Recovery states ─────────────────────────────────────────────────────

  if (isInvalidUuid) {
    return (
      <section aria-labelledby="invalid-execute-request-heading">
        <style>{EXECUTE_PAGE_STYLES}</style>
        <div className="card execute-recovery-card">
          <span className="status-badge status-badge--danger">Invalid Request ID</span>
          <h1 id="invalid-execute-request-heading" className="text-page-title">
            Invalid Signing Request ID
          </h1>
          <p className="text-body">
            The route parameter <code className="text-mono-code">{requestId}</code> is not a valid
            signing request UUID.
          </p>
          <Link to="/requests" className="btn btn-primary">
            Back to Signing Requests
          </Link>
        </div>
      </section>
    );
  }

  if (isNotFound) {
    return (
      <section aria-labelledby="not-found-execute-request-heading">
        <style>{EXECUTE_PAGE_STYLES}</style>
        <div className="card execute-recovery-card">
          <span className="status-badge status-badge--muted">404 Not Found</span>
          <h1 id="not-found-execute-request-heading" className="text-page-title">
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
      <section aria-label="Loading execution console">
        <style>{EXECUTE_PAGE_STYLES}</style>
        <div className="card execute-loading-card" aria-busy="true">
          <div className="skeleton skeleton--title" />
          <div className="skeleton skeleton--block" />
        </div>
      </section>
    );
  }

  if (errorMessage && !signingRequest) {
    return (
      <section aria-labelledby="error-execute-request-heading">
        <style>{EXECUTE_PAGE_STYLES}</style>
        <div className="card execute-recovery-card" role="alert">
          <span className="status-badge status-badge--danger">Load Error</span>
          <h1 id="error-execute-request-heading" className="text-page-title">
            Unable to Load Signing Request
          </h1>
          <p className="text-body">{errorMessage}</p>
          <div className="execute-recovery-actions">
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

  const isLedgerExpired =
    rpcLatestLedger !== null && rpcLatestLedger >= signingRequest.minExpirationLedger;
  const isThresholdMet = signingRequest.verifiedSignatureCount >= signingRequest.requiredThreshold;
  const isRequestExecutable =
    (signingRequest.status === "READY" || (signingRequest.status === "OPEN" && isThresholdMet)) &&
    !isLedgerExpired;

  const canAssemble = isRequestExecutable && !isAssembling;
  const canResimulate = isRequestExecutable && !isNodeDegraded && !isResimulating;
  const canBroadcast = isRequestExecutable && !isNodeDegraded && !isBroadcasting;

  return (
    <section aria-labelledby="execute-page-heading">
      <style>{EXECUTE_PAGE_STYLES}</style>

      <ConfirmModal
        isOpen={isBroadcastConfirmOpen}
        title="Confirm Network Broadcast"
        confirmLabel="Broadcast Transaction"
        cancelLabel="Cancel"
        confirmVariant="primary"
        isConfirming={isBroadcasting}
        preventClose={isBroadcasting}
        onClose={() => setIsBroadcastConfirmOpen(false)}
        onConfirm={() => void executeBroadcast()}
      >
        <p className="text-body">
          You are about to submit this assembled SmartAccount transaction via{" "}
          <strong>{submissionChannel}</strong>. Once broadcast, the outer transaction cannot be
          recalled.
        </p>
      </ConfirmModal>

      <header className="execute-page-header">
        <div className="execute-title-block">
          <div className="execute-badges-row">
            <StatusBadge status={signingRequest.status} />
            <CountdownLedgerChip
              minExpirationLedger={signingRequest.minExpirationLedger}
              rpcLatestLedger={rpcLatestLedger}
            />
          </div>
          <h1 id="execute-page-heading" className="text-page-title">
            Assemble, Re-Simulate &amp; Execute
          </h1>
          <p className="text-body execute-subtitle">
            {signingRequest.title} • {signingRequest.verifiedSignatureCount} of{" "}
            {signingRequest.requiredThreshold} verified signatures
          </p>
        </div>

        <Link to={`/requests/${requestId}`} className="btn btn-secondary">
          Back to Request Workspace
        </Link>
      </header>

      <div className="execute-banners">
        <MutationWarningBanner
          isWalletMutation={signingRequest.isWalletMutation}
          walletMutationFunctions={signingRequest.walletMutationFunctions}
        />

        {isNodeDegraded && (
          <div className="banner banner--danger" role="alert">
            <strong>Coordinator Node Degraded</strong>
            <p className="execute-banner-text">
              Re-simulation and network broadcast are disabled until Soroban RPC readiness recovers.
            </p>
          </div>
        )}

        {(signingRequest.status === "FAILED" || submitResult?.status === "FAILED") && (
          <div className="banner banner--danger execute-failed-banner" role="alert">
            <div>
              <strong>Outer Transaction Failed</strong>
              <p className="execute-banner-text">
                Return to the request workspace to reopen the failed request before retrying
                execution.
              </p>
            </div>
            <Link to={`/requests/${requestId}`} className="btn btn-secondary">
              Recover in Request Workspace
            </Link>
          </div>
        )}

        {pipelineErrorMessage && (
          <div className="banner banner--danger" role="alert">
            <strong>{pipelineErrorTitle}</strong>
            <p className="execute-banner-text">{pipelineErrorMessage}</p>
          </div>
        )}
      </div>

      <div className="execute-pipeline-grid">
        {/* ── Step 1: Assemble ── */}
        <section className="card execute-step-card" aria-labelledby="step-assemble-heading">
          <div className="execute-step-header">
            <div>
              <h2 id="step-assemble-heading" className="text-section-title">
                1. Assemble AuthPayload
              </h2>
              <p className="text-meta">
                Combine verified co-signer signatures into SorobanAuthorizationEntry XDRs.
              </p>
            </div>

            <button
              type="button"
              className="btn btn-primary"
              onClick={() => void executeAssemble()}
              disabled={!canAssemble}
              aria-busy={isAssembling}
            >
              {isAssembling && <span className="btn-spinner" aria-hidden="true" />}
              <span>Assemble AuthPayload</span>
            </button>
          </div>

          {signingRequest.sessions.length > 0 && (
            <div className="field execute-session-field">
              <label htmlFor={sessionSelectId} className="field-label">
                Signing Session (Optional)
              </label>
              <select
                id={sessionSelectId}
                className="select"
                value={selectedSessionId}
                onChange={(changeEvent) => setSelectedSessionId(changeEvent.target.value)}
              >
                <option value="">— Latest Request Signatures —</option>
                {signingRequest.sessions.map((sessionItem) => (
                  <option key={sessionItem.id} value={sessionItem.id}>
                    {truncateMiddle(sessionItem.id, 8, 4)} ({sessionItem.status})
                  </option>
                ))}
              </select>
            </div>
          )}

          {assembledResult && (
            <div className="execute-result-block">
              <span
                className={`status-badge ${
                  assembledResult.frozenContextHash === signingRequest.frozenContextHash
                    ? "status-badge--ready"
                    : "status-badge--danger"
                }`}
              >
                {assembledResult.frozenContextHash === signingRequest.frozenContextHash
                  ? "Frozen Context Hash Verified"
                  : "Frozen Context Hash Mismatch"}
              </span>
              {assembledResult.assembledAuthEntryXdrs.map((entryXdr, entryIndex) => (
                <XdrViewer
                  key={`exec-assembled-${entryIndex}`}
                  label={`Assembled Auth Entry #${entryIndex} XDR`}
                  xdr={entryXdr}
                  collapsible
                  defaultOpen={false}
                  downloadFilename={`${requestId}-assembled-entry-${entryIndex}.xdr`}
                />
              ))}
            </div>
          )}
        </section>

        {/* ── Step 2: Re-Simulate ── */}
        <section className="card execute-step-card" aria-labelledby="step-resimulate-heading">
          <h2 id="step-resimulate-heading" className="text-section-title">
            2. Re-Simulate Outer Transaction
          </h2>
          <p className="text-meta">
            Build and simulate the outer transaction with a fee payer account before
            signing/broadcast.
          </p>

          <form className="execute-form" onSubmit={handleResimulateSubmit} noValidate>
            <div className="execute-two-col">
              <div className="field">
                <label htmlFor={feePayerInputId} className="field-label">
                  Fee Payer Address (G...) <span aria-hidden="true">*</span>
                </label>
                <input
                  id={feePayerInputId}
                  type="text"
                  className="input input--mono"
                  value={feePayerAddressInput}
                  disabled={isResimulating}
                  placeholder="G..."
                  aria-required="true"
                  aria-invalid={resimulateValidationError !== null}
                  onChange={(changeEvent) => {
                    setFeePayerAddressInput(changeEvent.target.value);
                    setResimulateValidationError(null);
                  }}
                />
              </div>

              <div className="field">
                <label htmlFor={feeStroopsInputId} className="field-label">
                  Max Fee Stroops (Optional)
                </label>
                <input
                  id={feeStroopsInputId}
                  type="text"
                  className="input input--mono"
                  value={feeStroopsInput}
                  disabled={isResimulating}
                  placeholder="100000"
                  onChange={(changeEvent) => {
                    setFeeStroopsInput(changeEvent.target.value);
                    setResimulateValidationError(null);
                  }}
                />
              </div>
            </div>

            {resimulateValidationError && (
              <p className="field-error" role="alert">
                {resimulateValidationError}
              </p>
            )}

            <div>
              <button
                type="submit"
                className="btn btn-primary"
                disabled={!canResimulate}
                aria-busy={isResimulating}
              >
                {isResimulating && <span className="btn-spinner" aria-hidden="true" />}
                <span>Re-Simulate Outer Transaction</span>
              </button>
            </div>
          </form>

          {resimulateResult && (
            <div className="execute-result-block">
              <dl className="execute-meta-grid">
                <div className="execute-meta-item">
                  <dt className="text-meta">Attempt ID</dt>
                  <dd>
                    <CopyableIdentifier value={resimulateResult.attemptId} kind="hash" truncate />
                  </dd>
                </div>
                <div className="execute-meta-item">
                  <dt className="text-meta">Min Resource Fee</dt>
                  <dd className="text-mono-code">{resimulateResult.minResourceFee} stroops</dd>
                </div>
                <div className="execute-meta-item">
                  <dt className="text-meta">Latest Ledger</dt>
                  <dd className="text-mono-code">#{resimulateResult.latestLedger}</dd>
                </div>
              </dl>

              <XdrViewer
                label="Assembled Outer Transaction XDR"
                xdr={resimulateResult.assembledTransactionXdr}
                collapsible
                defaultOpen={false}
                downloadFilename={`${requestId}-assembled-transaction.xdr`}
              />
            </div>
          )}
        </section>

        {/* ── Step 3: Broadcast ── */}
        <section className="card execute-step-card" aria-labelledby="step-broadcast-heading">
          <h2 id="step-broadcast-heading" className="text-section-title">
            3. Broadcast Transaction
          </h2>

          <form className="execute-form" onSubmit={handleOpenBroadcastConfirm} noValidate>
            <div className="field" role="group" aria-label="Submission channel">
              <span className="field-label">Submission Channel</span>
              <div className="execute-radio-row">
                <label className="radio-label" htmlFor={rpcChannelRadioId}>
                  <input
                    id={rpcChannelRadioId}
                    type="radio"
                    name={`${formIdPrefix}-channel`}
                    value="RPC"
                    checked={submissionChannel === "RPC"}
                    disabled={isBroadcasting}
                    onChange={() => {
                      setSubmissionChannel("RPC");
                      setSubmitValidationError(null);
                    }}
                  />
                  Soroban RPC (Signed Envelope)
                </label>

                <label className="radio-label" htmlFor={relayerChannelRadioId}>
                  <input
                    id={relayerChannelRadioId}
                    type="radio"
                    name={`${formIdPrefix}-channel`}
                    value="RELAYER"
                    checked={submissionChannel === "RELAYER"}
                    disabled={!relayerConfigured || isBroadcasting}
                    onChange={() => {
                      setSubmissionChannel("RELAYER");
                      setSubmitValidationError(null);
                    }}
                  />
                  OpenZeppelin Relayer{" "}
                  {!relayerConfigured && (
                    <span className="text-meta">(Not configured on coordinator)</span>
                  )}
                </label>
              </div>
            </div>

            {submissionChannel === "RPC" && (
              <div className="field">
                <label htmlFor={signedTxXdrInputId} className="field-label">
                  Signed Transaction XDR (base64) <span aria-hidden="true">*</span>
                </label>
                <textarea
                  id={signedTxXdrInputId}
                  className="textarea textarea--mono"
                  rows={4}
                  value={signedTransactionXdrInput}
                  disabled={isBroadcasting}
                  placeholder="Paste base64-encoded fee-payer signed TransactionEnvelope XDR…"
                  aria-required="true"
                  aria-invalid={submitValidationError !== null}
                  onChange={(changeEvent) => {
                    setSignedTransactionXdrInput(changeEvent.target.value);
                    setSubmitValidationError(null);
                  }}
                />
              </div>
            )}

            {submitValidationError && (
              <p className="field-error" role="alert">
                {submitValidationError}
              </p>
            )}

            <div>
              <button
                type="submit"
                className="btn btn-primary touch-target"
                disabled={!canBroadcast}
                aria-busy={isBroadcasting}
              >
                {isBroadcasting && <span className="btn-spinner" aria-hidden="true" />}
                <span>Submit Transaction</span>
              </button>
            </div>
          </form>

          {reconciledSubmitResult && (
            <div className="execute-result-block" role="status">
              <div
                className={`banner ${
                  reconciledSubmitResult.status === "SUCCESS"
                    ? "banner--ready"
                    : reconciledSubmitResult.status === "FAILED"
                      ? "banner--danger"
                      : "banner--warn"
                }`}
              >
                <div>
                  <strong>
                    {reconciledSubmitResult.status === "SUCCESS"
                      ? "Transaction Confirmed On-Chain"
                      : reconciledSubmitResult.status === "FAILED"
                        ? "Transaction Failed On-Chain"
                        : reconciledSubmitResult.status === "TIMEOUT"
                          ? "Submission Timed Out — Awaiting Confirmation"
                          : "Submitted — Awaiting On-Chain Confirmation"}
                  </strong>
                  <p className="text-meta execute-result-note">
                    {reconciledSubmitResult.status === "SUCCESS"
                      ? reconciledSubmitResult.ledgerNumber !== null
                        ? `Finalized at ledger #${reconciledSubmitResult.ledgerNumber}.`
                        : "On-chain execution confirmed."
                      : reconciledSubmitResult.status === "FAILED"
                        ? (reconciledSubmitResult.errorMessage ?? "On-chain execution failed.")
                        : reconciledSubmitResult.status === "TIMEOUT"
                          ? "Submission did not finalize within the polling window. Confirmation is still unresolved — check transaction status before retrying."
                          : reconciledSubmitResult.relayerTransactionId
                            ? "Relayer accepted the submission. Finality is pending until ledger confirmation."
                            : "Broadcast sent to Soroban RPC. Finality is pending until ledger confirmation."}
                  </p>
                </div>
              </div>

              <dl className="execute-meta-grid">
                <div className="execute-meta-item">
                  <dt className="text-meta">Attempt ID</dt>
                  <dd>
                    <CopyableIdentifier
                      value={reconciledSubmitResult.attemptId}
                      kind="hash"
                      truncate
                    />
                  </dd>
                </div>
                <div className="execute-meta-item">
                  <dt className="text-meta">Transaction Hash</dt>
                  <dd>
                    {reconciledSubmitResult.txHash ? (
                      <CopyableIdentifier
                        value={reconciledSubmitResult.txHash}
                        kind="tx"
                        truncate
                      />
                    ) : (
                      <span className="text-meta">
                        {reconciledSubmitResult.status === "SUCCESS" ||
                        reconciledSubmitResult.status === "FAILED"
                          ? "Unavailable"
                          : "Pending relayer broadcast"}
                      </span>
                    )}
                  </dd>
                </div>
                {reconciledSubmitResult.relayerTransactionId && (
                  <div className="execute-meta-item">
                    <dt className="text-meta">Relayer Transaction ID</dt>
                    <dd>
                      <CopyableIdentifier
                        value={reconciledSubmitResult.relayerTransactionId}
                        kind="hash"
                        truncate
                      />
                    </dd>
                  </div>
                )}
                <div className="execute-meta-item">
                  <dt className="text-meta">Broadcast Status</dt>
                  <dd className="text-mono-code">{reconciledSubmitResult.status}</dd>
                </div>
                <div className="execute-meta-item">
                  <dt className="text-meta">Ledger</dt>
                  <dd className="text-mono-code">
                    {reconciledSubmitResult.ledgerNumber !== null
                      ? `#${reconciledSubmitResult.ledgerNumber}`
                      : "Pending confirmation"}
                  </dd>
                </div>
              </dl>
            </div>
          )}
        </section>

        {/* ── Attempts History ── */}
        <section className="card execute-step-card" aria-labelledby="attempts-heading">
          <h2 id="attempts-heading" className="text-section-title">
            Transaction Attempts ({signingRequest.attempts.length})
          </h2>

          {signingRequest.attempts.length === 0 ? (
            <p className="text-meta">No re-simulation or broadcast attempts recorded yet.</p>
          ) : (
            <div className="execute-table-wrapper">
              <table className="execute-table">
                <thead>
                  <tr>
                    <th>Status</th>
                    <th>Channel</th>
                    <th>Tx Hash</th>
                    <th>Ledger</th>
                    <th>Error</th>
                    <th>Created</th>
                  </tr>
                </thead>
                <tbody>
                  {signingRequest.attempts.map((attemptItem) => (
                    <tr key={attemptItem.id}>
                      <td className="text-mono-code">{attemptItem.status}</td>
                      <td className="text-mono-code">{attemptItem.submissionChannel}</td>
                      <td>
                        {attemptItem.txHash ? (
                          <CopyableIdentifier value={attemptItem.txHash} kind="tx" truncate />
                        ) : (
                          "—"
                        )}
                      </td>
                      <td className="text-mono-code">
                        {attemptItem.ledgerNumber !== null ? `#${attemptItem.ledgerNumber}` : "—"}
                      </td>
                      <td className="text-meta">{attemptItem.errorMessage ?? "—"}</td>
                      <td className="text-meta">{formatTimestamp(attemptItem.createdAt)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>
      </div>
    </section>
  );
}

const EXECUTE_PAGE_STYLES = `
.execute-page-header {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: var(--space-4);
  margin-bottom: var(--space-4);
  flex-wrap: wrap;
}

.execute-title-block {
  display: flex;
  flex-direction: column;
  gap: var(--space-2);
  min-width: 0;
  flex: 1;
}

.execute-badges-row {
  display: flex;
  align-items: center;
  gap: var(--space-2);
  flex-wrap: wrap;
}

.execute-subtitle {
  margin: 0;
  color: var(--text-secondary);
}

.execute-banners {
  display: flex;
  flex-direction: column;
  gap: var(--space-3);
  margin-bottom: var(--space-5);
}

.execute-banner-text {
  margin: var(--space-1) 0 0;
}

.execute-failed-banner {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--space-4);
  flex-wrap: wrap;
}

.execute-pipeline-grid {
  display: flex;
  flex-direction: column;
  gap: var(--space-5);
}

.execute-step-card {
  display: flex;
  flex-direction: column;
  gap: var(--space-4);
}

.execute-step-header {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: var(--space-3);
  flex-wrap: wrap;
}

.execute-session-field {
  max-width: 360px;
}

.execute-form {
  display: flex;
  flex-direction: column;
  gap: var(--space-4);
}

.execute-two-col {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: var(--space-4);
}

.execute-radio-row {
  display: flex;
  flex-direction: column;
  gap: var(--space-2);
}

.execute-result-block {
  display: flex;
  flex-direction: column;
  gap: var(--space-3);
  padding-top: var(--space-3);
  border-top: 1px solid var(--border-default);
}

.execute-meta-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: var(--space-3);
  margin: 0;
  padding: var(--space-3);
  background-color: var(--bg-subtle);
  border: 1px solid var(--border-default);
  border-radius: var(--radius-control);
}

.execute-meta-item {
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
}

.execute-meta-item dd {
  margin: 0;
}

.execute-table-wrapper {
  overflow-x: auto;
}

.execute-table {
  width: 100%;
  border-collapse: collapse;
  font-size: var(--text-meta-size);
}

.execute-table th,
.execute-table td {
  text-align: left;
  padding: var(--space-2) var(--space-3);
  border-bottom: 1px solid var(--border-default);
}

.execute-result-note {
  margin: var(--space-1) 0 0;
}

.execute-recovery-card {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: var(--space-3);
  max-width: 560px;
}

.execute-recovery-actions {
  display: flex;
  gap: var(--space-3);
  flex-wrap: wrap;
}

.execute-loading-card {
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

.field-error {
  margin: 0;
  color: var(--status-danger-fg);
  font-size: var(--text-meta-size);
}

.input,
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

.input,
.select {
  min-height: 40px;
}

.input--mono,
.textarea--mono {
  font-family: var(--font-mono);
  font-size: var(--text-mono-code-size);
}

.radio-label {
  display: flex;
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

@media (max-width: 767px) {
  .execute-two-col,
  .execute-meta-grid {
    grid-template-columns: minmax(0, 1fr);
  }
}
`;
