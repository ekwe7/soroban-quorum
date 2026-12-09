import { useNodeStatus } from "../../context/NodeStatusContext";
import { useOperatorAuth } from "../../context/OperatorAuthContext";
import { useOptionalTheme } from "../../context/ThemeContext";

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
  const themeContext = useOptionalTheme();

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

        {themeContext && (
          <button
            type="button"
            className="btn btn-secondary ledger-bar-icon-button"
            onClick={themeContext.toggleThemeMode}
            aria-label={`Switch to ${themeContext.themeMode === "light" ? "dark" : "light"} mode`}
            title={`Switch to ${themeContext.themeMode === "light" ? "dark" : "light"} mode`}
          >
            {themeContext.themeMode === "light" ? (
              <svg
                width="16"
                height="16"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2"
                strokeLinecap="round"
                strokeLinejoin="round"
                aria-hidden="true"
              >
                <path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z" />
              </svg>
            ) : (
              <svg
                width="16"
                height="16"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2"
                strokeLinecap="round"
                strokeLinejoin="round"
                aria-hidden="true"
              >
                <circle cx="12" cy="12" r="5" />
                <line x1="12" y1="1" x2="12" y2="3" />
                <line x1="12" y1="21" x2="12" y2="23" />
                <line x1="4.22" y1="4.22" x2="5.64" y2="5.64" />
                <line x1="18.36" y1="18.36" x2="19.78" y2="19.78" />
                <line x1="1" y1="12" x2="3" y2="12" />
                <line x1="21" y1="12" x2="23" y2="12" />
                <line x1="4.22" y1="19.78" x2="5.64" y2="18.36" />
                <line x1="18.36" y1="5.64" x2="19.78" y2="4.22" />
              </svg>
            )}
          </button>
        )}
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

.ledger-bar-icon-button {
  min-height: 32px;
  width: 32px;
  padding: 0;
  flex-shrink: 0;
  display: inline-flex;
  align-items: center;
  justify-content: center;
}

@media (max-width: 767px) {
  .top-status-bar {
    padding: var(--space-2) var(--space-3);
  }

  .ledger-bar-button {
    min-height: 36px;
    padding: var(--space-1) var(--space-2);
  }

  .ledger-bar-icon-button {
    min-height: 36px;
    width: 36px;
  }
}

@media (max-width: 479px) {
  .top-status-group--actions {
    width: 100%;
    justify-content: flex-end;
  }
}
`;
