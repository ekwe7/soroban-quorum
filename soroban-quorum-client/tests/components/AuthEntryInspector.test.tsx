import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import {
  AuthEntryInspector,
  type AuthEntryInspectorProps,
} from "../../src/components/domain/AuthEntryInspector";
import { ApiClientError } from "../../src/services/apiErrors";
import type { AuthorizationEntryDto, SigningSessionDto } from "../../src/types/api";

const VALID_REQUEST_UUID = "550e8400-e29b-41d4-a716-446655440001";
const VALID_SESSION_UUID = "770e8400-e29b-41d4-a716-446655440001";
const VALID_FROZEN_HASH = "f".repeat(64);

const ROOT_ENTRY: AuthorizationEntryDto = {
  id: "entry-root-0",
  entryIndex: 0,
  entryRole: "ROOT",
  nonce: "111222333",
  signatureExpirationLedger: 5000,
  contextRuleIds: [1, 2],
  signaturePayloadHex: "a".repeat(64),
  authDigestHex: "b".repeat(64),
  rootInvocationXdr: "AAAAAQAAAAI=",
  unsignedEntryXdr: "AAAAAgAAAAI=",
};

const SUB_INVOCATION_ENTRY: AuthorizationEntryDto = {
  id: "entry-sub-1",
  entryIndex: 1,
  entryRole: "SUB_INVOCATION",
  nonce: "444555666",
  signatureExpirationLedger: 5100,
  contextRuleIds: [3],
  signaturePayloadHex: "c".repeat(64),
  authDigestHex: "d".repeat(64),
  rootInvocationXdr: "AAAABAAAAAI=",
  unsignedEntryXdr: "AAAABQAAAAI=",
};

const ACTIVE_SESSION: SigningSessionDto = {
  id: VALID_SESSION_UUID,
  signingRequestId: VALID_REQUEST_UUID,
  status: "ACTIVE",
  createdBy: "operator-alice",
  lastAssembledAuthXdrs: null,
  createdAt: "2026-12-02T10:00:00.000Z",
  updatedAt: "2026-12-02T10:00:00.000Z",
  closedAt: null,
};

function renderInspector(overrides: Partial<AuthEntryInspectorProps> = {}) {
  const defaultProps: AuthEntryInspectorProps = {
    signingRequestId: VALID_REQUEST_UUID,
    status: "READY",
    requiredThreshold: 2,
    verifiedSignatureCount: 2,
    minExpirationLedger: 5000,
    rpcLatestLedger: 4000,
    frozenContextHash: VALID_FROZEN_HASH,
    hostFunctionXdr: "AAAAAQ==",
    invocationSummary: {
      type: "invoke_contract",
      contractAddress: `C${"A".repeat(55)}`,
      functionName: "transfer",
      argCount: 3,
    },
    entries: [ROOT_ENTRY, SUB_INVOCATION_ENTRY],
    sessions: [ACTIVE_SESSION],
    assembleAuthorization: vi.fn().mockResolvedValue({
      hostFunctionXdr: "AAAAAQ==",
      assembledAuthEntryXdrs: ["AAAAAQAAAAE=", "AAAAAQAAAAI="],
      frozenContextHash: VALID_FROZEN_HASH,
    }),
    onRefreshRequest: vi.fn(),
    onUnauthorized: vi.fn(),
    ...overrides,
  };

  render(<AuthEntryInspector {...defaultProps} />);
  return defaultProps;
}

