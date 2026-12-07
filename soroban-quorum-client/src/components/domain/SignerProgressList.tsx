import type {
  AuthorizationEntryDto,
  CollectedSignatureDto,
  SigningParticipantDto,
} from "../../types/api";
import { formatTimestamp, truncateMiddle } from "../../utils/formatting";
import { CopyableIdentifier } from "./CopyableIdentifier";

export interface SignerProgressListProps {
  requiredThreshold: number;
  verifiedSignatureCount: number;
  participants: readonly SigningParticipantDto[];
  entries: readonly AuthorizationEntryDto[];
  collectedSignatures: readonly CollectedSignatureDto[];
}

function findVerifiedSignatureForEntry(
  collectedSignatures: readonly CollectedSignatureDto[],
  signerFingerprint: string,
  authorizationEntryId: string,
): CollectedSignatureDto | undefined {
  return collectedSignatures.find(
    (signatureItem) =>
      signatureItem.verifiedOffchain &&
      signatureItem.signerFingerprint === signerFingerprint &&
      signatureItem.authorizationEntryId === authorizationEntryId,
  );
}

export function SignerProgressList({
  requiredThreshold,
  verifiedSignatureCount,
  participants,
  entries,
  collectedSignatures,
}: SignerProgressListProps) {
  const sortedEntries = [...entries].sort(
    (firstEntry, secondEntry) => firstEntry.entryIndex - secondEntry.entryIndex,
  );
  const isThresholdMet = verifiedSignatureCount >= requiredThreshold;

  return (
    <section className="signer-progress-card" aria-labelledby="signer-progress-heading">
      <style>{SIGNER_PROGRESS_LIST_STYLES}</style>

      <div className="signer-progress-header">
        <div>
          <h2 id="signer-progress-heading" className="text-section-title">
            Signer Quorum Progress
          </h2>
          <p className="text-meta signer-progress-subtitle">
            Deduplicated across {sortedEntries.length} authorization{" "}
            {sortedEntries.length === 1 ? "entry" : "entries"}.
          </p>
        </div>

        <span
          className={
            isThresholdMet ? "status-badge status-badge--ready" : "status-badge status-badge--open"
          }
          aria-label={`${verifiedSignatureCount} of ${requiredThreshold} verified signers`}
        >
          <span aria-hidden="true">{isThresholdMet ? "✓" : "●"}</span>
          <span className="text-mono-code">
            {verifiedSignatureCount} / {requiredThreshold} Verified
          </span>
        </span>
      </div>

      <div className="banner banner--open" role="note">
        <span className="text-meta signer-progress-freeze-note">
          Frozen participant roster: signers and required threshold are cryptographically locked in
          the request context and cannot be modified after creation.
        </span>
      </div>

      {participants.length === 0 ? (
        <p className="text-body">No participants are registered for this signing request.</p>
      ) : (
        <ul className="signer-progress-list">
          {participants.map((participant) => {
            const matchingVerifiedSignatures = sortedEntries
              .map((entryItem) => ({
                entry: entryItem,
                signature: findVerifiedSignatureForEntry(
                  collectedSignatures,
                  participant.signerFingerprint,
                  entryItem.id,
                ),
              }))
              .filter(
                (
                  pair,
                ): pair is { entry: AuthorizationEntryDto; signature: CollectedSignatureDto } =>
                  pair.signature !== undefined,
              );

            const hasSignedAllEntries =
              sortedEntries.length > 0 &&
              matchingVerifiedSignatures.length === sortedEntries.length;

            return (
              <li key={participant.id} className="signer-progress-item">
                <div className="signer-progress-item-header">
                  <div className="signer-progress-identity">
                    <strong className="signer-progress-name">
                      {participant.label ?? "Unnamed Signer"}
                    </strong>
                    <div className="signer-progress-badges">
                      <span className="status-badge status-badge--muted">
                        {participant.signerType}
                      </span>
                      {participant.credentialIdBase64Url && (
                        <span
                          className="status-badge status-badge--open"
                          title={participant.credentialIdBase64Url}
                        >
                          Credential ID: {truncateMiddle(participant.credentialIdBase64Url, 8, 6)}
                        </span>
                      )}
                    </div>
                  </div>

                  <span
                    className={
                      hasSignedAllEntries
                        ? "status-badge status-badge--ready"
                        : matchingVerifiedSignatures.length > 0
                          ? "status-badge status-badge--warn"
                          : "status-badge status-badge--muted"
                    }
                  >
                    {hasSignedAllEntries
                      ? "Verified"
                      : matchingVerifiedSignatures.length > 0
                        ? `Partial (${matchingVerifiedSignatures.length}/${sortedEntries.length})`
                        : "Awaiting Signature"}
                  </span>
                </div>

                <dl className="signer-progress-identifiers">
                  {participant.verifierAddress && (
                    <div className="signer-progress-identifier-row">
                      <dt className="text-meta">Verifier</dt>
                      <dd className="signer-progress-identifier-value">
                        <CopyableIdentifier
                          value={participant.verifierAddress}
                          kind="contract"
                          truncate
                        />
                      </dd>
                    </div>
                  )}

                  {participant.accountAddress && (
                    <div className="signer-progress-identifier-row">
                      <dt className="text-meta">Account</dt>
                      <dd className="signer-progress-identifier-value">
                        <CopyableIdentifier
                          value={participant.accountAddress}
                          kind="account"
                          truncate
                        />
                      </dd>
                    </div>
                  )}

                  <div className="signer-progress-identifier-row">
                    <dt className="text-meta">Fingerprint</dt>
                    <dd className="signer-progress-identifier-value">
                      <CopyableIdentifier
                        value={participant.signerFingerprint}
                        kind="hash"
                        truncate
                        leadingChars={12}
                        trailingChars={8}
                      />
                    </dd>
                  </div>
                </dl>

                {sortedEntries.length > 0 && (
                  <div className="signer-progress-entries">
                    {sortedEntries.map((entryItem) => {
                      const verifiedSignature = findVerifiedSignatureForEntry(
                        collectedSignatures,
                        participant.signerFingerprint,
                        entryItem.id,
                      );

                      return (
                        <div key={entryItem.id} className="signer-progress-entry-row">
                          <span className="text-meta text-mono-code">
                            Entry #{entryItem.entryIndex} [{entryItem.entryRole}]
                          </span>
                          {verifiedSignature ? (
                            <div className="signer-progress-entry-meta">
                              <span className="status-badge status-badge--ready">
                                Verified @ {formatTimestamp(verifiedSignature.verifiedAt)}
                              </span>
                              {verifiedSignature.sessionId && (
                                <span
                                  className="status-badge status-badge--muted text-mono-code"
                                  title={verifiedSignature.sessionId}
                                >
                                  Session {truncateMiddle(verifiedSignature.sessionId, 6, 4)}
                                </span>
                              )}
                            </div>
                          ) : (
                            <span className="status-badge status-badge--muted">
                              Awaiting Signature
                            </span>
                          )}
                        </div>
                      );
                    })}
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}

const SIGNER_PROGRESS_LIST_STYLES = `
.signer-progress-card {
  background-color: var(--bg-surface);
  border: 1px solid var(--border-default);
  border-radius: var(--radius-card);
  padding: var(--space-5);
  display: flex;
  flex-direction: column;
  gap: var(--space-4);
  min-width: 0;
}

.signer-progress-header {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: var(--space-3);
  flex-wrap: wrap;
}

.signer-progress-subtitle {
  margin: var(--space-1) 0 0;
}

.signer-progress-freeze-note {
  color: inherit;
}

.signer-progress-list {
  list-style: none;
  margin: 0;
  padding: 0;
  display: flex;
  flex-direction: column;
  gap: var(--space-3);
}

.signer-progress-item {
  border: 1px solid var(--border-default);
  border-radius: var(--radius-control);
  background-color: var(--bg-canvas);
  padding: var(--space-4);
  display: flex;
  flex-direction: column;
  gap: var(--space-3);
  min-width: 0;
}

.signer-progress-item-header {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: var(--space-3);
  flex-wrap: wrap;
}

.signer-progress-identity {
  display: flex;
  flex-direction: column;
  gap: var(--space-2);
  min-width: 0;
}

.signer-progress-name {
  color: var(--text-primary);
  overflow-wrap: anywhere;
}

.signer-progress-badges {
  display: inline-flex;
  align-items: center;
  gap: var(--space-2);
  flex-wrap: wrap;
}

.signer-progress-identifiers {
  margin: 0;
  display: flex;
  flex-direction: column;
  gap: var(--space-2);
}

.signer-progress-identifier-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--space-3);
  flex-wrap: wrap;
}

.signer-progress-identifier-value {
  margin: 0;
  min-width: 0;
}

.signer-progress-entries {
  display: flex;
  flex-direction: column;
  gap: var(--space-2);
  padding-top: var(--space-2);
  border-top: 1px solid var(--border-default);
}

.signer-progress-entry-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--space-2);
  flex-wrap: wrap;
}

.signer-progress-entry-meta {
  display: inline-flex;
  align-items: center;
  gap: var(--space-2);
  flex-wrap: wrap;
}
`;
