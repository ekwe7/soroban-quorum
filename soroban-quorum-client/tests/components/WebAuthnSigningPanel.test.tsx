import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  WebAuthnSigningPanel,
  type WebAuthnSigningPanelProps,
} from "../../src/components/domain/WebAuthnSigningPanel";
import { ApiClientError } from "../../src/services/apiErrors";
import type {
  AuthorizationEntryDto,
  SigningParticipantDto,
  SigningRequestDetailDto,
} from "../../src/types/api";

const VALID_REQUEST_UUID = "550e8400-e29b-41d4-a716-446655440001";
const VALID_SESSION_UUID = "770e8400-e29b-41d4-a716-446655440001";
const VALID_VERIFIER_ADDRESS = `C${"B".repeat(55)}`;
const VALID_WEBAUTHN_PUBKEY_HEX = `04${"a".repeat(128)}`;
const VALID_FROZEN_HASH = "b".repeat(64);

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

const WEBAUTHN_PARTICIPANT: SigningParticipantDto = {
  id: "part-webauthn-1",
  signerType: "WEBAUTHN_EXTERNAL",
  signerFingerprint: "fp-webauthn-1",
  verifierAddress: VALID_VERIFIER_ADDRESS,
  publicKeyHex: VALID_WEBAUTHN_PUBKEY_HEX,
  credentialIdBase64Url: "AQIDBA==",
  accountAddress: null,
  label: "Alice Passkey",
};

function buildMockAssertionCredential() {
  const authenticatorData = new Uint8Array([1, 2, 3, 4]).buffer;
  const clientDataJSON = new Uint8Array([5, 6, 7, 8]).buffer;
  const signature = new Uint8Array([9, 10, 11, 12]).buffer;

  return {
    id: "AQIDBA",
    type: "public-key",
    response: {
      authenticatorData,
      clientDataJSON,
      signature,
    },
  } as unknown as PublicKeyCredential;
}

