import { estimateDurationFromLedgers } from "./formatting";

export const LEDGER_WARNING_THRESHOLD = 120;

export type LedgerCountdownStatus = "expired" | "warning" | "ok" | "unknown";

export interface LedgerCountdownState {
  status: LedgerCountdownStatus;
  remainingLedgers: number | null;
  estimatedDurationLabel: string | null;
}

export function getLedgerCountdownState(
  minExpirationLedger: number,
  rpcLatestLedger: number | null,
): LedgerCountdownState {
  if (
    rpcLatestLedger === null ||
    !Number.isFinite(rpcLatestLedger) ||
    !Number.isFinite(minExpirationLedger)
  ) {
    return {
      status: "unknown",
      remainingLedgers: null,
      estimatedDurationLabel: null,
    };
  }

  const remainingLedgers = minExpirationLedger - rpcLatestLedger;

  if (remainingLedgers <= 0) {
    return {
      status: "expired",
      remainingLedgers,
      estimatedDurationLabel: "0s",
    };
  }

  if (remainingLedgers <= LEDGER_WARNING_THRESHOLD) {
    return {
      status: "warning",
      remainingLedgers,
      estimatedDurationLabel: estimateDurationFromLedgers(remainingLedgers),
    };
  }

  return {
    status: "ok",
    remainingLedgers,
    estimatedDurationLabel: estimateDurationFromLedgers(remainingLedgers),
  };
}
