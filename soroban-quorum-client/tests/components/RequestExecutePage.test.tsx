import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { describe, expect, it, vi } from "vitest";
import { OperatorAuthModal } from "../../src/components/modals/OperatorAuthModal";
import { NodeStatusProvider, type NodeStatusClient } from "../../src/context/NodeStatusContext";
import { OperatorAuthProvider } from "../../src/context/OperatorAuthContext";
import {
  RequestExecutePage,
  type RequestExecuteClient,
} from "../../src/pages/RequestExecutePage";
import { ApiClientError } from "../../src/services/apiErrors";
import type { PublicRuntimeConfigDto, SigningRequestDetailDto } from "../../src/types/api";

// ── Fixtures ─────────────────────────────────────────────────────────────────

const VALID_REQUEST_UUID = "550e8400-e29b-41d4-a716-446655440001";
const VALID_SESSION_UUID = "770e8400-e29b-41d4-a716-446655440001";
const VALID_ACCOUNT_UUID = "660e8400-e29b-41d4-a716-446655440001";
const VALID_CONTRACT_ID = `C${"A".repeat(55)}`;
const VALID_FEE_PAYER_G = `G${"A".repeat(55)}`;
const VALID_FROZEN_HASH = "b".repeat(64);
const VALID_TX_HASH = "c".repeat(64);
const VALID_BASE64_XDR = "AAAAAQAAAAI=";

function buildSigningRequestDetail(
  overrides: Partial<SigningRequestDetailDto> = {},
): SigningRequestDetailDto {
  return {
    id: VALID_REQUEST_UUID,
    smartAccountId: VALID_ACCOUNT_UUID,
    smartAccountContractId: VALID_CONTRACT_ID,
    title: "Execute Treasury Batch",
    status: "READY",
    requiredThreshold: 2,
    verifiedSignatureCount: 2,
    minExpirationLedger: 5000,
    isWalletMutation: false,
    frozenContextHash: VALID_FROZEN_HASH,
    createdAt: "2026-12-02T10:00:00.000Z",
    updatedAt: "2026-12-02T10:00:00.000Z",
    description: null,
    hostFunctionXdr: VALID_BASE64_XDR,
    invocationSummary: {},
    walletMutationFunctions: [],
    frozenContextJson: {
      networkPassphrase: "Test SDF Network ; September 2015",
      smartAccountContractId: VALID_CONTRACT_ID,
      authDigestScheme: "preimage-v1",
      entries: [],
    },
    entries: [],
    participants: [],
    collectedSignatures: [],
    sessions: [
      {
        id: VALID_SESSION_UUID,
        signingRequestId: VALID_REQUEST_UUID,
        status: "ACTIVE",
        createdBy: "operator-alice",
        lastAssembledAuthXdrs: null,
        createdAt: "2026-12-02T10:05:00.000Z",
        updatedAt: "2026-12-02T10:05:00.000Z",
        closedAt: null,
      },
    ],
    attempts: [
      {
        id: "attempt-hist-1",
        signingRequestId: VALID_REQUEST_UUID,
        sessionId: VALID_SESSION_UUID,
        submissionChannel: "RPC",
        status: "FAILED",
        feePayerAddress: VALID_FEE_PAYER_G,
        assembledTxXdr: VALID_BASE64_XDR,
        txHash: null,
        ledgerNumber: null,
        errorMessage: "RPC timeout",
        createdAt: "2026-12-02T10:15:00.000Z",
        updatedAt: "2026-12-02T10:15:00.000Z",
      },
    ],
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
    relayerConfigured: true,
    authRequired: false,
    ...overrides,
  };
}

function buildDefaultClient(
  overrides: Partial<RequestExecuteClient> = {},
): RequestExecuteClient {
  return {
    getSigningRequest: vi.fn().mockResolvedValue(buildSigningRequestDetail()),
    assembleAuthorization: vi.fn().mockResolvedValue({
      hostFunctionXdr: VALID_BASE64_XDR,
      assembledAuthEntryXdrs: [VALID_BASE64_XDR],
      frozenContextHash: VALID_FROZEN_HASH,
    }),
    resimulateTransaction: vi.fn().mockResolvedValue({
      attemptId: "attempt-resim-1",
      assembledTransactionXdr: VALID_BASE64_XDR,
      minResourceFee: "12345",
      latestLedger: 4100,
      assembledAuthEntryXdrs: [VALID_BASE64_XDR],
    }),
    submitTransaction: vi.fn().mockResolvedValue({
      attemptId: "attempt-sub-1",
      txHash: VALID_TX_HASH,
      status: "SUCCESS",
      ledgerNumber: 4105,
    }),
    getPublicConfig: vi.fn().mockResolvedValue(buildPublicConfig()),
    ...overrides,
  };
}

