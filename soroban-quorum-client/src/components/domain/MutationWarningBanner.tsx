export interface MutationWarningBannerProps {
  walletMutationFunctions: readonly string[];
  isWalletMutation?: boolean;
}

export function MutationWarningBanner({
  walletMutationFunctions,
  isWalletMutation = true,
}: MutationWarningBannerProps) {
  if (!isWalletMutation && walletMutationFunctions.length === 0) {
    return null;
  }

  return (
    <div className="banner banner--danger mutation-warning-banner" role="alert">
      <style>{MUTATION_WARNING_BANNER_STYLES}</style>
      <div className="mutation-warning-content">
        <strong className="mutation-warning-heading">
          <span aria-hidden="true">⚠</span>
          <span>Wallet Mutation Guard Active</span>
        </strong>
        <p className="text-body mutation-warning-description">
          Executing this authorization modifies on-chain SmartAccount signers, context rules, or
          contract bytecode. Verify every target argument before signing.
        </p>
        {walletMutationFunctions.length > 0 && (
          <div className="mutation-function-list">
            {walletMutationFunctions.map((functionName) => (
              <code key={functionName} className="text-mono-code mutation-function-tag">
                {functionName}
              </code>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

const MUTATION_WARNING_BANNER_STYLES = `
.mutation-warning-banner {
  margin-bottom: var(--space-4);
}

.mutation-warning-content {
  display: flex;
  flex-direction: column;
  gap: var(--space-2);
}

.mutation-warning-heading {
  display: inline-flex;
  align-items: center;
  gap: var(--space-2);
}

.mutation-warning-description {
  margin: 0;
  color: inherit;
}

.mutation-function-list {
  display: flex;
  flex-wrap: wrap;
  gap: var(--space-2);
}

.mutation-function-tag {
  background-color: var(--bg-surface);
  border: 1px solid #FECACA;
  border-radius: var(--radius-control);
  padding: 2px var(--space-2);
  color: var(--status-danger-fg);
}
`;
