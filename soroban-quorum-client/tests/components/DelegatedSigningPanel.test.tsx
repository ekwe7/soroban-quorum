import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import {
  DelegatedSigningPanel,
  type DelegatedSigningPanelProps,
} from "../../src/components/domain/DelegatedSigningPanel";
import { ApiClientError } from "../../src/services/apiErrors";
import type {
  AuthorizationEntryDto,
  SigningParticipantDto,
  SigningRequestDetailDto,
} from "../../src/types/api";

const VALID_REQUEST_UUID = "550e8400-e29b-41d4-a716-446655440001";
const VALID_SESSION_UUID = "770e8400-e29b-41d4-a716-446655440001";
const VALID_DELEGATED_G_ADDRESS = `G${"A".repeat(55)}`;
const VALID_FROZEN_HASH = "b".repeat(64);
const VALID_BASE64_XDR = "AAAAAQAAAAI=";

const DEFAULT_ENTRY: AuthorizationEntryDto = {
  id: "entry-1",
  entryIndex: 0,
  entryRole: "ROOT",
  nonce: "123456",
  signatureExpirationLedger: 5000,
  contextRuleIds: [1],
  signaturePayloadHex: "aa".repeat(32),
  authDigestHex: "bb".repeat(32),
  rootInvocationXdr: "AAAAAQ==",
  unsignedEntryXdr: "AAAAAg==",
};

const DELEGATED_PARTICIPANT: SigningParticipantDto = {
  id: "part-delegated-1",
  signerType: "DELEGATED_G",
  signerFingerprint: "fp-delegated-1",
  verifierAddress: null,
  publicKeyHex: null,
  credentialIdBase64Url: null,
  accountAddress: VALID_DELEGATED_G_ADDRESS,
  label: "Treasury Delegated G",
};

function renderPanel(overrides: Partial<DelegatedSigningPanelProps> = {}) {
  const defaultProps: DelegatedSigningPanelProps = {
    signingRequestId: VALID_REQUEST_UUID,
    sessionId: VALID_SESSION_UUID,
    frozenContextHash: VALID_FROZEN_HASH,
    participants: [DELEGATED_PARTICIPANT],
    entries: [DEFAULT_ENTRY],
    isSigningDisabled: false,
    submitSignature: vi.fn().mockResolvedValue({
      id: VALID_REQUEST_UUID,
      verifiedSignatureCount: 1,
    } as SigningRequestDetailDto),
    onSignatureSubmitted: vi.fn(),
    onRefreshRequest: vi.fn(),
    onUnauthorized: vi.fn(),
    ...overrides,
  };

  render(<DelegatedSigningPanel {...defaultProps} />);
  return defaultProps;
}

describe("DelegatedSigningPanel", () => {
  it("blocks empty or invalid base64 signedAuthEntryXdr before calling submitSignature", async () => {
    const user = userEvent.setup();
    const props = renderPanel();

    await user.click(screen.getByRole("button", { name: /Submit Delegated Signature/i }));
    expect(props.submitSignature).not.toHaveBeenCalled();
    expect(
      await screen.findByText(
        /Signed Authorization Entry XDR must be a valid base64-encoded string/i,
      ),
    ).toBeInTheDocument();

    const signedXdrTextarea = screen.getByRole("textbox", {
      name: /Signed Authorization Entry XDR/i,
    });
    await user.click(signedXdrTextarea);
    await user.paste("invalid-base64!!!");
    await user.click(screen.getByRole("button", { name: /Submit Delegated Signature/i }));

    expect(props.submitSignature).not.toHaveBeenCalled();
  });

  it("trims whitespace and submits DELEGATED_G payload with expectedFrozenContextHash and sessionId", async () => {
    const user = userEvent.setup();
    const props = renderPanel();

    const signedXdrTextarea = screen.getByRole("textbox", {
      name: /Signed Authorization Entry XDR/i,
    });
    await user.click(signedXdrTextarea);
    await user.paste(`  ${VALID_BASE64_XDR}\n  `);

    await user.click(screen.getByRole("button", { name: /Submit Delegated Signature/i }));

    await waitFor(() => {
      expect(props.submitSignature).toHaveBeenCalledWith(VALID_REQUEST_UUID, {
        signerType: "DELEGATED_G",
        authorizationEntryId: "entry-1",
        sessionId: VALID_SESSION_UUID,
        expectedFrozenContextHash: VALID_FROZEN_HASH,
        accountAddress: VALID_DELEGATED_G_ADDRESS,
        signedAuthEntryXdr: VALID_BASE64_XDR,
      });
    });

    expect(
      await screen.findByText("Delegated account signature verified and recorded."),
    ).toBeInTheDocument();
  });

  it("handles 409, 422, 410, and 401 API responses cleanly", async () => {
    const user = userEvent.setup();
    const submitMock = vi
      .fn()
      .mockRejectedValueOnce(
        new ApiClientError({
          status: 409,
          code: "CONFLICT",
          message: "Delegated signature already recorded",
        }),
      )
      .mockRejectedValueOnce(
        new ApiClientError({
          status: 422,
          code: "INVALID_SIGNATURE",
          message: "Delegated XDR signature invalid",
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

    const onRefreshRequest = vi.fn();
    const onUnauthorized = vi.fn();

    renderPanel({
      submitSignature: submitMock,
      onRefreshRequest,
      onUnauthorized,
    });

    const signedXdrTextarea = screen.getByRole("textbox", {
      name: /Signed Authorization Entry XDR/i,
    });

    // 409
    await user.click(signedXdrTextarea);
    await user.paste(VALID_BASE64_XDR);
    await user.click(screen.getByRole("button", { name: /Submit Delegated Signature/i }));
    expect(await screen.findByText("Delegated signature already recorded")).toBeInTheDocument();

    // 422
    await user.click(screen.getByRole("button", { name: /Submit Delegated Signature/i }));
    expect(await screen.findByText("Delegated XDR signature invalid")).toBeInTheDocument();

    // 410
    await user.click(screen.getByRole("button", { name: /Submit Delegated Signature/i }));
    await waitFor(() => {
      expect(onRefreshRequest).toHaveBeenCalledOnce();
    });

    // 401
    await user.click(screen.getByRole("button", { name: /Submit Delegated Signature/i }));
    await waitFor(() => {
      expect(onUnauthorized).toHaveBeenCalledOnce();
    });
  });

  it("disables Submit Delegated Signature when isSigningDisabled is true", () => {
    renderPanel({ isSigningDisabled: true });

    expect(screen.getByRole("button", { name: /Submit Delegated Signature/i })).toBeDisabled();
  });
});