function buildReadinessClient(latestLedger = 4000, isDegraded = false): NodeStatusClient {
  if (isDegraded) {
    return {
      getReady: vi.fn().mockRejectedValue(
        new ApiClientError({
          status: 503,
          code: "SERVICE_UNAVAILABLE",
          message: "RPC offline",
        }),
      ),
    };
  }
  return {
    getReady: vi.fn().mockResolvedValue({
      status: "ready",
      database: "ok",
      rpcLatestLedger: latestLedger,
    }),
  };
}

function renderExecutePage({
  initialPath = `/requests/${VALID_REQUEST_UUID}/execute`,
  client,
  readinessClient,
}: {
  initialPath?: string;
  client?: RequestExecuteClient;
  readinessClient?: NodeStatusClient;
} = {}) {
  const resolvedClient = client ?? buildDefaultClient();
  const resolvedReadinessClient = readinessClient ?? buildReadinessClient();

  render(
    <MemoryRouter initialEntries={[initialPath]}>
      <OperatorAuthProvider>
        <NodeStatusProvider readinessClient={resolvedReadinessClient}>
          <OperatorAuthModal />
          <Routes>
            <Route
              path="/requests/:requestId/execute"
              element={<RequestExecutePage client={resolvedClient} />}
            />
            <Route
              path="/requests/:requestId"
              element={<span data-testid="request-detail-page">Request Detail</span>}
            />
            <Route
              path="/requests"
              element={<span data-testid="requests-list-page">Requests List</span>}
            />
          </Routes>
        </NodeStatusProvider>
      </OperatorAuthProvider>
    </MemoryRouter>,
  );

  return { resolvedClient };
}

// ── Tests ────────────────────────────────────────────────────────────────────

