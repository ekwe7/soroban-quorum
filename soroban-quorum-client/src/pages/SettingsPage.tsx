import { useCallback, useEffect, useId, useMemo, useRef, useState, type FormEvent } from "react";
import { useNodeStatus } from "../context/NodeStatusContext";
import { useOperatorAuth } from "../context/OperatorAuthContext";
import { createApiClient } from "../services/api";
import { normalizeApiError } from "../services/apiErrors";
import type { PublicRuntimeConfigDto } from "../types/api";
import { formatTimestamp } from "../utils/formatting";

export interface SettingsClient {
  getPublicConfig: () => Promise<PublicRuntimeConfigDto>;
}

export interface SettingsPageProps {
  client?: SettingsClient;
}

/**
 * Read-Only Settings & Network Diagnostics (`Page 17`, `/settings`).
 * Displays coordinator runtime config from `GET /v1/config` (OPD-10),
 * live node readiness from `GET /ready`, and in-memory operator session controls.
 */
export function SettingsPage({ client }: SettingsPageProps) {
  const {
    ready,
    isChecking,
    isNodeDegraded,
    rpcLatestLedger,
    lastCheckedAt,
    errorMessage: readinessErrorMessage,
    refreshNodeStatus,
  } = useNodeStatus();

  const {
    token,
    actorLabel,
    isAuthenticated,
    setCredentials,
    clearCredentials,
    onUnauthorized,
  } = useOperatorAuth();

  const tokenRef = useRef(token);
  const actorLabelRef = useRef(actorLabel);
  tokenRef.current = token;
  actorLabelRef.current = actorLabel;

  const resolvedClient = useMemo((): SettingsClient => {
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

  // ── Runtime config state ────────────────────────────────────────────────

  const [publicConfig, setPublicConfig] = useState<PublicRuntimeConfigDto | null>(null);
  const [isLoadingConfig, setIsLoadingConfig] = useState<boolean>(true);
  const [configErrorMessage, setConfigErrorMessage] = useState<string | null>(null);

  const isMountedRef = useRef(true);
  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
    };
  }, []);

  const loadPublicConfig = useCallback(async () => {
    if (isMountedRef.current) {
      setIsLoadingConfig(true);
      setConfigErrorMessage(null);
    }
    try {
      const fetchedConfig = await resolvedClient.getPublicConfig();
      if (!isMountedRef.current) {
        return;
      }
      setPublicConfig(fetchedConfig);
    } catch (caughtError) {
      if (!isMountedRef.current) {
        return;
      }
      const normalizedError = normalizeApiError(caughtError);
      setConfigErrorMessage(normalizedError.userMessage);
    } finally {
      if (isMountedRef.current) {
        setIsLoadingConfig(false);
      }
    }
  }, [resolvedClient]);

  useEffect(() => {
    void loadPublicConfig();
  }, [loadPublicConfig]);

  // ── In-memory operator session form state ───────────────────────────────

  const [bearerTokenInput, setBearerTokenInput] = useState<string>("");
  const [actorLabelInput, setActorLabelInput] = useState<string>(actorLabel);
  const [sessionStatusMessage, setSessionStatusMessage] = useState<string | null>(null);
  const [sessionValidationError, setSessionValidationError] = useState<string | null>(null);

  function handleSaveSessionCredentials(submitEvent: FormEvent<HTMLFormElement>) {
    submitEvent.preventDefault();
    const trimmedToken = bearerTokenInput.trim();
    const trimmedActor = actorLabelInput.trim();

    if (trimmedToken.length === 0) {
      setSessionValidationError("Operator Bearer token cannot be empty.");
      return;
    }

    setSessionValidationError(null);
    setCredentials(trimmedToken, trimmedActor.length > 0 ? trimmedActor : undefined);
    setBearerTokenInput("");
    setSessionStatusMessage("In-memory operator credentials updated for this session.");
  }

  function handleClearSessionCredentials() {
    clearCredentials();
    setBearerTokenInput("");
    setSessionValidationError(null);
    setSessionStatusMessage("In-memory operator credentials cleared.");
  }

  const formIdPrefix = useId();
  const bearerTokenInputId = `${formIdPrefix}-bearer-token`;
  const actorLabelInputId = `${formIdPrefix}-actor-label`;

  return (
    <section aria-labelledby="settings-page-heading">
      <style>{SETTINGS_PAGE_STYLES}</style>

      <header className="settings-page-header">
        <div>
          <h1 id="settings-page-heading" className="text-page-title">
            Settings &amp; Network
          </h1>
          <p className="text-body settings-subtitle">
            Read-only coordinator runtime diagnostics and in-memory operator session controls.
          </p>
        </div>
      </header>

      <div className="settings-grid">
        {/* ── Read-Only Runtime Config (OPD-10) ── */}
        <section className="card settings-card" aria-labelledby="runtime-config-heading">
          <div className="settings-card-header">
            <div>
              <h2 id="runtime-config-heading" className="text-section-title">
                Coordinator Runtime Configuration
              </h2>
              <p className="text-meta settings-card-note">
                Read-only server environment parameters from{" "}
                <code className="text-mono-code">GET /v1/config</code>. Server settings cannot be
                modified from the browser.
              </p>
            </div>
            <span className="status-badge status-badge--muted">Read-Only</span>
          </div>

          {isLoadingConfig && !publicConfig ? (
            <div className="skeleton skeleton--block" aria-busy="true" />
          ) : configErrorMessage ? (
            <div className="banner banner--danger" role="alert">
              <strong>Unable to Load Runtime Config</strong>
              <p className="settings-banner-text">{configErrorMessage}</p>
            </div>
          ) : publicConfig ? (
            <dl className="settings-meta-grid">
              <div className="settings-meta-item settings-meta-item--wide">
                <dt className="text-meta">Network Passphrase</dt>
                <dd className="text-mono-code">{publicConfig.networkPassphrase}</dd>
              </div>

              <div className="settings-meta-item settings-meta-item--wide">
                <dt className="text-meta">Soroban RPC URL</dt>
                <dd className="text-mono-code">{publicConfig.sorobanRpcUrl}</dd>
              </div>

              <div className="settings-meta-item">
                <dt className="text-meta">WebAuthn RP ID</dt>
                <dd className="text-mono-code">{publicConfig.webauthnRpId}</dd>
              </div>

              <div className="settings-meta-item">
                <dt className="text-meta">Auth Expiration Min Buffer</dt>
                <dd className="text-mono-code">
                  {publicConfig.authExpirationMinBufferLedgers} ledgers
                </dd>
              </div>

              <div className="settings-meta-item">
                <dt className="text-meta">OpenZeppelin Relayer</dt>
                <dd>
                  <span
                    className={`status-badge ${
                      publicConfig.relayerConfigured
                        ? "status-badge--ready"
                        : "status-badge--muted"
                    }`}
                  >
                    {publicConfig.relayerConfigured ? "Configured" : "Not Configured"}
                  </span>
                </dd>
              </div>

              <div className="settings-meta-item">
                <dt className="text-meta">Operator Auth Mode</dt>
                <dd>
                  <span
                    className={`status-badge ${
                      publicConfig.authRequired ? "status-badge--info" : "status-badge--muted"
                    }`}
                  >
                    {publicConfig.authRequired
                      ? "Bearer Auth Enforced"
                      : "Open Dev / Proxy Mode"}
                  </span>
                </dd>
              </div>
            </dl>
          ) : null}
        </section>

        {/* ── Node Readiness Diagnostics ── */}
        <section className="card settings-card" aria-labelledby="node-readiness-heading">
          <div className="settings-card-header">
            <div>
              <h2 id="node-readiness-heading" className="text-section-title">
                Node Readiness &amp; Ledger Status
              </h2>
              <p className="text-meta settings-card-note">
                Live coordinator connectivity from <code className="text-mono-code">GET /ready</code>.
              </p>
            </div>
            <button
              type="button"
              className="btn btn-secondary"
              onClick={() => void refreshNodeStatus()}
              disabled={isChecking}
            >
              {isChecking ? "Checking…" : "Re-check Readiness"}
            </button>
          </div>

          {readinessErrorMessage && (
            <div className="banner banner--danger" role="alert">
              <strong>Node Readiness Degraded</strong>
              <p className="settings-banner-text">{readinessErrorMessage}</p>
            </div>
          )}

          <dl className="settings-meta-grid">
            <div className="settings-meta-item">
              <dt className="text-meta">Coordinator Status</dt>
              <dd>
                <span
                  className={`status-badge ${
                    isNodeDegraded ? "status-badge--danger" : "status-badge--ready"
                  }`}
                >
                  {isNodeDegraded ? "Degraded" : (ready?.status ?? "Unknown")}
                </span>
              </dd>
            </div>

            <div className="settings-meta-item">
              <dt className="text-meta">Latest RPC Ledger</dt>
              <dd className="text-mono-code">
                {rpcLatestLedger !== null ? `#${rpcLatestLedger}` : "Unavailable"}
              </dd>
            </div>

            <div className="settings-meta-item">
              <dt className="text-meta">Database</dt>
              <dd className="text-mono-code">{ready?.database ?? "—"}</dd>
            </div>

            <div className="settings-meta-item">
              <dt className="text-meta">Last Checked</dt>
              <dd className="text-meta">
                {lastCheckedAt ? formatTimestamp(lastCheckedAt) : "Not checked yet"}
              </dd>
            </div>
          </dl>
        </section>

        {/* ── In-Memory Operator Session ── */}
        <section className="card settings-card" aria-labelledby="operator-session-heading">
          <div className="settings-card-header">
            <div>
              <h2 id="operator-session-heading" className="text-section-title">
                Operator Session Credentials
              </h2>
              <p className="text-meta settings-card-note">
                Held strictly in React memory for this tab session and never persisted to{" "}
                <code className="text-mono-code">localStorage</code>.
              </p>
            </div>
            <span
              className={`status-badge ${
                isAuthenticated ? "status-badge--ready" : "status-badge--muted"
              }`}
            >
              {isAuthenticated ? `Active (${actorLabel})` : "No Token Set"}
            </span>
          </div>

          <form className="settings-session-form" onSubmit={handleSaveSessionCredentials} noValidate>
            <div className="settings-two-col">
              <div className="field">
                <label htmlFor={bearerTokenInputId} className="field-label">
                  Operator Bearer Token
                </label>
                <input
                  id={bearerTokenInputId}
                  type="password"
                  autoComplete="off"
                  className="input input--mono"
                  value={bearerTokenInput}
                  placeholder={isAuthenticated ? "Token stored in memory" : "Enter Bearer token…"}
                  aria-invalid={sessionValidationError !== null}
                  onChange={(changeEvent) => {
                    setBearerTokenInput(changeEvent.target.value);
                    setSessionValidationError(null);
                  }}
                />
              </div>

              <div className="field">
                <label htmlFor={actorLabelInputId} className="field-label">
                  Actor Label (<code className="text-mono-code">X-Quorum-Actor</code>)
                </label>
                <input
                  id={actorLabelInputId}
                  type="text"
                  className="input"
                  value={actorLabelInput}
                  placeholder="operator"
                  onChange={(changeEvent) => setActorLabelInput(changeEvent.target.value)}
                />
              </div>
            </div>

            {sessionValidationError && (
              <p className="field-error" role="alert">
                {sessionValidationError}
              </p>
            )}

            {sessionStatusMessage && (
              <div className="banner banner--ready" role="status">
                <strong>{sessionStatusMessage}</strong>
              </div>
            )}

            <div className="settings-session-actions">
              <button type="submit" className="btn btn-primary">
                Save Session Credentials
              </button>
              <button
                type="button"
                className="btn btn-secondary"
                onClick={handleClearSessionCredentials}
                disabled={!isAuthenticated}
              >
                Clear Credentials
              </button>
            </div>
          </form>
        </section>
      </div>
    </section>
  );
}

