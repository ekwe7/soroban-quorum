const STROOPS_PER_XLM = 10_000_000n;
const ESTIMATED_SECONDS_PER_LEDGER = 5;

export function truncateMiddle(value: string, leadingChars = 6, trailingChars = 6): string {
  if (value.length <= leadingChars + trailingChars + 3) {
    return value;
  }
  return `${value.slice(0, leadingChars)}...${value.slice(-trailingChars)}`;
}

/**
 * Formats integer Stellar stroops (1 XLM = 10,000,000 stroops) into a human-readable
 * XLM string without floating-point precision loss.
 */
export function formatStroopsToXlm(stroopsInput: string | number | bigint): string {
  let stroopsBigInt: bigint;
  try {
    if (typeof stroopsInput === "bigint") {
      stroopsBigInt = stroopsInput;
    } else if (typeof stroopsInput === "number") {
      if (!Number.isFinite(stroopsInput)) {
        return "0 XLM";
      }
      stroopsBigInt = BigInt(Math.trunc(stroopsInput));
    } else {
      const trimmedInput = stroopsInput.trim();
      if (!/^-?\d+$/.test(trimmedInput)) {
        return "0 XLM";
      }
      stroopsBigInt = BigInt(trimmedInput);
    }
  } catch {
    return "0 XLM";
  }

  const isNegative = stroopsBigInt < 0n;
  const absoluteStroops = isNegative ? -stroopsBigInt : stroopsBigInt;
  const wholeXlm = absoluteStroops / STROOPS_PER_XLM;
  const fractionalStroops = absoluteStroops % STROOPS_PER_XLM;
  const signPrefix = isNegative ? "-" : "";

  if (fractionalStroops === 0n) {
    return `${signPrefix}${wholeXlm.toString()} XLM`;
  }

  const paddedFraction = fractionalStroops.toString().padStart(7, "0").replace(/0+$/, "");
  return `${signPrefix}${wholeXlm.toString()}.${paddedFraction} XLM`;
}

export function formatTimestamp(isoOrDate: string | Date): string {
  const parsedDate = isoOrDate instanceof Date ? isoOrDate : new Date(isoOrDate);
  if (Number.isNaN(parsedDate.getTime())) {
    return "Invalid date";
  }
  return parsedDate
    .toISOString()
    .replace("T", " ")
    .replace(/\.\d{3}Z$/, " UTC");
}

export function estimateDurationFromLedgers(ledgerCount: number): string {
  if (!Number.isFinite(ledgerCount) || ledgerCount <= 0) {
    return "0s";
  }

  const estimatedSeconds = Math.round(ledgerCount * ESTIMATED_SECONDS_PER_LEDGER);
  if (estimatedSeconds < 60) {
    return `~${estimatedSeconds}s`;
  }

  const totalMinutes = Math.round(estimatedSeconds / 60);
  if (totalMinutes < 60) {
    return `~${totalMinutes} min`;
  }

  const hours = Math.floor(totalMinutes / 60);
  const remainingMinutes = totalMinutes % 60;
  return remainingMinutes > 0 ? `~${hours}h ${remainingMinutes}m` : `~${hours}h`;
}
