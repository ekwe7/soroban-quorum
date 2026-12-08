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
          title="Toggle navigation menu"
          onClick={onToggleMobileNavigation}
        >
          {isMobileNavigationOpen ? (
            <svg
              width="18"
              height="18"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
              strokeLinecap="round"
              strokeLinejoin="round"
              aria-hidden="true"
            >
              <line x1="18" y1="6" x2="6" y2="18" />
              <line x1="6" y1="6" x2="18" y2="18" />
            </svg>
          ) : (
            <svg
              width="18"
              height="18"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
              strokeLinecap="round"
              strokeLinejoin="round"
              aria-hidden="true"
            >
              <line x1="3" y1="6" x2="21" y2="6" />
              <line x1="3" y1="12" x2="21" y2="12" />
              <line x1="3" y1="18" x2="21" y2="18" />
            </svg>
          )}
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

      <div className="top-status-group top-status-group--actions">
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
  min-height: var(--topbar-height);
  flex-shrink: 0;
  background-color: var(--bg-surface);
  border-bottom: 1px solid var(--border-default);
  padding: var(--space-2) var(--space-6);
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: var(--space-2) var(--space-3);
}

.top-status-group {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: var(--space-2);
  min-width: 0;
  max-width: 100%;
}

.rail-toggle-button {
  min-height: 36px;
  width: 36px;
  padding: 0;
  flex-shrink: 0;
}

.ledger-bar-button {
  min-height: 32px;
  padding: var(--space-1) var(--space-3);
  font-size: var(--text-meta-size);
  line-height: var(--text-meta-line);
  max-width: 100%;
}

@media (max-width: 767px) {
  .top-status-bar {
    padding: var(--space-2) var(--space-3);
  }

  .ledger-bar-button {
    min-height: 36px;
    padding: var(--space-1) var(--space-2);
  }
}

@media (max-width: 479px) {
  .top-status-group--actions {
    width: 100%;
    justify-content: flex-end;
  }
}
`;
