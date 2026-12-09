import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter, Route, Routes, useParams } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import { OperatorAuthModal } from "../../src/components/modals/OperatorAuthModal";
import { NodeStatusProvider, type NodeStatusClient } from "../../src/context/NodeStatusContext";
import { OperatorAuthProvider } from "../../src/context/OperatorAuthContext";
import {
  CloneRequestDraftProvider,
  useCloneRequestDraft,
} from "../../src/hooks/useCloneRequestDraft";
import {
  SigningRequestDetailPage,
  type SigningRequestDetailClient,
} from "../../src/pages/SigningRequestDetailPage";
import { ApiClientError } from "../../src/services/apiErrors";
import type { SigningRequestDetailDto, SigningSessionDto } from "../../src/types/api";

// ── Fixtures ─────────────────────────────────────────────────────────────────

const VALID_REQUEST_UUID = "550e8400-e29b-41d4-a716-446655440001";
const VALID_ACCOUNT_UUID = "660e8400-e29b-41d4-a716-446655440001";
const VALID_SESSION_UUID = "770e8400-e29b-41d4-a716-446655440001";
const VALID_CONTRACT_ID = `C${"A".repeat(55)}`;

function buildSigningSession(overrides: Partial<SigningSessionDto> = {}): SigningSessionDto {
  return {
    id: VALID_SESSION_UUID,
    signingRequestId: VALID_REQUEST_UUID,
    status: "ACTIVE",
    createdBy: "operator-alice",
    lastAssembledAuthXdrs: null,
    createdAt: "2026-12-02T10:05:00.000Z",
    updatedAt: "2026-12-02T10:05:00.000Z",
    closedAt: null,
    ...overrides,
  };
}

function buildSigningRequestDetail(
  overrides: Partial<SigningRequestDetailDto> = {},
): SigningRequestDetailDto {
  return {
    id: VALID_REQUEST_UUID,
    smartAccountId: VALID_ACCOUNT_UUID,
    smartAccountContractId: VALID_CONTRACT_ID,
    title: "Treasury Weekly Disbursement",
    status: "OPEN",
    requiredThreshold: 2,
    verifiedSignatureCount: 1,
    minExpirationLedger: 5000,
    isWalletMutation: false,
    frozenContextHash: "b".repeat(64),
    createdAt: "2026-12-02T10:00:00.000Z",
    updatedAt: "2026-12-02T10:00:00.000Z",
    description: "Weekly transfer batch for operations",
    hostFunctionXdr: "AAAAAQAAAAI=",
    invocationSummary: {},
    walletMutationFunctions: [],
    frozenContextJson: {
      networkPassphrase: "Test SDF Network ; September 2015",
      smartAccountContractId: VALID_CONTRACT_ID,
      authDigestScheme: "preimage-v1",
      entries: [],
    },
    entries: [
      {
        id: "entry-1",
        entryIndex: 0,
        entryRole: "ROOT",
        nonce: "987654321",
        signatureExpirationLedger: 5000,
        contextRuleIds: [1, 2],
        signaturePayloadHex: "c".repeat(64),
        authDigestHex: "d".repeat(64),
        rootInvocationXdr: "AAAAAQ==",
        unsignedEntryXdr: "AAAAAg==",
      },
    ],
    participants: [
      {
        id: "part-1",
        signerType: "ED25519_EXTERNAL",
        signerFingerprint: "fp-1",
        verifierAddress: VALID_CONTRACT_ID,
        publicKeyHex: "e".repeat(64),
        credentialIdBase64Url: null,
        accountAddress: null,
        label: "Signer Alice",
      },
    ],
    collectedSignatures: [],
    sessions: [buildSigningSession()],
    attempts: [],
    ...overrides,
  };
}

function SessionRouteProbe() {
  const { sessionId } = useParams<{ sessionId: string }>();
  return <span data-testid="signing-session-page">Session Workspace: {sessionId}</span>;
}

