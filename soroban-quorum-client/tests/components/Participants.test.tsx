import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { describe, expect, it } from "vitest";
import {
  ParticipantRowBuilder,
  createEmptyParticipant,
} from "../../src/components/domain/ParticipantRowBuilder";
import { SignerProgressList } from "../../src/components/domain/SignerProgressList";
import type {
  AuthorizationEntryDto,
  CollectedSignatureDto,
  ParticipantInputPayload,
  SigningParticipantDto,
} from "../../src/types/api";

// ── Test fixtures ────────────────────────────────────────────────────────────

const VALID_CONTRACT_ID_ALPHA = `C${"A".repeat(55)}`;
const VALID_CONTRACT_ID_BETA = `C${"B".repeat(55)}`;
const VALID_ACCOUNT_ADDRESS_ALPHA = `G${"A".repeat(55)}`;
const VALID_ACCOUNT_ADDRESS_BETA = `G${"B".repeat(55)}`;
const VALID_ED25519_HEX = "a".repeat(64);
const STELLAR_SECRET_SEED = `S${"A".repeat(55)}`;

const ENTRY_UUID_ONE = "550e8400-e29b-41d4-a716-446655440001";
const ENTRY_UUID_TWO = "550e8400-e29b-41d4-a716-446655440002";
const PARTICIPANT_UUID_ONE = "660e8400-e29b-41d4-a716-446655440001";
const PARTICIPANT_UUID_TWO = "660e8400-e29b-41d4-a716-446655440002";
const SESSION_UUID_ONE = "770e8400-e29b-41d4-a716-446655440001";
const SIG_UUID_ONE = "880e8400-e29b-41d4-a716-446655440001";
const SIG_UUID_TWO = "880e8400-e29b-41d4-a716-446655440002";

function buildAuthorizationEntry(
  overrides: Partial<AuthorizationEntryDto> = {},
): AuthorizationEntryDto {
  return {
    id: ENTRY_UUID_ONE,
    entryIndex: 0,
    entryRole: "ROOT",
    nonce: "1",
    signatureExpirationLedger: 2000,
    contextRuleIds: [],
    signaturePayloadHex: "a".repeat(64),
    authDigestHex: "b".repeat(64),
    rootInvocationXdr: "AAAA",
    unsignedEntryXdr: "BBBB",
    ...overrides,
  };
}

function buildSigningParticipant(
  overrides: Partial<SigningParticipantDto> = {},
): SigningParticipantDto {
  return {
    id: PARTICIPANT_UUID_ONE,
    signerType: "ED25519_EXTERNAL",
    signerFingerprint: `ed25519:${VALID_CONTRACT_ID_ALPHA}:${VALID_ED25519_HEX}`,
    verifierAddress: VALID_CONTRACT_ID_ALPHA,
    publicKeyHex: VALID_ED25519_HEX,
    credentialIdBase64Url: null,
    accountAddress: null,
    label: "Treasury Signer",
    ...overrides,
  };
}

function buildCollectedSignature(
  overrides: Partial<CollectedSignatureDto> = {},
): CollectedSignatureDto {
  return {
    id: SIG_UUID_ONE,
    authorizationEntryId: ENTRY_UUID_ONE,
    sessionId: SESSION_UUID_ONE,
    signerType: "ED25519_EXTERNAL",
    signerFingerprint: `ed25519:${VALID_CONTRACT_ID_ALPHA}:${VALID_ED25519_HEX}`,
    verifierAddress: VALID_CONTRACT_ID_ALPHA,
    publicKeyHex: VALID_ED25519_HEX,
    accountAddress: null,
    signatureHex: "c".repeat(128),
    delegatedEntryXdr: null,
    verifiedOffchain: true,
    verifiedAt: "2026-12-02T10:00:00.000Z",
    ...overrides,
  };
}

// ── Controlled harness for ParticipantRowBuilder ─────────────────────────────

