import { render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { App } from "../../src/App";

interface RouteExpectation {
  initialPath: string;
  expectedHeading: string;
  expectedParamValue?: string;
}

const ROUTE_CASES: readonly RouteExpectation[] = [
  { initialPath: "/", expectedHeading: "Operational Overview" },
  { initialPath: "/accounts", expectedHeading: "Smart Accounts" },
  {
    initialPath: "/accounts/acc-123",
    expectedHeading: "Invalid SmartAccount ID",
    expectedParamValue: "acc-123",
  },
  { initialPath: "/requests", expectedHeading: "Signing Requests" },
  { initialPath: "/requests/new", expectedHeading: "New Signing Request" },
  {
    initialPath: "/requests/req-456",
    expectedHeading: "Invalid Signing Request ID",
    expectedParamValue: "req-456",
  },
  {
    initialPath: "/requests/req-456/sessions/sess-789",
    expectedHeading: "Invalid Signing Session ID",
    expectedParamValue: "sess-789",
  },
  {
    initialPath: "/requests/req-456/execute",
    expectedHeading: "Invalid Signing Request ID",
    expectedParamValue: "req-456",
  },
  {
    initialPath: "/requests/req-456/audit",
    expectedHeading: "Invalid Signing Request ID",
    expectedParamValue: "req-456",
  },
  { initialPath: "/audit", expectedHeading: "Global Audit Log" },
  { initialPath: "/metrics", expectedHeading: "Operational Metrics" },
  { initialPath: "/settings", expectedHeading: "Settings & Network" },
  { initialPath: "/error", expectedHeading: "Application Error" },
  { initialPath: "/nonexistent", expectedHeading: "Page Not Found" },
];

describe("App route resolution", () => {
  beforeEach(() => {
    vi.spyOn(globalThis, "fetch").mockImplementation(async (requestInput) => {
      const requestUrl = String(requestInput);
      if (requestUrl.includes("/v1/smart-accounts")) {
        return new Response(JSON.stringify({ accounts: [], total: 0, limit: 50, offset: 0 }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }
      if (requestUrl.includes("/v1/signing-requests")) {
        return new Response(JSON.stringify({ requests: [], total: 0, limit: 50, offset: 0 }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }
      if (requestUrl.includes("/v1/audit")) {
        return new Response(
          JSON.stringify({
            chainIntegrity: { valid: true },
            chainValid: true,
            total: 0,
            limit: 25,
            offset: 0,
            events: [],
          }),
          {
            status: 200,
            headers: { "Content-Type": "application/json" },
          },
        );
      }
      if (requestUrl.includes("/v1/metrics")) {
        return new Response(
          JSON.stringify({
            timestamp: "2026-12-09T18:30:00.000Z",
            counters: {
              relayer_submission_accepted_total: 0,
              relayer_submission_ambiguous_total: 0,
              relayer_submission_rejected_total: 0,
              relayer_submission_recovered_total: 0,
              relayer_duplicate_conflict_total: 0,
              relayer_rate_limited_total: 0,
              relayer_retry_scheduled_total: 0,
              relayer_retry_delayed_total: 0,
              relayer_retry_cap_reached_total: 0,
              relayer_idempotency_gone_total: 0,
              relayer_reconciliation_success_total: 0,
              relayer_reconciliation_failure_total: 0,
              relayer_worker_lease_acquired_total: 0,
              relayer_worker_claim_conflict_total: 0,
              relayer_worker_lease_expired_takeover_total: 0,
              relayer_worker_tick_error_total: 0,
            },
            gauges: {
              relayer_attempts_submitted_gauge: 0,
              relayer_attempts_timeout_gauge: 0,
              relayer_attempts_active_lease_gauge: 0,
              relayer_attempts_expired_lease_gauge: 0,
              relayer_attempts_scheduled_backoff_gauge: 0,
              relayer_attempts_idempotency_gone_gauge: 0,
            },
          }),
          {
            status: 200,
            headers: { "Content-Type": "application/json" },
          },
        );
      }
      if (requestUrl.includes("/v1/config")) {
        return new Response(
          JSON.stringify({
            networkPassphrase: "Test SDF Network ; September 2015",
            sorobanRpcUrl: "https://soroban-testnet.stellar.org",
            webauthnRpId: "localhost",
            authExpirationMinBufferLedgers: 120,
            relayerConfigured: false,
            authRequired: false,
          }),
          {
            status: 200,
            headers: { "Content-Type": "application/json" },
          },
        );
      }
      return new Response(
        JSON.stringify({ status: "ready", database: "ok", rpcLatestLedger: 123456 }),
        {
          status: 200,
          headers: { "Content-Type": "application/json" },
        },
      );
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it.each(ROUTE_CASES)(
    "resolves $initialPath to $expectedHeading",
    async ({ initialPath, expectedHeading, expectedParamValue }) => {
      render(
        <MemoryRouter initialEntries={[initialPath]}>
          <App />
        </MemoryRouter>,
      );

      expect(screen.getByRole("heading", { level: 1, name: expectedHeading })).toBeInTheDocument();

      if (expectedParamValue) {
        expect(screen.getByText(expectedParamValue)).toBeInTheDocument();
      }

      await waitFor(() => {
        expect(screen.getByText("Ready • Ledger #123456")).toBeInTheDocument();
      });
    },
  );

  it("hides Metrics navigation from unauthenticated users", async () => {
    render(
      <MemoryRouter initialEntries={["/"]}>
        <App />
      </MemoryRouter>,
    );

    expect(screen.getByRole("link", { name: "Audit Log" })).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: "Metrics" })).not.toBeInTheDocument();

    await waitFor(() => {
      expect(screen.getByText("Ready • Ledger #123456")).toBeInTheDocument();
    });
  });
});