function buildDefaultClient(
  overrides: Partial<SigningRequestDetailClient> = {},
): SigningRequestDetailClient {
  return {
    getSigningRequest: vi.fn().mockResolvedValue(buildSigningRequestDetail()),
    createSigningSession: vi.fn().mockResolvedValue({
      sessionId: VALID_SESSION_UUID,
      request: buildSigningRequestDetail(),
    }),
    closeSigningSession: vi.fn().mockResolvedValue({
      sessionId: VALID_SESSION_UUID,
      signingRequestId: VALID_REQUEST_UUID,
      status: "CLOSED",
      closedAt: "2026-12-02T10:10:00.000Z",
    }),
    cancelSigningRequest: vi
      .fn()
      .mockResolvedValue(buildSigningRequestDetail({ status: "CANCELLED" })),
    retrySigningRequest: vi.fn().mockResolvedValue(buildSigningRequestDetail({ status: "READY" })),
    ...overrides,
  };
}

function buildReadinessClient(latestLedger = 4000): NodeStatusClient {
  return {
    getReady: vi.fn().mockResolvedValue({
      status: "ready",
      database: "ok",
      rpcLatestLedger: latestLedger,
    }),
  };
}

function ClonedDraftProbe() {
  const { draft } = useCloneRequestDraft();
  return <pre data-testid="create-request-draft-probe">{JSON.stringify(draft)}</pre>;
}

function renderDetailPage({
  initialPath = `/requests/${VALID_REQUEST_UUID}`,
  client,
  readinessClient,
}: {
  initialPath?: string;
  client?: SigningRequestDetailClient;
  readinessClient?: NodeStatusClient;
} = {}) {
  const resolvedClient = client ?? buildDefaultClient();
  const resolvedReadinessClient = readinessClient ?? buildReadinessClient();

  render(
    <MemoryRouter initialEntries={[initialPath]}>
      <OperatorAuthProvider>
        <NodeStatusProvider readinessClient={resolvedReadinessClient}>
          <CloneRequestDraftProvider>
            <OperatorAuthModal />
            <Routes>
              <Route
                path="/requests/:requestId"
                element={<SigningRequestDetailPage client={resolvedClient} />}
              />
              <Route path="/requests/new" element={<ClonedDraftProbe />} />
              <Route
                path="/requests/:requestId/sessions/:sessionId"
                element={<SessionRouteProbe />}
              />
              <Route
                path="/requests/:requestId/execute"
                element={<span data-testid="execute-page">Execute Workspace</span>}
              />
              <Route
                path="/requests/:requestId/audit"
                element={<span data-testid="audit-page">Audit Trail</span>}
              />
              <Route
                path="/requests"
                element={<span data-testid="requests-list-page">Requests List</span>}
              />
              <Route
                path="/accounts/:accountId"
                element={<span data-testid="account-detail-page">Account Detail</span>}
              />
            </Routes>
          </CloneRequestDraftProvider>
        </NodeStatusProvider>
      </OperatorAuthProvider>
    </MemoryRouter>,
  );

  return { resolvedClient };
}

// ── Tests ────────────────────────────────────────────────────────────────────