describe("RequestExecutePage", () => {
  it("renders Transaction Attempts table from signingRequest.attempts", async () => {
    renderExecutePage();

    expect(
      await screen.findByRole("heading", { name: /Assemble, Re-Simulate & Execute/i }),
    ).toBeInTheDocument();
    expect(screen.getByText("RPC timeout")).toBeInTheDocument();
    expect(screen.getByText("FAILED")).toBeInTheDocument();
  });

  it("executes assemble -> resimulate -> RPC submit pipeline with ConfirmModal gate", async () => {
    const user = userEvent.setup();
    const mockClient = buildDefaultClient();
    renderExecutePage({ client: mockClient });

    // 1. Assemble
    await user.click(await screen.findByRole("button", { name: /Assemble AuthPayload/i }));
    await waitFor(() => {
      expect(mockClient.assembleAuthorization).toHaveBeenCalledWith(
        VALID_REQUEST_UUID,
        VALID_SESSION_UUID,
      );
    });
    expect(await screen.findByText("Frozen Context Hash Verified")).toBeInTheDocument();

    // 2. Re-Simulate
    const feePayerInput = screen.getByRole("textbox", { name: /Fee Payer Address/i });
    await user.click(feePayerInput);
    await user.paste(VALID_FEE_PAYER_G);
    await user.click(screen.getByRole("button", { name: /Re-Simulate Outer Transaction/i }));

    await waitFor(() => {
      expect(mockClient.resimulateTransaction).toHaveBeenCalledWith(VALID_REQUEST_UUID, {
        feePayerAddress: VALID_FEE_PAYER_G,
        sessionId: VALID_SESSION_UUID,
      });
    });
    expect(await screen.findByText("12345 stroops")).toBeInTheDocument();

    // 3. RPC Submit via ConfirmModal
    const signedTxInput = screen.getByRole("textbox", { name: /Signed Transaction XDR/i });
    await user.click(signedTxInput);
    await user.paste(VALID_BASE64_XDR);
    await user.click(screen.getByRole("button", { name: /Submit Transaction/i }));

    await screen.findByRole("dialog", { name: "Confirm Network Broadcast" });
    await user.click(screen.getByRole("button", { name: "Broadcast Transaction" }));

    await waitFor(() => {
      expect(mockClient.submitTransaction).toHaveBeenCalledWith(VALID_REQUEST_UUID, {
        channel: "RPC",
        signedTransactionXdr: VALID_BASE64_XDR,
        sessionId: VALID_SESSION_UUID,
      });
    });

    expect(await screen.findByText("#4105")).toBeInTheDocument();
  });

  it("submits via RELAYER channel when relayerConfigured is true", async () => {
    const user = userEvent.setup();
    const mockClient = buildDefaultClient();
    renderExecutePage({ client: mockClient });

    const relayerRadio = await screen.findByRole("radio", { name: /OpenZeppelin Relayer/i });
    await waitFor(() => expect(relayerRadio).not.toBeDisabled());
    await user.click(relayerRadio);

    await user.click(screen.getByRole("button", { name: /Submit Transaction/i }));
    await screen.findByRole("dialog", { name: "Confirm Network Broadcast" });
    await user.click(screen.getByRole("button", { name: "Broadcast Transaction" }));

    await waitFor(() => {
      expect(mockClient.submitTransaction).toHaveBeenCalledWith(VALID_REQUEST_UUID, {
        channel: "RELAYER",
        sessionId: VALID_SESSION_UUID,
      });
    });
  });

  it("disables RELAYER radio option when relayerConfigured is false", async () => {
    const mockClient = buildDefaultClient({
      getPublicConfig: vi.fn().mockResolvedValue(buildPublicConfig({ relayerConfigured: false })),
    });
    renderExecutePage({ client: mockClient });

    const relayerRadio = await screen.findByRole("radio", { name: /OpenZeppelin Relayer/i });
    expect(relayerRadio).toBeDisabled();
  });

  it("blocks invalid feePayerAddress and invalid signedTransactionXdr client-side", async () => {
    const user = userEvent.setup();
    const mockClient = buildDefaultClient();
    renderExecutePage({ client: mockClient });

    const feePayerInput = await screen.findByRole("textbox", { name: /Fee Payer Address/i });
    await user.click(feePayerInput);
    await user.paste("not-a-valid-g-address");
    await user.click(screen.getByRole("button", { name: /Re-Simulate Outer Transaction/i }));

    expect(mockClient.resimulateTransaction).not.toHaveBeenCalled();
    expect(
      await screen.findByText(/Fee payer address must be a valid Stellar G\.\.\. public key/i),
    ).toBeInTheDocument();

    const signedTxInput = screen.getByRole("textbox", { name: /Signed Transaction XDR/i });
    await user.click(signedTxInput);
    await user.paste("invalid-xdr!!!");
    await user.click(screen.getByRole("button", { name: /Submit Transaction/i }));

    expect(mockClient.submitTransaction).not.toHaveBeenCalled();
    expect(
      await screen.findByText(/Signed Transaction XDR must be a valid base64-encoded envelope/i),
    ).toBeInTheDocument();
  });

  it("handles 422, 502, 410, and 401 errors cleanly", async () => {
    const user = userEvent.setup();
    const assembleMock = vi
      .fn()
      .mockRejectedValueOnce(
        new ApiClientError({
          status: 422,
          code: "AUTHORIZATION_INTEGRITY_ERROR",
          message: "WASM hash drift detected",
        }),
      )
      .mockRejectedValueOnce(
        new ApiClientError({
          status: 502,
          code: "UPSTREAM_ERROR",
          message: "Soroban RPC returned 502",
        }),
      )
      .mockRejectedValueOnce(
        new ApiClientError({
          status: 410,
          code: "EXPIRED",
          message: "Request expired",
        }),
      )
      .mockRejectedValueOnce(
        new ApiClientError({
          status: 401,
          code: "UNAUTHORIZED",
          message: "Bearer token required",
        }),
      );

    const getMock = vi.fn().mockResolvedValue(buildSigningRequestDetail());

    renderExecutePage({
      client: buildDefaultClient({
        getSigningRequest: getMock,
        assembleAuthorization: assembleMock,
      }),
    });

    const assembleButton = await screen.findByRole("button", { name: /Assemble AuthPayload/i });

    // 422
    await user.click(assembleButton);
    expect(await screen.findByText("WASM hash drift detected")).toBeInTheDocument();

    // 502
    await user.click(assembleButton);
    expect(await screen.findByText("Soroban RPC returned 502")).toBeInTheDocument();

    // 410 refreshes request
    await user.click(assembleButton);
    await waitFor(() => {
      expect(getMock).toHaveBeenCalledTimes(3);
    });

    // 401 opens auth modal
    await user.click(assembleButton);
    await waitFor(() => {
      expect(
        screen.getByRole("dialog", { name: "Operator Authentication" }),
      ).toBeInTheDocument();
    });
  });

  it("disables Re-Simulate and Submit when node is degraded", async () => {
    renderExecutePage({
      readinessClient: buildReadinessClient(4000, true),
    });

    await screen.findByRole("heading", { name: /Assemble, Re-Simulate & Execute/i });

    await waitFor(() => {
      expect(
        screen.getByRole("button", { name: /Re-Simulate Outer Transaction/i }),
      ).toBeDisabled();
      expect(screen.getByRole("button", { name: /Submit Transaction/i })).toBeDisabled();
    });
  });
});