function ControlledParticipantRowBuilder({
  initialParticipants = [createEmptyParticipant("ED25519_EXTERNAL")],
  disabled = false,
  showValidationErrors = false,
}: {
  initialParticipants?: ParticipantInputPayload[];
  disabled?: boolean;
  showValidationErrors?: boolean;
}) {
  const [participants, setParticipants] = useState<ParticipantInputPayload[]>(initialParticipants);

  return (
    <ParticipantRowBuilder
      participants={participants}
      onChange={setParticipants}
      disabled={disabled}
      showValidationErrors={showValidationErrors}
    />
  );
}

// ── ParticipantRowBuilder: initial render ────────────────────────────────────

describe("ParticipantRowBuilder initial render", () => {
  it("renders a fieldset with 'Participant 1' legend", () => {
    render(<ControlledParticipantRowBuilder />);

    expect(screen.getByRole("group", { name: "Participant 1" })).toBeInTheDocument();
  });

  it("renders an '+ Add Participant' button", () => {
    render(<ControlledParticipantRowBuilder />);

    expect(screen.getByRole("button", { name: "+ Add Participant" })).toBeInTheDocument();
  });

  it("renders the signer type selector defaulting to ED25519_EXTERNAL", () => {
    render(<ControlledParticipantRowBuilder />);

    const signerTypeSelect = screen.getByRole("combobox", { name: "Signer Type" });
    expect(signerTypeSelect).toHaveValue("ED25519_EXTERNAL");
  });

  it("renders verifier address and public key fields for ED25519_EXTERNAL", () => {
    render(<ControlledParticipantRowBuilder />);

    expect(
      screen.getByRole("textbox", { name: "Verifier Contract Address (C...)" }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("textbox", { name: "Ed25519 Public Key (64 Hex Characters)" }),
    ).toBeInTheDocument();
  });

  it("disables the Remove button when only one participant row is present", () => {
    render(<ControlledParticipantRowBuilder />);

    expect(screen.getByRole("button", { name: "Remove participant 1" })).toBeDisabled();
  });
});

// ── ParticipantRowBuilder: signer type toggle ────────────────────────────────

describe("ParticipantRowBuilder signer type toggle", () => {
  it("switches to WEBAUTHN_EXTERNAL field layout when signer type changes", async () => {
    const user = userEvent.setup();

    render(<ControlledParticipantRowBuilder />);

    const signerTypeSelect = screen.getByRole("combobox", { name: "Signer Type" });
    await user.selectOptions(signerTypeSelect, "WEBAUTHN_EXTERNAL");

    expect(signerTypeSelect).toHaveValue("WEBAUTHN_EXTERNAL");
    expect(
      screen.getByRole("textbox", {
        name: "WebAuthn P-256 Public Key Hex (04... >= 130 Hex Characters)",
      }),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole("textbox", { name: "Ed25519 Public Key (64 Hex Characters)" }),
    ).not.toBeInTheDocument();
  });

  it("switches to DELEGATED_G field layout and shows only the account address field", async () => {
    const user = userEvent.setup();

    render(<ControlledParticipantRowBuilder />);

    const signerTypeSelect = screen.getByRole("combobox", { name: "Signer Type" });
    await user.selectOptions(signerTypeSelect, "DELEGATED_G");

    expect(signerTypeSelect).toHaveValue("DELEGATED_G");
    expect(
      screen.getByRole("textbox", { name: "Stellar Account Address (G...)" }),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole("textbox", { name: "Verifier Contract Address (C...)" }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole("textbox", { name: "Ed25519 Public Key (64 Hex Characters)" }),
    ).not.toBeInTheDocument();
  });

  it("switches back to ED25519_EXTERNAL field layout after toggling away and back", async () => {
    const user = userEvent.setup();

    render(<ControlledParticipantRowBuilder />);

    const signerTypeSelect = screen.getByRole("combobox", { name: "Signer Type" });
    await user.selectOptions(signerTypeSelect, "DELEGATED_G");
    await user.selectOptions(signerTypeSelect, "ED25519_EXTERNAL");

    expect(signerTypeSelect).toHaveValue("ED25519_EXTERNAL");
    expect(
      screen.getByRole("textbox", { name: "Verifier Contract Address (C...)" }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("textbox", { name: "Ed25519 Public Key (64 Hex Characters)" }),
    ).toBeInTheDocument();
  });

  it("shows all three signer type options in the selector", () => {
    render(<ControlledParticipantRowBuilder />);

    const signerTypeSelect = screen.getByRole("combobox", { name: "Signer Type" });
    const options = within(signerTypeSelect).getAllByRole("option");
    const optionValues = options.map((option) => (option as HTMLOptionElement).value);

    expect(optionValues).toContain("ED25519_EXTERNAL");
    expect(optionValues).toContain("WEBAUTHN_EXTERNAL");
    expect(optionValues).toContain("DELEGATED_G");
  });
});

// ── ParticipantRowBuilder: add and remove rows ────────────────────────────────

describe("ParticipantRowBuilder add and remove rows", () => {
  it("adds a second participant row when Add Participant is clicked", async () => {
    const user = userEvent.setup();

    render(<ControlledParticipantRowBuilder />);

    await user.click(screen.getByRole("button", { name: "+ Add Participant" }));

    expect(screen.getByRole("group", { name: "Participant 1" })).toBeInTheDocument();
    expect(screen.getByRole("group", { name: "Participant 2" })).toBeInTheDocument();
  });

  it("removes the second row and leaves only Participant 1 remaining", async () => {
    const user = userEvent.setup();

    render(<ControlledParticipantRowBuilder />);

    await user.click(screen.getByRole("button", { name: "+ Add Participant" }));
    expect(screen.getByRole("group", { name: "Participant 2" })).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Remove participant 2" }));

    expect(screen.queryByRole("group", { name: "Participant 2" })).not.toBeInTheDocument();
    expect(screen.getByRole("group", { name: "Participant 1" })).toBeInTheDocument();
  });

  it("announces add and remove actions via aria-live region", async () => {
    const user = userEvent.setup();

    render(<ControlledParticipantRowBuilder />);

    const liveRegion = document.querySelector("[aria-live='polite']") as HTMLElement;
    expect(liveRegion).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "+ Add Participant" }));

    expect(liveRegion).toHaveTextContent(/Added participant/i);
  });
});

