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
});
