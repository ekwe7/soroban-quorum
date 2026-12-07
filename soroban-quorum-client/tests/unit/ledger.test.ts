import { describe, expect, it } from "vitest";
import {
  estimateDurationFromLedgers,
  formatStroopsToXlm,
  truncateMiddle,
} from "../../src/utils/formatting";
import { getLedgerCountdownState } from "../../src/utils/ledger";

describe("getLedgerCountdownState", () => {
  it("handles boundary values relative to the 120-ledger warning threshold", () => {
    expect(getLedgerCountdownState(999, 1000)).toEqual({
      status: "expired",
      remainingLedgers: -1,
      estimatedDurationLabel: "0s",
    });

    expect(getLedgerCountdownState(1000, 1000)).toEqual({
      status: "expired",
      remainingLedgers: 0,
      estimatedDurationLabel: "0s",
    });

    expect(getLedgerCountdownState(1001, 1000)).toEqual({
      status: "warning",
      remainingLedgers: 1,
      estimatedDurationLabel: "~5s",
    });

    expect(getLedgerCountdownState(1120, 1000)).toEqual({
      status: "warning",
      remainingLedgers: 120,
      estimatedDurationLabel: "~10 min",
    });

    expect(getLedgerCountdownState(1121, 1000)).toEqual({
      status: "ok",
      remainingLedgers: 121,
      estimatedDurationLabel: "~10 min",
    });
  });

  it("returns unknown when rpcLatestLedger is null", () => {
    expect(getLedgerCountdownState(5000, null)).toEqual({
      status: "unknown",
      remainingLedgers: null,
      estimatedDurationLabel: null,
    });
  });
});

describe("formatting helpers", () => {
  it("formats Stellar stroops to XLM accurately without floating-point drift", () => {
    expect(formatStroopsToXlm("10000000")).toBe("1 XLM");
    expect(formatStroopsToXlm("100000")).toBe("0.01 XLM");
    expect(formatStroopsToXlm("12345678")).toBe("1.2345678 XLM");
    expect(formatStroopsToXlm(0)).toBe("0 XLM");
    expect(formatStroopsToXlm(25000000n)).toBe("2.5 XLM");
    expect(formatStroopsToXlm("-5000000")).toBe("-0.5 XLM");
    expect(formatStroopsToXlm("invalid")).toBe("0 XLM");
  });

  it("truncates long identifiers cleanly in the middle", () => {
    const fullContractId = "CDDCWYAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAPLVXQU";
    expect(truncateMiddle(fullContractId, 6, 6)).toBe("CDDCWY...PLVXQU");
    expect(truncateMiddle("SHORT")).toBe("SHORT");
  });

  it("estimates wall-clock duration from ledger counts", () => {
    expect(estimateDurationFromLedgers(0)).toBe("0s");
    expect(estimateDurationFromLedgers(6)).toBe("~30s");
    expect(estimateDurationFromLedgers(120)).toBe("~10 min");
    expect(estimateDurationFromLedgers(720)).toBe("~1h");
    expect(estimateDurationFromLedgers(780)).toBe("~1h 5m");
  });
});
