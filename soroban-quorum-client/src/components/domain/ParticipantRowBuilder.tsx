import { useId, useState } from "react";
import type { ParticipantInputPayload, SignerType } from "../../types/api";
import {
  computeParticipantFingerprint,
  findDuplicateFingerprints,
  isStellarSecretSeed,
} from "../../utils/signerFingerprint";
import {
  isValidAccountAddress,
  isValidContractId,
  isValidHex64,
  isValidWebAuthnPublicKeyHex,
} from "../../utils/validation";

const MAX_PARTICIPANT_LABEL_LENGTH = 100;
const SECRET_SEED_WARNING_MESSAGE =
  "Zero-key-custody violation: never paste Stellar S... secret seeds. Only public keys or addresses may be registered.";

export interface ParticipantRowValidationErrors {
  verifierAddress?: string;
  publicKeyHex?: string;
  accountAddress?: string;
  label?: string;
  secretSeedDetected?: string;
}

export interface ParticipantRowBuilderProps {
  participants: readonly ParticipantInputPayload[];
  onChange: (nextParticipants: ParticipantInputPayload[]) => void;
  disabled?: boolean;
  showValidationErrors?: boolean;
}

export function createEmptyParticipant(
  signerType: SignerType = "ED25519_EXTERNAL",
  label?: string,
): ParticipantInputPayload {
  const trimmedLabel = label?.trim();
  const optionalLabelProps = trimmedLabel ? { label: trimmedLabel } : {};

  if (signerType === "DELEGATED_G") {
    return {
      signerType: "DELEGATED_G",
      accountAddress: "",
      ...optionalLabelProps,
    };
  }

  if (signerType === "WEBAUTHN_EXTERNAL") {
    return {
      signerType: "WEBAUTHN_EXTERNAL",
      verifierAddress: "",
      publicKeyHex: "",
      ...optionalLabelProps,
    };
  }

  return {
    signerType: "ED25519_EXTERNAL",
    verifierAddress: "",
    publicKeyHex: "",
    ...optionalLabelProps,
  };
}

export function validateParticipantRow(
  participant: ParticipantInputPayload,
): ParticipantRowValidationErrors {
  const errors: ParticipantRowValidationErrors = {};

  if (participant.label !== undefined && participant.label.length > MAX_PARTICIPANT_LABEL_LENGTH) {
    errors.label = `Label must be ${MAX_PARTICIPANT_LABEL_LENGTH} characters or fewer.`;
  }

  if (participant.signerType === "DELEGATED_G") {
    const trimmedAccountAddress = participant.accountAddress.trim();
    if (isStellarSecretSeed(trimmedAccountAddress)) {
      errors.accountAddress = SECRET_SEED_WARNING_MESSAGE;
      errors.secretSeedDetected = SECRET_SEED_WARNING_MESSAGE;
    } else if (!isValidAccountAddress(trimmedAccountAddress)) {
      errors.accountAddress =
        "Delegated account address must be a 56-character Stellar address starting with G.";
    }
    return errors;
  }

  const trimmedVerifierAddress = participant.verifierAddress.trim();
  const trimmedPublicKeyHex = participant.publicKeyHex.trim();

  if (isStellarSecretSeed(trimmedVerifierAddress) || isStellarSecretSeed(trimmedPublicKeyHex)) {
    errors.secretSeedDetected = SECRET_SEED_WARNING_MESSAGE;
  }

  if (isStellarSecretSeed(trimmedVerifierAddress)) {
    errors.verifierAddress = SECRET_SEED_WARNING_MESSAGE;
  } else if (!isValidContractId(trimmedVerifierAddress)) {
    errors.verifierAddress =
      "Verifier contract ID must be a 56-character Soroban address starting with C.";
  }

  if (isStellarSecretSeed(trimmedPublicKeyHex)) {
    errors.publicKeyHex = SECRET_SEED_WARNING_MESSAGE;
  } else if (participant.signerType === "ED25519_EXTERNAL") {
    if (!isValidHex64(trimmedPublicKeyHex)) {
      errors.publicKeyHex = "Ed25519 public key must be exactly 64 hexadecimal characters.";
    }
  } else if (!isValidWebAuthnPublicKeyHex(trimmedPublicKeyHex)) {
    errors.publicKeyHex =
      "WebAuthn public key must be >= 130 even hex characters starting with 04 (optional trailing credentialId bytes are preserved).";
  }

  return errors;
}

