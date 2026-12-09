import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useRef } from "react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { NodeStatusProvider, type NodeStatusClient } from "../../src/context/NodeStatusContext";
import { OperatorAuthProvider } from "../../src/context/OperatorAuthContext";
import { OperatorAuthModal } from "../../src/components/modals/OperatorAuthModal";
import {
  CloneRequestDraftProvider,
  useCloneRequestDraft,
} from "../../src/hooks/useCloneRequestDraft";
import {
  CreateSigningRequestPage,
  type CreateSigningRequestClient,
} from "../../src/pages/CreateSigningRequestPage";
import { ApiClientError } from "../../src/services/apiErrors";
import type {
  ParticipantInputPayload,
  PublicRuntimeConfigDto,
  SigningRequestDetailDto,
  SmartAccountDto,
} from "../../src/types/api";

// ── Fixtures ─────────────────────────────────────────────────────────────────

const VALID_CONTRACT_ALPHA = `C${"A".repeat(55)}`;
const VALID_ACCOUNT_UUID_ONE = "660e8400-e29b-41d4-a716-446655440001";
const VALID_ACCOUNT_UUID_TWO = "660e8400-e29b-41d4-a716-446655440002";
const VALID_REQUEST_UUID = "550e8400-e29b-41d4-a716-446655440001";

// A valid base64 string representing a minimal XDR payload
const VALID_BASE64_XDR = "AAAAAQAAAAI=";

// A valid Ed25519 public key (64 hex chars)
const VALID_ED25519_HEX = "a".repeat(64);
const VALID_CONTRACT_VERIFIER = `C${"B".repeat(55)}`;