describe("SigningRequestDetailPage", () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("renders Invalid Signing Request ID without calling getSigningRequest for non-UUID param", () => {
    const mockClient = buildDefaultClient();
    renderDetailPage({ initialPath: "/requests/not-a-uuid", client: mockClient });

    expect(screen.getByRole("heading", { name: "Invalid Signing Request ID" })).toBeInTheDocument();
    expect(mockClient.getSigningRequest).not.toHaveBeenCalled();
  });

  it("renders 404 recovery card when getSigningRequest rejects with 404", async () => {
    const mockClient = buildDefaultClient({
      getSigningRequest: vi.fn().mockRejectedValue(
        new ApiClientError({
          status: 404,
          code: "NOT_FOUND",
          message: "Signing request not found",
        }),
      ),
    });

    renderDetailPage({ client: mockClient });

    expect(
      await screen.findByRole("heading", { name: "Signing Request Not Found" }),
    ).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Back to Signing Requests" })).toHaveAttribute(
      "href",
      "/requests",
    );
  });

  it("renders FrozenContextCard details and SmartAccount link", async () => {
    renderDetailPage();

    expect(
      await screen.findByRole("heading", { name: "Treasury Weekly Disbursement" }),
    ).toBeInTheDocument();
    expect(screen.getByText("Context Locked (SHA-256)")).toBeInTheDocument();
    expect(screen.getByText("preimage-v1")).toBeInTheDocument();
    expect(screen.getByText("Test SDF Network ; September 2015")).toBeInTheDocument();
    expect(screen.getByText("987654321")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "View Account" })).toHaveAttribute(
      "href",
      `/accounts/${VALID_ACCOUNT_UUID}`,
    );
  });

  it("creates a signing session and navigates to /requests/:id/sessions/:sessionId", async () => {
    const user = userEvent.setup();
    const mockClient = buildDefaultClient();
    renderDetailPage({ client: mockClient });

    const startButton = await screen.findByRole("button", {
      name: /Start \/ Open Signing Session/i,
    });
    await user.click(startButton);

    await waitFor(() => {
      expect(mockClient.createSigningSession).toHaveBeenCalledWith(VALID_REQUEST_UUID, {});
    });

    const sessionProbe = await screen.findByTestId("signing-session-page");
    expect(sessionProbe).toHaveTextContent(`Session Workspace: ${VALID_SESSION_UUID}`);
    expect(sessionProbe).not.toHaveTextContent("undefined");
  });

  it("revokes an ACTIVE session via ConfirmModal and closeSigningSession", async () => {
    const user = userEvent.setup();
    const mockClient = buildDefaultClient();
    renderDetailPage({ client: mockClient });

    const revokeButton = await screen.findByRole("button", { name: "Revoke Session" });
    await user.click(revokeButton);

    const modalDialog = await screen.findByRole("dialog", { name: "Revoke Signing Session" });
    const reasonInput = screen.getByLabelText(/Revocation Reason/i);
    await user.type(reasonInput, "Rotated deep link");

    const confirmButtons = screen.getAllByRole("button", { name: "Revoke Session" });
    const modalConfirmButton = confirmButtons.find((button) => modalDialog.contains(button));
    expect(modalConfirmButton).toBeDefined();
    await user.click(modalConfirmButton!);

    await waitFor(() => {
      expect(mockClient.closeSigningSession).toHaveBeenCalledWith(
        VALID_REQUEST_UUID,
        VALID_SESSION_UUID,
        { reason: "Rotated deep link" },
      );
    });
  });

  it("cancels an OPEN request via ConfirmModal and cancelSigningRequest", async () => {
    const user = userEvent.setup();
    const mockClient = buildDefaultClient();
    renderDetailPage({ client: mockClient });

    const cancelButton = await screen.findByRole("button", { name: "Cancel Request" });
    await user.click(cancelButton);

    const modalDialog = await screen.findByRole("dialog", { name: "Cancel Signing Request" });
    const reasonInput = screen.getByLabelText(/Cancellation Reason/i);
    await user.type(reasonInput, "Superseded");

    const confirmButtons = screen.getAllByRole("button", { name: "Cancel Signing Request" });
    const modalConfirmButton = confirmButtons.find((button) => modalDialog.contains(button));
    expect(modalConfirmButton).toBeDefined();
    await user.click(modalConfirmButton!);

    await waitFor(() => {
      expect(mockClient.cancelSigningRequest).toHaveBeenCalledWith(VALID_REQUEST_UUID, {
        reason: "Superseded",
      });
    });

    expect(await screen.findByText("Request Cancelled")).toBeInTheDocument();
  });

  it("reopens a FAILED request via ConfirmModal and retrySigningRequest", async () => {
    const user = userEvent.setup();
    const mockClient = buildDefaultClient({
      getSigningRequest: vi.fn().mockResolvedValue(buildSigningRequestDetail({ status: "FAILED" })),
    });
    renderDetailPage({ client: mockClient });

    const reopenButton = await screen.findByRole("button", { name: "Reopen Failed Request" });
    await user.click(reopenButton);

    const modalDialog = await screen.findByRole("dialog", { name: "Reopen Failed Request" });
    const retryNoteInput = screen.getByLabelText(/Retry Note/i);
    await user.type(retryNoteInput, "Transient RPC timeout");

    const confirmButtons = screen.getAllByRole("button", { name: "Reopen Failed Request" });
    const modalConfirmButton = confirmButtons.find((button) => modalDialog.contains(button));
    expect(modalConfirmButton).toBeDefined();
    await user.click(modalConfirmButton!);

    await waitFor(() => {
      expect(mockClient.retrySigningRequest).toHaveBeenCalledWith(VALID_REQUEST_UUID, {
        reason: "Transient RPC timeout",
      });
    });
  });

  it("triggers OperatorAuthModal when 401 is returned", async () => {
    const mockClient = buildDefaultClient({
      getSigningRequest: vi.fn().mockRejectedValue(
        new ApiClientError({
          status: 401,
          code: "UNAUTHORIZED",
          message: "Bearer token required",
        }),
      ),
    });

    renderDetailPage({ client: mockClient });

    await waitFor(() => {
      expect(screen.getByRole("dialog", { name: "Operator Authentication" })).toBeInTheDocument();
    });
  });

  it("pauses 15s auto-refresh polling while an input element has focus", async () => {
    vi.useFakeTimers();
    const mockClient = buildDefaultClient();
    renderDetailPage({ client: mockClient });

    await act(async () => {
      await vi.advanceTimersByTimeAsync(100);
    });
    expect(mockClient.getSigningRequest).toHaveBeenCalledTimes(1);

    // Open Cancel modal so an <input> is rendered and focus it
    fireEvent.click(screen.getByRole("button", { name: "Cancel Request" }));
    const reasonInput = screen.getByLabelText(/Cancellation Reason/i);
    reasonInput.focus();
    expect(document.activeElement).toBe(reasonInput);

    // Advance 15s while modal/input is active — polling must not fire
    await act(async () => {
      await vi.advanceTimersByTimeAsync(15_000);
    });
    expect(mockClient.getSigningRequest).toHaveBeenCalledTimes(1);

    // Close modal and blur input — next 15s tick should poll
    fireEvent.click(screen.getByRole("button", { name: "Keep Request" }));
    (document.activeElement as HTMLElement | null)?.blur?.();

    await act(async () => {
      await vi.advanceTimersByTimeAsync(15_000);
    });
    expect(mockClient.getSigningRequest).toHaveBeenCalledTimes(2);
  });

  it("hides Clone as New Request for active OPEN requests and populates draft on EXPIRED requests", async () => {
    const user = userEvent.setup();
    renderDetailPage();

    await screen.findByRole("heading", { name: "Treasury Weekly Disbursement" });
    expect(screen.queryByRole("button", { name: "Clone as New Request" })).not.toBeInTheDocument();

    const expiredClient = buildDefaultClient({
      getSigningRequest: vi
        .fn()
        .mockResolvedValue(buildSigningRequestDetail({ status: "EXPIRED" })),
    });
    renderDetailPage({ client: expiredClient });

    const cloneButton = await screen.findByRole("button", { name: "Clone as New Request" });
    await user.click(cloneButton);

    const draftProbe = await screen.findByTestId("create-request-draft-probe");
    const parsedDraft = JSON.parse(draftProbe.textContent ?? "{}") as Record<string, unknown>;
    expect(parsedDraft).toMatchObject({
      smartAccountId: VALID_ACCOUNT_UUID,
      title: "Treasury Weekly Disbursement",
      description: "Weekly transfer batch for operations",
      requiredThreshold: 2,
      contextRuleIds: [1, 2],
      hostFunctionXdr: "AAAAAQAAAAI=",
      authEntryXdrs: ["AAAAAg=="],
    });
    expect(parsedDraft).not.toHaveProperty("minExpirationLedger");
    expect(parsedDraft).not.toHaveProperty("collectedSignatures");
  });
});
