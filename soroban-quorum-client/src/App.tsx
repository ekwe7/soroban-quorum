import { BrowserRouter, Route, Routes, useInRouterContext } from "react-router-dom";
import { AppShell } from "./components/layout/AppShell";
import { ErrorBoundary } from "./components/layout/ErrorBoundary";
import { NodeStatusProvider } from "./context/NodeStatusContext";
import { OperatorAuthProvider } from "./context/OperatorAuthContext";
import { DashboardPage } from "./pages/DashboardPage";
import { AppShell } from "./components/AppShell";
import { RoutePlaceholder } from "./pages/RoutePlaceholder";

export function AppRoutes() {
  return (
    <Routes>
      <Route element={<AppShell />}>
        <Route path="/" element={<DashboardPage />} />
        <Route
          path="/accounts"
          element={
            <RoutePlaceholder
              routeId="accounts-list"
              title="Smart Accounts"
              description="Registered Soroban SmartAccount contracts, WASM hashes, and auth digest schemes."
            />
          }
        />
        <Route
          path="/accounts/:accountId"
          element={
            <RoutePlaceholder
              routeId="account-detail"
              title="Smart Account Detail"
              description="Contract metadata, digest scheme diagnostics, and associated signing requests."
        <Route
          path="/"
          element={
            <RoutePlaceholder
              routeId="overview"
              title="Operational Overview"
              description="Dashboard summary of RPC readiness, pending quorum requests, and recent outcomes."
            />
          }
        />
        <Route
          path="/requests"
          element={
            <RoutePlaceholder
              routeId="requests-list"
              title="Signing Requests"
              description="Operational queue of multi-party authorization requests across lifecycle states."
          path="/accounts"
          element={
            <RoutePlaceholder
              routeId="accounts-list"
              title="Smart Accounts"
              description="Registered Soroban SmartAccount contracts, WASM hashes, and auth digest schemes."
            />
          }
        />
        <Route
          path="/accounts/:accountId"
          element={
            <RoutePlaceholder
              routeId="account-detail"
              title="Smart Account Detail"
              description="Contract metadata, digest scheme diagnostics, and associated signing requests."
            />
          }
        />
        <Route
          path="/requests"
          element={
            <RoutePlaceholder
              routeId="requests-list"
              title="Signing Requests"
              description="Operational queue of multi-party authorization requests across lifecycle states."
            />
          }
        />
        <Route
          path="/requests/new"
          element={
            <RoutePlaceholder
              routeId="request-create"
              title="New Signing Request"
              description="Proposal builder for freezing authorization entries and assigning signers."
            />
          }
        />
        <Route
          path="/requests/:requestId"
          element={
            <RoutePlaceholder
              routeId="request-detail"
              title="Signing Request Workspace"
              description="Frozen context summary, authorization entries, and participant signature progress."
            />
          }
        />
        <Route
          path="/requests/:requestId/sessions/:sessionId"
          element={
            <RoutePlaceholder
              routeId="signing-session"
              title="Signing Session"
              description="Co-signer verification workspace for Ed25519, WebAuthn passkey, and delegated wallet signing."
            />
          }
        />
        <Route
          path="/requests/:requestId/execute"
          element={
            <RoutePlaceholder
              routeId="request-execute"
              title="Assemble, Re-Simulate & Execute"
              description="Outer transaction assembly, simulation verification, and network broadcast console."
            />
          }
        />
        <Route
          path="/requests/:requestId/audit"
          element={
            <RoutePlaceholder
              routeId="request-audit"
              title="Audit Trail & Integrity Chain"
              description="Chronological SHA-256 hash-chained audit events and integrity verification."
            />
          }
        />
        <Route
          path="/settings"
          element={
            <RoutePlaceholder
              routeId="settings"
              title="Settings & Network"
              description="Read-only node readiness, network passphrase, and API endpoint diagnostics."
            />
          }
        />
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
      <OperatorAuthProvider>
        <NodeStatusProvider>
          <AppRoutes />
        </NodeStatusProvider>
      </OperatorAuthProvider>
    </ErrorBoundary>
  );

  if (hasRouterContext) {
    return applicationTree;
  }

  return <BrowserRouter>{applicationTree}</BrowserRouter>;

export function App() {
  const hasRouterContext = useInRouterContext();

  if (hasRouterContext) {
    return <AppRoutes />;
  }

  return (
    <BrowserRouter>
      <AppRoutes />
    </BrowserRouter>
  );
}