function buildSmartAccount(overrides: Partial<SmartAccountDto> = {}): SmartAccountDto {
  return {
    id: VALID_ACCOUNT_UUID_ONE,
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

function buildSigningRequestDetail(
  overrides: Partial<SigningRequestDetailDto> = {},
): SigningRequestDetailDto {
  return {
    id: VALID_REQUEST_UUID,
    smartAccountId: VALID_ACCOUNT_UUID_ONE,
    smartAccountContractId: VALID_CONTRACT_ALPHA,
    title: "Test Signing Request",
    status: "OPEN",
    requiredThreshold: 1,
    verifiedSignatureCount: 0,
    minExpirationLedger: 2000,
    isWalletMutation: false,
    frozenContextHash: "b".repeat(64),
    createdAt: "2026-12-02T10:00:00.000Z",
    updatedAt: "2026-12-02T10:00:00.000Z",
    description: null,
    hostFunctionXdr: VALID_BASE64_XDR,
    invocationSummary: {},
    walletMutationFunctions: [],
    frozenContextJson: {
      networkPassphrase: "Test SDF Network ; September 2015",
      smartAccountContractId: VALID_CONTRACT_ALPHA,
      authDigestScheme: "preimage-v1",
      entries: [],
    },
    entries: [],
    participants: [],
    collectedSignatures: [],
    sessions: [],
    attempts: [],
    ...overrides,
  };
}

function buildPublicConfig(
  overrides: Partial<PublicRuntimeConfigDto> = {},
): PublicRuntimeConfigDto {
  return {
    networkPassphrase: "Test SDF Network ; September 2015",
    sorobanRpcUrl: "https://soroban-testnet.stellar.org",
    webauthnRpId: "localhost",
    authExpirationMinBufferLedgers: 120,
    relayerConfigured: false,
    authRequired: false,
    ...overrides,
  };
}

// ── Render helper ─────────────────────────────────────────────────────────────

function buildDefaultClient(
  overrides: Partial<CreateSigningRequestClient> = {},
): CreateSigningRequestClient {
  return {
    listSmartAccounts: vi.fn().mockResolvedValue({
      accounts: [buildSmartAccount()],
      total: 1,
    }),
    createSigningRequest: vi.fn().mockResolvedValue(buildSigningRequestDetail()),
    getPublicConfig: vi.fn().mockResolvedValue(buildPublicConfig()),
    ...overrides,
  };
}

function buildReadinessClient(latestLedger = 1500): NodeStatusClient {
  return {
    getReady: vi.fn().mockResolvedValue({
      status: "ready",
      database: "ok",
      rpcLatestLedger: latestLedger,
    }),
  };
}

interface RenderOptions {
  initialPath?: string;
  client?: CreateSigningRequestClient;
  readinessClient?: NodeStatusClient;
  draftParticipants?: ParticipantInputPayload[];
  draftTitle?: string;
  draftDescription?: string;
}

// DraftPreloader seeds the draft into the context synchronously on first render,
// before CreateSigningRequestPage reads it for useState initialization.
function DraftPreloader({
  draftTitle,
  draftDescription,
  draftParticipants,
}: {
  draftTitle?: string;
  draftDescription?: string;
  draftParticipants?: ParticipantInputPayload[];
}) {
  const { setDraft } = useCloneRequestDraft();
  const hasSetDraftRef = useRef(false);

  // Calling setDraft during render of a sibling that is listed *before*
  // CreateSigningRequestPage in the JSX tree ensures the context value is
  // updated before the page component runs its useState initializers.
  if (!hasSetDraftRef.current && draftTitle !== undefined) {
    hasSetDraftRef.current = true;
    setDraft({
      smartAccountId: VALID_ACCOUNT_UUID_ONE,
      title: draftTitle,
      description: draftDescription ?? "",
      requiredThreshold: 1,
      contextRuleIds: [1, 2],
      hostFunctionXdr: VALID_BASE64_XDR,
      authEntryXdrs: [],
      participants: draftParticipants ?? [],
    });
  }

  return null;
}

function renderCreateRequestPage({
  initialPath = "/requests/new",
  client,
  readinessClient,
  draftParticipants,
  draftTitle,
  draftDescription,
}: RenderOptions = {}) {
  const resolvedClient = client ?? buildDefaultClient();
  const resolvedReadinessClient = readinessClient ?? buildReadinessClient();

  render(
    <MemoryRouter initialEntries={[initialPath]}>
      <OperatorAuthProvider>
        <NodeStatusProvider readinessClient={resolvedReadinessClient}>
          <CloneRequestDraftProvider>
            {draftTitle !== undefined && (
              <DraftPreloader
                draftTitle={draftTitle}
                draftDescription={draftDescription}
                draftParticipants={draftParticipants}
              />
            )}
            {/* OperatorAuthModal must be in the tree so the 401 test can find it */}
            <OperatorAuthModal />
            <Routes>
              <Route
                path="/requests/new"
                element={<CreateSigningRequestPage client={resolvedClient} />}
              />
              <Route
                path="/requests/:requestId"
                element={<span data-testid="request-detail-page">Request Detail</span>}
              />
              <Route
                path="/requests"
                element={<span data-testid="requests-list-page">Requests List</span>}
              />
              <Route path="/accounts" element={<span data-testid="accounts-page">Accounts</span>} />
            </Routes>
          </CloneRequestDraftProvider>
        </NodeStatusProvider>
      </OperatorAuthProvider>
    </MemoryRouter>,
  );

  return { resolvedClient };
}

// ── Helpers for filling form fields ─────────────────────────────────────────
// Use paste() instead of type() for long strings to avoid 15s test timeouts.

async function selectFirstAccount(user: ReturnType<typeof userEvent.setup>) {
  const accountSelect = await screen.findByRole("combobox", { name: /SmartAccount/i });
  await user.selectOptions(accountSelect, VALID_ACCOUNT_UUID_ONE);
}

async function fillRequiredFields(user: ReturnType<typeof userEvent.setup>) {
  await selectFirstAccount(user);

  const titleInput = screen.getByRole("textbox", { name: /Title/i });
  await user.clear(titleInput);
  await user.type(titleInput, "My Test Request");

  const contextRuleIdsInput = screen.getByRole("textbox", { name: /Context Rule IDs/i });
  await user.clear(contextRuleIdsInput);
  await user.type(contextRuleIdsInput, "1");

  // Use paste() for the XDR — avoids typing each character individually
  const simulatedXdrTextarea = screen.getByRole("textbox", {
    name: /Simulated Transaction XDR/i,
  });
  await user.clear(simulatedXdrTextarea);
  await user.click(simulatedXdrTextarea);
  await user.paste(VALID_BASE64_XDR);

  // Use paste() for the long hex strings too
  const verifierInput = screen.getByRole("textbox", {
    name: /Verifier Contract Address \(C\.\.\.\)/i,
  });
  await user.clear(verifierInput);
  await user.click(verifierInput);
  await user.paste(VALID_CONTRACT_VERIFIER);

  const pubKeyInput = screen.getByRole("textbox", { name: /Ed25519 Public Key/i });
  await user.clear(pubKeyInput);
  await user.click(pubKeyInput);
  await user.paste(VALID_ED25519_HEX);
}

// ── Tests: initial render ─────────────────────────────────────────────────────

describe("CreateSigningRequestPage initial render", () => {
  it("shows the page heading", async () => {
    renderCreateRequestPage();
    expect(await screen.findByRole("heading", { name: "New Signing Request" })).toBeInTheDocument();
  });

  it("shows an empty-state blocker with a register link when no SmartAccounts exist", async () => {
    const emptyClient = buildDefaultClient({
      listSmartAccounts: vi.fn().mockResolvedValue({ accounts: [], total: 0 }),
    });

    renderCreateRequestPage({ client: emptyClient });

    const registerLink = await screen.findByRole("link", { name: "Register SmartAccount" });
    expect(registerLink).toBeInTheDocument();
    expect(registerLink).toHaveAttribute("href", "/accounts?register=1");
  });

  it("renders the SmartAccount selector with loaded accounts", async () => {
    renderCreateRequestPage();

    const accountSelect = await screen.findByRole("combobox", { name: /SmartAccount/i });
    expect(within(accountSelect).getByText(/Treasury Multisig/)).toBeInTheDocument();
  });

  it("displays the minimum recommended expiration ledger hint from config", async () => {
    renderCreateRequestPage({ readinessClient: buildReadinessClient(2000) });

    // rpcLatestLedger=2000 + buffer=120 = 2120; the number appears in both the hint and the rail
    await screen.findByText(/Minimum recommended:/i);
    expect(screen.getAllByText(/2120/).length).toBeGreaterThanOrEqual(1);
  });
});

// ── Tests: auth source mode toggle ───────────────────────────────────────────

describe("CreateSigningRequestPage authorization source mode toggle", () => {
  it("shows Simulated Transaction XDR textarea by default", async () => {
    renderCreateRequestPage();
    await screen.findByRole("combobox", { name: /SmartAccount/i });

    expect(screen.getByRole("textbox", { name: /Simulated Transaction XDR/i })).toBeInTheDocument();
    expect(screen.queryByRole("textbox", { name: /Host Function XDR/i })).not.toBeInTheDocument();
  });

  it("switches to Host Function XDR + Auth Entry XDRs fields when Manual Split is selected", async () => {
    const user = userEvent.setup();
    renderCreateRequestPage();
    await screen.findByRole("combobox", { name: /SmartAccount/i });

    await user.click(screen.getByRole("radio", { name: /Manual Split/i }));

    expect(screen.getByRole("textbox", { name: /Host Function XDR/i })).toBeInTheDocument();
    expect(screen.getByRole("textbox", { name: /Authorization Entry XDRs/i })).toBeInTheDocument();
    expect(
      screen.queryByRole("textbox", { name: /Simulated Transaction XDR/i }),
    ).not.toBeInTheDocument();
  });

  it("switches back to Simulated Transaction XDR mode when that radio is re-selected", async () => {
    const user = userEvent.setup();
    renderCreateRequestPage();
    await screen.findByRole("combobox", { name: /SmartAccount/i });

    await user.click(screen.getByRole("radio", { name: /Manual Split/i }));
    await user.click(screen.getByRole("radio", { name: /Simulated Transaction XDR/i }));

    expect(screen.getByRole("textbox", { name: /Simulated Transaction XDR/i })).toBeInTheDocument();
    expect(screen.queryByRole("textbox", { name: /Host Function XDR/i })).not.toBeInTheDocument();
  });
});

// ── Tests: form validation ────────────────────────────────────────────────────

describe("CreateSigningRequestPage client-side validation", () => {
  it("shows validation errors when form is submitted empty", async () => {
    const user = userEvent.setup();
    renderCreateRequestPage();
    await screen.findByRole("combobox", { name: /SmartAccount/i });

    await user.click(screen.getByRole("button", { name: /Create Signing Request/i }));

    expect(await screen.findByText(/Please select a SmartAccount/i)).toBeInTheDocument();
    expect(screen.getByText(/Title must be between 1 and 160 characters/i)).toBeInTheDocument();
  });

  it("blocks submission when requiredThreshold exceeds participant count", async () => {
    const user = userEvent.setup();
    const mockClient = buildDefaultClient();
    renderCreateRequestPage({ client: mockClient });
    await screen.findByRole("combobox", { name: /SmartAccount/i });

    await selectFirstAccount(user);

    const thresholdInput = screen.getByRole("spinbutton", { name: /Required Threshold/i });
    await user.clear(thresholdInput);
    await user.type(thresholdInput, "5"); // only 1 participant row

    await user.click(screen.getByRole("button", { name: /Create Signing Request/i }));

    expect(mockClient.createSigningRequest).not.toHaveBeenCalled();
    expect(
      await screen.findByText(
        /Required threshold must be between 1 and the number of participants/i,
      ),
    ).toBeInTheDocument();
  });

  it("blocks submission with invalid base64 simulated XDR", async () => {
    const user = userEvent.setup();
    const mockClient = buildDefaultClient();
    renderCreateRequestPage({ client: mockClient });
    await screen.findByRole("combobox", { name: /SmartAccount/i });

    await selectFirstAccount(user);
    await user.type(screen.getByRole("textbox", { name: /Title/i }), "Title");
    await user.type(screen.getByRole("textbox", { name: /Context Rule IDs/i }), "1");

    const xdrTextarea = screen.getByRole("textbox", { name: /Simulated Transaction XDR/i });
    await user.click(xdrTextarea);
    await user.paste("not-valid-base64!!!");

    await user.click(screen.getByRole("button", { name: /Create Signing Request/i }));

    expect(mockClient.createSigningRequest).not.toHaveBeenCalled();
    expect(await screen.findByText(/must be a valid base64-encoded string/i)).toBeInTheDocument();
  });

  it("blocks submission with invalid base64 in Authorization Entry XDRs in Manual Split mode", async () => {
    const user = userEvent.setup();
    const mockClient = buildDefaultClient();
    renderCreateRequestPage({ client: mockClient });
    await screen.findByRole("combobox", { name: /SmartAccount/i });

    await user.click(screen.getByRole("radio", { name: /Manual Split/i }));
    await selectFirstAccount(user);
    await user.type(screen.getByRole("textbox", { name: /Title/i }), "Manual Split Request");
    await user.type(screen.getByRole("textbox", { name: /Context Rule IDs/i }), "1");

    const hostXdrTextarea = screen.getByRole("textbox", { name: /Host Function XDR/i });
    await user.click(hostXdrTextarea);
    await user.paste(VALID_BASE64_XDR);

    const authEntriesTextarea = screen.getByRole("textbox", {
      name: /Authorization Entry XDRs/i,
    });
    await user.click(authEntriesTextarea);
    await user.paste("invalid-base64-entry!!!");

    await user.click(screen.getByRole("button", { name: /Create Signing Request/i }));

    expect(mockClient.createSigningRequest).not.toHaveBeenCalled();
    expect(
      await screen.findByText(
        /Each Authorization Entry XDR must be a valid base64-encoded string/i,
      ),
    ).toBeInTheDocument();
  });
});

// ── Tests: successful 201 submission and navigation ───────────────────────────

describe("CreateSigningRequestPage 201 success flow", () => {
  it("calls createSigningRequest and navigates to /requests/:id on success", async () => {
    const user = userEvent.setup();
    const mockClient = buildDefaultClient();
    renderCreateRequestPage({ client: mockClient });

    await fillRequiredFields(user);
    await user.click(screen.getByRole("button", { name: /Create Signing Request/i }));

    await waitFor(() => {
      expect(mockClient.createSigningRequest).toHaveBeenCalledOnce();
    });

    await screen.findByTestId("request-detail-page");
  });

  it("sends simulatedTransactionXdr in the payload when in simulated mode", async () => {
    const user = userEvent.setup();
    const mockClient = buildDefaultClient();
    renderCreateRequestPage({ client: mockClient });

    await fillRequiredFields(user);
    await user.click(screen.getByRole("button", { name: /Create Signing Request/i }));

    await waitFor(() => {
      expect(mockClient.createSigningRequest).toHaveBeenCalledWith(
        expect.objectContaining({ simulatedTransactionXdr: VALID_BASE64_XDR }),
      );
    });
  });

  it("sends hostFunctionXdr in the payload when in manual split mode", async () => {
    const user = userEvent.setup();
    const mockClient = buildDefaultClient();
    renderCreateRequestPage({ client: mockClient });

    await screen.findByRole("combobox", { name: /SmartAccount/i });
    await user.click(screen.getByRole("radio", { name: /Manual Split/i }));

    await selectFirstAccount(user);
    await user.type(screen.getByRole("textbox", { name: /Title/i }), "My Request");
    await user.type(screen.getByRole("textbox", { name: /Context Rule IDs/i }), "1");

    const hostXdrTextarea = screen.getByRole("textbox", { name: /Host Function XDR/i });
    await user.click(hostXdrTextarea);
    await user.paste(VALID_BASE64_XDR);

    const verifierInput = screen.getByRole("textbox", {
      name: /Verifier Contract Address \(C\.\.\.\)/i,
    });
    await user.click(verifierInput);
    await user.paste(VALID_CONTRACT_VERIFIER);

    const pubKeyInput = screen.getByRole("textbox", { name: /Ed25519 Public Key/i });
    await user.click(pubKeyInput);
    await user.paste(VALID_ED25519_HEX);

    await user.click(screen.getByRole("button", { name: /Create Signing Request/i }));

    await waitFor(() => {
      expect(mockClient.createSigningRequest).toHaveBeenCalledWith(
        expect.objectContaining({ hostFunctionXdr: VALID_BASE64_XDR }),
      );
    });

    const calledPayload = vi.mocked(mockClient.createSigningRequest).mock.calls[0]?.[0];
    expect(calledPayload).not.toHaveProperty("simulatedTransactionXdr");
  });

  it("strips surrounding whitespace from pasted XDR before sending", async () => {
    const user = userEvent.setup();
    const mockClient = buildDefaultClient();
    renderCreateRequestPage({ client: mockClient });

    await fillRequiredFields(user);

    // Replace the XDR field with a whitespace-padded value
    const xdrTextarea = screen.getByRole("textbox", { name: /Simulated Transaction XDR/i });
    await user.clear(xdrTextarea);
    await user.click(xdrTextarea);
    await user.paste(`   ${VALID_BASE64_XDR}   `);

    await user.click(screen.getByRole("button", { name: /Create Signing Request/i }));

    await waitFor(() => {
      expect(mockClient.createSigningRequest).toHaveBeenCalledWith(
        expect.objectContaining({ simulatedTransactionXdr: VALID_BASE64_XDR }),
      );
    });
  });
});

// ── Tests: MutationConfirmModal two-step flow ─────────────────────────────────

describe("CreateSigningRequestPage MutationConfirmModal flow", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("opens MutationConfirmModal when 400 walletMutations error is returned", async () => {
    const user = userEvent.setup();
    const mockClient = buildDefaultClient({
      createSigningRequest: vi.fn().mockRejectedValue(
        new ApiClientError({
          status: 400,
          code: "VALIDATION_ERROR",
          message: "Wallet mutation detected",
          details: { walletMutations: ["add_signer", "set_threshold"] },
        }),
      ),
    });

    renderCreateRequestPage({ client: mockClient });
    await fillRequiredFields(user);
    await user.click(screen.getByRole("button", { name: /Create Signing Request/i }));

    await waitFor(() => {
      expect(screen.getByRole("dialog", { name: "Wallet Mutation Detected" })).toBeInTheDocument();
    });

    expect(screen.getByText("add_signer")).toBeInTheDocument();
    expect(screen.getByText("set_threshold")).toBeInTheDocument();
  });

  it("keeps Acknowledge & Freeze Request disabled until the checkbox is checked", async () => {
    const user = userEvent.setup();
    const mockClient = buildDefaultClient({
      createSigningRequest: vi.fn().mockRejectedValue(
        new ApiClientError({
          status: 400,
          code: "VALIDATION_ERROR",
          message: "Wallet mutation",
          details: { walletMutations: ["upgrade"] },
        }),
      ),
    });

    renderCreateRequestPage({ client: mockClient });
    await fillRequiredFields(user);
    await user.click(screen.getByRole("button", { name: /Create Signing Request/i }));

    const acknowledgeButton = await screen.findByRole("button", {
      name: /Acknowledge & Freeze Request/i,
    });
    expect(acknowledgeButton).toBeDisabled();

    await user.click(screen.getByRole("checkbox", { name: /I understand this request modifies/i }));

    expect(acknowledgeButton).not.toBeDisabled();
  });

  it("resubmits with allowWalletMutation: true after acknowledgement and navigates", async () => {
    const user = userEvent.setup();
    const createMock = vi
      .fn()
      .mockRejectedValueOnce(
        new ApiClientError({
          status: 400,
          code: "VALIDATION_ERROR",
          message: "Wallet mutation",
          details: { walletMutations: ["add_signer"] },
        }),
      )
      .mockResolvedValueOnce(buildSigningRequestDetail());

    renderCreateRequestPage({ client: buildDefaultClient({ createSigningRequest: createMock }) });
    await fillRequiredFields(user);
    await user.click(screen.getByRole("button", { name: /Create Signing Request/i }));

    await user.click(
      await screen.findByRole("checkbox", { name: /I understand this request modifies/i }),
    );
    await user.click(screen.getByRole("button", { name: /Acknowledge & Freeze Request/i }));

    await waitFor(() => expect(createMock).toHaveBeenCalledTimes(2));

    const secondPayload = createMock.mock.calls[1]?.[0] as { allowWalletMutation?: boolean };
    expect(secondPayload).toHaveProperty("allowWalletMutation", true);

    await screen.findByTestId("request-detail-page");
  });

  it("closes MutationConfirmModal without resubmitting when Cancel is clicked", async () => {
    const user = userEvent.setup();
    const createMock = vi.fn().mockRejectedValue(
      new ApiClientError({
        status: 400,
        code: "VALIDATION_ERROR",
        message: "Wallet mutation",
        details: { walletMutations: ["add_signer"] },
      }),
    );

    renderCreateRequestPage({ client: buildDefaultClient({ createSigningRequest: createMock }) });
    await fillRequiredFields(user);
    await user.click(screen.getByRole("button", { name: /Create Signing Request/i }));

    await screen.findByRole("dialog", { name: "Wallet Mutation Detected" });
    await user.click(screen.getByRole("button", { name: /^Cancel$/ }));

    expect(
      screen.queryByRole("dialog", { name: "Wallet Mutation Detected" }),
    ).not.toBeInTheDocument();
    expect(createMock).toHaveBeenCalledTimes(1);
  });

  it("resets the confirmation checkbox when MutationConfirmModal is closed and reopened", async () => {
    const user = userEvent.setup();
    const createMock = vi.fn().mockRejectedValue(
      new ApiClientError({
        status: 400,
        code: "VALIDATION_ERROR",
        message: "Wallet mutation",
        details: { walletMutations: ["add_signer"] },
      }),
    );

    renderCreateRequestPage({ client: buildDefaultClient({ createSigningRequest: createMock }) });
    await fillRequiredFields(user);
    await user.click(screen.getByRole("button", { name: /Create Signing Request/i }));

    const checkbox = await screen.findByRole("checkbox", {
      name: /I understand this request modifies/i,
    });
    await user.click(checkbox);
    expect(checkbox).toBeChecked();

    await user.click(screen.getByRole("button", { name: /^Cancel$/ }));
    await user.click(screen.getByRole("button", { name: /Create Signing Request/i }));

    const reopenedCheckbox = await screen.findByRole("checkbox", {
      name: /I understand this request modifies/i,
    });
    expect(reopenedCheckbox).not.toBeChecked();
  });
});

// ── Tests: external auth guard confirmation ───────────────────────────────────

describe("CreateSigningRequestPage externalAuthAddresses confirmation flow", () => {
  it("opens External Auth Entries modal when 400 externalAuthAddresses error is returned", async () => {
    const user = userEvent.setup();
    const externalAddress = `C${"D".repeat(55)}`;
    const mockClient = buildDefaultClient({
      createSigningRequest: vi.fn().mockRejectedValue(
        new ApiClientError({
          status: 400,
          code: "VALIDATION_ERROR",
          message: "External auth entries",
          details: { externalAuthAddresses: [externalAddress], externalAuthEntryCount: 1 },
        }),
      ),
    });

    renderCreateRequestPage({ client: mockClient });
    await fillRequiredFields(user);
    await user.click(screen.getByRole("button", { name: /Create Signing Request/i }));

    await waitFor(() => {
      expect(
        screen.getByRole("dialog", { name: "External Auth Entries Detected" }),
      ).toBeInTheDocument();
    });

    expect(screen.getByText(externalAddress)).toBeInTheDocument();
  });

  it("resubmits with allowExternalAuthEntries: true when confirmed and navigates", async () => {
    const user = userEvent.setup();
    const externalAddress = `C${"D".repeat(55)}`;
    const createMock = vi
      .fn()
      .mockRejectedValueOnce(
        new ApiClientError({
          status: 400,
          code: "VALIDATION_ERROR",
          message: "External auth entries",
          details: { externalAuthAddresses: [externalAddress], externalAuthEntryCount: 1 },
        }),
      )
      .mockResolvedValueOnce(buildSigningRequestDetail());

    renderCreateRequestPage({ client: buildDefaultClient({ createSigningRequest: createMock }) });
    await fillRequiredFields(user);
    await user.click(screen.getByRole("button", { name: /Create Signing Request/i }));

    await screen.findByRole("dialog", { name: "External Auth Entries Detected" });
    await user.click(screen.getByRole("button", { name: /Allow External Entries & Resubmit/i }));

    await waitFor(() => expect(createMock).toHaveBeenCalledTimes(2));

    const secondPayload = createMock.mock.calls[1]?.[0] as { allowExternalAuthEntries?: boolean };
    expect(secondPayload).toHaveProperty("allowExternalAuthEntries", true);

    await screen.findByTestId("request-detail-page");
  });
});

// ── Tests: 401 auth recovery ──────────────────────────────────────────────────

describe("CreateSigningRequestPage 401 auth recovery", () => {
  it("opens the Operator Authentication modal when 401 is returned", async () => {
    const user = userEvent.setup();
    const mockClient = buildDefaultClient({
      createSigningRequest: vi.fn().mockRejectedValue(
        new ApiClientError({
          status: 401,
          code: "UNAUTHORIZED",
          message: "Bearer token required",
        }),
      ),
    });

    renderCreateRequestPage({ client: mockClient });
    await fillRequiredFields(user);
    await user.click(screen.getByRole("button", { name: /Create Signing Request/i }));

    await waitFor(() => {
      expect(screen.getByRole("dialog", { name: "Operator Authentication" })).toBeInTheDocument();
    });
  });
});

// ── Tests: 409 duplicate context message ──────────────────────────────────────

describe("CreateSigningRequestPage 409 duplicate context error", () => {
  it("shows inline conflict error and links directly to /requests/:duplicateRequestId when valid UUID is provided", async () => {
    const user = userEvent.setup();
    const mockClient = buildDefaultClient({
      createSigningRequest: vi.fn().mockRejectedValue(
        new ApiClientError({
          status: 409,
          code: "CONFLICT",
          message: "A signing request with this exact authorization context already exists.",
          details: { signingRequestId: VALID_REQUEST_UUID },
        }),
      ),
    });

    renderCreateRequestPage({ client: mockClient });
    await fillRequiredFields(user);
    await user.click(screen.getByRole("button", { name: /Create Signing Request/i }));

    await screen.findByText(
      /A signing request with this exact authorization context already exists/i,
    );
    const viewLink = screen.getByRole("link", { name: "View Existing Request" });
    expect(viewLink).toBeInTheDocument();
    expect(viewLink).toHaveAttribute("href", `/requests/${VALID_REQUEST_UUID}`);
  });

  it("falls back safely to /requests when 409 duplicateRequestId is missing or malformed", async () => {
    const user = userEvent.setup();
    const createSigningRequestMock = vi
      .fn()
      .mockRejectedValueOnce(
        new ApiClientError({
          status: 409,
          code: "CONFLICT",
          message: "A signing request with this exact authorization context already exists.",
        }),
      )
      .mockRejectedValueOnce(
        new ApiClientError({
          status: 409,
          code: "CONFLICT",
          message: "A signing request with this exact authorization context already exists.",
          details: { signingRequestId: "../invalid-route" },
        }),
      );

    renderCreateRequestPage({
      client: buildDefaultClient({ createSigningRequest: createSigningRequestMock }),
    });
    await fillRequiredFields(user);
    await user.click(screen.getByRole("button", { name: /Create Signing Request/i }));

    await screen.findByText(
      /A signing request with this exact authorization context already exists/i,
    );
    expect(screen.getByRole("link", { name: "View Existing Requests" })).toHaveAttribute(
      "href",
      "/requests",
    );

    await user.click(screen.getByRole("button", { name: /Create Signing Request/i }));
    await waitFor(() => {
      expect(createSigningRequestMock).toHaveBeenCalledTimes(2);
    });
    expect(screen.getByRole("link", { name: "View Existing Requests" })).toHaveAttribute(
      "href",
      "/requests",
    );
  });
});

// ── Tests: 422 WASM drift ─────────────────────────────────────────────────────

describe("CreateSigningRequestPage 422 WASM drift error", () => {
  it("shows authorization integrity error with a link to inspect the SmartAccount", async () => {
    const user = userEvent.setup();
    const mockClient = buildDefaultClient({
      createSigningRequest: vi.fn().mockRejectedValue(
        new ApiClientError({
          status: 422,
          code: "AUTHORIZATION_INTEGRITY_ERROR",
          message: "WASM hash mismatch after simulation",
        }),
      ),
    });

    renderCreateRequestPage({ client: mockClient });
    await fillRequiredFields(user);
    await user.click(screen.getByRole("button", { name: /Create Signing Request/i }));

    await screen.findByRole("link", { name: /Inspect SmartAccount/i });
    expect(screen.getByRole("link", { name: /Inspect SmartAccount/i })).toHaveAttribute(
      "href",
      `/accounts/${VALID_ACCOUNT_UUID_ONE}`,
    );
  });
});

// ── Tests: clone draft prefill ────────────────────────────────────────────────

describe("CreateSigningRequestPage clone draft prefill", () => {
  it("prefills title and description from a clone draft", async () => {
    const draftParticipants: ParticipantInputPayload[] = [
      {
        signerType: "ED25519_EXTERNAL",
        verifierAddress: VALID_CONTRACT_VERIFIER,
        publicKeyHex: VALID_ED25519_HEX,
        label: "Cloned Signer",
      },
    ];

    renderCreateRequestPage({
      draftTitle: "Cloned Request Title",
      draftDescription: "Cloned description",
      draftParticipants,
    });

    await screen.findByRole("combobox", { name: /SmartAccount/i });

    expect(screen.getByRole("textbox", { name: /Title/i })).toHaveValue("Cloned Request Title");
    expect(screen.getByRole("textbox", { name: /Description/i })).toHaveValue("Cloned description");
    expect(screen.getByDisplayValue("Cloned Signer")).toBeInTheDocument();
    expect(screen.getByRole("radio", { name: /Manual Split/i })).toBeChecked();
    expect(screen.getByRole("textbox", { name: /Host Function XDR/i })).toHaveValue(
      VALID_BASE64_XDR,
    );
  });

  it("prefills the SmartAccount selector from the query param ?smartAccountId=", async () => {
    renderCreateRequestPage({
      initialPath: `/requests/new?smartAccountId=${VALID_ACCOUNT_UUID_ONE}`,
    });

    const accountSelect = await screen.findByRole("combobox", { name: /SmartAccount/i });
    expect(accountSelect).toHaveValue(VALID_ACCOUNT_UUID_ONE);
  });

  it("ignores an invalid non-UUID smartAccountId query param", async () => {
    renderCreateRequestPage({
      initialPath: "/requests/new?smartAccountId=not-a-uuid",
    });

    const accountSelect = await screen.findByRole("combobox", { name: /SmartAccount/i });
    expect(accountSelect).toHaveValue("");
  });
});

// ── Tests: node degraded state ────────────────────────────────────────────────

describe("CreateSigningRequestPage node degraded state", () => {
  it("disables the submit button when the node is degraded", async () => {
    const degradedReadinessClient: NodeStatusClient = {
      getReady: vi.fn().mockRejectedValue(
        new ApiClientError({
          status: 503,
          code: "SERVICE_UNAVAILABLE",
          message: "RPC offline",
        }),
      ),
    };

    renderCreateRequestPage({ readinessClient: degradedReadinessClient });

    await screen.findByRole("combobox", { name: /SmartAccount/i });

    await waitFor(() => {
      expect(screen.getByRole("button", { name: /Create Signing Request/i })).toBeDisabled();
    });
  });
});

// ── Tests: multiple SmartAccounts ─────────────────────────────────────────────

describe("CreateSigningRequestPage multiple accounts", () => {
  it("allows selecting among multiple SmartAccounts", async () => {
    const user = userEvent.setup();
    const twoAccountClient = buildDefaultClient({
      listSmartAccounts: vi.fn().mockResolvedValue({
        accounts: [
          buildSmartAccount({ id: VALID_ACCOUNT_UUID_ONE, label: "Account Alpha" }),
          buildSmartAccount({
            id: VALID_ACCOUNT_UUID_TWO,
            label: "Account Beta",
            contractId: `C${"Z".repeat(55)}`,
          }),
        ],
        total: 2,
      }),
    });

    renderCreateRequestPage({ client: twoAccountClient });
    const accountSelect = await screen.findByRole("combobox", { name: /SmartAccount/i });

    expect(within(accountSelect).getByText(/Account Alpha/)).toBeInTheDocument();
    expect(within(accountSelect).getByText(/Account Beta/)).toBeInTheDocument();

    await user.selectOptions(accountSelect, VALID_ACCOUNT_UUID_TWO);
    expect(accountSelect).toHaveValue(VALID_ACCOUNT_UUID_TWO);
  });

  it("requests smart accounts with limit=100 once on mount and paginates when total > 100", async () => {
    const firstPageAccounts = Array.from({ length: 100 }, (_, index) =>
      buildSmartAccount({
        id: `550e8400-e29b-41d4-a716-${String(index).padStart(12, "0")}`,
        label: `Account ${index + 1}`,
      }),
    );
    const secondPageAccount = buildSmartAccount({
      id: VALID_ACCOUNT_UUID_TWO,
      label: "Account 101",
    });

    const listSmartAccounts = vi
      .fn()
      .mockResolvedValueOnce({ accounts: firstPageAccounts, total: 101 })
      .mockResolvedValueOnce({ accounts: [secondPageAccount], total: 101 });

    const paginatedClient = buildDefaultClient({ listSmartAccounts });
    renderCreateRequestPage({ client: paginatedClient });

    const accountSelect = await screen.findByRole("combobox", { name: /SmartAccount/i });
    expect(within(accountSelect).getByText(/Account 101/)).toBeInTheDocument();
    expect(listSmartAccounts).toHaveBeenNthCalledWith(1, { limit: 100, offset: 0 });
    expect(listSmartAccounts).toHaveBeenNthCalledWith(2, { limit: 100, offset: 100 });
    expect(listSmartAccounts).toHaveBeenCalledTimes(2);
  });

  it("renders an explicit error state with Retry instead of empty state when smart-account loading fails", async () => {
    const user = userEvent.setup();
    const listSmartAccounts = vi
      .fn()
      .mockRejectedValueOnce(new Error("Invalid smart accounts query parameters"))
      .mockResolvedValueOnce({
        accounts: [buildSmartAccount({ label: "Recovered Account" })],
        total: 1,
      });

    const failingClient = buildDefaultClient({ listSmartAccounts });
    renderCreateRequestPage({ client: failingClient });

    const alertBanner = await screen.findByRole("alert");
    expect(alertBanner).toHaveTextContent("Unable to Load SmartAccounts");
    expect(screen.queryByText(/No SmartAccounts are registered yet/i)).not.toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Retry" }));
    const accountSelect = await screen.findByRole("combobox", { name: /SmartAccount/i });
    expect(within(accountSelect).getByText(/Recovered Account/)).toBeInTheDocument();
    expect(listSmartAccounts).toHaveBeenCalledTimes(2);
  });
});