const SETTINGS_PAGE_STYLES = `
.settings-page-header {
  margin-bottom: var(--space-5);
}

.settings-subtitle {
  margin: var(--space-1) 0 0;
  color: var(--text-secondary);
}

.settings-grid {
  display: flex;
  flex-direction: column;
  gap: var(--space-5);
}

.settings-card {
  display: flex;
  flex-direction: column;
  gap: var(--space-4);
}

.settings-card-header {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: var(--space-3);
  flex-wrap: wrap;
}

.settings-card-note {
  margin: var(--space-1) 0 0;
  color: var(--text-secondary);
}

.settings-meta-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: var(--space-4);
  margin: 0;
  padding: var(--space-3);
  background-color: var(--bg-subtle);
  border: 1px solid var(--border-default);
  border-radius: var(--radius-control);
}

.settings-meta-item {
  display: flex;
  flex-direction: column;
  gap: 4px;
  min-width: 0;
}

.settings-meta-item dt {
  color: var(--text-secondary);
}

.settings-meta-item dd {
  margin: 0;
  overflow-wrap: anywhere;
}

.settings-meta-item--wide {
  grid-column: 1 / -1;
}

.settings-session-form {
  display: flex;
  flex-direction: column;
  gap: var(--space-4);
}

.settings-two-col {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: var(--space-4);
}

.settings-session-actions {
  display: flex;
  gap: var(--space-3);
  flex-wrap: wrap;
}

.settings-banner-text {
  margin: var(--space-1) 0 0;
}

.skeleton--block {
  height: 120px;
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

.input--mono {
  font-family: var(--font-mono);
  font-size: var(--text-mono-code-size);
}

.banner {
  padding: var(--space-3) var(--space-4);
  border-radius: var(--radius-control);
  font-size: var(--text-body-size);
  line-height: var(--text-body-line);
}

.banner--ready {
  background-color: var(--status-ready-bg);
  color: var(--status-ready-fg);
  border: 1px solid var(--status-ready-fg);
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

@media (max-width: 767px) {
  .settings-meta-grid,
  .settings-two-col {
    grid-template-columns: minmax(0, 1fr);
  }
}
`;