// ── ParticipantRowBuilder: S... secret seed rejection ────────────────────────

describe("ParticipantRowBuilder S... secret seed rejection", () => {
  it("shows a zero-key-custody warning banner when a secret seed is pasted into the public key field for ED25519_EXTERNAL", async () => {
    const user = userEvent.setup();

    render(
      <ControlledParticipantRowBuilder
        showValidationErrors
      />,
    );

    const publicKeyInput = screen.getByRole("textbox", {
      name: "Ed25519 Public Key (64 Hex Characters)",
    });

    await user.type(publicKeyInput, STELLAR_SECRET_SEED);

    // The secret seed warning should appear as a prominent alert
    const secretSeedAlerts = screen.getAllByRole("alert");
    const secretSeedWarning = secretSeedAlerts.find((alertElement) =>
      alertElement.textContent?.includes("Zero-key-custody violation"),
    );
    expect(secretSeedWarning).toBeInTheDocument();
  });

  it("shows a zero-key-custody warning when a secret seed is typed into the verifier address field", async () => {
    const user = userEvent.setup();

    render(
      <ControlledParticipantRowBuilder
        showValidationErrors
      />,
    );

    const verifierInput = screen.getByRole("textbox", {
      name: "Verifier Contract Address (C...)",
    });

    await user.type(verifierInput, STELLAR_SECRET_SEED);

    const secretSeedAlerts = screen.getAllByRole("alert");
    const secretSeedWarning = secretSeedAlerts.find((alertElement) =>
      alertElement.textContent?.includes("Zero-key-custody violation"),
    );
    expect(secretSeedWarning).toBeInTheDocument();
  });

  it("shows a zero-key-custody warning when a secret seed is typed into the account address field for DELEGATED_G", async () => {
    const user = userEvent.setup();

    render(
      <ControlledParticipantRowBuilder
        showValidationErrors
        initialParticipants={[createEmptyParticipant("DELEGATED_G")]}
      />,
    );

    const accountAddressInput = screen.getByRole("textbox", {
      name: "Stellar Account Address (G...)",
    });

    await user.type(accountAddressInput, STELLAR_SECRET_SEED);

    const secretSeedAlerts = screen.getAllByRole("alert");
    const secretSeedWarning = secretSeedAlerts.find((alertElement) =>
      alertElement.textContent?.includes("Zero-key-custody violation"),
    );
    expect(secretSeedWarning).toBeInTheDocument();
  });

  it("marks the secret-seed-containing input as aria-invalid", async () => {
    const user = userEvent.setup();

    render(
      <ControlledParticipantRowBuilder
        showValidationErrors
      />,
    );

    const publicKeyInput = screen.getByRole("textbox", {
      name: "Ed25519 Public Key (64 Hex Characters)",
    });

    await user.type(publicKeyInput, STELLAR_SECRET_SEED);

    expect(publicKeyInput).toHaveAttribute("aria-invalid", "true");
  });
});

