import { getLedgerCountdownState } from "../../utils/ledger";

export interface CountdownLedgerChipProps {
  minExpirationLedger: number;
  rpcLatestLedger: number | null;
}

export function CountdownLedgerChip({
  minExpirationLedger,
  rpcLatestLedger,
}: CountdownLedgerChipProps) {
  const countdownState = getLedgerCountdownState(minExpirationLedger, rpcLatestLedger);

  if (countdownState.status === "expired") {
    return (
      <span className="status-badge status-badge--danger text-mono-code">
        <span aria-hidden="true">⚠</span>
        <span>Expired at #{minExpirationLedger}</span>
      </span>
    );
  }

  if (countdownState.status === "warning") {
    return (
      <span className="status-badge status-badge--warn text-mono-code">
        <span aria-hidden="true">⏳</span>
        <span>
          {countdownState.estimatedDurationLabel} approx. ({countdownState.remainingLedgers} ledgers
          left)
        </span>
      </span>
    );
  }

  if (countdownState.status === "ok") {
    return (
      <span className="status-badge status-badge--muted text-mono-code">
        <span aria-hidden="true">◷</span>
        <span>
          Expires #{minExpirationLedger} ({countdownState.estimatedDurationLabel} approx.)
        </span>
      </span>
    );
  }

  return (
    <span className="status-badge status-badge--muted text-mono-code">
      <span aria-hidden="true">◷</span>
      <span>Expires #{minExpirationLedger}</span>
    </span>
  );
}