function hasAnyRowValidationError(errors: ParticipantRowValidationErrors): boolean {
  return Boolean(
    errors.verifierAddress ||
    errors.publicKeyHex ||
    errors.accountAddress ||
    errors.label ||
    errors.secretSeedDetected,
  );
}

export function validateParticipantRows(participants: readonly ParticipantInputPayload[]): boolean {
  if (participants.length === 0) {
    return false;
  }
  const duplicateFingerprints = findDuplicateFingerprints(participants);
  if (duplicateFingerprints.size > 0) {
    return false;
  }
  return participants.every(
    (participant) => !hasAnyRowValidationError(validateParticipantRow(participant)),
  );
}

export function ParticipantRowBuilder({
  participants,
  onChange,
  disabled = false,
  showValidationErrors = false,
}: ParticipantRowBuilderProps) {
  const [touchedFieldKeys, setTouchedFieldKeys] = useState<ReadonlySet<string>>(new Set());
  const [liveAnnouncement, setLiveAnnouncement] = useState("");
  const builderIdPrefix = useId();

  const duplicateFingerprints = findDuplicateFingerprints(participants);

  function markFieldTouched(rowIndex: number, fieldName: string) {
    const fieldKey = `${rowIndex}:${fieldName}`;
    setTouchedFieldKeys((previousSet) => {
      if (previousSet.has(fieldKey)) {
        return previousSet;
      }
      const nextSet = new Set(previousSet);
      nextSet.add(fieldKey);
      return nextSet;
    });
  }

  function shouldShowFieldError(rowIndex: number, fieldName: string): boolean {
    return showValidationErrors || touchedFieldKeys.has(`${rowIndex}:${fieldName}`);
  }

  function handleAddParticipant() {
    const nextParticipants = [...participants, createEmptyParticipant("ED25519_EXTERNAL")];
    onChange(nextParticipants);
    setLiveAnnouncement(
      `Added participant ${nextParticipants.length}. Total participants: ${nextParticipants.length}.`,
    );
  }

  function handleRemoveParticipant(rowIndex: number) {
    if (participants.length <= 1) {
      return;
    }
    const nextParticipants = participants.filter((_, currentIndex) => currentIndex !== rowIndex);
    onChange(nextParticipants);
    setTouchedFieldKeys(new Set());
    setLiveAnnouncement(
      `Removed participant ${rowIndex + 1}. Total participants: ${nextParticipants.length}.`,
    );
  }

  function handleUpdateParticipant(rowIndex: number, updatedParticipant: ParticipantInputPayload) {
    const nextParticipants = participants.map((existingParticipant, currentIndex) =>
      currentIndex === rowIndex ? updatedParticipant : existingParticipant,
    );
    onChange(nextParticipants);
  }

  function handleSignerTypeChange(rowIndex: number, nextSignerType: SignerType) {
    const currentParticipant = participants[rowIndex];
    if (!currentParticipant || currentParticipant.signerType === nextSignerType) {
      return;
    }

    const preservedLabel = currentParticipant.label;
    const preservedVerifierAddress =
      currentParticipant.signerType !== "DELEGATED_G" ? currentParticipant.verifierAddress : "";

    if (nextSignerType === "DELEGATED_G") {
      handleUpdateParticipant(rowIndex, createEmptyParticipant("DELEGATED_G", preservedLabel));
      return;
    }

    handleUpdateParticipant(rowIndex, {
      signerType: nextSignerType,
      verifierAddress: preservedVerifierAddress,
      publicKeyHex: "",
      ...(preservedLabel ? { label: preservedLabel } : {}),
    });
  }

  return (
    <div className="participant-builder">
      <style>{PARTICIPANT_ROW_BUILDER_STYLES}</style>

      <div className="participant-builder-header">
        <div>
          <h3 className="text-section-title">Authorized Participants</h3>
          <p className="text-meta participant-builder-subtitle">
            Define external Ed25519, WebAuthn P-256, or delegated Stellar G-account signers. Never
            enter S... secret seeds.
          </p>
        </div>
        <button
          type="button"
          className="btn btn-secondary touch-target"
          onClick={handleAddParticipant}
          disabled={disabled}
        >
          + Add Participant
        </button>
      </div>

      <p className="sr-only" aria-live="polite">
        {liveAnnouncement}
      </p>

      {duplicateFingerprints.size > 0 && (
        <div className="banner banner--warn" role="alert">
          <span>
            Duplicate signer fingerprint detected. Each participant row must resolve to a distinct
            signer identity.
          </span>
        </div>
      )}

      <div className="participant-builder-rows">
        {participants.map((participant, rowIndex) => {
          const rowValidation = validateParticipantRow(participant);
          const computedFingerprint = computeParticipantFingerprint(participant);
          const duplicateRowIndices = duplicateFingerprints.get(computedFingerprint);
          const isDuplicateRow = Boolean(duplicateRowIndices && duplicateRowIndices.length > 1);

          const hasPopulatedIdentity =
            participant.signerType === "DELEGATED_G"
              ? participant.accountAddress.trim().length > 0
              : participant.verifierAddress.trim().length > 0 &&
                participant.publicKeyHex.trim().length > 0;

          const signerTypeSelectId = `${builderIdPrefix}-row-${rowIndex}-type`;
          const labelInputId = `${builderIdPrefix}-row-${rowIndex}-label`;
          const verifierInputId = `${builderIdPrefix}-row-${rowIndex}-verifier`;
          const publicKeyInputId = `${builderIdPrefix}-row-${rowIndex}-pubkey`;
          const accountAddressInputId = `${builderIdPrefix}-row-${rowIndex}-account`;

          const showVerifierError =
            Boolean(rowValidation.verifierAddress) &&
            (isStellarSecretSeed(
              participant.signerType !== "DELEGATED_G" ? participant.verifierAddress : "",
            ) ||
              shouldShowFieldError(rowIndex, "verifierAddress"));

          const showPublicKeyError =
            Boolean(rowValidation.publicKeyHex) &&
            (isStellarSecretSeed(
              participant.signerType !== "DELEGATED_G" ? participant.publicKeyHex : "",
            ) ||
              shouldShowFieldError(rowIndex, "publicKeyHex"));

          const showAccountAddressError =
            Boolean(rowValidation.accountAddress) &&
            (isStellarSecretSeed(
              participant.signerType === "DELEGATED_G" ? participant.accountAddress : "",
            ) ||
              shouldShowFieldError(rowIndex, "accountAddress"));

          const showLabelError =
            Boolean(rowValidation.label) && shouldShowFieldError(rowIndex, "label");

          return (
            <fieldset key={rowIndex} className="participant-row-fieldset">
              <legend className="participant-row-legend">Participant {rowIndex + 1}</legend>

              <div className="participant-row-topbar">
                <div className="participant-row-badges">
                  <span className="status-badge status-badge--muted">{participant.signerType}</span>
                  {isDuplicateRow && (
                    <span className="status-badge status-badge--danger" role="alert">
                      Duplicate Fingerprint
                    </span>
                  )}
                </div>

                <button
                  type="button"
                  className="btn btn-ghost participant-remove-button touch-target"
                  onClick={() => handleRemoveParticipant(rowIndex)}
                  disabled={disabled || participants.length <= 1}
                  aria-label={`Remove participant ${rowIndex + 1}`}
                >
                  Remove
                </button>
              </div>

              {rowValidation.secretSeedDetected && (
                <div className="banner banner--danger" role="alert">
                  <span>{rowValidation.secretSeedDetected}</span>
                </div>
              )}

              <div className="participant-row-grid">
                <div className="field">
                  <label htmlFor={signerTypeSelectId} className="field-label">
                    Signer Type
                  </label>
                  <select
                    id={signerTypeSelectId}
                    className="select"
                    value={participant.signerType}
                    disabled={disabled}
                    onChange={(changeEvent) =>
                      handleSignerTypeChange(rowIndex, changeEvent.target.value as SignerType)
                    }
                  >
                    <option value="ED25519_EXTERNAL">ED25519_EXTERNAL (External Ed25519)</option>
                    <option value="WEBAUTHN_EXTERNAL">WEBAUTHN_EXTERNAL (Passkey P-256)</option>
                    <option value="DELEGATED_G">DELEGATED_G (Delegated Stellar G-Account)</option>
                  </select>
                </div>

                <div className="field">
                  <label htmlFor={labelInputId} className="field-label">
                    Label (Optional)
                  </label>
                  <input
                    id={labelInputId}
                    type="text"
                    className="input"
                    maxLength={MAX_PARTICIPANT_LABEL_LENGTH}
                    value={participant.label ?? ""}
                    disabled={disabled}
                    placeholder="Treasury Lead Hardware Key"
                    aria-invalid={showLabelError}
                    onBlur={() => markFieldTouched(rowIndex, "label")}
                    onChange={(changeEvent) => {
                      const nextLabelValue = changeEvent.target.value;
                      if (participant.signerType === "DELEGATED_G") {
                        handleUpdateParticipant(rowIndex, {
                          ...participant,
                          label: nextLabelValue.length > 0 ? nextLabelValue : undefined,
                        });
                      } else {
                        handleUpdateParticipant(rowIndex, {
                          ...participant,
                          label: nextLabelValue.length > 0 ? nextLabelValue : undefined,
                        });
                      }
                    }}
                  />
                  {showLabelError && (
                    <p className="field-error" role="alert">
                      {rowValidation.label}
                    </p>
                  )}
                </div>

                {participant.signerType === "DELEGATED_G" ? (
                  <div className="field participant-field-full">
                    <label htmlFor={accountAddressInputId} className="field-label">
                      Stellar Account Address (G...)
                    </label>
                    <input
                      id={accountAddressInputId}
                      type="text"
                      className="input input--mono"
                      value={participant.accountAddress}
                      disabled={disabled}
                      placeholder="GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF"
                      aria-invalid={showAccountAddressError}
                      onBlur={() => markFieldTouched(rowIndex, "accountAddress")}
                      onChange={(changeEvent) =>
                        handleUpdateParticipant(rowIndex, {
                          ...participant,
                          accountAddress: changeEvent.target.value,
                        })
                      }
                    />
                    {showAccountAddressError && (
                      <p className="field-error" role="alert">
                        {rowValidation.accountAddress}
                      </p>
                    )}
                  </div>
                ) : (
                  <>
                    <div className="field participant-field-full">
                      <label htmlFor={verifierInputId} className="field-label">
                        Verifier Contract Address (C...)
                      </label>
                      <input
                        id={verifierInputId}
                        type="text"
                        className="input input--mono"
                        value={participant.verifierAddress}
                        disabled={disabled}
                        placeholder="CAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAD2KM"
                        aria-invalid={showVerifierError}
                        onBlur={() => markFieldTouched(rowIndex, "verifierAddress")}
                        onChange={(changeEvent) =>
                          handleUpdateParticipant(rowIndex, {
                            ...participant,
                            verifierAddress: changeEvent.target.value,
                          })
                        }
                      />
                      {showVerifierError && (
                        <p className="field-error" role="alert">
                          {rowValidation.verifierAddress}
                        </p>
                      )}
                    </div>

                    <div className="field participant-field-full">
                      <label htmlFor={publicKeyInputId} className="field-label">
                        {participant.signerType === "ED25519_EXTERNAL"
                          ? "Ed25519 Public Key (64 Hex Characters)"
                          : "WebAuthn P-256 Public Key Hex (04... >= 130 Hex Characters)"}
                      </label>
                      <input
                        id={publicKeyInputId}
                        type="text"
                        className="input input--mono"
                        value={participant.publicKeyHex}
                        disabled={disabled}
                        placeholder={
                          participant.signerType === "ED25519_EXTERNAL"
                            ? "0123456789abcdef... (64 hex chars)"
                            : "04... (130 hex chars + optional trailing credentialId bytes)"
                        }
                        aria-invalid={showPublicKeyError}
                        onBlur={() => markFieldTouched(rowIndex, "publicKeyHex")}
                        onChange={(changeEvent) =>
                          handleUpdateParticipant(rowIndex, {
                            ...participant,
                            publicKeyHex: changeEvent.target.value,
                          })
                        }
                      />
                      {participant.signerType === "WEBAUTHN_EXTERNAL" && (
                        <p className="text-meta participant-field-hint">
                          First 65 bytes (130 hex chars) identify the P-256 key; optional trailing
                          credentialId bytes are preserved by the server for passkey matching.
                        </p>
                      )}
                      {showPublicKeyError && (
                        <p className="field-error" role="alert">
                          {rowValidation.publicKeyHex}
                        </p>
                      )}
                    </div>
                  </>
                )}
              </div>

              {hasPopulatedIdentity && (
                <div className="participant-fingerprint-preview">
                  <span className="text-meta">Signer Fingerprint Preview:</span>
                  <code className="text-mono-code participant-fingerprint-code">
                    {computedFingerprint}
                  </code>
                </div>
              )}
            </fieldset>
          );
        })}
      </div>
    </div>
  );
}

