import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { describe, expect, it, vi } from "vitest";
import { OperatorAuthModal } from "../../src/components/modals/OperatorAuthModal";
import { NodeStatusProvider, type NodeStatusClient } from "../../src/context/NodeStatusContext";
import { OperatorAuthProvider } from "../../src/context/OperatorAuthContext";
import {
  SigningSessionPage,
  type SigningSessionClient,
} from "../../src/pages/SigningSessionPage";
import { ApiClientError } from "../../src/services/apiErrors";
import type { SigningRequestDetailDto, SigningSessionDto } from "../../src/types/api";

// ── Fixtures ─────────────────────────────────────────────────────────────────

const VALID_REQUEST_UUID = "550e8400-e29b-41d4-a716-446655440001";
const VALID_SESSION_UUID = "770e8400-e29b-41d4-a716-446655440001";
const VALID_ACCOUNT_UUID = "660e8400-e29b-41d4-a716-446655440001";
const VALID_CONTRACT_ID = `C${"A".repeat(55)}`;
const VALID_VERIFIER_ADDRESS = `C${"B".repeat(55)}`;
const VALID_ED25519_PUBKEY_HEX = "a".repeat(64);
const VALID_SIGNATURE_HEX = "f".repeat(128);
const VALID_FROZEN_HASH = "b".repeat(64);

function buildSession(overrides: Partial<SigningSessionDto> = {}): SigningSessionDto {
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
    title: "Session Co-Sign Batch",
    status: "OPEN",
    requiredThreshold: 2,
    verifiedSignatureCount: 0,
    minExpirationLedger: 5000,
    isWalletMutation: false,
    frozenContextHash: VALID_FROZEN_HASH,
    createdAt: "2026-12-02T10:00:00.000Z",
    updatedAt: "2026-12-02T10:00:00.000Z",
    description: null,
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
        nonce: "123456",
        signatureExpirationLedger: 5000,
        contextRuleIds: [1],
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
        verifierAddress: VALID_VERIFIER_ADDRESS,
        publicKeyHex: VALID_ED25519_PUBKEY_HEX,
        credentialIdBase64Url: null,
        accountAddress: null,
        label: "Alice Ed25519",
      },
    ],
    collectedSignatures: [],
    sessions: [buildSession()],
    attempts: [],
    ...overrides,
  };
}