describe("AuthEntryInspector", () => {
  it("switches cleanly between multi-entry ROOT and SUB_INVOCATION tabs", async () => {
    const user = userEvent.setup();
    renderInspector();

    expect(screen.getByRole("tablist", { name: "Authorization entries" })).toBeInTheDocument();
    expect(screen.getByText("111222333")).toBeInTheDocument();
    expect(screen.getByText("1, 2")).toBeInTheDocument();

    const subTab = screen.getByRole("tab", { name: /Entry #1 \[SUB_INVOCATION\]/i });
    await user.click(subTab);

    expect(subTab).toHaveAttribute("aria-selected", "true");
    const entryPanel = screen.getByRole("tabpanel");
    expect(within(entryPanel).getByText("444555666")).toBeInTheDocument();
    expect(within(entryPanel).getByText("3")).toBeInTheDocument();
    expect(screen.queryByText("111222333")).not.toBeInTheDocument();
  });

  it("keeps Inspect Assembled AuthPayload disabled when below threshold or expired", () => {
    const { rerender } = render(
      <AuthEntryInspector
        signingRequestId={VALID_REQUEST_UUID}
        status="OPEN"
        requiredThreshold={2}
        verifiedSignatureCount={1}
        minExpirationLedger={5000}
        rpcLatestLedger={4000}
        frozenContextHash={VALID_FROZEN_HASH}
        hostFunctionXdr="AAAAAQ=="
        invocationSummary={{}}
        entries={[ROOT_ENTRY]}
        assembleAuthorization={vi.fn()}
        onRefreshRequest={vi.fn()}
        onUnauthorized={vi.fn()}
      />,
    );

    expect(
      screen.getByRole("button", { name: /Inspect Assembled AuthPayload/i }),
    ).toBeDisabled();

    rerender(
      <AuthEntryInspector
        signingRequestId={VALID_REQUEST_UUID}
        status="READY"
        requiredThreshold={2}
        verifiedSignatureCount={2}
        minExpirationLedger={5000}
        rpcLatestLedger={5000}
        frozenContextHash={VALID_FROZEN_HASH}
        hostFunctionXdr="AAAAAQ=="
        invocationSummary={{}}
        entries={[ROOT_ENTRY]}
        assembleAuthorization={vi.fn()}
        onRefreshRequest={vi.fn()}
        onUnauthorized={vi.fn()}
      />,
    );

    expect(
      screen.getByRole("button", { name: /Inspect Assembled AuthPayload/i }),
    ).toBeDisabled();
  });

  it("calls assembleAuthorization and renders assembledAuthEntryXdrs on 200", async () => {
    const user = userEvent.setup();
    const props = renderInspector();

    await user.click(screen.getByRole("button", { name: /Inspect Assembled AuthPayload/i }));

    await waitFor(() => {
      expect(props.assembleAuthorization).toHaveBeenCalledWith(
        VALID_REQUEST_UUID,
        VALID_SESSION_UUID,
      );
    });

    expect(await screen.findByText("Frozen Context Hash Verified")).toBeInTheDocument();
    expect(screen.getByText("Assembled Auth Entry #0 XDR")).toBeInTheDocument();
    expect(screen.getByText("Assembled Auth Entry #1 XDR")).toBeInTheDocument();
  });

  it("triggers onRefreshRequest when assembleAuthorization returns 410", async () => {
    const user = userEvent.setup();
    const onRefreshRequest = vi.fn();
    renderInspector({
      assembleAuthorization: vi.fn().mockRejectedValue(
        new ApiClientError({
          status: 410,
          code: "EXPIRED",
          message: "Signing request expired",
        }),
      ),
      onRefreshRequest,
    });

    await user.click(screen.getByRole("button", { name: /Inspect Assembled AuthPayload/i }));

    await waitFor(() => {
      expect(onRefreshRequest).toHaveBeenCalledOnce();
    });
  });

  it("renders a role=alert integrity banner on 422 without losing the inspected entry", async () => {
    const user = userEvent.setup();
    renderInspector({
      assembleAuthorization: vi.fn().mockRejectedValue(
        new ApiClientError({
          status: 422,
          code: "AUTHORIZATION_INTEGRITY_ERROR",
          message: "Digest mismatch during assembly",
        }),
      ),
    });

    await user.click(screen.getByRole("button", { name: /Inspect Assembled AuthPayload/i }));

    const alertBanner = await screen.findByRole("alert");
    expect(alertBanner).toHaveTextContent("Authorization Integrity Error");
    expect(alertBanner).toHaveTextContent("Digest mismatch during assembly");
    expect(screen.getByText("111222333")).toBeInTheDocument();
  });

  it("triggers onUnauthorized when assembleAuthorization returns 401", async () => {
    const user = userEvent.setup();
    const onUnauthorized = vi.fn();
    renderInspector({
      assembleAuthorization: vi.fn().mockRejectedValue(
        new ApiClientError({
          status: 401,
          code: "UNAUTHORIZED",
          message: "Bearer token required",
        }),
      ),
      onUnauthorized,
    });

    await user.click(screen.getByRole("button", { name: /Inspect Assembled AuthPayload/i }));

    await waitFor(() => {
      expect(onUnauthorized).toHaveBeenCalledOnce();
    });
  });
});