// ── ParticipantRowBuilder: duplicate fingerprint detection ───────────────────

describe("ParticipantRowBuilder duplicate fingerprint detection", () => {
  it("shows a global duplicate-fingerprint warning banner when two rows have the same identity", () => {
    const duplicateParticipants: ParticipantInputPayload[] = [
      {
        signerType: "ED25519_EXTERNAL",
        verifierAddress: VALID_CONTRACT_ID_ALPHA,
        publicKeyHex: VALID_ED25519_HEX,
      },
      {
        signerType: "ED25519_EXTERNAL",
        verifierAddress: VALID_CONTRACT_ID_ALPHA,
        publicKeyHex: VALID_ED25519_HEX,
      },
    ];

    render(
      <ControlledParticipantRowBuilder
        initialParticipants={duplicateParticipants}
      />,
    );

    // The duplicate warning banner should be present without any user interaction
    const duplicateWarningBanner = screen.getByText(/Duplicate signer fingerprint detected/i);
    expect(duplicateWarningBanner).toBeInTheDocument();
  });

  it("shows a 'Duplicate Fingerprint' badge on each row involved in a duplicate", () => {
    const duplicateParticipants: ParticipantInputPayload[] = [
      {
        signerType: "DELEGATED_G",
        accountAddress: VALID_ACCOUNT_ADDRESS_ALPHA,
      },
      {
        signerType: "DELEGATED_G",
        accountAddress: VALID_ACCOUNT_ADDRESS_ALPHA,
      },
    ];

    render(
      <ControlledParticipantRowBuilder
        initialParticipants={duplicateParticipants}
      />,
    );

    const duplicateBadges = screen.getAllByText("Duplicate Fingerprint");
    expect(duplicateBadges).toHaveLength(2);
  });

  it("resolves the warning after one of the duplicate rows is changed to a distinct identity", async () => {
    const user = userEvent.setup();

    render(<ControlledParticipantRowBuilder />);

    // Add a second participant row
    await user.click(screen.getByRole("button", { name: "+ Add Participant" }));

    // Fill both rows with identical data to trigger the duplicate state.
    // Use paste() for long strings to avoid per-character typing overhead under
    // parallel test load (which causes TestTimeoutError at 15 000 ms).
    const participant1Row = screen.getByRole("group", { name: "Participant 1" });
    const participant2Row = screen.getByRole("group", { name: "Participant 2" });

    const participant1VerifierInput = within(participant1Row).getByRole("textbox", {
      name: "Verifier Contract Address (C...)",
    });
    await user.click(participant1VerifierInput);
    await user.paste(VALID_CONTRACT_ID_ALPHA);

    const participant1PubKeyInput = within(participant1Row).getByRole("textbox", {
      name: "Ed25519 Public Key (64 Hex Characters)",
    });
    await user.click(participant1PubKeyInput);
    await user.paste(VALID_ED25519_HEX);

    const participant2VerifierInput = within(participant2Row).getByRole("textbox", {
      name: "Verifier Contract Address (C...)",
    });
    await user.click(participant2VerifierInput);
    await user.paste(VALID_CONTRACT_ID_ALPHA);

    const participant2PubKeyInput = within(participant2Row).getByRole("textbox", {
      name: "Ed25519 Public Key (64 Hex Characters)",
    });
    await user.click(participant2PubKeyInput);
    await user.paste(VALID_ED25519_HEX);
    // Fill both rows with identical data to trigger the duplicate state
    const participant1Row = screen.getByRole("group", { name: "Participant 1" });
    const participant2Row = screen.getByRole("group", { name: "Participant 2" });

    await user.type(
      within(participant1Row).getByRole("textbox", { name: "Verifier Contract Address (C...)" }),
      VALID_CONTRACT_ID_ALPHA,
    );
    await user.type(
      within(participant1Row).getByRole("textbox", {
        name: "Ed25519 Public Key (64 Hex Characters)",
      }),
      VALID_ED25519_HEX,
    );

    await user.type(
      within(participant2Row).getByRole("textbox", { name: "Verifier Contract Address (C...)" }),
      VALID_CONTRACT_ID_ALPHA,
    );
    await user.type(
      within(participant2Row).getByRole("textbox", {
        name: "Ed25519 Public Key (64 Hex Characters)",
      }),
      VALID_ED25519_HEX,
    );

    expect(screen.getByText(/Duplicate signer fingerprint detected/i)).toBeInTheDocument();

    // Now change participant 2's verifier to a different contract ID
    await user.tripleClick(participant2VerifierInput);
    await user.paste(VALID_CONTRACT_ID_BETA);
    const participant2VerifierInput = within(participant2Row).getByRole("textbox", {
      name: "Verifier Contract Address (C...)",
    });
    await user.tripleClick(participant2VerifierInput);
    await user.type(participant2VerifierInput, VALID_CONTRACT_ID_BETA);

    expect(screen.queryByText(/Duplicate signer fingerprint detected/i)).not.toBeInTheDocument();
  });

  it("displays the computed fingerprint preview when a row has a fully populated identity", () => {
    const populatedParticipants: ParticipantInputPayload[] = [
      {
        signerType: "ED25519_EXTERNAL",
        verifierAddress: VALID_CONTRACT_ID_ALPHA,
        publicKeyHex: VALID_ED25519_HEX,
      },
    ];

    render(
      <ControlledParticipantRowBuilder
        initialParticipants={populatedParticipants}
      />,
    );

    expect(screen.getByText("Signer Fingerprint Preview:")).toBeInTheDocument();
    expect(
      screen.getByText(`ed25519:${VALID_CONTRACT_ID_ALPHA}:${VALID_ED25519_HEX}`),
    ).toBeInTheDocument();
  });
});

