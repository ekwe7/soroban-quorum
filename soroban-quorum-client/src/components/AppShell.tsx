import { useEffect, useState } from "react";
import { NavLink, Outlet, useLocation } from "react-router-dom";

interface NavigationItem {
  path: string;
  label: string;
  end?: boolean;
}

const PRIMARY_NAVIGATION_ITEMS: readonly NavigationItem[] = [
  { path: "/", label: "Overview", end: true },
  { path: "/accounts", label: "Smart Accounts" },
  { path: "/requests", label: "Signing Requests" },
  { path: "/settings", label: "Settings & Network" },
];

export function AppShell() {
  const [isMobileNavigationOpen, setIsMobileNavigationOpen] = useState(false);
  const currentLocation = useLocation();

  useEffect(() => {
    setIsMobileNavigationOpen(false);
  }, [currentLocation.pathname]);

  useEffect(() => {
    if (!isMobileNavigationOpen) {
      return;
    }

    function handleKeyDown(keyboardEvent: KeyboardEvent) {
      if (keyboardEvent.key === "Escape") {
        setIsMobileNavigationOpen(false);
      }
    }

    window.addEventListener("keydown", handleKeyDown);
    return () => {
      window.removeEventListener("keydown", handleKeyDown);
    };
  }, [isMobileNavigationOpen]);

  return (
    <div className="app-shell">
      <style>{APP_SHELL_STYLES}</style>

      <a href="#main-content" className="skip-link">
        Skip to main content
      </a>

      {isMobileNavigationOpen && (
        <div
          className="rail-backdrop"
          aria-hidden="true"
          onClick={() => setIsMobileNavigationOpen(false)}
        />
      )}

      <aside
        id="primary-navigation-rail"
        className={isMobileNavigationOpen ? "left-rail left-rail--open" : "left-rail"}
        aria-label="Primary navigation"
      >
        <div className="left-rail-brand">
          <strong className="text-section-title">Soroban Quorum</strong>
          <span className="text-meta">Async Co-Signing Console</span>
        </div>

        <nav className="left-rail-nav">
          {PRIMARY_NAVIGATION_ITEMS.map((navigationItem) => (
            <NavLink
              key={navigationItem.path}
              to={navigationItem.path}
              end={navigationItem.end}
              className="left-rail-link"
            >
              {navigationItem.label}
            </NavLink>
          ))}
        </nav>
      </aside>

      <div className="app-main-column">
        <header className="top-status-bar">
          <div className="top-status-group">
            <button
              type="button"
              className="btn btn-ghost rail-toggle-button"
              aria-expanded={isMobileNavigationOpen}
              aria-controls="primary-navigation-rail"
              aria-label="Toggle navigation menu"
              onClick={() => setIsMobileNavigationOpen((previousState) => !previousState)}
            >
              Menu
            </button>
            <span className="status-badge status-badge--open">Phase 1 Shell</span>
          </div>

          <div className="top-status-group">
            <span className="text-meta text-mono-code">Route: {currentLocation.pathname}</span>
          </div>
        </header>

        <main id="main-content" className="main-canvas">
          <Outlet />
        </main>
      </div>
    </div>
  );
}