function renderPanel(overrides: Partial<WebAuthnSigningPanelProps> = {}) {
  const defaultProps: WebAuthnSigningPanelProps = {
    signingRequestId: VALID_REQUEST_UUID,
    sessionId: VALID_SESSION_UUID,
    frozenContextHash: VALID_FROZEN_HASH,
    authDigestScheme: "preimage-v1",
    webauthnRpId: "quorum.example.com",
    participants: [WEBAUTHN_PARTICIPANT],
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

  render(<WebAuthnSigningPanel {...defaultProps} />);
  return defaultProps;
}

function mockCredentialsGet(implementation: ReturnType<typeof vi.fn>) {
  Object.defineProperty(navigator, "credentials", {
    configurable: true,
    value: {
      get: implementation,
    },
  });
}

describe("WebAuthnSigningPanel", () => {
  const originalCredentials = navigator.credentials;

  afterEach(() => {
    Object.defineProperty(navigator, "credentials", {
      configurable: true,
      value: originalCredentials,
    });
    vi.restoreAllMocks();
  });

  it("calls navigator.credentials.get and submits base64url assertion fields", async () => {
    const user = userEvent.setup();
    const credentialsGetMock = vi.fn().mockResolvedValue(buildMockAssertionCredential());
    mockCredentialsGet(credentialsGetMock);

    const props = renderPanel();

    await user.click(screen.getByRole("button", { name: /Sign with Passkey/i }));

    await waitFor(() => {
      expect(credentialsGetMock).toHaveBeenCalledOnce();
    });

    const getOptions = credentialsGetMock.mock.calls[0]?.[0] as CredentialRequestOptions;
    expect(getOptions.publicKey?.rpId).toBe("quorum.example.com");
    expect(getOptions.publicKey?.allowCredentials).toHaveLength(1);
    const challengeBytes = new Uint8Array(getOptions.publicKey?.challenge as ArrayBuffer);
    expect(challengeBytes).toHaveLength(32);
    // preimage-v1 must use authDigestHex (0xbb), never signaturePayloadHex (0xaa)
    expect(Array.from(challengeBytes)).toEqual(new Array(32).fill(0xbb));
    expect(challengeBytes[0]).not.toBe(0xaa);

    await waitFor(() => {
      expect(props.submitSignature).toHaveBeenCalledWith(VALID_REQUEST_UUID, {
        signerType: "WEBAUTHN_EXTERNAL",
        authorizationEntryId: "entry-1",
        sessionId: VALID_SESSION_UUID,
        expectedFrozenContextHash: VALID_FROZEN_HASH,
        verifierAddress: VALID_VERIFIER_ADDRESS,
        publicKeyHex: VALID_WEBAUTHN_PUBKEY_HEX,
        authenticatorDataBase64Url: "AQIDBA",
        clientDataJsonBase64Url: "BQYHCA",
        signatureBase64Url: "CQoLDA",
      });
    });

    expect(
      await screen.findByText("WebAuthn passkey signature verified and recorded."),
    ).toBeInTheDocument();
  });

  it("supports discoverable passkeys when credentialIdBase64Url is null", async () => {
    const user = userEvent.setup();
    const credentialsGetMock = vi.fn().mockResolvedValue(buildMockAssertionCredential());
    mockCredentialsGet(credentialsGetMock);

    renderPanel({
      participants: [{ ...WEBAUTHN_PARTICIPANT, credentialIdBase64Url: null }],
    });

    expect(
      screen.getByText(/Discoverable passkey \(any matching credential\)/i),
    ).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: /Sign with Passkey/i }));

    await waitFor(() => {
      expect(credentialsGetMock).toHaveBeenCalledOnce();
    });

    const getOptions = credentialsGetMock.mock.calls[0]?.[0] as CredentialRequestOptions;
    expect(getOptions.publicKey?.allowCredentials).toBeUndefined();
  });

  it("handles NotAllowedError when the user cancels the passkey prompt", async () => {
    const user = userEvent.setup();
    const notAllowedError = new DOMException("The operation was aborted", "NotAllowedError");
    const credentialsGetMock = vi.fn().mockRejectedValue(notAllowedError);
    mockCredentialsGet(credentialsGetMock);

    const props = renderPanel();

    await user.click(screen.getByRole("button", { name: /Sign with Passkey/i }));

    expect(
      await screen.findByText(/Passkey prompt was cancelled or timed out/i),
    ).toBeInTheDocument();
    expect(props.submitSignature).not.toHaveBeenCalled();
  });

  it("handles 422, 410, and 401 API responses cleanly", async () => {
    const user = userEvent.setup();
    const credentialsGetMock = vi.fn().mockResolvedValue(buildMockAssertionCredential());
    mockCredentialsGet(credentialsGetMock);

    const submitMock = vi
      .fn()
      .mockRejectedValueOnce(
        new ApiClientError({
          status: 422,
          code: "INVALID_SIGNATURE",
          message: "Passkey secp256r1 verification failed",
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

    // 422
    await user.click(screen.getByRole("button", { name: /Sign with Passkey/i }));
    const alertBanner = await screen.findByRole("alert");
    expect(alertBanner).toHaveTextContent("Passkey secp256r1 verification failed");

    // 410
    await user.click(screen.getByRole("button", { name: /Sign with Passkey/i }));
    await waitFor(() => {
      expect(onRefreshRequest).toHaveBeenCalledOnce();
    });

    // 401
    await user.click(screen.getByRole("button", { name: /Sign with Passkey/i }));
    await waitFor(() => {
      expect(onUnauthorized).toHaveBeenCalledOnce();
    });
  });

  it("disables Sign with Passkey when isSigningDisabled is true", () => {
    mockCredentialsGet(vi.fn());
    renderPanel({ isSigningDisabled: true });

    expect(screen.getByRole("button", { name: /Sign with Passkey/i })).toBeDisabled();
  });

  it("uses authDigestHex for legacy-concat and produces backend-compatible base64url challenge bytes", async () => {
    const user = userEvent.setup();
    const distinctEntry: AuthorizationEntryDto = {
      ...DEFAULT_ENTRY,
      signaturePayloadHex: "11".repeat(32),
      authDigestHex: "22".repeat(32),
    };
    const credentialsGetMock = vi.fn().mockResolvedValue(buildMockAssertionCredential());
    mockCredentialsGet(credentialsGetMock);

    renderPanel({
      authDigestScheme: "legacy-concat",
      entries: [distinctEntry],
    });

    expect(screen.getByText(/WebAuthn Challenge \(authDigestHex\)/i)).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: /Sign with Passkey/i }));

    await waitFor(() => {
      expect(credentialsGetMock).toHaveBeenCalledOnce();
    });

    const getOptions = credentialsGetMock.mock.calls[0]?.[0] as CredentialRequestOptions;
    const challengeBytes = new Uint8Array(getOptions.publicKey?.challenge as ArrayBuffer);
    expect(Array.from(challengeBytes)).toEqual(new Array(32).fill(0x22));

    // Verify base64url encoding of the browser challenge matches backend toBase64Url(authDigest)
    const toBase64Url = (bytes: Uint8Array) =>
      btoa(String.fromCharCode(...bytes))
        .replace(/\+/g, "-")
        .replace(/\//g, "_")
        .replace(/=+$/g, "");
    const expectedAuthDigestBytes = new Uint8Array(32).fill(0x22);
    expect(toBase64Url(challengeBytes)).toBe(toBase64Url(expectedAuthDigestBytes));
  });

  it("rejects missing or malformed authDigestHex safely without invoking navigator.credentials.get", async () => {
    const user = userEvent.setup();
    const credentialsGetMock = vi.fn();
    mockCredentialsGet(credentialsGetMock);

    const props = renderPanel({
      entries: [{ ...DEFAULT_ENTRY, authDigestHex: "not-a-valid-hex-digest" }],
    });

    await user.click(screen.getByRole("button", { name: /Sign with Passkey/i }));

    expect(
      await screen.findByText(/missing a valid 32-byte authDigestHex challenge/i),
    ).toBeInTheDocument();
    expect(credentialsGetMock).not.toHaveBeenCalled();
    expect(props.submitSignature).not.toHaveBeenCalled();
  });

  it("renders a 48px mobile sticky Passkey bar with safe-area padding and prevents duplicate taps", async () => {
    const user = userEvent.setup();
    let resolveAssertion!: (value: Credential) => void;
    const pendingAssertion = new Promise<Credential>((resolve) => {
      resolveAssertion = resolve;
    });
    const credentialsGetMock = vi.fn().mockReturnValue(pendingAssertion);
    mockCredentialsGet(credentialsGetMock);

    renderPanel();

    const styleElement = document.querySelector("style");
    expect(styleElement?.textContent).toContain("@media (max-width: 767px)");
    expect(styleElement?.textContent).toContain("position: sticky");
    expect(styleElement?.textContent).toContain("min-height: 48px");
    expect(styleElement?.textContent).toContain("env(safe-area-inset-bottom, 0px)");

    const signButton = screen.getByRole("button", { name: /Sign with Passkey/i });
    expect(signButton).toHaveClass("webauthn-submit-button");
    expect(signButton.closest(".webauthn-submit-row")).not.toBeNull();

    // Repeated clicks while in-flight must only trigger one navigator.credentials.get call
    await user.click(signButton);
    expect(signButton).toBeDisabled();
    expect(signButton).toHaveAttribute("aria-busy", "true");
    expect(screen.getByText("Waiting for Passkey…")).toBeInTheDocument();
    await user.click(signButton);
    expect(credentialsGetMock).toHaveBeenCalledTimes(1);

    resolveAssertion(buildMockAssertionCredential());
    expect(await screen.findByText(/Passkey signature verified/i)).toBeInTheDocument();
  });
});
