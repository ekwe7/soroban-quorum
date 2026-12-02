import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { AppShell } from "../../src/components/layout/AppShell";
import { NodeStatusProvider, type NodeStatusClient } from "../../src/context/NodeStatusContext";
import { OperatorAuthProvider, useOperatorAuth } from "../../src/context/OperatorAuthContext";
import {
  SigningRequestsPage,
  type SigningRequestsPageClient,
} from "../../src/pages/SigningRequestsPage";
import { ApiClientError } from "../../src/services/apiErrors";
import type { SigningRequestSummaryDto } from "../../src/types/api";

const CONTRACT_ALPHA = `C${"A".repeat(55)}`;
const CONTRACT_BETA = `C${"B".repeat(55)}`;
const ACCOUNT_UUID_ONE = "660e8400-e29b-41d4-a716-446655440001";
const REQUEST_UUID_ONE = "550e8400-e29b-41d4-a716-446655440011";
const REQUEST_UUID_TWO = "550e8400-e29b-41d4-a716-446655440012";
const REQUEST_UUID_THREE = "550e8400-e29b-41d4-a716-446655440013";
const REQUEST_UUID_FOUR = "550e8400-e29b-41d4-a716-446655440014";

function buildSigningRequest(
  overrides: Partial<SigningRequestSummaryDto> = {},
): SigningRequestSummaryDto {
  return {
    id: REQUEST_UUID_ONE,
    smartAccountId: ACCOUNT_UUID_ONE,
    smartAccountContractId: CONTRACT_ALPHA,
    title: "Weekly Treasury Transfer",
    status: "OPEN",
    requiredThreshold: 2,
    verifiedSignatureCount: 1,
    minExpirationLedger: 1200,
    isWalletMutation: false,
    frozenContextHash: "a".repeat(64),
    createdAt: "2026-12-01T10:00:00.000Z",
    updatedAt: "2026-12-01T10:00:00.000Z",
    ...overrides,
  };
}

function UnauthorizedTriggerProbe() {
  const { isAuthenticated, actorLabel, onUnauthorized } = useOperatorAuth();
  return (
    <div>
      <span data-testid="auth-status-summary">
        {isAuthenticated ? `authenticated:${actorLabel}` : "anonymous"}
      </span>
      <button type="button" onClick={onUnauthorized}>
        Simulate 401 Unauthorized
      </button>
    </div>
  );
}

function renderSigningRequestsRoute({
  initialPath = "/requests",
  requestsClient,
  pageSize,
  includeAppShell = false,
}: {
  initialPath?: string;
  requestsClient: SigningRequestsPageClient;
  pageSize?: number;
  includeAppShell?: boolean;
}) {
  const readinessClient: NodeStatusClient = {
    getReady: vi.fn().mockResolvedValue({
      status: "ready",
      database: "ok",
      rpcLatestLedger: 1000,
    }),
  };

  return render(
    <MemoryRouter initialEntries={[initialPath]}>
      <OperatorAuthProvider>
        <NodeStatusProvider readinessClient={readinessClient}>
          <UnauthorizedTriggerProbe />
          <Routes>
            {includeAppShell ? (
              <Route element={<AppShell />}>
                <Route
                  path="/requests"
                  element={<SigningRequestsPage client={requestsClient} pageSize={pageSize} />}
                />
              </Route>
            ) : (
              <Route
                path="/requests"
                element={<SigningRequestsPage client={requestsClient} pageSize={pageSize} />}
              />
            )}
          </Routes>
        </NodeStatusProvider>
      </OperatorAuthProvider>
    </MemoryRouter>,
  );
}

