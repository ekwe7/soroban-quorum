import { Component, type ErrorInfo, type ReactNode } from "react";

export interface ErrorBoundaryProps {
  children: ReactNode;
  onResetToOverview?: () => void;
}

interface ErrorBoundaryState {
  hasError: boolean;
  errorMessage: string;
}

export class ErrorBoundary extends Component<ErrorBoundaryProps, ErrorBoundaryState> {
  state: ErrorBoundaryState = {
    hasError: false,
    errorMessage: "",
  };

  static getDerivedStateFromError(error: Error): ErrorBoundaryState {
    return {
      hasError: true,
      errorMessage: error.message || "Unexpected rendering error",
    };
  }

  componentDidCatch(_error: Error, _errorInfo: ErrorInfo): void {
    // Error details are captured in boundary state for user recovery UI.
  }

  private handleReloadPage = (): void => {
    window.location.reload();
  };

  private handleReturnToOverview = (): void => {
    this.setState({ hasError: false, errorMessage: "" });
    if (this.props.onResetToOverview) {
      this.props.onResetToOverview();
    } else {
      window.location.assign("/");
    }
  };

  render(): ReactNode {
    if (!this.state.hasError) {
      return this.props.children;
    }

    return (
      <div className="error-boundary-container">
        <style>{ERROR_BOUNDARY_STYLES}</style>
        <section
          className="error-boundary-card"
          role="alert"
          aria-labelledby="error-boundary-title"
        >
          <span className="status-badge status-badge--danger">
            <span aria-hidden="true">⚠</span>
            <span>Render Error</span>
          </span>
          <h1 id="error-boundary-title" className="text-page-title">
            Unable to display this view
          </h1>
          <p className="text-body">{this.state.errorMessage}</p>
          <div className="error-boundary-actions">
            <button type="button" className="btn btn-primary" onClick={this.handleReloadPage}>
              Reload Page
            </button>
            <button
              type="button"
              className="btn btn-secondary"
              onClick={this.handleReturnToOverview}
            >
              Return to Overview
            </button>
          </div>
        </section>
      </div>
    );
  }
}

const ERROR_BOUNDARY_STYLES = `
.error-boundary-container {
  min-height: 100vh;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: var(--space-6);
  background-color: var(--bg-canvas);
}

.error-boundary-card {
  width: 100%;
  max-width: 520px;
  background-color: var(--bg-surface);
  border: 1px solid var(--border-default);
  border-radius: var(--radius-card);
  padding: var(--space-6);
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: var(--space-3);
}

.error-boundary-actions {
  display: flex;
  flex-wrap: wrap;
  gap: var(--space-3);
  margin-top: var(--space-2);
}
`;
