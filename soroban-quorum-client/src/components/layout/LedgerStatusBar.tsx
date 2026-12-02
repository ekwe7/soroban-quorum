import { useNodeStatus } from "../../context/NodeStatusContext";
import { useOperatorAuth } from "../../context/OperatorAuthContext";

export interface LedgerStatusBarProps {
  isMobileNavigationOpen: boolean;
  onToggleMobileNavigation: () => void;
}

export function LedgerStatusBar({
  isMobileNavigationOpen,
  onToggleMobileNavigation,
}: LedgerStatusBarProps) {
  const { isChecking, isNodeDegraded, rpcLatestLedger, networkLabel, refreshNodeStatus } =
    useNodeStatus();
  const { isAuthenticated, actorLabel, onUnauthorized } = useOperatorAuth();

  return (
    <header className="top-status-bar">
      <style>{LEDGER_STATUS_BAR_STYLES}</style>

      <div className="top-status-group">
        <button
          type="button"
          className="btn btn-ghost rail-toggle-button"
          aria-expanded={isMobileNavigationOpen}
          aria-controls="primary-navigation-rail"
          aria-label="Toggle navigation menu"
          onClick={onToggleMobileNavigation}
        >
          Menu
        </button>

        <span className="status-badge status-badge--muted">{networkLabel}</span>

        {isChecking && rpcLatestLedger === null && !isNodeDegraded ? (
          <span className="status-badge status-badge--open" aria-live="polite">
            <span aria-hidden="true">●</span>
            <span>Checking...</span>
          </span>
        ) : isNodeDegraded ? (
          <span className="status-badge status-badge--danger" aria-live="polite">
            <span aria-hidden="true">⚠</span>
            <span>503 Unavailable</span>
          </span>
        ) : (
          <span className="status-badge status-badge--ready" aria-live="polite">
            <span aria-hidden="true">✓</span>
            <span className="text-mono-code">
              {rpcLatestLedger !== null ? `Ready • Ledger #${rpcLatestLedger}` : "Ready"}
            </span>
          </span>
        )}
      </div>

      <div className="top-status-group">
        <button
          type="button"
          className="btn btn-secondary ledger-bar-button"
          onClick={onUnauthorized}
          aria-label={
            isAuthenticated
              ? `Operator auth configured for ${actorLabel}`
              : "Configure operator authentication token"
          }
        >
          <span aria-hidden="true">{isAuthenticated ? "●" : "○"}</span>
          <span>{isAuthenticated ? `Operator Auth: ${actorLabel}` : "Operator Auth"}</span>
        </button>

        <button
          type="button"
          className="btn btn-secondary ledger-bar-button"
          onClick={() => void refreshNodeStatus()}
          disabled={isChecking}
        >
          {isChecking && <span className="btn-spinner" aria-hidden="true" />}
          <span>Refresh</span>
        </button>
      </div>
    </header>
  );
}

const LEDGER_STATUS_BAR_STYLES = `
.top-status-bar {
  height: var(--topbar-height);
  flex-shrink: 0;
  background-color: var(--bg-surface);
  border-bottom: 1px solid var(--border-default);
  padding: 0 var(--space-6);
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--space-3);
}

.top-status-group {
  display: flex;
  align-items: center;
  gap: var(--space-2);
  min-width: 0;
}

.ledger-bar-button {
  min-height: 32px;
  padding: var(--space-1) var(--space-3);
  font-size: var(--text-meta-size);
  line-height: var(--text-meta-line);
}

@media (max-width: 767px) {
  .top-status-bar {
    padding: 0 var(--space-4);
  }
}
`;