describe("SigningRequestsPage", () => {
  beforeEach(() => {
    window.localStorage.clear();
    window.sessionStorage.clear();
  });

  it("renders requests with verifiedSignatureCount, MUTATION_GUARD badge, and links", async () => {
    const openMutationRequest = buildSigningRequest({
      id: REQUEST_UUID_ONE,
      title: "Rotate SmartAccount Signers",
      status: "OPEN",
      requiredThreshold: 3,
      verifiedSignatureCount: 2,
      isWalletMutation: true,
      minExpirationLedger: 1050,
    });
    const readyRequest = buildSigningRequest({
      id: REQUEST_UUID_TWO,
      title: "Vendor Settlement Payout",
      status: "READY",
      requiredThreshold: 2,
      verifiedSignatureCount: 2,
      isWalletMutation: false,
      minExpirationLedger: 1500,
    });

    const listSigningRequestsMock = vi.fn().mockResolvedValue({
      requests: [openMutationRequest, readyRequest],
      total: 2,
      limit: 25,
      offset: 0,
    });

    renderSigningRequestsRoute({
      requestsClient: { listSigningRequests: listSigningRequestsMock },
    });

    expect(
      await screen.findByRole("link", { name: "Rotate SmartAccount Signers" }),
    ).toHaveAttribute("href", `/requests/${REQUEST_UUID_ONE}`);
    expect(screen.getByRole("link", { name: "+ New Signing Request" })).toHaveAttribute(
      "href",
      "/requests/new",
    );
    expect(screen.getByText("MUTATION GUARD")).toBeInTheDocument();
    expect(screen.getByLabelText("2 of 3 verified signatures")).toHaveTextContent("2 / 3");
    expect(screen.getByLabelText("2 of 2 verified signatures")).toHaveTextContent("2 / 2");
  });

  it("updates aria-selected tabs, calls listSigningRequests by status, and handles Attention bucket", async () => {
    const openRequest = buildSigningRequest({
      id: REQUEST_UUID_ONE,
      title: "Open Transfer",
      status: "OPEN",
    });
    const readyRequest = buildSigningRequest({
      id: REQUEST_UUID_TWO,
      title: "Ready Transfer",
      status: "READY",
    });
    const failedRequest = buildSigningRequest({
      id: REQUEST_UUID_THREE,
      title: "Failed Outer Fee",
      status: "FAILED",
    });
    const expiredRequest = buildSigningRequest({
      id: REQUEST_UUID_FOUR,
      title: "Expired Authorization",
      status: "EXPIRED",
    });

    const allRequests = [openRequest, readyRequest, failedRequest, expiredRequest];
    const listSigningRequestsMock = vi.fn().mockImplementation(async (query = {}) => {
      const filtered = query.status
        ? allRequests.filter((item) => item.status === query.status)
        : allRequests;
      return {
        requests: filtered,
        total: filtered.length,
        limit: query.limit ?? 25,
        offset: query.offset ?? 0,
      };
    });

    const user = userEvent.setup();
    renderSigningRequestsRoute({
      requestsClient: { listSigningRequests: listSigningRequestsMock },
    });

    expect(await screen.findByText("Open Transfer")).toBeInTheDocument();
    expect(screen.getByRole("tab", { name: "All" })).toHaveAttribute("aria-selected", "true");

    const openTab = screen.getByRole("tab", { name: "Open" });
    await user.click(openTab);
    await waitFor(() => {
      expect(openTab).toHaveAttribute("aria-selected", "true");
    });
    expect(listSigningRequestsMock).toHaveBeenLastCalledWith(
      expect.objectContaining({ status: "OPEN", offset: 0 }),
    );
    expect(screen.getByText("Open Transfer")).toBeInTheDocument();
    expect(screen.queryByText("Ready Transfer")).not.toBeInTheDocument();

    const attentionTab = screen.getByRole("tab", { name: "Attention" });
    await user.click(attentionTab);
    await waitFor(() => {
      expect(attentionTab).toHaveAttribute("aria-selected", "true");
    });
    expect(listSigningRequestsMock).toHaveBeenLastCalledWith(
      expect.objectContaining({ limit: 100, offset: 0 }),
    );
    expect(screen.getByText("Failed Outer Fee")).toBeInTheDocument();
    expect(screen.getByText("Expired Authorization")).toBeInTheDocument();
    expect(screen.queryByText("Open Transfer")).not.toBeInTheDocument();
  });

  it("filters by search query across title, contractId, frozenContextHash, and id, and supports pagination", async () => {
    const firstPageItem = buildSigningRequest({
      id: REQUEST_UUID_ONE,
      title: "Treasury Batch 1",
      smartAccountContractId: CONTRACT_ALPHA,
      frozenContextHash: "1".repeat(64),
    });
    const secondPageItem = buildSigningRequest({
      id: REQUEST_UUID_TWO,
      title: "Payroll Batch 2",
      smartAccountContractId: CONTRACT_BETA,
      frozenContextHash: "9".repeat(64),
    });

    const allItems = [firstPageItem, secondPageItem];
    const listSigningRequestsMock = vi.fn().mockImplementation(async (query = {}) => {
      const search = String(query.search ?? "")
        .trim()
        .toLowerCase();
      const filtered = search
        ? allItems.filter(
            (item) =>
              item.title.toLowerCase().includes(search) ||
              item.smartAccountContractId.toLowerCase().includes(search) ||
              item.frozenContextHash.toLowerCase().includes(search) ||
              item.id.toLowerCase().includes(search),
          )
        : allItems;
      const limit = query.limit ?? 1;
      const offset = query.offset ?? 0;
      return {
        requests: filtered.slice(offset, offset + limit),
        total: filtered.length,
        limit,
        offset,
      };
    });

    const user = userEvent.setup();
    renderSigningRequestsRoute({
      pageSize: 1,
      requestsClient: { listSigningRequests: listSigningRequestsMock },
    });

    expect(await screen.findByText("Treasury Batch 1")).toBeInTheDocument();
    expect(screen.getByText("Showing 1–1 of 2")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Previous" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Next" })).toBeEnabled();

    await user.click(screen.getByRole("button", { name: "Next" }));
    expect(await screen.findByText("Payroll Batch 2")).toBeInTheDocument();
    expect(listSigningRequestsMock).toHaveBeenLastCalledWith(
      expect.objectContaining({ limit: 1, offset: 1 }),
    );
    expect(screen.getByRole("button", { name: "Previous" })).toBeEnabled();
    expect(screen.getByRole("button", { name: "Next" })).toBeDisabled();

    const searchInput = screen.getByLabelText("Search Signing Requests");
    await user.click(searchInput);
    await user.paste("9".repeat(16));

    await waitFor(() => {
      expect(listSigningRequestsMock).toHaveBeenLastCalledWith(
        expect.objectContaining({ search: "9".repeat(16), offset: 0 }),
      );
    });
    expect(screen.getByText("Payroll Batch 2")).toBeInTheDocument();
    expect(screen.queryByText("Treasury Batch 1")).not.toBeInTheDocument();

    await user.clear(searchInput);
    await user.click(searchInput);
    await user.paste("NoSuchRequest");
    expect(await screen.findByText("No signing requests match your filters")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Clear Filters" }));
    expect(await screen.findByText("Treasury Batch 1")).toBeInTheDocument();
  });

  it("renders empty queue state and recovers from API errors via Retry", async () => {
    const listSigningRequestsMock = vi
      .fn()
      .mockRejectedValueOnce(
        new ApiClientError({
          status: 500,
          code: "INTERNAL_ERROR",
          message: "Database query failed",
        }),
      )
      .mockResolvedValueOnce({
        requests: [],
        total: 0,
        limit: 25,
        offset: 0,
      });

    const user = userEvent.setup();
    renderSigningRequestsRoute({
      requestsClient: { listSigningRequests: listSigningRequestsMock },
    });

    const errorBanner = await screen.findByRole("alert");
    expect(errorBanner).toHaveTextContent("Failed to load signing requests");

    await user.click(within(errorBanner).getByRole("button", { name: "Retry" }));
    expect(await screen.findByText("No signing requests yet")).toBeInTheDocument();
  });
});

