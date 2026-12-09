import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router-dom";
import { describe, expect, it, vi } from "vitest";
import { NodeStatusProvider, type NodeStatusClient } from "../../src/context/NodeStatusContext";
import { DashboardPage, type DashboardApiClient } from "../../src/pages/DashboardPage";
import { ApiClientError } from "../../src/services/apiErrors";
import type {
  PaginatedSigningRequestsResponse,
  PaginatedSmartAccountsResponse,
  ReadyResponse,
  SigningRequestSummaryDto,
  SmartAccountDto,
} from "../../src/types/api";

const CONTRACT_ALPHA = "CDDCWYAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAPLVXQU";
const CONTRACT_BETA = "CBBCWYBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBPLVXQU";

function buildSmartAccount(overrides: Partial<SmartAccountDto> = {}): SmartAccountDto {
  return {
    id: "660e8400-e29b-41d4-a716-446655440001",
    networkPassphrase: "Test SDF Network ; September 2015",
    contractId: CONTRACT_ALPHA,
    label: "Treasury Vault",
    currentWasmHash: "a".repeat(64),
    authDigestScheme: "preimage-v1",
    schemeOverride: false,
    createdAt: "2026-12-01T10:00:00.000Z",
    updatedAt: "2026-12-01T10:00:00.000Z",
    ...overrides,
  };
}

function buildSigningRequest(
  overrides: Partial<SigningRequestSummaryDto> = {},
): SigningRequestSummaryDto {
  return {
    id: "550e8400-e29b-41d4-a716-446655440001",
    smartAccountId: "660e8400-e29b-41d4-a716-446655440001",
    smartAccountContractId: CONTRACT_ALPHA,
    title: "Transfer Treasury USDC",
    status: "OPEN",
    requiredThreshold: 2,
    verifiedSignatureCount: 1,
    minExpirationLedger: 1200,
    isWalletMutation: false,
    frozenContextHash: "b".repeat(64),
    createdAt: "2026-12-01T11:00:00.000Z",
    updatedAt: "2026-12-01T11:00:00.000Z",
    ...overrides,
  };
}

function renderDashboardWithProviders({
  dashboardClient,
  readinessResponse = { status: "ready", database: "ok", rpcLatestLedger: 1000 },
  readinessError,
}: {
  dashboardClient: DashboardApiClient;
  readinessResponse?: ReadyResponse;
  readinessError?: Error;
}) {
  const readinessClient: NodeStatusClient = {
    getReady: readinessError
      ? vi.fn().mockRejectedValue(readinessError)
      : vi.fn().mockResolvedValue(readinessResponse),
  };

  return render(
    <MemoryRouter initialEntries={["/"]}>
      <NodeStatusProvider readinessClient={readinessClient}>
        <DashboardPage client={dashboardClient} />
      </NodeStatusProvider>
    </MemoryRouter>,
  );
}