function buildDefaultClient(
  overrides: Partial<SigningSessionClient> = {},
): SigningSessionClient {
  return {
    getSigningRequest: vi.fn().mockResolvedValue(buildSigningRequestDetail()),
    submitSignature: vi.fn().mockResolvedValue(
      buildSigningRequestDetail({
        verifiedSignatureCount: 1,
      }),
    ),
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

function renderSessionPage({
  initialPath = `/requests/${VALID_REQUEST_UUID}/sessions/${VALID_SESSION_UUID}`,
  client,
  readinessClient,
}: {
  initialPath?: string;
  client?: SigningSessionClient;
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
              path="/requests/:requestId/sessions/:sessionId"
              element={<SigningSessionPage client={resolvedClient} />}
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

describe("SigningSessionPage", () => {
  it("renders Invalid Signing Session ID without calling getSigningRequest for non-UUID params", () => {
    const mockClient = buildDefaultClient();
    renderSessionPage({
      initialPath: `/requests/${VALID_REQUEST_UUID}/sessions/not-a-uuid`,
      client: mockClient,
    });

    expect(
      screen.getByRole("heading", { name: "Invalid Signing Session ID" }),
    ).toBeInTheDocument();
    expect(mockClient.getSigningRequest).not.toHaveBeenCalled();
  });

  it("renders Signing Session Not Found when sessionId is missing from request sessions", async () => {
    const mockClient = buildDefaultClient({
      getSigningRequest: vi
        .fn()
        .mockResolvedValue(buildSigningRequestDetail({ sessions: [] })),
    });

    renderSessionPage({ client: mockClient });

    expect(
      await screen.findByRole("heading", { name: "Signing Session Not Found" }),
    ).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Back to Signing Request" })).toHaveAttribute(
      "href",
      `/requests/${VALID_REQUEST_UUID}`,
    );
  });

  it("disables signature submission and shows lock banner for CLOSED sessions", async () => {
    const mockClient = buildDefaultClient({
      getSigningRequest: vi.fn().mockResolvedValue(
        buildSigningRequestDetail({
          sessions: [buildSession({ status: "CLOSED" })],
        }),
      ),
    });

    renderSessionPage({ client: mockClient });

    expect(await screen.findByText("Signing Session Locked (CLOSED)")).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: /Submit Ed25519 Signature/i }),
    ).toBeDisabled();
  });

  it("blocks invalid signatureHex client-side before calling submitSignature", async () => {
    const user = userEvent.setup();
    const mockClient = buildDefaultClient();
    renderSessionPage({ client: mockClient });

    const signatureInput = await screen.findByRole("textbox", {
      name: /Ed25519 Signature Hex/i,
    });
    await user.click(signatureInput);
    await user.paste("not-128-hex-chars");

    await user.click(screen.getByRole("button", { name: /Submit Ed25519 Signature/i }));

    expect(mockClient.submitSignature).not.toHaveBeenCalled();
    expect(
      await screen.findByText(/Ed25519 signature must be exactly 128 hexadecimal characters/i),
    ).toBeInTheDocument();
  });

  it("submits ED25519_EXTERNAL signature with expectedFrozenContextHash and sessionId", async () => {
    const user = userEvent.setup();
    const mockClient = buildDefaultClient();
    renderSessionPage({ client: mockClient });

    const signatureInput = await screen.findByRole("textbox", {
      name: /Ed25519 Signature Hex/i,
    });
    await user.click(signatureInput);
    await user.paste(`  ${VALID_SIGNATURE_HEX}  `);

    await user.click(screen.getByRole("button", { name: /Submit Ed25519 Signature/i }));

    await waitFor(() => {
      expect(mockClient.submitSignature).toHaveBeenCalledWith(VALID_REQUEST_UUID, {
        signerType: "ED25519_EXTERNAL",
        authorizationEntryId: "entry-1",
        sessionId: VALID_SESSION_UUID,
        expectedFrozenContextHash: VALID_FROZEN_HASH,
        verifierAddress: VALID_VERIFIER_ADDRESS,
        publicKeyHex: VALID_ED25519_PUBKEY_HEX,
        signatureHex: VALID_SIGNATURE_HEX,
      });
    });

    expect(await screen.findByText("Ed25519 signature verified and recorded.")).toBeInTheDocument();
  });

  it("displays conflict/integrity banners on 409 and 422, refreshes on 410, and opens auth modal on 401", async () => {
    const user = userEvent.setup();
    const submitMock = vi
      .fn()
      .mockRejectedValueOnce(
        new ApiClientError({
          status: 409,
          code: "CONFLICT",
          message: "Signature already recorded for this signer",
        }),
      )
      .mockRejectedValueOnce(
        new ApiClientError({
          status: 422,
          code: "INVALID_SIGNATURE",
          message: "Ed25519 signature failed verification",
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

    renderSessionPage({
      client: {
        getSigningRequest: getMock,
        submitSignature: submitMock,
      },
    });

    const signatureInput = await screen.findByRole("textbox", {
      name: /Ed25519 Signature Hex/i,
    });

    // 409
    await user.click(signatureInput);
    await user.paste(VALID_SIGNATURE_HEX);
    await user.click(screen.getByRole("button", { name: /Submit Ed25519 Signature/i }));
    expect(
      await screen.findByText("Signature already recorded for this signer"),
    ).toBeInTheDocument();

    // 422
    await user.click(screen.getByRole("button", { name: /Submit Ed25519 Signature/i }));
    expect(
      await screen.findByText("Ed25519 signature failed verification"),
    ).toBeInTheDocument();

    // 410 triggers request refresh
    await user.click(screen.getByRole("button", { name: /Submit Ed25519 Signature/i }));
    await waitFor(() => {
      expect(getMock).toHaveBeenCalledTimes(2);
    });

    // 401 opens Operator Authentication modal
    await user.click(screen.getByRole("button", { name: /Submit Ed25519 Signature/i }));
    await waitFor(() => {
      expect(
        screen.getByRole("dialog", { name: "Operator Authentication" }),
      ).toBeInTheDocument();
    });
  });
});
