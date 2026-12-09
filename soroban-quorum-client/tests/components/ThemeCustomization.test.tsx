import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router-dom";
import { describe, expect, it, vi } from "vitest";
import { LedgerStatusBar } from "../../src/components/layout/LedgerStatusBar";
import { NodeStatusProvider } from "../../src/context/NodeStatusContext";
import { OperatorAuthProvider } from "../../src/context/OperatorAuthContext";
import { ThemeProvider } from "../../src/context/ThemeContext";

describe("Theme Toggle", () => {
  it("defaults to light mode and toggles Light and Dark mode from the top-right LedgerStatusBar icon button", async () => {
    const user = userEvent.setup();
    render(
      <MemoryRouter>
        <ThemeProvider>
          <OperatorAuthProvider>
            <NodeStatusProvider
              readinessClient={{
                getReady: vi.fn().mockResolvedValue({
                  status: "ready",
                  database: "ok",
                  rpcLatestLedger: 1000,
                }),
              }}
            >
              <LedgerStatusBar isMobileNavigationOpen={false} onToggleMobileNavigation={vi.fn()} />
            </NodeStatusProvider>
          </OperatorAuthProvider>
        </ThemeProvider>
      </MemoryRouter>,
    );

    expect(document.documentElement.getAttribute("data-theme")).toBe("light");
    expect(window.localStorage.length).toBe(0);

    await user.click(screen.getByRole("button", { name: "Switch to dark mode" }));
    expect(document.documentElement.getAttribute("data-theme")).toBe("dark");

    await user.click(screen.getByRole("button", { name: "Switch to light mode" }));
    expect(document.documentElement.getAttribute("data-theme")).toBe("light");
    expect(window.localStorage.length).toBe(0);
  });

  it("renders an accessible icon-only mobile navigation toggle button instead of text", async () => {
    const user = userEvent.setup();
    const handleToggleMobileNavigation = vi.fn();

    render(
      <MemoryRouter>
        <ThemeProvider>
          <OperatorAuthProvider>
            <NodeStatusProvider
              readinessClient={{
                getReady: vi.fn().mockResolvedValue({
                  status: "ready",
                  database: "ok",
                  rpcLatestLedger: 1000,
                }),
              }}
            >
              <LedgerStatusBar
                isMobileNavigationOpen={false}
                onToggleMobileNavigation={handleToggleMobileNavigation}
              />
            </NodeStatusProvider>
          </OperatorAuthProvider>
        </ThemeProvider>
      </MemoryRouter>,
    );

    const toggleButton = screen.getByRole("button", { name: "Toggle navigation menu" });
    expect(toggleButton.textContent).toBe("");
    expect(toggleButton.querySelector("svg")).not.toBeNull();

    await user.click(toggleButton);
    expect(handleToggleMobileNavigation).toHaveBeenCalledTimes(1);
  });
});
