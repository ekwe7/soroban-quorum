import { Link } from "react-router-dom";
import type { AuthorizationEntryDto, FrozenAuthorizationContext } from "../../types/api";
import { CopyableIdentifier } from "./CopyableIdentifier";

export interface FrozenContextCardProps {
  smartAccountId: string;
  smartAccountContractId: string;
  frozenContextHash: string;
  frozenContextJson: FrozenAuthorizationContext;
  entries: readonly AuthorizationEntryDto[];
}

/**
 * Renders the immutable frozen authorization context metadata for a signing request,
 * including the SHA-256 context lock badge, SmartAccount link, and per-entry summaries.
 */
export function FrozenContextCard({
  smartAccountId,
  smartAccountContractId,
  frozenContextHash,
  frozenContextJson,
  entries,
}: FrozenContextCardProps) {
  return (
    <section className="card frozen-context-card" aria-labelledby="frozen-context-heading">
      <style>{FROZEN_CONTEXT_CARD_STYLES}</style>

      <div className="frozen-context-header">
        <div>
          <h2 id="frozen-context-heading" className="text-section-title">
            Frozen Authorization Context
          </h2>
          <p className="text-meta frozen-context-subtitle">
            Immutable payload snapshot verified against off-chain and on-chain digests.
          </p>
        </div>
        <span className="status-badge status-badge--info">Context Locked (SHA-256)</span>
      </div>

      <dl className="frozen-context-meta-grid">
        <div className="frozen-context-meta-item">
          <dt className="text-meta frozen-context-label">Frozen Context Hash</dt>
          <dd className="frozen-context-value">
            <CopyableIdentifier value={frozenContextHash} kind="hash" truncate />
          </dd>
        </div>

        <div className="frozen-context-meta-item">
          <dt className="text-meta frozen-context-label">SmartAccount Contract</dt>
          <dd className="frozen-context-value frozen-context-account-row">
            <CopyableIdentifier value={smartAccountContractId} kind="contract" truncate />
            <Link
              to={`/accounts/${smartAccountId}`}
              className="text-meta frozen-context-account-link"
            >
              View Account
            </Link>
          </dd>
        </div>

        <div className="frozen-context-meta-item">
          <dt className="text-meta frozen-context-label">Auth Digest Scheme</dt>
          <dd className="frozen-context-value">
            <code className="text-mono-code">{frozenContextJson.authDigestScheme}</code>
          </dd>
        </div>

        <div className="frozen-context-meta-item">
          <dt className="text-meta frozen-context-label">Network Passphrase</dt>
          <dd className="frozen-context-value">
            <span className="text-body">{frozenContextJson.networkPassphrase}</span>
          </dd>
        </div>
      </dl>

      <div className="frozen-context-entries-section">
        <h3 className="text-meta frozen-context-entries-heading">
          Frozen Entries ({entries.length})
        </h3>
        {entries.length === 0 ? (
          <p className="text-meta">No authorization entries recorded.</p>
        ) : (
          <ul className="frozen-context-entry-list">
            {entries.map((entryItem) => (
              <li key={entryItem.id} className="frozen-context-entry-card">
                <div className="frozen-context-entry-top">
                  <span className="text-meta">
                    Entry #{entryItem.entryIndex} • {entryItem.entryRole}
                  </span>
                  <span className="text-mono-code">
                    Expires #{entryItem.signatureExpirationLedger}
                  </span>
                </div>
                <dl className="frozen-context-entry-details">
                  <div className="frozen-context-entry-pair">
                    <dt className="text-meta">Nonce</dt>
                    <dd className="text-mono-code">{entryItem.nonce}</dd>
                  </div>
                  <div className="frozen-context-entry-pair">
                    <dt className="text-meta">Context Rules</dt>
                    <dd className="text-mono-code">
                      {entryItem.contextRuleIds.length > 0
                        ? entryItem.contextRuleIds.join(", ")
                        : "—"}
                    </dd>
                  </div>
                  <div className="frozen-context-entry-pair frozen-context-entry-pair--wide">
                    <dt className="text-meta">Auth Digest</dt>
                    <dd>
                      <CopyableIdentifier value={entryItem.authDigestHex} kind="hash" truncate />
                    </dd>
                  </div>
                </dl>
              </li>
            ))}
          </ul>
        )}
      </div>
    </section>
  );
}

const FROZEN_CONTEXT_CARD_STYLES = `
.frozen-context-card {
  display: flex;
  flex-direction: column;
  gap: var(--space-4);
}

.frozen-context-header {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: var(--space-3);
  flex-wrap: wrap;
}

.frozen-context-subtitle {
  margin: var(--space-1) 0 0;
}

.frozen-context-meta-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: var(--space-4);
  margin: 0;
  padding: var(--space-3);
  background-color: var(--bg-subtle);
  border: 1px solid var(--border-default);
  border-radius: var(--radius-control);
}

.frozen-context-meta-item {
  display: flex;
  flex-direction: column;
  gap: var(--space-1);
  min-width: 0;
}

.frozen-context-label {
  color: var(--text-secondary);
}

.frozen-context-value {
  margin: 0;
  min-width: 0;
  word-break: break-word;
}

.frozen-context-account-row {
  display: flex;
  align-items: center;
  gap: var(--space-2);
  flex-wrap: wrap;
}

.frozen-context-account-link {
  color: var(--brand-primary);
  text-decoration: none;
  font-weight: 500;
}

.frozen-context-account-link:hover {
  text-decoration: underline;
}

.frozen-context-entries-section {
  display: flex;
  flex-direction: column;
  gap: var(--space-2);
}

.frozen-context-entries-heading {
  margin: 0;
  color: var(--text-secondary);
}

.frozen-context-entry-list {
  list-style: none;
  margin: 0;
  padding: 0;
  display: flex;
  flex-direction: column;
  gap: var(--space-2);
}

.frozen-context-entry-card {
  border: 1px solid var(--border-default);
  border-radius: var(--radius-control);
  padding: var(--space-3);
  display: flex;
  flex-direction: column;
  gap: var(--space-2);
}

.frozen-context-entry-top {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--space-2);
  flex-wrap: wrap;
  font-weight: 500;
}

.frozen-context-entry-details {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: var(--space-2) var(--space-4);
  margin: 0;
}

.frozen-context-entry-pair {
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
}

.frozen-context-entry-pair dd {
  margin: 0;
}

.frozen-context-entry-pair--wide {
  grid-column: 1 / -1;
}

@media (max-width: 639px) {
  .frozen-context-meta-grid,
  .frozen-context-entry-details {
    grid-template-columns: minmax(0, 1fr);
  }
}
`;