describe("DashboardPage", () => {
  it("shows loading skeletons while dashboard queries are in flight", async () => {
    let resolveAccounts: (value: PaginatedSmartAccountsResponse) => void = () => {};
    let resolveRequests: (value: PaginatedSigningRequestsResponse) => void = () => {};

    const pendingClient: DashboardApiClient = {
      listSmartAccounts: vi.fn(
        () =>
          new Promise<PaginatedSmartAccountsResponse>((resolve) => {
            resolveAccounts = resolve;
          }),
      ),
      listSigningRequests: vi.fn(
        () =>
          new Promise<PaginatedSigningRequestsResponse>((resolve) => {
            resolveRequests = resolve;
          }),
      ),
    };

    renderDashboardWithProviders({ dashboardClient: pendingClient });

    expect(screen.getByLabelText("Loading summary metrics")).toHaveAttribute("aria-busy", "true");
    expect(screen.getByLabelText("Loading requests")).toHaveAttribute("aria-busy", "true");
    expect(screen.getByLabelText("Loading accounts")).toHaveAttribute("aria-busy", "true");
    expect(screen.getByRole("button", { name: "+ New Signing Request" })).toBeDisabled();

    resolveAccounts({ accounts: [], total: 0, limit: 50, offset: 0 });
    resolveRequests({ requests: [], total: 0, limit: 50, offset: 0 });

    await waitFor(() => {
      expect(screen.getByText("No SmartAccounts registered yet")).toBeInTheDocument();
    });
  });

  it("sorts Action Required by minExpirationLedger ASC, computes KPI counts, and caps recent accounts at 5", async () => {
    const accounts: SmartAccountDto[] = [
      buildSmartAccount({
        id: "660e8400-e29b-41d4-a716-446655440001",
        label: "Oldest Account",
        createdAt: "2026-11-01T10:00:00.000Z",
      }),
      buildSmartAccount({
        id: "660e8400-e29b-41d4-a716-446655440002",
        label: "Second Account",
        createdAt: "2026-11-02T10:00:00.000Z",
      }),
      buildSmartAccount({
        id: "660e8400-e29b-41d4-a716-446655440003",
        label: "Third Account",
        createdAt: "2026-11-03T10:00:00.000Z",
      }),
      buildSmartAccount({
        id: "660e8400-e29b-41d4-a716-446655440004",
        label: "Fourth Account",
        createdAt: "2026-11-04T10:00:00.000Z",
      }),
      buildSmartAccount({
        id: "660e8400-e29b-41d4-a716-446655440005",
        label: "Fifth Account",
        authDigestScheme: "legacy-concat",
        contractId: CONTRACT_BETA,
        createdAt: "2026-11-05T10:00:00.000Z",
      }),
      buildSmartAccount({
        id: "660e8400-e29b-41d4-a716-446655440006",
        label: "Newest Account",
        createdAt: "2026-11-06T10:00:00.000Z",
      }),
    ];

    const requests: SigningRequestSummaryDto[] = [
      buildSigningRequest({
        id: "550e8400-e29b-41d4-a716-446655440010",
        title: "Non-urgent Ready Request",
        status: "READY",
        verifiedSignatureCount: 2,
        requiredThreshold: 2,
        minExpirationLedger: 1121,
      }),
      buildSigningRequest({
        id: "550e8400-e29b-41d4-a716-446655440011",
        title: "Boundary Expiring Open Request",
        status: "OPEN",
        verifiedSignatureCount: 1,
        requiredThreshold: 3,
        minExpirationLedger: 1120,
        isWalletMutation: true,
        smartAccountContractId: CONTRACT_BETA,
      }),
      buildSigningRequest({
        id: "550e8400-e29b-41d4-a716-446655440012",
        title: "Urgent Ready Request",
        status: "READY",
        verifiedSignatureCount: 2,
        requiredThreshold: 2,
        minExpirationLedger: 1030,
      }),
      buildSigningRequest({
        id: "550e8400-e29b-41d4-a716-446655440013",
        title: "Already Executed Request",
        status: "EXECUTED",
        verifiedSignatureCount: 2,
        requiredThreshold: 2,
        minExpirationLedger: 1010,
      }),
      buildSigningRequest({
        id: "550e8400-e29b-41d4-a716-446655440014",
        title: "Already Expired Request",
        status: "EXPIRED",
        verifiedSignatureCount: 0,
        requiredThreshold: 2,
        minExpirationLedger: 990,
      }),
    ];

    const dashboardClient: DashboardApiClient = {
      listSmartAccounts: vi.fn().mockResolvedValue({
        accounts,
        total: accounts.length,
        limit: 50,
        offset: 0,
      }),
      listSigningRequests: vi.fn().mockResolvedValue({
        requests,
        total: requests.length,
        limit: 50,
        offset: 0,
      }),
    };

    renderDashboardWithProviders({
      dashboardClient,
      readinessResponse: { status: "ready", database: "ok", rpcLatestLedger: 1000 },
    });

    await waitFor(() => {
      expect(screen.getByRole("link", { name: "Urgent Ready Request" })).toBeInTheDocument();
    });

    const summaryList = screen.getByLabelText("Operational summary");
    expect(summaryList.tagName).toBe("DL");

    const needsSignaturesTerm = within(summaryList).getByText("Needs Signatures");
    expect(needsSignaturesTerm.closest("div")).toHaveTextContent("Needs Signatures1");

    const readyToExecuteTerm = within(summaryList).getByText("Ready to Execute");
    expect(readyToExecuteTerm.closest("div")).toHaveTextContent("Ready to Execute2");

    const expiringSoonTerm = within(summaryList).getByText("Expiring Soon (< 120 Ledgers)");
    expect(expiringSoonTerm.closest("div")).toHaveTextContent("Expiring Soon (< 120 Ledgers)2");

    const actionTable = screen.getByRole("table");
    const tableBodyRows = within(actionTable).getAllByRole("row").slice(1);
    expect(tableBodyRows).toHaveLength(3);

    const renderedTitlesInOrder = tableBodyRows.map((tableRow) => {
      const requestLink = within(tableRow).getAllByRole("link")[0];
      return requestLink.textContent;
    });

    expect(renderedTitlesInOrder).toEqual([
      "Urgent Ready Request",
      "Boundary Expiring Open Request",
      "Non-urgent Ready Request",
    ]);

    expect(screen.queryByText("Already Executed Request")).not.toBeInTheDocument();
    expect(screen.queryByText("Already Expired Request")).not.toBeInTheDocument();

    expect(screen.getByRole("link", { name: "Urgent Ready Request" })).toHaveAttribute(
      "href",
      "/requests/550e8400-e29b-41d4-a716-446655440012",
    );

    expect(within(tableBodyRows[1]).getByText("MUTATION GUARD")).toBeInTheDocument();
    expect(within(tableBodyRows[1]).getByText("1 / 3")).toBeInTheDocument();
    expect(within(tableBodyRows[1]).getByLabelText(CONTRACT_BETA)).toHaveTextContent(
      "CBBCWY...PLVXQU",
    );

    const accountsPanel = screen.getByRole("region", { name: "Registered Smart Accounts" });
    const accountItems = within(accountsPanel).getAllByRole("listitem");
    expect(accountItems).toHaveLength(5);
    expect(within(accountsPanel).queryByText("Oldest Account")).not.toBeInTheDocument();
    expect(within(accountsPanel).getByRole("link", { name: "Newest Account" })).toHaveAttribute(
      "href",
      "/accounts/660e8400-e29b-41d4-a716-446655440006",
    );
    expect(within(accountsPanel).getByText("legacy-concat")).toBeInTheDocument();
    expect(within(accountsPanel).getByRole("link", { name: "View All Accounts" })).toHaveAttribute(
      "href",
      "/accounts",
    );

    const newRequestLink = screen.getByRole("link", { name: "+ New Signing Request" });
    expect(newRequestLink).toHaveAttribute("href", "/requests/new");
    expect(screen.getByRole("link", { name: "+ Register Smart Account" })).toHaveAttribute(
      "href",
      "/accounts?register=1",
    );
  });

  it("renders zero-account empty state and disables + New Signing Request with tooltip", async () => {
    const dashboardClient: DashboardApiClient = {
      listSmartAccounts: vi.fn().mockResolvedValue({
        accounts: [],
        total: 0,
        limit: 50,
        offset: 0,
      }),
      listSigningRequests: vi.fn().mockResolvedValue({
        requests: [],
        total: 0,
        limit: 50,
        offset: 0,
      }),
    };

    renderDashboardWithProviders({ dashboardClient });

    await waitFor(() => {
      expect(screen.getByText("No SmartAccounts registered yet")).toBeInTheDocument();
    });

    const newRequestButton = screen.getByRole("button", { name: "+ New Signing Request" });
    expect(newRequestButton).toBeDisabled();
    expect(newRequestButton).toHaveAttribute(
      "title",
      "Register at least one SmartAccount before creating a signing request.",
    );

    expect(screen.getByRole("link", { name: "Register Your First Account" })).toHaveAttribute(
      "href",
      "/accounts?register=1",
    );
    expect(screen.getByRole("link", { name: "+ Register Smart Account" })).toHaveAttribute(
      "href",
      "/accounts?register=1",
    );
  });

  it("renders zero-open-requests empty state when accounts exist but no OPEN/READY requests exist", async () => {
    const dashboardClient: DashboardApiClient = {
      listSmartAccounts: vi.fn().mockResolvedValue({
        accounts: [buildSmartAccount()],
        total: 1,
        limit: 50,
        offset: 0,
      }),
      listSigningRequests: vi.fn().mockResolvedValue({
        requests: [buildSigningRequest({ status: "EXECUTED" })],
        total: 1,
        limit: 50,
        offset: 0,
      }),
    };

    renderDashboardWithProviders({ dashboardClient });

    await waitFor(() => {
      expect(screen.getByText("No open signing requests")).toBeInTheDocument();
    });

    expect(screen.getByRole("link", { name: "Create Signing Request" })).toHaveAttribute(
      "href",
      "/requests/new",
    );
    expect(screen.getByRole("link", { name: "+ New Signing Request" })).toHaveAttribute(
      "href",
      "/requests/new",
    );
  });

  it("displays an inline error banner on 500 or network error and recovers on Retry", async () => {
    const listSmartAccountsMock = vi
      .fn()
      .mockRejectedValueOnce(
        new ApiClientError({
          status: 500,
          code: "INTERNAL_ERROR",
          message: "Database query failed",
        }),
      )
      .mockResolvedValueOnce({
        accounts: [buildSmartAccount()],
        total: 1,
        limit: 50,
        offset: 0,
      });

    const listSigningRequestsMock = vi
      .fn()
      .mockRejectedValueOnce(new TypeError("Failed to fetch"))
      .mockResolvedValueOnce({
        requests: [buildSigningRequest({ title: "Recovered Quorum Proposal" })],
        total: 1,
        limit: 50,
        offset: 0,
      });

    const user = userEvent.setup();
    renderDashboardWithProviders({
      dashboardClient: {
        listSmartAccounts: listSmartAccountsMock,
        listSigningRequests: listSigningRequestsMock,
      },
    });

    const errorBanner = await screen.findByRole("alert");
    expect(errorBanner).toHaveTextContent("Failed to load dashboard data");
    expect(screen.queryByText("No SmartAccounts registered yet")).not.toBeInTheDocument();

    const retryButton = within(errorBanner).getByRole("button", { name: "Retry" });
    await user.click(retryButton);

    await waitFor(() => {
      expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    });
    expect(screen.getByRole("link", { name: "Recovered Quorum Proposal" })).toBeInTheDocument();
  });

  it("disables + New Signing Request when node status is degraded", async () => {
    const dashboardClient: DashboardApiClient = {
      listSmartAccounts: vi.fn().mockResolvedValue({
        accounts: [buildSmartAccount()],
        total: 1,
        limit: 50,
        offset: 0,
      }),
      listSigningRequests: vi.fn().mockResolvedValue({
        requests: [],
        total: 0,
        limit: 50,
        offset: 0,
      }),
    };

    renderDashboardWithProviders({
      dashboardClient,
      readinessError: new ApiClientError({
        status: 503,
        code: "SERVICE_UNAVAILABLE",
        message: "RPC offline",
      }),
    });

    await waitFor(() => {
      expect(screen.getByText("No open signing requests")).toBeInTheDocument();
    });

    const newRequestButton = screen.getByRole("button", { name: "+ New Signing Request" });
    expect(newRequestButton).toBeDisabled();
    expect(newRequestButton).toHaveAttribute(
      "title",
      "Coordinator or Stellar RPC is unavailable. New signing requests are disabled until connectivity recovers.",
    );

    const summaryList = screen.getByLabelText("Operational summary");
    const expiringSoonTerm = within(summaryList).getByText("Expiring Soon (< 120 Ledgers)");
    expect(expiringSoonTerm.closest("div")).toHaveTextContent("Expiring Soon (< 120 Ledgers)0");
  });

  it("retrieves signing requests across multiple pages so KPIs and Action Required include page 2+", async () => {
    const pageOneRequests = Array.from({ length: 100 }, (_, index) =>
      buildSigningRequest({
        id: `550e8400-e29b-41d4-a716-${String(index).padStart(12, "0")}`,
        title: `Executed Request ${index + 1}`,
        status: "EXECUTED",
        minExpirationLedger: 2000 + index,
      }),
    );
    const pageTwoRequests = [
      buildSigningRequest({
        id: "550e8400-e29b-41d4-a716-000000000101",
        title: "Urgent Page-2 Open Request",
        status: "OPEN",
        minExpirationLedger: 1050,
      }),
      buildSigningRequest({
        id: "550e8400-e29b-41d4-a716-000000000102",
        title: "Page-2 Ready Request",
        status: "READY",
        minExpirationLedger: 1500,
      }),
    ];

    const listSigningRequestsMock = vi
      .fn()
      .mockResolvedValueOnce({
        requests: pageOneRequests,
        total: 102,
        limit: 100,
        offset: 0,
      })
      .mockResolvedValueOnce({
        requests: pageTwoRequests,
        total: 102,
        limit: 100,
        offset: 100,
      });

    renderDashboardWithProviders({
      dashboardClient: {
        listSmartAccounts: vi.fn().mockResolvedValue({
          accounts: [buildSmartAccount()],
          total: 1,
          limit: 100,
          offset: 0,
        }),
        listSigningRequests: listSigningRequestsMock,
      },
    });

    expect(await screen.findByText("Urgent Page-2 Open Request")).toBeInTheDocument();
    expect(screen.getByText("Page-2 Ready Request")).toBeInTheDocument();

    expect(listSigningRequestsMock).toHaveBeenNthCalledWith(1, { limit: 100, offset: 0 });
    expect(listSigningRequestsMock).toHaveBeenNthCalledWith(2, { limit: 100, offset: 100 });

    const summaryList = screen.getByLabelText("Operational summary");
    expect(within(summaryList).getByText("Needs Signatures").closest("div")).toHaveTextContent(
      "Needs Signatures1",
    );
    expect(within(summaryList).getByText("Ready to Execute").closest("div")).toHaveTextContent(
      "Ready to Execute1",
    );
    expect(
      within(summaryList).getByText("Expiring Soon (< 120 Ledgers)").closest("div"),
    ).toHaveTextContent("Expiring Soon (< 120 Ledgers)1");
  });
});