const PARTICIPANT_ROW_BUILDER_STYLES = `
.participant-builder {
  display: flex;
  flex-direction: column;
  gap: var(--space-4);
}

.participant-builder-header {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: var(--space-3);
  flex-wrap: wrap;
}

.participant-builder-subtitle {
  margin: var(--space-1) 0 0;
}

.participant-builder-rows {
  display: flex;
  flex-direction: column;
  gap: var(--space-4);
}

.participant-row-fieldset {
  margin: 0;
  padding: var(--space-4);
  border: 1px solid var(--border-default);
  border-radius: var(--radius-card);
  background-color: var(--bg-canvas);
  display: flex;
  flex-direction: column;
  gap: var(--space-3);
  min-width: 0;
}

.participant-row-legend {
  padding: 0 var(--space-2);
  font-size: var(--text-meta-size);
  line-height: var(--text-meta-line);
  font-weight: 600;
  color: var(--text-primary);
}

.participant-row-topbar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--space-2);
  flex-wrap: wrap;
}

.participant-row-badges {
  display: inline-flex;
  align-items: center;
  gap: var(--space-2);
  flex-wrap: wrap;
}

.participant-remove-button {
  min-height: 44px;
  min-width: 44px;
}

.participant-row-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: var(--space-3);
}

.participant-field-full {
  grid-column: 1 / -1;
}

.participant-field-hint {
  margin: 0;
}

.participant-fingerprint-preview {
  display: flex;
  flex-direction: column;
  gap: var(--space-1);
  padding-top: var(--space-2);
  border-top: 1px solid var(--border-default);
}

.participant-fingerprint-code {
  color: var(--text-secondary);
  overflow-wrap: anywhere;
}

@media (max-width: 767px) {
  .participant-row-grid {
    grid-template-columns: minmax(0, 1fr);
  }
}
`;