const APP_SHELL_STYLES = `
/* Shell Layout & 12-Column Responsive Grid */
.app-shell {
  display: flex;
  min-height: 100vh;
  width: 100%;
  overflow-x: hidden;
  background-color: var(--bg-canvas);
}

.left-rail {
  width: var(--rail-width-wide);
  flex-shrink: 0;
  background-color: var(--bg-surface);
  border-right: 1px solid var(--border-default);
  display: flex;
  flex-direction: column;
  padding: var(--space-4);
  gap: var(--space-4);
}

.left-rail-brand {
  display: flex;
  flex-direction: column;
  gap: var(--space-1);
  padding-bottom: var(--space-3);
  border-bottom: 1px solid var(--border-default);
}

.left-rail-nav {
  display: flex;
  flex-direction: column;
  gap: var(--space-1);
}

.left-rail-link {
  display: flex;
  align-items: center;
  gap: var(--space-2);
  padding: var(--space-2) var(--space-3);
  border-radius: var(--radius-control);
  color: var(--text-secondary);
  text-decoration: none;
  font-size: var(--text-body-size);
  line-height: var(--text-body-line);
  font-weight: 500;
}

.left-rail-link:hover {
  background-color: var(--bg-subtle);
  color: var(--text-primary);
}

.left-rail-link[aria-current="page"] {
  background-color: var(--status-open-bg);
  color: var(--status-open-fg);
  font-weight: 600;
}

.rail-backdrop {
  display: none;
}

.rail-toggle-button {
  display: none;
}

.app-main-column {
  flex: 1 1 auto;
  min-width: 0;
  display: flex;
  flex-direction: column;
}

.top-status-bar {
  height: var(--topbar-height);
  flex-shrink: 0;
  background-color: var(--bg-surface);
  border-bottom: 1px solid var(--border-default);
  padding: 0 var(--space-6);
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--space-4);
}

.top-status-group {
  display: flex;
  align-items: center;
  gap: var(--space-3);
  min-width: 0;
}

.main-canvas {
  width: 100%;
  max-width: var(--canvas-max-width);
  margin: 0 auto;
  padding: var(--space-6);
}

/* 12-Column Grid & Detail Splits */
.grid-12 {
  display: grid;
  grid-template-columns: repeat(12, minmax(0, 1fr));
  gap: var(--space-6);
}

.col-span-12 { grid-column: span 12; }
.col-span-8 { grid-column: span 8; }
.col-span-7 { grid-column: span 7; }
.col-span-6 { grid-column: span 6; }
.col-span-5 { grid-column: span 5; }
.col-span-4 { grid-column: span 4; }

.detail-grid {
  display: grid;
  grid-template-columns: repeat(12, minmax(0, 1fr));
  gap: var(--space-6);
  align-items: start;
}

.detail-primary {
  grid-column: span 8;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: var(--space-4);
}

.detail-sidebar {
  grid-column: span 4;
  min-width: 0;
  position: sticky;
  top: var(--space-4);
  display: flex;
  flex-direction: column;
  gap: var(--space-4);
}

/* Shared Accessible Focus & UI Primitives */
:focus-visible {
  outline: 2px solid var(--brand-primary);
  outline-offset: 2px;
}

.skip-link {
  position: absolute;
  left: -9999px;
  top: var(--space-2);
  z-index: var(--z-modal);
  background-color: var(--bg-surface);
  color: var(--text-primary);
  border: 1px solid var(--border-strong);
  border-radius: var(--radius-control);
  padding: var(--space-2) var(--space-3);
  text-decoration: none;
}

.skip-link:focus {
  left: var(--space-2);
}

.sr-only {
  position: absolute;
  width: 1px;
  height: 1px;
  padding: 0;
  margin: -1px;
  overflow: hidden;
  clip: rect(0, 0, 0, 0);
  white-space: nowrap;
  border: 0;
}

.btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: var(--space-2);
  min-height: 36px;
  padding: var(--space-2) var(--space-4);
  border-radius: var(--radius-control);
  border: 1px solid transparent;
  font-family: var(--font-sans);
  font-size: var(--text-body-size);
  line-height: var(--text-body-line);
  font-weight: 500;
  text-decoration: none;
  cursor: pointer;
  white-space: nowrap;
}

.btn:disabled,
.btn[aria-disabled="true"] {
  opacity: 0.55;
  cursor: not-allowed;
}

.btn-primary {
  background-color: var(--brand-primary);
  color: #FFFFFF;
}

.btn-primary:hover:not(:disabled) {
  background-color: var(--brand-hover);
}

.btn-secondary {
  background-color: var(--bg-surface);
  color: var(--text-primary);
  border-color: var(--border-strong);
}

.btn-secondary:hover:not(:disabled) {
  background-color: var(--bg-subtle);
}

.btn-danger {
  background-color: var(--danger-primary);
  color: #FFFFFF;
}

.btn-danger:hover:not(:disabled) {
  background-color: var(--danger-hover);
}

.btn-ghost {
  background-color: transparent;
  color: var(--text-secondary);
}

.btn-ghost:hover:not(:disabled) {
  background-color: var(--bg-subtle);
  color: var(--text-primary);
}

.btn-spinner {
  width: 14px;
  height: 14px;
  border: 2px solid currentColor;
  border-right-color: transparent;
  border-radius: var(--radius-pill);
  display: inline-block;
  animation: quorum-spin 0.7s linear infinite;
}

@keyframes quorum-spin {
  to {
    transform: rotate(360deg);
  }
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

.input,
.textarea,
.select {
  width: 100%;
  padding: var(--space-2) var(--space-3);
  border: 1px solid var(--border-strong);
  border-radius: var(--radius-control);
  background-color: var(--bg-surface);
  color: var(--text-primary);
  font-family: var(--font-sans);
  font-size: var(--text-body-size);
  line-height: var(--text-body-line);
}

.input--mono,
.textarea--mono {
  font-family: var(--font-mono);
  font-size: var(--text-mono-code-size);
  line-height: var(--text-mono-code-line);
}

.input[aria-invalid="true"],
.textarea[aria-invalid="true"] {
  border-color: var(--status-danger-fg);
}

.field-error {
  margin: 0;
  font-size: var(--text-meta-size);
  line-height: var(--text-meta-line);
  color: var(--status-danger-fg);
}

.status-badge {
  display: inline-flex;
  align-items: center;
  gap: var(--space-1);
  padding: 2px var(--space-2);
  border-radius: var(--radius-pill);
  font-size: var(--text-meta-size);
  line-height: var(--text-meta-line);
  font-weight: var(--text-meta-weight);
  white-space: nowrap;
}

.status-badge--ready { background-color: var(--status-ready-bg); color: var(--status-ready-fg); }
.status-badge--open { background-color: var(--status-open-bg); color: var(--status-open-fg); }
.status-badge--warn { background-color: var(--status-warn-bg); color: var(--status-warn-fg); }
.status-badge--danger { background-color: var(--status-danger-bg); color: var(--status-danger-fg); }
.status-badge--muted { background-color: var(--status-muted-bg); color: var(--status-muted-fg); }

.banner {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: var(--space-3);
  padding: var(--space-3) var(--space-4);
  border-radius: var(--radius-card);
  border: 1px solid var(--border-default);
}

.banner--danger { background-color: var(--status-danger-bg); color: var(--status-danger-fg); border-color: #FECACA; }
.banner--warn { background-color: var(--status-warn-bg); color: var(--status-warn-fg); border-color: #FDE68A; }
.banner--ready { background-color: var(--status-ready-bg); color: var(--status-ready-fg); border-color: #A7F3D0; }
.banner--open { background-color: var(--status-open-bg); color: var(--status-open-fg); border-color: #BFDBFE; }

.table-container {
  width: 100%;
  overflow-x: auto;
  background-color: var(--bg-surface);
  border: 1px solid var(--border-default);
  border-radius: var(--radius-card);
}

.data-table {
  width: 100%;
  border-collapse: collapse;
  text-align: left;
}

.data-table thead th {
  position: sticky;
  top: 0;
  z-index: var(--z-sticky);
  background-color: var(--bg-subtle);
  color: var(--text-secondary);
  font-size: var(--text-meta-size);
  line-height: var(--text-meta-line);
  font-weight: var(--text-meta-weight);
  padding: var(--space-3) var(--space-4);
  border-bottom: 1px solid var(--border-default);
  white-space: nowrap;
}

.data-table tbody tr {
  min-height: 44px;
  border-bottom: 1px solid var(--border-default);
}

.data-table tbody tr:last-child {
  border-bottom: 0;
}

.data-table tbody td {
  min-height: 44px;
  height: 44px;
  padding: var(--space-2) var(--space-4);
  vertical-align: middle;
  font-size: var(--text-body-size);
  line-height: var(--text-body-line);
}

.data-table .cell-numeric {
  text-align: right;
  font-variant-numeric: tabular-nums;
}

.xdr-well {
  margin: 0;
  padding: var(--space-3);
  background-color: var(--bg-subtle);
  border: 1px solid var(--border-default);
  border-radius: var(--radius-control);
  font-family: var(--font-mono);
  font-size: var(--text-mono-code-size);
  line-height: var(--text-mono-code-line);
  color: var(--text-primary);
  overflow-x: auto;
  overflow-y: auto;
  overflow-wrap: anywhere;
  white-space: pre-wrap;
  max-height: 280px;
}

.modal-backdrop,
.drawer-backdrop {
  position: fixed;
  inset: 0;
  background-color: rgba(15, 23, 42, 0.5);
  z-index: var(--z-backdrop);
  display: flex;
}

.modal-backdrop {
  align-items: center;
  justify-content: center;
  padding: var(--space-4);
}

.modal-dialog {
  width: 100%;
  max-width: 560px;
  min-width: 0;
  background-color: var(--bg-surface);
  border: 1px solid var(--border-default);
  border-radius: var(--radius-card);
  padding: var(--space-6);
  z-index: var(--z-modal);
}

.drawer-backdrop {
  justify-content: flex-end;
}

.drawer-panel {
  width: 100%;
  max-width: 540px;
  height: 100%;
  background-color: var(--bg-surface);
  border-left: 1px solid var(--border-default);
  padding: var(--space-6);
  overflow-y: auto;
  z-index: var(--z-modal);
}

.skeleton {
  background-color: var(--bg-subtle);
  border: 1px solid var(--border-default);
  border-radius: var(--radius-control);
}

.skeleton-line {
  height: 14px;
  width: 100%;
  background-color: var(--bg-subtle);
  border-radius: var(--radius-control);
}

.skeleton-line--short {
  width: 45%;
}

.skeleton-card {
  height: 112px;
  width: 100%;
  background-color: var(--bg-subtle);
  border: 1px solid var(--border-default);
  border-radius: var(--radius-card);
}

@media (max-width: 1279px) and (min-width: 1024px) {
  .left-rail {
    width: var(--rail-width-compact);
  }

  .grid-12,
  .detail-grid {
    gap: var(--space-4);
  }

  .detail-primary { grid-column: span 7; }
  .detail-sidebar { grid-column: span 5; }
}

@media (max-width: 1023px) {
  .rail-toggle-button {
    display: inline-flex;
  }

  .left-rail {
    position: fixed;
    top: 0;
    left: 0;
    bottom: 0;
    width: var(--rail-width-wide);
    z-index: var(--z-rail);
    transform: translateX(-100%);
    transition: transform 160ms ease-out;
  }

  .left-rail--open {
    transform: translateX(0);
  }

  .rail-backdrop {
    display: block;
    position: fixed;
    inset: 0;
    background-color: rgba(15, 23, 42, 0.45);
    z-index: calc(var(--z-rail) - 1);
  }

  .detail-primary,
  .detail-sidebar {
    grid-column: span 12;
    position: static;
  }

  .col-span-8,
  .col-span-7,
  .col-span-6,
  .col-span-5,
  .col-span-4 {
    grid-column: span 12;
  }
}

@media (max-width: 767px) {
  .top-status-bar {
    padding: 0 var(--space-4);
  }

  .main-canvas {
    padding: var(--space-4);
  }

  .grid-12,
  .detail-grid {
    gap: var(--space-4);
  }

  .btn,
  .touch-target {
    min-height: 44px;
  }
}
`;
