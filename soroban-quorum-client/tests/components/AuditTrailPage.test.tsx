import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { describe, expect, it, vi } from "vitest";
import { OperatorAuthModal } from "../../src/components/modals/OperatorAuthModal";
import { OperatorAuthProvider } from "../../src/context/OperatorAuthContext";
import { AuditTrailPage, type AuditTrailClient } from "../../src/pages/AuditTrailPage";
import { ApiClientError } from "../../src/services/apiErrors";
import type { AuditEventDto, AuditTrailResponse } from "../../src/types/api";

const VALID_REQUEST_UUID = "550e8400-e29b-41d4-a716-446655440001";

function buildAuditEvent(seq: number): AuditEventDto {
  return {
    id: `event-${seq}`,
    seq,
    entityType: "SIGNING_REQUEST",
    entityId: VALID_REQUEST_UUID,
    eventType: seq === 1 ? "SIGNING_REQUEST_CREATED" : "SIGNATURE_VERIFIED",
    actor: "operator-alice",
    payload: { seq },
    prevEventHash: "a".repeat(64),
    eventHash: "b".repeat(64),
    createdAt: "2026-12-02T10:00:00.000Z",
  };
}

function buildAuditResponse(overrides: Partial<AuditTrailResponse> = {}): AuditTrailResponse {
  return {
    signingRequestId: VALID_REQUEST_UUID,
    chainIntegrity: { valid: true },
    chainValid: true,
    total: 1,
    limit: 20,
    offset: 0,
    events: [buildAuditEvent(1)],
    ...overrides,
  };
}

function renderAuditPage({
  initialPath = `/requests/${VALID_REQUEST_UUID}/audit`,
  client,
  pageLimit = 20,
}: {
  initialPath?: string;
  client?: AuditTrailClient;
  pageLimit?: number;
} = {}) {
  const resolvedClient: AuditTrailClient = client ?? {
    getAuditTrail: vi.fn().mockResolvedValue(buildAuditResponse()),
  };

  render(
    <MemoryRouter initialEntries={[initialPath]}>
      <OperatorAuthProvider>
        <OperatorAuthModal />
        <Routes>
          <Route
            path="/requests/:requestId/audit"
            element={<AuditTrailPage client={resolvedClient} pageLimit={pageLimit} />}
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
      </OperatorAuthProvider>
    </MemoryRouter>,
  );

  return { resolvedClient };
}

describe("AuditTrailPage", () => {
  it("renders Invalid Signing Request ID without calling getAuditTrail for non-UUID param", () => {
    const mockClient: AuditTrailClient = {
      getAuditTrail: vi.fn(),
    };
    renderAuditPage({
      initialPath: "/requests/not-a-uuid/audit",
      client: mockClient,
    });

    expect(
      screen.getByRole("heading", { name: "Invalid Signing Request ID" }),
    ).toBeInTheDocument();
    expect(mockClient.getAuditTrail).not.toHaveBeenCalled();
  });

  it("renders verified hash-chain status when chainValid is true", async () => {
    renderAuditPage();

    expect(await screen.findByText("Hash Chain Verified")).toBeInTheDocument();
    expect(screen.getByText("VERIFIED")).toBeInTheDocument();
    expect(screen.getByText("SIGNING_REQUEST_CREATED")).toBeInTheDocument();
  });

  it("renders a role=alert integrity warning when chainValid is false", async () => {
    renderAuditPage({
      client: {
        getAuditTrail: vi.fn().mockResolvedValue(
          buildAuditResponse({
            chainIntegrity: {
              valid: false,
              brokenAtSeq: 2,
              reason: "Hash mismatch at seq 2",
            },
            chainValid: false,
          }),
        ),
      },
    });

    const alertBanner = await screen.findByRole("alert");
    expect(alertBanner).toHaveTextContent("Audit Hash-Chain Tampered");
    expect(alertBanner).toHaveTextContent("BROKEN AT #2");
    expect(alertBanner).toHaveTextContent("Hash mismatch at seq 2");
  });

  it("paginates forward and backward updating offset", async () => {
    const user = userEvent.setup();
    const getAuditMock = vi
      .fn()
      .mockResolvedValueOnce(
        buildAuditResponse({
          total: 3,
          limit: 2,
          offset: 0,
          events: [buildAuditEvent(1), buildAuditEvent(2)],
        }),
      )
      .mockResolvedValueOnce(
        buildAuditResponse({
          total: 3,
          limit: 2,
          offset: 2,
          events: [buildAuditEvent(3)],
        }),
      )
      .mockResolvedValueOnce(
        buildAuditResponse({
          total: 3,
          limit: 2,
          offset: 0,
          events: [buildAuditEvent(1), buildAuditEvent(2)],
        }),
      );

    renderAuditPage({
      client: { getAuditTrail: getAuditMock },
      pageLimit: 2,
    });

    await screen.findByText("#1");
    const nextButton = screen.getByRole("button", { name: "Next" });
    const prevButton = screen.getByRole("button", { name: "Previous" });
    expect(prevButton).toBeDisabled();
    expect(nextButton).not.toBeDisabled();

    await user.click(nextButton);
    await waitFor(() => {
      expect(getAuditMock).toHaveBeenCalledWith(VALID_REQUEST_UUID, { limit: 2, offset: 2 });
    });
    expect(await screen.findByText("#3")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Previous" }));
    await waitFor(() => {
      expect(getAuditMock).toHaveBeenCalledWith(VALID_REQUEST_UUID, { limit: 2, offset: 0 });
    });
  });

  it("renders 404 recovery card and opens OperatorAuthModal on 401", async () => {
    renderAuditPage({
      client: {
        getAuditTrail: vi.fn().mockRejectedValue(
          new ApiClientError({
            status: 404,
            code: "NOT_FOUND",
            message: "Signing request not found",
          }),
        ),
      },
    });

    expect(
      await screen.findByRole("heading", { name: "Signing Request Not Found" }),
    ).toBeInTheDocument();

    renderAuditPage({
      client: {
        getAuditTrail: vi.fn().mockRejectedValue(
          new ApiClientError({
            status: 401,
            code: "UNAUTHORIZED",
            message: "Bearer token required",
          }),
        ),
      },
    });

    await waitFor(() => {
      expect(
        screen.getByRole("dialog", { name: "Operator Authentication" }),
      ).toBeInTheDocument();
    });
  });
});