// ── ParticipantRowBuilder: validation error display ──────────────────────────

describe("ParticipantRowBuilder validation error display", () => {
  it("shows no errors initially when showValidationErrors is false and fields are untouched", () => {
    render(<ControlledParticipantRowBuilder showValidationErrors={false} />);

    // No field-error elements should be present on initial render
    expect(document.querySelectorAll(".field-error")).toHaveLength(0);
  });

  it("shows an ED25519 public key error when showValidationErrors is true and the field is invalid", () => {
    const invalidParticipants: ParticipantInputPayload[] = [
      {
        signerType: "ED25519_EXTERNAL",
        verifierAddress: VALID_CONTRACT_ID_ALPHA,
        publicKeyHex: "tooshort",
      },
    ];

    render(
      <ControlledParticipantRowBuilder
        initialParticipants={invalidParticipants}
        showValidationErrors
      />,
    );

    expect(
      screen.getByText(/Ed25519 public key must be exactly 64 hexadecimal characters/i),
    ).toBeInTheDocument();
  });

  it("shows an account address error for DELEGATED_G when the address is invalid and showValidationErrors is true", () => {
    const invalidParticipants: ParticipantInputPayload[] = [
      {
        signerType: "DELEGATED_G",
        accountAddress: "not-a-stellar-address",
      },
    ];

    render(
      <ControlledParticipantRowBuilder
        initialParticipants={invalidParticipants}
        showValidationErrors
      />,
    );

    expect(
      screen.getByText(/Delegated account address must be a 56-character Stellar address/i),
    ).toBeInTheDocument();
  });
});