describe("Global OperatorAuthModal inside AppShell", () => {
  beforeEach(() => {
    window.localStorage.clear();
    window.sessionStorage.clear();
  });

  it("opens on onUnauthorized, validates blank input, and stores credentials strictly in memory", async () => {
    const listSigningRequestsMock = vi.fn().mockResolvedValue({
      requests: [],
      total: 0,
      limit: 25,
      offset: 0,
    });

    const user = userEvent.setup();
    renderSigningRequestsRoute({
      includeAppShell: true,
      requestsClient: { listSigningRequests: listSigningRequestsMock },
    });

    await waitFor(() => {
      expect(screen.getByText("No signing requests yet")).toBeInTheDocument();
    });
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Simulate 401 Unauthorized" }));

    const authDialog = await screen.findByRole("dialog", { name: "Operator Authentication" });
    expect(authDialog).toHaveTextContent("In-Memory Session Only");

    await user.click(within(authDialog).getByRole("button", { name: "Save Credentials" }));
    expect(within(authDialog).getByRole("alert")).toHaveTextContent(
      /Enter an operator Bearer token/i,
    );

    const tokenInput = within(authDialog).getByLabelText("Operator Bearer Token");
    const actorInput = within(authDialog).getByLabelText("Operator Actor Label (Optional)");
    await user.click(tokenInput);
    await user.paste("secret-operator-token");
    await user.clear(actorInput);
    await user.click(actorInput);
    await user.paste("lead-treasurer");

    await user.click(within(authDialog).getByRole("button", { name: "Save Credentials" }));

    await waitFor(() => {
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    });
    expect(screen.getByTestId("auth-status-summary")).toHaveTextContent(
      "authenticated:lead-treasurer",
    );
    expect(screen.getByText("Operator Auth: lead-treasurer")).toBeInTheDocument();
    expect(window.localStorage.length).toBe(0);
    expect(window.sessionStorage.length).toBe(0);
  });

  it("dismisses on Escape and clears saved credentials via Clear Token", async () => {
    const listSigningRequestsMock = vi.fn().mockResolvedValue({
      requests: [],
      total: 0,
      limit: 25,
      offset: 0,
    });

    const user = userEvent.setup();
    renderSigningRequestsRoute({
      includeAppShell: true,
      requestsClient: { listSigningRequests: listSigningRequestsMock },
    });

    await waitFor(() => {
      expect(screen.getByText("No signing requests yet")).toBeInTheDocument();
    });

    await user.click(
      screen.getByRole("button", { name: "Configure operator authentication token" }),
    );
    const authDialog = await screen.findByRole("dialog", { name: "Operator Authentication" });
    await user.keyboard("{Escape}");
    await waitFor(() => {
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    });
    expect(authDialog).not.toBeInTheDocument();

    await user.click(
      screen.getByRole("button", { name: "Configure operator authentication token" }),
    );
    const reopenedDialog = await screen.findByRole("dialog", { name: "Operator Authentication" });
    await user.click(within(reopenedDialog).getByLabelText("Operator Bearer Token"));
    await user.paste("secret-operator-token");
    await user.click(within(reopenedDialog).getByRole("button", { name: "Save Credentials" }));

    await waitFor(() => {
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    });

    await user.click(screen.getByRole("button", { name: "Operator auth configured for operator" }));
    const clearDialog = await screen.findByRole("dialog", { name: "Operator Authentication" });
    await user.click(within(clearDialog).getByRole("button", { name: "Clear Token" }));

    await waitFor(() => {
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    });
    expect(screen.getByTestId("auth-status-summary")).toHaveTextContent("anonymous");
  });
});
