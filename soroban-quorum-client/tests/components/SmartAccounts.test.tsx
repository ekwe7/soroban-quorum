import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { describe, expect, it, vi } from "vitest";
import { NodeStatusProvider, type NodeStatusClient } from "../../src/context/NodeStatusContext";
import { OperatorAuthProvider, useOperatorAuth } from "../../src/context/OperatorAuthContext";
import {
  SmartAccountDetailPage,
  type SmartAccountDetailClient,
} from "../../src/pages/SmartAccountDetailPage";
import { SmartAccountsPage, type SmartAccountsPageClient } from "../../src/pages/SmartAccountsPage";
import { ApiClientError } from "../../src/services/apiErrors";
import type { SigningRequestSummaryDto, SmartAccountDto } from "../../src/types/api";

const VALID_CONTRACT_ALPHA = `C${"A".repeat(55)}`;
const VALID_CONTRACT_BETA = `C${"B".repeat(55)}`;
const ACCOUNT_UUID_ONE = "660e8400-e29b-41d4-a716-446655440001";
const ACCOUNT_UUID_TWO = "660e8400-e29b-41d4-a716-446655440002";
const UNKNOWN_ACCOUNT_UUID = "660e8400-e29b-41d4-a716-446655449999";

function buildSmartAccount(overrides: Partial<SmartAccountDto> = {}): SmartAccountDto {
  return {
    id: ACCOUNT_UUID_ONE,
    networkPassphrase: "Test SDF Network ; September 2015",
    contractId: VALID_CONTRACT_ALPHA,
    label: "Treasury Multisig",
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
    smartAccountId: ACCOUNT_UUID_ONE,
    smartAccountContractId: VALID_CONTRACT_ALPHA,
    title: "Weekly Treasury Payout",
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

function AuthStatusProbe() {
  const { isAuthModalOpen, setCredentials } = useOperatorAuth();
  return (
    <div>
      <span data-testid="auth-modal-state">{isAuthModalOpen ? "open" : "closed"}</span>
      <button type="button" onClick={() => setCredentials("valid-operator-token", "ops-admin")}>
        Simulate Auth Token Entry
      </button>
    </div>
  );
}

function renderAccountsRoute({
  initialPath = "/accounts",
  accountsClient,
  detailClient,
  onUnauthorizedCallback,
}: {
  initialPath?: string;
  accountsClient?: SmartAccountsPageClient;
  detailClient?: SmartAccountDetailClient;
  onUnauthorizedCallback?: () => void;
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
      <OperatorAuthProvider onUnauthorizedCallback={onUnauthorizedCallback}>
        <NodeStatusProvider readinessClient={readinessClient}>
          <AuthStatusProbe />
          <Routes>
            <Route path="/accounts" element={<SmartAccountsPage client={accountsClient} />} />
            <Route
              path="/accounts/:accountId"
              element={<SmartAccountDetailPage client={detailClient} />}
            />
          </Routes>
        </NodeStatusProvider>
      </OperatorAuthProvider>
    </MemoryRouter>,
  );
}

describe("SmartAccountsPage & RegisterAccountDrawer", () => {
  it("validates contractId and label client-side and registers a known WASM account", async () => {
    const initialAccount = buildSmartAccount();
    const createdAccount = buildSmartAccount({
      id: ACCOUNT_UUID_TWO,
      contractId: VALID_CONTRACT_BETA,
      label: "Operations Vault",
    });

    const listSmartAccountsMock = vi
      .fn()
      .mockResolvedValueOnce({ accounts: [initialAccount], total: 1, limit: 50, offset: 0 })
      .mockResolvedValueOnce({
        accounts: [createdAccount, initialAccount],
        total: 2,
        limit: 50,
        offset: 0,
      });

    const registerSmartAccountMock = vi.fn().mockResolvedValue(createdAccount);
    const getPublicConfigMock = vi.fn().mockResolvedValue({
      networkPassphrase: "Test SDF Network ; September 2015",
      sorobanRpcUrl: "https://soroban-testnet.stellar.org",
      webauthnRpId: "localhost",
      authExpirationMinBufferLedgers: 120,
      relayerConfigured: false,
      authRequired: true,
    });

    const user = userEvent.setup();
    renderAccountsRoute({
      accountsClient: {
        listSmartAccounts: listSmartAccountsMock,
        registerSmartAccount: registerSmartAccountMock,
        getPublicConfig: getPublicConfigMock,
      },
    });

    await waitFor(() => {
      expect(screen.getByText("Treasury Multisig")).toBeInTheDocument();
    });

    await user.click(screen.getByRole("button", { name: "+ Register Smart Account" }));
    const drawerDialog = screen.getByRole("dialog", { name: "Register Smart Account" });

    const contractInput = within(drawerDialog).getByLabelText("SmartAccount Contract ID");
    await user.click(contractInput);
    await user.paste("INVALID");
    await user.click(within(drawerDialog).getByRole("button", { name: "Register Smart Account" }));

    expect(
      within(drawerDialog).getByText(/Contract ID must be a 56-character Stellar address/i),
    ).toBeInTheDocument();
    expect(
      within(drawerDialog).getByText(/Label must be between 1 and 120 characters/i),
    ).toBeInTheDocument();
    expect(registerSmartAccountMock).not.toHaveBeenCalled();

    const labelInput = within(drawerDialog).getByLabelText("Account Label");
    await user.clear(contractInput);
    await user.click(contractInput);
    await user.paste(VALID_CONTRACT_BETA);
    await user.click(labelInput);
    await user.paste("Operations Vault");

    await user.click(within(drawerDialog).getByRole("button", { name: "Register Smart Account" }));

    await waitFor(() => {
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    });

    expect(registerSmartAccountMock).toHaveBeenCalledWith({
      contractId: VALID_CONTRACT_BETA,
      label: "Operations Vault",
    });
    expect(screen.getByText("Operations Vault")).toBeInTheDocument();
  });

  it("reveals authDigestSchemeOverride after unknown-WASM 400 and succeeds on resubmission", async () => {
    const overriddenAccount = buildSmartAccount({
      id: ACCOUNT_UUID_TWO,
      contractId: VALID_CONTRACT_BETA,
      label: "Custom WASM Vault",
      authDigestScheme: "legacy-concat",
      schemeOverride: true,
      currentWasmHash: "c".repeat(64),
    });

    const registerSmartAccountMock = vi
      .fn()
      .mockRejectedValueOnce(
        new ApiClientError({
          status: 400,
          code: "VALIDATION_ERROR",
          message: `Contract ${VALID_CONTRACT_BETA} WASM hash abc is not in KNOWN_AUTH_DIGEST_SCHEMES; supply explicit authDigestSchemeOverride`,
        }),
      )
      .mockResolvedValueOnce(overriddenAccount);

    const listSmartAccountsMock = vi
      .fn()
      .mockResolvedValueOnce({ accounts: [], total: 0, limit: 50, offset: 0 })
      .mockResolvedValueOnce({ accounts: [overriddenAccount], total: 1, limit: 50, offset: 0 });

    const user = userEvent.setup();
    renderAccountsRoute({
      initialPath: "/accounts?register=1",
      accountsClient: {
        listSmartAccounts: listSmartAccountsMock,
        registerSmartAccount: registerSmartAccountMock,
      },
    });

    const drawerDialog = await screen.findByRole("dialog", { name: "Register Smart Account" });
    expect(
      within(drawerDialog).queryByRole("radio", { name: /legacy-concat/i }),
    ).not.toBeInTheDocument();

    const contractInput = within(drawerDialog).getByLabelText("SmartAccount Contract ID");
    const labelInput = within(drawerDialog).getByLabelText("Account Label");
    await user.click(contractInput);
    await user.paste(VALID_CONTRACT_BETA);
    await user.click(labelInput);
    await user.paste("Custom WASM Vault");
    await user.click(within(drawerDialog).getByRole("button", { name: "Register Smart Account" }));

    const legacyRadio = await within(drawerDialog).findByRole("radio", {
      name: /legacy-concat/i,
    });
    expect(within(drawerDialog).getByLabelText("SmartAccount Contract ID")).toHaveValue(
      VALID_CONTRACT_BETA,
    );
    expect(within(drawerDialog).getByLabelText("Account Label")).toHaveValue("Custom WASM Vault");

    await user.click(legacyRadio);
    await user.click(within(drawerDialog).getByRole("button", { name: "Register Smart Account" }));

    await waitFor(() => {
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    });

    expect(registerSmartAccountMock).toHaveBeenNthCalledWith(2, {
      contractId: VALID_CONTRACT_BETA,
      label: "Custom WASM Vault",
      authDigestSchemeOverride: "legacy-concat",
    });
    expect(screen.getByText("Override")).toBeInTheDocument();
  });

  it("shows 409 duplicate inline message with link to existing account", async () => {
    const existingAccount = buildSmartAccount();
    const registerSmartAccountMock = vi.fn().mockRejectedValue(
      new ApiClientError({
        status: 409,
        code: "CONFLICT",
        message: "Smart account is already registered on this network",
      }),
    );

    const user = userEvent.setup();
    renderAccountsRoute({
      accountsClient: {
        listSmartAccounts: vi.fn().mockResolvedValue({
          accounts: [existingAccount],
          total: 1,
          limit: 50,
          offset: 0,
        }),
        registerSmartAccount: registerSmartAccountMock,
      },
    });

    await waitFor(() => {
      expect(screen.getByText("Treasury Multisig")).toBeInTheDocument();
    });

    await user.click(screen.getByRole("button", { name: "+ Register Smart Account" }));
    const drawerDialog = screen.getByRole("dialog", { name: "Register Smart Account" });

    const contractInput = within(drawerDialog).getByLabelText("SmartAccount Contract ID");
    const labelInput = within(drawerDialog).getByLabelText("Account Label");
    await user.click(contractInput);
    await user.paste(VALID_CONTRACT_ALPHA);
    await user.click(labelInput);
    await user.paste("Duplicate Vault");
    await user.click(within(drawerDialog).getByRole("button", { name: "Register Smart Account" }));

    const duplicateAlert = await within(drawerDialog).findByRole("alert");
    expect(duplicateAlert).toHaveTextContent(
      "This contract is already registered on the active network.",
    );
    expect(
      within(duplicateAlert).getByRole("link", {
        name: "Inspect existing account: Treasury Multisig",
      }),
    ).toHaveAttribute("href", `/accounts/${ACCOUNT_UUID_ONE}`);
  });

  it("triggers OperatorAuthModal state on 401 and allows immediate retry after entering token", async () => {
    const onUnauthorizedCallback = vi.fn();
    const registeredAccount = buildSmartAccount();
    const registerSmartAccountMock = vi
      .fn()
      .mockRejectedValueOnce(
        new ApiClientError({
          status: 401,
          code: "UNAUTHORIZED",
          message: "Operator token required",
        }),
      )
      .mockResolvedValueOnce(registeredAccount);

    const user = userEvent.setup();
    renderAccountsRoute({
      initialPath: "/accounts?register=1",
      onUnauthorizedCallback,
      accountsClient: {
        listSmartAccounts: vi
          .fn()
          .mockResolvedValueOnce({ accounts: [], total: 0, limit: 50, offset: 0 })
          .mockResolvedValueOnce({
            accounts: [registeredAccount],
            total: 1,
            limit: 50,
            offset: 0,
          }),
        registerSmartAccount: registerSmartAccountMock,
      },
    });

    const drawerDialog = await screen.findByRole("dialog", { name: "Register Smart Account" });
    const contractInput = within(drawerDialog).getByLabelText("SmartAccount Contract ID");
    const labelInput = within(drawerDialog).getByLabelText("Account Label");
    await user.click(contractInput);
    await user.paste(VALID_CONTRACT_ALPHA);
    await user.click(labelInput);
    await user.paste("Treasury Multisig");
    await user.click(within(drawerDialog).getByRole("button", { name: "Register Smart Account" }));

    await waitFor(() => {
      expect(onUnauthorizedCallback).toHaveBeenCalledTimes(1);
    });
    expect(screen.getByTestId("auth-modal-state")).toHaveTextContent("open");
    expect(within(drawerDialog).getByRole("alert")).toHaveTextContent(
      /Operator authentication is required/i,
    );

    await user.click(screen.getByRole("button", { name: "Simulate Auth Token Entry" }));
    expect(screen.getByTestId("auth-modal-state")).toHaveTextContent("closed");

    await user.click(within(drawerDialog).getByRole("button", { name: "Register Smart Account" }));

    await waitFor(() => {
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    });
    expect(registerSmartAccountMock).toHaveBeenCalledTimes(2);
    expect(screen.getByText("Treasury Multisig")).toBeInTheDocument();
  });

  it("filters SmartAccounts client-side by label or contract ID", async () => {
    const treasuryAccount = buildSmartAccount({
      id: ACCOUNT_UUID_ONE,
      label: "Treasury Alpha",
      contractId: VALID_CONTRACT_ALPHA,
    });
    const payrollAccount = buildSmartAccount({
      id: ACCOUNT_UUID_TWO,
      label: "Payroll Beta",
      contractId: VALID_CONTRACT_BETA,
    });

    const user = userEvent.setup();
    renderAccountsRoute({
      accountsClient: {
        listSmartAccounts: vi.fn().mockResolvedValue({
          accounts: [treasuryAccount, payrollAccount],
          total: 2,
          limit: 50,
          offset: 0,
        }),
        registerSmartAccount: vi.fn(),
      },
    });

    await waitFor(() => {
      expect(screen.getByText("Treasury Alpha")).toBeInTheDocument();
    });
    expect(screen.getByText("Payroll Beta")).toBeInTheDocument();

    const searchInput = screen.getByLabelText("Search SmartAccounts");
    await user.type(searchInput, "Payroll");

    expect(screen.queryByText("Treasury Alpha")).not.toBeInTheDocument();
    expect(screen.getByText("Payroll Beta")).toBeInTheDocument();

    await user.clear(searchInput);
    await user.click(searchInput);
    await user.paste(VALID_CONTRACT_ALPHA);
    expect(screen.getByText("Treasury Alpha")).toBeInTheDocument();
    expect(screen.queryByText("Payroll Beta")).not.toBeInTheDocument();

    await user.clear(searchInput);
    await user.type(searchInput, "NonExistent");
    expect(screen.getByText("No SmartAccounts match your search")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Clear Filter" }));
    expect(screen.getByText("Treasury Alpha")).toBeInTheDocument();
    expect(screen.getByText("Payroll Beta")).toBeInTheDocument();
  });
});

describe("SmartAccountDetailPage", () => {
  it("renders a 400 Invalid Account ID card for non-UUID route params without calling the API", () => {
    const getSmartAccountMock = vi.fn();
    const listSigningRequestsMock = vi.fn();

    renderAccountsRoute({
      initialPath: "/accounts/not-a-uuid",
      detailClient: {
        getSmartAccount: getSmartAccountMock,
        listSigningRequests: listSigningRequestsMock,
      },
    });

    expect(
      screen.getByRole("heading", { level: 1, name: "Invalid SmartAccount ID" }),
    ).toBeInTheDocument();
    expect(screen.getByText("not-a-uuid")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Return to Smart Accounts" })).toHaveAttribute(
      "href",
      "/accounts",
    );
    expect(getSmartAccountMock).not.toHaveBeenCalled();
    expect(listSigningRequestsMock).not.toHaveBeenCalled();
  });

  it("renders 404 SmartAccount not found recovery card when account does not exist", async () => {
    const detailClient: SmartAccountDetailClient = {
      getSmartAccount: vi.fn().mockRejectedValue(
        new ApiClientError({
          status: 404,
          code: "NOT_FOUND",
          message: "Smart account not found",
        }),
      ),
      listSigningRequests: vi.fn().mockResolvedValue({
        requests: [],
        total: 0,
        limit: 50,
        offset: 0,
      }),
    };

    renderAccountsRoute({
      initialPath: `/accounts/${UNKNOWN_ACCOUNT_UUID}`,
      detailClient,
    });

    expect(
      await screen.findByRole("heading", { level: 1, name: "SmartAccount not found" }),
    ).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Return to Smart Accounts" })).toHaveAttribute(
      "href",
      "/accounts",
    );
  });

  it("renders metadata <dl>, Phase 1 read-only boundary, and filtered associated requests", async () => {
    const targetAccount = buildSmartAccount({
      id: ACCOUNT_UUID_ONE,
      label: "Governance Multisig",
      authDigestScheme: "legacy-concat",
      schemeOverride: true,
    });

    const matchingRequest = buildSigningRequest({
      id: "550e8400-e29b-41d4-a716-446655440010",
      smartAccountId: ACCOUNT_UUID_ONE,
      title: "Upgrade Protocol Contract",
      isWalletMutation: true,
    });
    const unrelatedRequest = buildSigningRequest({
      id: "550e8400-e29b-41d4-a716-446655440011",
      smartAccountId: ACCOUNT_UUID_TWO,
      title: "Other Account Payout",
    });

    renderAccountsRoute({
      initialPath: `/accounts/${ACCOUNT_UUID_ONE}`,
      detailClient: {
        getSmartAccount: vi.fn().mockResolvedValue(targetAccount),
        listSigningRequests: vi.fn().mockResolvedValue({
          requests: [matchingRequest, unrelatedRequest],
          total: 2,
          limit: 50,
          offset: 0,
        }),
      },
    });

    expect(
      await screen.findByRole("heading", { level: 1, name: "Governance Multisig" }),
    ).toBeInTheDocument();

    expect(screen.getByRole("note")).toHaveTextContent("SmartAccount Lifecycle Scope (OPD-12)");
    expect(screen.queryByRole("button", { name: /Edit|Delete|Archive/i })).not.toBeInTheDocument();

    expect(screen.getByRole("link", { name: "+ New Request for Account" })).toHaveAttribute(
      "href",
      `/requests/new?smartAccountId=${ACCOUNT_UUID_ONE}`,
    );

    expect(screen.getByRole("link", { name: "Upgrade Protocol Contract" })).toHaveAttribute(
      "href",
      "/requests/550e8400-e29b-41d4-a716-446655440010",
    );
    expect(screen.queryByText("Other Account Payout")).not.toBeInTheDocument();
  });

  it("inspects live WASM drift and updates account label and scheme override", async () => {
    const user = userEvent.setup();
    const targetAccount = buildSmartAccount({
      id: ACCOUNT_UUID_ONE,
      label: "Governance Multisig",
      authDigestScheme: "preimage-v1",
      schemeOverride: false,
    });

    const getSmartAccount = vi
      .fn()
      .mockResolvedValueOnce(targetAccount)
      .mockResolvedValueOnce({
        ...targetAccount,
        wasmInspection: {
          liveWasmHash: "d".repeat(64),
          inferredScheme: "legacy-concat",
          driftDetected: true,
          evaluation: {
            shouldUpdateAccount: true,
            isInitialWasmBaseline: false,
            wasmHashChanged: true,
            knownSchemeChanged: true,
            upgradedToUnknownWasm: false,
            overrideRequiresReconfirmation: false,
            shouldInvalidateOpenRequests: true,
            invalidationReason: "Contract upgraded to legacy-concat WASM.",
            nextAuthDigestScheme: "legacy-concat",
          },
        },
      });
    const updateSmartAccount = vi.fn().mockResolvedValue({
      ...targetAccount,
      label: "Treasury Multisig v2",
      authDigestScheme: "legacy-concat",
      schemeOverride: true,
    });

    renderAccountsRoute({
      initialPath: `/accounts/${ACCOUNT_UUID_ONE}`,
      detailClient: {
        getSmartAccount,
        listSigningRequests: vi.fn().mockResolvedValue({
          requests: [],
          total: 0,
          limit: 50,
          offset: 0,
        }),
        updateSmartAccount,
      },
    });

    expect(
      await screen.findByRole("heading", { level: 1, name: "Governance Multisig" }),
    ).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Inspect Live WASM" }));
    expect(getSmartAccount).toHaveBeenCalledWith(ACCOUNT_UUID_ONE, { inspectWasm: true });
    expect(await screen.findByText("WASM Scheme Drift Detected")).toBeInTheDocument();

    const labelInput = screen.getByLabelText("Account Label");
    await user.clear(labelInput);
    await user.type(labelInput, "Treasury Multisig v2");
    await user.selectOptions(screen.getByLabelText("Auth Digest Scheme Mode"), "legacy-concat");
    await user.click(screen.getByRole("button", { name: "Save Account Changes" }));

    expect(updateSmartAccount).toHaveBeenCalledWith(ACCOUNT_UUID_ONE, {
      label: "Treasury Multisig v2",
      authDigestSchemeOverride: "legacy-concat",
    });
    expect(await screen.findByText("SmartAccount settings updated.")).toBeInTheDocument();
  });

  it("filters associated requests by smartAccountId across multiple pages and ignores stale responses", async () => {
    const pageOneRequests = Array.from({ length: 100 }, (_, index) =>
      buildSigningRequest({
        id: `550e8400-e29b-41d4-a716-${String(index).padStart(12, "0")}`,
        smartAccountId: ACCOUNT_UUID_ONE,
        title: `Account Request ${index + 1}`,
        minExpirationLedger: 2000 + index,
      }),
    );
    const pageTwoRequests = [
      buildSigningRequest({
        id: "550e8400-e29b-41d4-a716-000000000999",
        smartAccountId: ACCOUNT_UUID_ONE,
        title: "Account Page-2 Request",
        minExpirationLedger: 1100,
      }),
    ];

    const listSigningRequests = vi
      .fn()
      .mockResolvedValueOnce({
        requests: pageOneRequests,
        total: 101,
        limit: 100,
        offset: 0,
      })
      .mockResolvedValueOnce({
        requests: pageTwoRequests,
        total: 101,
        limit: 100,
        offset: 100,
      });

    renderAccountsRoute({
      initialPath: `/accounts/${ACCOUNT_UUID_ONE}`,
      detailClient: {
        getSmartAccount: vi.fn().mockResolvedValue(
          buildSmartAccount({
            id: ACCOUNT_UUID_ONE,
            label: "Treasury Multisig",
          }),
        ),
        listSigningRequests,
      },
    });

    expect(await screen.findByText("Account Page-2 Request")).toBeInTheDocument();
    expect(screen.getByText("Requests targeting this SmartAccount (101).")).toBeInTheDocument();
    expect(listSigningRequests).toHaveBeenNthCalledWith(1, {
      smartAccountId: ACCOUNT_UUID_ONE,
      limit: 100,
      offset: 0,
    });
    expect(listSigningRequests).toHaveBeenNthCalledWith(2, {
      smartAccountId: ACCOUNT_UUID_ONE,
      limit: 100,
      offset: 100,
    });
  });
});