// ── SignerProgressList: verified signature count vs collected length ──────────

describe("SignerProgressList verifiedSignatureCount regression guard", () => {
  it("displays '1 / 2 Verified' when verifiedSignatureCount=1 and requiredThreshold=2, even when collectedSignatures.length=2", () => {
    // This is the core regression guard from the acceptance criteria:
    // The same signer verified entries 0 and 1, so collectedSignatures.length === 2
    // but verifiedSignatureCount === 1 because deduplication counts unique signers.
    const participant = buildSigningParticipant();
    const participantFingerprint = participant.signerFingerprint;

    const entryOne = buildAuthorizationEntry({ id: ENTRY_UUID_ONE, entryIndex: 0 });
    const entryTwo = buildAuthorizationEntry({
      id: ENTRY_UUID_TWO,
      entryIndex: 1,
      entryRole: "SUB_INVOCATION",
    });

    // The same signer submitted verified signatures for both entries
    const signatureForEntryOne = buildCollectedSignature({
      id: SIG_UUID_ONE,
      authorizationEntryId: ENTRY_UUID_ONE,
      signerFingerprint: participantFingerprint,
      verifiedOffchain: true,
    });
    const signatureForEntryTwo = buildCollectedSignature({
      id: SIG_UUID_TWO,
      authorizationEntryId: ENTRY_UUID_TWO,
      signerFingerprint: participantFingerprint,
      verifiedOffchain: true,
    });

    render(
      <SignerProgressList
        requiredThreshold={2}
        verifiedSignatureCount={1}
        participants={[participant]}
        entries={[entryOne, entryTwo]}
        collectedSignatures={[signatureForEntryOne, signatureForEntryTwo]}
      />,
    );

    // The header badge must show server-provided verifiedSignatureCount / requiredThreshold
    // and must NOT use collectedSignatures.length (which would show "2 / 2 Verified")
    const progressBadge = screen.getByRole("generic", {
      name: "1 of 2 verified signers",
    });
    expect(progressBadge).toBeInTheDocument();
    expect(progressBadge).toHaveTextContent("1 / 2 Verified");
  });

  it("displays '0 / 3 Verified' and an open-state badge when no signatures are collected", () => {
    const participant = buildSigningParticipant();
    const entryOne = buildAuthorizationEntry({ id: ENTRY_UUID_ONE, entryIndex: 0 });

    render(
      <SignerProgressList
        requiredThreshold={3}
        verifiedSignatureCount={0}
        participants={[participant]}
        entries={[entryOne]}
        collectedSignatures={[]}
      />,
    );

    const progressBadge = screen.getByRole("generic", {
      name: "0 of 3 verified signers",
    });
    expect(progressBadge).toHaveTextContent("0 / 3 Verified");
    // Should have open (not ready) styling
    expect(progressBadge).toHaveClass("status-badge--open");
  });

  it("displays a ready-state badge when verifiedSignatureCount meets requiredThreshold", () => {
    const participant = buildSigningParticipant();
    const entryOne = buildAuthorizationEntry({ id: ENTRY_UUID_ONE, entryIndex: 0 });
    const signatureForEntryOne = buildCollectedSignature({
      authorizationEntryId: ENTRY_UUID_ONE,
      signerFingerprint: participant.signerFingerprint,
    });

    render(
      <SignerProgressList
        requiredThreshold={1}
        verifiedSignatureCount={1}
        participants={[participant]}
        entries={[entryOne]}
        collectedSignatures={[signatureForEntryOne]}
      />,
    );

    const progressBadge = screen.getByRole("generic", {
      name: "1 of 1 verified signers",
    });
    expect(progressBadge).toHaveTextContent("1 / 1 Verified");
    expect(progressBadge).toHaveClass("status-badge--ready");
  });
});

