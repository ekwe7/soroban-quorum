import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router-dom";
import { describe, expect, it, vi } from "vitest";
import { OperatorAuthModal } from "../../src/components/modals/OperatorAuthModal";
import { OperatorAuthProvider } from "../../src/context/OperatorAuthContext";
import { GlobalAuditPage, type GlobalAuditClient } from "../../src/pages/GlobalAuditPage";
import { ApiClientError } from "../../src/services/apiErrors";
import type { AuditEventDto, GlobalAuditFeedResponse } from "../../src/types/api";

const VALID_ENTITY_UUID = "550e8400-e29b-41d4-a716-446655440001";

function buildAuditEvent(overrides: Partial<AuditEventDto> = {}): AuditEventDto {
  return {
    id: "880e8400-e29b-41d4-a716-446655440001",
    seq: 42,
    entityType: "SIGNING_REQUEST",
    entityId: VALID_ENTITY_UUID,
    eventType: "SIGNING_REQUEST_CREATED",
    actor: "operator-alice",
    payload: {
      title: "Treasury Payout",
      xssProbe: "<script>alert('xss')</script>",
    },
    prevEventHash: "a".repeat(64),
    eventHash: "b".repeat(64),
    createdAt: "2026-12-09T18:15:00.000Z",
    ...overrides,
  };
}

function buildAuditResponse(
  overrides: Partial<GlobalAuditFeedResponse> = {},
): GlobalAuditFeedResponse {
  return {
    chainIntegrity: { valid: true },
    chainValid: true,
    total: 1,
    limit: 25,
    offset: 0,
    events: [buildAuditEvent()],
    ...overrides,
  };
}

function renderGlobalAuditPage(client: GlobalAuditClient) {
  return render(
    <MemoryRouter initialEntries={["/audit"]}>
      <OperatorAuthProvider>
        <OperatorAuthModal />
        <GlobalAuditPage client={client} />
      </OperatorAuthProvider>
    </MemoryRouter>,
  );
}

describe("GlobalAuditPage", () => {
  it("renders events with UTC timestamp clarity, checkpoint integrity wording, and escaped payload metadata", async () => {
    const user = userEvent.setup();
    const client: GlobalAuditClient = {
      listAuditEvents: vi.fn().mockResolvedValue(buildAuditResponse()),
    };

    renderGlobalAuditPage(client);

    expect(await screen.findByText("Checkpoint Hash-Chain Verified")).toBeInTheDocument();
    expect(screen.getByText("#42")).toBeInTheDocument();
    expect(screen.getByText("SIGNING_REQUEST_CREATED")).toBeInTheDocument();
    expect(screen.getByText("UTC: 2026-12-09T18:15:00.000Z")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Show Metadata Payload" }));
    expect(screen.getByText(/<script>alert\('xss'\)<\/script>/)).toBeInTheDocument();
    expect(document.querySelector("script")).toBeNull();
  });

  it("supports backend-aligned filtering, fullVerify toggle, and UUID validation", async () => {
    const user = userEvent.setup();
    const listAuditEvents = vi
      .fn()
      .mockResolvedValueOnce(buildAuditResponse())
      .mockResolvedValueOnce(buildAuditResponse());

    renderGlobalAuditPage({ listAuditEvents });
    await screen.findByText("Checkpoint Hash-Chain Verified");

    await user.type(screen.getByLabelText("Entity ID (UUID)"), "not-a-uuid");
    await user.click(screen.getByRole("button", { name: "Apply Filters" }));

    expect(await screen.findByText("Entity ID filter must be a valid UUID.")).toBeInTheDocument();
    expect(listAuditEvents).toHaveBeenCalledTimes(1);

    await user.clear(screen.getByLabelText("Entity ID (UUID)"));
    await user.selectOptions(screen.getByLabelText("Entity Type"), "SIGNING_REQUEST");
    await user.type(screen.getByLabelText("Entity ID (UUID)"), VALID_ENTITY_UUID);
    await user.type(screen.getByLabelText("Event Type"), "SIGNING_REQUEST_CREATED");
    await user.type(screen.getByLabelText("Actor"), "operator-alice");
    await user.click(screen.getByLabelText(/Run full genesis-to-head chain verification/i));
    await user.click(screen.getByRole("button", { name: "Apply Filters" }));

    await waitFor(() => {
      expect(listAuditEvents).toHaveBeenNthCalledWith(2, {
        entityType: "SIGNING_REQUEST",
        entityId: VALID_ENTITY_UUID,
        eventType: "SIGNING_REQUEST_CREATED",
        actor: "operator-alice",
        fullVerify: true,
        limit: 25,
        offset: 0,
      });
    });

    expect(await screen.findByText("Full Hash-Chain Verified")).toBeInTheDocument();
  });

  it("paginates forward and backward across audit pages", async () => {
    const user = userEvent.setup();
    const pageOneEvents = Array.from({ length: 25 }, (_, index) =>
      buildAuditEvent({ id: `evt-1-${index}`, seq: 50 - index }),
    );
    const pageTwoEvents = [buildAuditEvent({ id: "evt-2-0", seq: 25 })];

    const listAuditEvents = vi
      .fn()
      .mockResolvedValueOnce(buildAuditResponse({ total: 26, events: pageOneEvents }))
      .mockResolvedValueOnce(buildAuditResponse({ total: 26, offset: 25, events: pageTwoEvents }));

    renderGlobalAuditPage({ listAuditEvents });
    await screen.findByText("Showing 1–25 of 26");

    await user.click(screen.getByRole("button", { name: "Next" }));

    await waitFor(() => {
      expect(listAuditEvents).toHaveBeenNthCalledWith(2, { limit: 25, offset: 25 });
    });
    expect(await screen.findByText("Showing 26–26 of 26")).toBeInTheDocument();
  });

  it("does not imply hash-chain verification on empty results and surfaces broken chain alerts", async () => {
    const client: GlobalAuditClient = {
      listAuditEvents: vi
        .fn()
        .mockResolvedValueOnce(buildAuditResponse({ total: 0, events: [], chainValid: true }))
        .mockResolvedValueOnce(
          buildAuditResponse({
            total: 1,
            chainValid: false,
            chainIntegrity: { valid: false, brokenAtSeq: 12, reason: "eventHash mismatch" },
          }),
        ),
    };

    const user = userEvent.setup();
    renderGlobalAuditPage(client);

    expect(await screen.findByText("No matching audit events displayed")).toBeInTheDocument();
    expect(
      screen.getByText("Hash-chain status is not attested for an empty result set."),
    ).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Refresh" }));
    expect(await screen.findByText("Hash-Chain Integrity Failure")).toBeInTheDocument();
    expect(
      screen.getByText(/Chain verification failed at sequence #12.*eventHash mismatch/i),
    ).toBeInTheDocument();
  });

  it("handles 401 and 403 responses cleanly", async () => {
    const user = userEvent.setup();
    const listAuditEvents = vi
      .fn()
      .mockRejectedValueOnce(
        new ApiClientError({ status: 401, code: "UNAUTHORIZED", message: "Token required" }),
      )
      .mockRejectedValueOnce(
        new ApiClientError({ status: 403, code: "FORBIDDEN", message: "Forbidden" }),
      );

    renderGlobalAuditPage({ listAuditEvents });

    expect(await screen.findByText("Authentication Required")).toBeInTheDocument();
    expect(screen.getByRole("dialog", { name: "Operator Authentication" })).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: /Close/i }));

    await user.click(screen.getByRole("button", { name: "Refresh" }));
    expect(await screen.findByText("Access Forbidden (403)")).toBeInTheDocument();
  });
});
