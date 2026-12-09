import { BrowserRouter, Route, Routes, useInRouterContext } from "react-router-dom";
import { AppShell } from "./components/layout/AppShell";
import { ErrorBoundary } from "./components/layout/ErrorBoundary";
import { NodeStatusProvider } from "./context/NodeStatusContext";
import { OperatorAuthProvider } from "./context/OperatorAuthContext";
import { ThemeProvider } from "./context/ThemeContext";
import { CloneRequestDraftProvider } from "./hooks/useCloneRequestDraft";
import { AuditTrailPage } from "./pages/AuditTrailPage";
import { CreateSigningRequestPage } from "./pages/CreateSigningRequestPage";
import { DashboardPage } from "./pages/DashboardPage";
import { GlobalAuditPage } from "./pages/GlobalAuditPage";
import { OperationalMetricsPage } from "./pages/OperationalMetricsPage";
import { RequestExecutePage } from "./pages/RequestExecutePage";
import { RoutePlaceholder } from "./pages/RoutePlaceholder";
import { SettingsPage } from "./pages/SettingsPage";
import { SigningRequestsPage } from "./pages/SigningRequestsPage";
import { SigningRequestDetailPage } from "./pages/SigningRequestDetailPage";
import { SigningSessionPage } from "./pages/SigningSessionPage";
import { SmartAccountDetailPage } from "./pages/SmartAccountDetailPage";
import { SmartAccountsPage } from "./pages/SmartAccountsPage";

export function AppRoutes() {
  return (
    <Routes>
      <Route element={<AppShell />}>
        <Route path="/" element={<DashboardPage />} />
        <Route path="/accounts" element={<SmartAccountsPage />} />
        <Route path="/accounts/:accountId" element={<SmartAccountDetailPage />} />
        <Route path="/requests" element={<SigningRequestsPage />} />
        <Route path="/requests/new" element={<CreateSigningRequestPage />} />
        <Route path="/requests/:requestId" element={<SigningRequestDetailPage />} />
        <Route path="/requests/:requestId/sessions/:sessionId" element={<SigningSessionPage />} />
        <Route path="/requests/:requestId/execute" element={<RequestExecutePage />} />
        <Route path="/requests/:requestId/audit" element={<AuditTrailPage />} />
        <Route path="/audit" element={<GlobalAuditPage />} />
        <Route path="/metrics" element={<OperationalMetricsPage />} />
        <Route path="/settings" element={<SettingsPage />} />
        <Route
          path="/error"
          element={
            <RoutePlaceholder
              routeId="error"
              title="Application Error"
              description="An unexpected error occurred while loading the requested coordination view."
              badgeLabel="Error"
              badgeVariant="danger"
            />
          }
        />
        <Route
          path="*"
          element={
            <RoutePlaceholder
              routeId="not-found"
              title="Page Not Found"
              description="The requested route does not match any Soroban Quorum console view."
              badgeLabel="404 Not Found"
              badgeVariant="muted"
            />
          }
        />
      </Route>
    </Routes>
  );
}

export function App() {
  const hasRouterContext = useInRouterContext();

  const applicationTree = (
    <ErrorBoundary>
      <ThemeProvider>
        <OperatorAuthProvider>
          <NodeStatusProvider>
            <CloneRequestDraftProvider>
              <AppRoutes />
            </CloneRequestDraftProvider>
          </NodeStatusProvider>
        </OperatorAuthProvider>
      </ThemeProvider>
    </ErrorBoundary>
  );

  if (hasRouterContext) {
    return applicationTree;
  }

  return <BrowserRouter>{applicationTree}</BrowserRouter>;
}