// ── SignerProgressList: participant rows ──────────────────────────────────────

describe("SignerProgressList participant row rendering", () => {
  it("renders each participant's label and signer type badge", () => {
    const participants: SigningParticipantDto[] = [
      buildSigningParticipant({ label: "Treasury Lead", signerType: "ED25519_EXTERNAL" }),
      buildSigningParticipant({
        id: PARTICIPANT_UUID_TWO,
        label: "Backup Signer",
        signerType: "DELEGATED_G",
        signerFingerprint: `delegated:${VALID_ACCOUNT_ADDRESS_BETA}`,
        verifierAddress: null,
        publicKeyHex: null,
        accountAddress: VALID_ACCOUNT_ADDRESS_BETA,
      }),
    ];

    render(
      <SignerProgressList
        requiredThreshold={2}
        verifiedSignatureCount={0}
        participants={participants}
        entries={[]}
        collectedSignatures={[]}
      />,
    );

    expect(screen.getByText("Treasury Lead")).toBeInTheDocument();
    expect(screen.getByText("Backup Signer")).toBeInTheDocument();
    expect(screen.getAllByText("ED25519_EXTERNAL")).not.toHaveLength(0);
    expect(screen.getAllByText("DELEGATED_G")).not.toHaveLength(0);
  });

  it("displays 'Unnamed Signer' for participants without a label", () => {
    const participant = buildSigningParticipant({ label: null });

    render(
      <SignerProgressList
        requiredThreshold={1}
        verifiedSignatureCount={0}
        participants={[participant]}
        entries={[]}
        collectedSignatures={[]}
      />,
    );

    expect(screen.getByText("Unnamed Signer")).toBeInTheDocument();
  });

  it("displays 'Awaiting Signature' for a participant with no matching verified signatures", () => {
    const participant = buildSigningParticipant();
    const entryOne = buildAuthorizationEntry({ id: ENTRY_UUID_ONE, entryIndex: 0 });

    render(
      <SignerProgressList
        requiredThreshold={1}
        verifiedSignatureCount={0}
        participants={[participant]}
        entries={[entryOne]}
        collectedSignatures={[]}
      />,
    );

    expect(screen.getAllByText("Awaiting Signature")).not.toHaveLength(0);
  });

  it("displays 'Verified' status when the participant has verified signatures for all entries", () => {
    const participant = buildSigningParticipant();
    const entryOne = buildAuthorizationEntry({ id: ENTRY_UUID_ONE, entryIndex: 0 });
    const signatureForEntryOne = buildCollectedSignature({
      authorizationEntryId: ENTRY_UUID_ONE,
      signerFingerprint: participant.signerFingerprint,
      verifiedOffchain: true,
    });

    render(
      <SignerProgressList
        requiredThreshold={1}
        verifiedSignatureCount={1}
        participants={[participant]}
        entries={[entryOne]}
        collectedSignatures={[signatureForEntryOne]}
      />,
    );

    // The item-level status badge should show "Verified"
    expect(screen.getByText("Verified")).toBeInTheDocument();
  });

  it("displays 'Partial' status when the participant has verified some but not all entries", () => {
    const participant = buildSigningParticipant();
    const entryOne = buildAuthorizationEntry({ id: ENTRY_UUID_ONE, entryIndex: 0 });
    const entryTwo = buildAuthorizationEntry({
      id: ENTRY_UUID_TWO,
      entryIndex: 1,
      entryRole: "SUB_INVOCATION",
    });

    // Only entry one is signed
    const signatureForEntryOne = buildCollectedSignature({
      id: SIG_UUID_ONE,
      authorizationEntryId: ENTRY_UUID_ONE,
      signerFingerprint: participant.signerFingerprint,
      verifiedOffchain: true,
    });

    render(
      <SignerProgressList
        requiredThreshold={2}
        verifiedSignatureCount={0}
        participants={[participant]}
        entries={[entryOne, entryTwo]}
        collectedSignatures={[signatureForEntryOne]}
      />,
    );

    expect(screen.getByText("Partial (1/2)")).toBeInTheDocument();
  });

  it("renders a WebAuthn credential ID badge when credentialIdBase64Url is present", () => {
    const participant = buildSigningParticipant({
      signerType: "WEBAUTHN_EXTERNAL",
      credentialIdBase64Url: "dGVzdC1jcmVkZW50aWFsLWlk",
    });

    render(
      <SignerProgressList
        requiredThreshold={1}
        verifiedSignatureCount={0}
        participants={[participant]}
        entries={[]}
        collectedSignatures={[]}
      />,
    );

    expect(screen.getByText(/Credential ID:/)).toBeInTheDocument();
  });

  it("renders per-entry rows with entry index and role labels", () => {
    const participant = buildSigningParticipant();
    const entryOne = buildAuthorizationEntry({ id: ENTRY_UUID_ONE, entryIndex: 0, entryRole: "ROOT" });
    const entryTwo = buildAuthorizationEntry({
      id: ENTRY_UUID_TWO,
      entryIndex: 1,
      entryRole: "SUB_INVOCATION",
    });

    render(
      <SignerProgressList
        requiredThreshold={1}
        verifiedSignatureCount={0}
        participants={[participant]}
        entries={[entryOne, entryTwo]}
        collectedSignatures={[]}
      />,
    );

    expect(screen.getByText("Entry #0 [ROOT]")).toBeInTheDocument();
    expect(screen.getByText("Entry #1 [SUB_INVOCATION]")).toBeInTheDocument();
  });

  it("displays the frozen participant roster note", () => {
    render(
      <SignerProgressList
        requiredThreshold={1}
        verifiedSignatureCount={0}
        participants={[buildSigningParticipant()]}
        entries={[]}
        collectedSignatures={[]}
      />,
    );

    expect(
      screen.getByText(/cryptographically locked in the request context/i),
    ).toBeInTheDocument();
  });

  it("renders an empty-state message when no participants are registered", () => {
    render(
      <SignerProgressList
        requiredThreshold={1}
        verifiedSignatureCount={0}
        participants={[]}
        entries={[]}
        collectedSignatures={[]}
      />,
    );

    expect(
      screen.getByText(/No participants are registered for this signing request/i),
    ).toBeInTheDocument();
  });

  it("does not count unverified collected signatures as verified in entry rows", () => {
    const participant = buildSigningParticipant();
    const entryOne = buildAuthorizationEntry({ id: ENTRY_UUID_ONE, entryIndex: 0 });

    // The signature exists but was not verified offchain
    const unverifiedSignature = buildCollectedSignature({
      authorizationEntryId: ENTRY_UUID_ONE,
      signerFingerprint: participant.signerFingerprint,
      verifiedOffchain: false,
    });

    render(
      <SignerProgressList
        requiredThreshold={1}
        verifiedSignatureCount={0}
        participants={[participant]}
        entries={[entryOne]}
        collectedSignatures={[unverifiedSignature]}
      />,
    );

    // The entry row for this unverified signature should show "Awaiting Signature"
    expect(screen.getAllByText("Awaiting Signature")).not.toHaveLength(0);
  });
});
