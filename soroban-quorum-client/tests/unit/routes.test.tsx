import { render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { describe, expect, it } from "vitest";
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
    expectedHeading: "Smart Account Detail",
    expectedParamValue: "acc-123",
  },
  { initialPath: "/requests", expectedHeading: "Signing Requests" },
  { initialPath: "/requests/new", expectedHeading: "New Signing Request" },
  {
    initialPath: "/requests/req-456",
    expectedHeading: "Signing Request Workspace",
    expectedParamValue: "req-456",
  },
  {
    initialPath: "/requests/req-456/sessions/sess-789",
    expectedHeading: "Signing Session",
    expectedParamValue: "sess-789",
  },
  {
    initialPath: "/requests/req-456/execute",
    expectedHeading: "Assemble, Re-Simulate & Execute",
    expectedParamValue: "req-456",
  },
  {
    initialPath: "/requests/req-456/audit",
    expectedHeading: "Audit Trail & Integrity Chain",
    expectedParamValue: "req-456",
  },
  { initialPath: "/settings", expectedHeading: "Settings & Network" },
  { initialPath: "/error", expectedHeading: "Application Error" },
  { initialPath: "/nonexistent", expectedHeading: "Page Not Found" },
];

describe("App route resolution", () => {
  it.each(ROUTE_CASES)(
    "resolves $initialPath to $expectedHeading",
    ({ initialPath, expectedHeading, expectedParamValue }) => {
      render(
        <MemoryRouter initialEntries={[initialPath]}>
          <App />
        </MemoryRouter>,
      );

      expect(screen.getByRole("heading", { level: 1, name: expectedHeading })).toBeInTheDocument();

      if (expectedParamValue) {
        expect(screen.getByText(expectedParamValue)).toBeInTheDocument();
      }
    },
  );
});
