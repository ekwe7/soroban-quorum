import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import { CopyableIdentifier } from "../../src/components/domain/CopyableIdentifier";
import { CountdownLedgerChip } from "../../src/components/domain/CountdownLedgerChip";
import { MutationWarningBanner } from "../../src/components/domain/MutationWarningBanner";
import { StatusBadge } from "../../src/components/domain/StatusBadge";
import { XdrViewer } from "../../src/components/domain/XdrViewer";
import { AppShell } from "../../src/components/layout/AppShell";
import { ConfirmModal } from "../../src/components/modals/ConfirmModal";
import { NodeStatusProvider } from "../../src/context/NodeStatusContext";
import { OperatorAuthProvider } from "../../src/context/OperatorAuthContext";
import { ApiClientError } from "../../src/services/apiErrors";

describe("UI domain primitives", () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("renders StatusBadge with accessible icon + text label across statuses", () => {
    const { rerender } = render(<StatusBadge status="READY" />);
    expect(screen.getByText("READY")).toBeInTheDocument();
    expect(screen.getByText("READY").closest(".status-badge")).toHaveClass("status-badge--ready");

    rerender(<StatusBadge status="MUTATION_GUARD" />);
    expect(screen.getByText("MUTATION GUARD")).toBeInTheDocument();
    expect(screen.getByText("MUTATION GUARD").closest(".status-badge")).toHaveClass(
      "status-badge--danger",
    );

    rerender(<StatusBadge status="SUBMITTED" />);
    expect(screen.getByText("SUBMITTED")).toBeInTheDocument();
    expect(screen.getByText("SUBMITTED").closest(".status-badge")).toHaveClass(
      "status-badge--warn",
    );

    rerender(<StatusBadge status="EXPIRED" />);
    expect(screen.getByText("EXPIRED")).toBeInTheDocument();
    expect(screen.getByText("EXPIRED").closest(".status-badge")).toHaveClass("status-badge--muted");
  });

  it("exposes full address on truncated CopyableIdentifier and copies full value to clipboard", async () => {
    vi.useFakeTimers();
    const writeTextMock = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", {
      value: { writeText: writeTextMock },
      configurable: true,
    });

    const fullContractId = "CDDCWYAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAPLVXQU";
    render(<CopyableIdentifier value={fullContractId} kind="contract" truncate />);

    const identifierElement = screen.getByLabelText(fullContractId);
    expect(identifierElement).toHaveTextContent("CDDCWY...PLVXQU");
    expect(identifierElement).toHaveAttribute("title", fullContractId);

    const copyButton = screen.getByRole("button", { name: `Copy ${fullContractId}` });
    await act(async () => {
      fireEvent.click(copyButton);
    });

    expect(writeTextMock).toHaveBeenCalledWith(fullContractId);
    expect(screen.getByRole("button", { name: `Copy ${fullContractId}` })).toHaveTextContent(
      "Copied!",
    );

    act(() => {
      vi.advanceTimersByTime(2_000);
    });
    expect(screen.getByRole("button", { name: `Copy ${fullContractId}` })).toHaveTextContent(
      "Copy",
    );
  });

  it("renders CountdownLedgerChip danger, warning, and neutral states", () => {
    const { rerender } = render(
      <CountdownLedgerChip minExpirationLedger={1000} rpcLatestLedger={1000} />,
    );
    expect(screen.getByText("Expired at #1000")).toBeInTheDocument();
    expect(screen.getByText("Expired at #1000").closest(".status-badge")).toHaveClass(
      "status-badge--danger",
    );

    rerender(<CountdownLedgerChip minExpirationLedger={1060} rpcLatestLedger={1000} />);
    expect(screen.getByText(/60 ledgers left/)).toBeInTheDocument();
    expect(screen.getByText(/60 ledgers left/).closest(".status-badge")).toHaveClass(
      "status-badge--warn",
    );

    rerender(<CountdownLedgerChip minExpirationLedger={1500} rpcLatestLedger={1000} />);
    expect(screen.getByText(/Expires #1500/)).toBeInTheDocument();
    expect(screen.getByText(/Expires #1500/).closest(".status-badge")).toHaveClass(
      "status-badge--muted",
    );
  });

  it("renders MutationWarningBanner and XdrViewer", () => {
    render(
      <>
        <MutationWarningBanner walletMutationFunctions={["add_signer", "upgrade"]} />
        <XdrViewer label="Unsigned Auth Entry XDR" xdr="AAAAAQAAAAI=" />
      </>,
    );

    expect(screen.getByRole("alert")).toHaveTextContent("Wallet Mutation Guard Active");
    expect(screen.getByText("add_signer")).toBeInTheDocument();
    expect(screen.getByText("upgrade")).toBeInTheDocument();
    expect(screen.getByLabelText("Unsigned Auth Entry XDR")).toHaveTextContent("AAAAAQAAAAI=");
  });
});

describe("AppShell 503 readiness handling", () => {
  it("shows a non-dismissible role=alert banner on 503 and recovers on Retry", async () => {
    const getReadyMock = vi
      .fn()
      .mockRejectedValueOnce(
        new ApiClientError({
          status: 503,
          code: "SERVICE_UNAVAILABLE",
          message: "RPC offline",
        }),
      )
      .mockResolvedValueOnce({
        status: "ready",
        database: "ok",
        rpcLatestLedger: 987654,
      });

    render(
      <MemoryRouter initialEntries={["/"]}>
        <OperatorAuthProvider>
          <NodeStatusProvider readinessClient={{ getReady: getReadyMock }}>
            <Routes>
              <Route element={<AppShell />}>
                <Route path="/" element={<h1>Overview Content</h1>} />
              </Route>
            </Routes>
          </NodeStatusProvider>
        </OperatorAuthProvider>
      </MemoryRouter>,
    );

    const alertBanner = await screen.findByRole("alert");
    expect(alertBanner).toHaveTextContent("Coordinator or Stellar RPC Unavailable (503)");
    expect(screen.getByText("503 Unavailable")).toBeInTheDocument();

    const retryButton = screen.getByRole("button", { name: "Retry" });
    await userEvent.click(retryButton);

    await waitFor(() => {
      expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    });
    expect(screen.getByText("Ready • Ledger #987654")).toBeInTheDocument();
  });
});

describe("ConfirmModal accessibility", () => {
  it("moves focus into dialog, respects Escape unless preventClose is true, and restores focus", async () => {
    function ModalHarness({ preventClose = false }: { preventClose?: boolean }) {
      const [isOpen, setIsOpen] = useState(false);
      return (
        <div>
          <button type="button" onClick={() => setIsOpen(true)}>
            Open Confirm
          </button>
          <ConfirmModal
            isOpen={isOpen}
            title="Confirm Transaction Broadcast"
            onClose={() => setIsOpen(false)}
            onConfirm={() => setIsOpen(false)}
            preventClose={preventClose}
          >
            <p>Proceed with submission?</p>
          </ConfirmModal>
        </div>
      );
    }

    const user = userEvent.setup();
    const { rerender } = render(<ModalHarness />);

    const triggerButton = screen.getByRole("button", { name: "Open Confirm" });
    await user.click(triggerButton);

    expect(
      screen.getByRole("dialog", { name: "Confirm Transaction Broadcast" }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "Close Confirm Transaction Broadcast" }),
    ).toHaveFocus();

    await user.keyboard("{Escape}");
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(triggerButton).toHaveFocus();

    rerender(<ModalHarness preventClose />);
    await user.click(screen.getByRole("button", { name: "Open Confirm" }));
    expect(screen.getByRole("dialog")).toBeInTheDocument();
    await user.keyboard("{Escape}");
    expect(screen.getByRole("dialog")).toBeInTheDocument();
  });
});
