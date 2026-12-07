import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { NodeStatusProvider, type NodeStatusClient } from "../../src/context/NodeStatusContext";
import { OperatorAuthProvider } from "../../src/context/OperatorAuthContext";
import { SettingsPage, type SettingsClient } from "../../src/pages/SettingsPage";
import type { PublicRuntimeConfigDto } from "../../src/types/api";

function buildPublicConfig(
  overrides: Partial<PublicRuntimeConfigDto> = {},
): PublicRuntimeConfigDto {
  return {
    networkPassphrase: "Test SDF Network ; September 2015",
    sorobanRpcUrl: "https://soroban-testnet.stellar.org",
    webauthnRpId: "quorum.example.com",
    authExpirationMinBufferLedgers: 120,
    relayerConfigured: true,
    authRequired: true,
    ...overrides,
  };
}

function renderSettingsPage({
  configClient,
  readinessClient,
}: {
  configClient?: SettingsClient;
  readinessClient?: NodeStatusClient;
} = {}) {
  const resolvedConfigClient: SettingsClient = configClient ?? {
    getPublicConfig: vi.fn().mockResolvedValue(buildPublicConfig()),
  };
  const resolvedReadinessClient: NodeStatusClient = readinessClient ?? {
    getReady: vi.fn().mockResolvedValue({
      status: "ready",
      database: "ok",
      rpcLatestLedger: 4500,
    }),
  };

  render(
    <MemoryRouter>
      <OperatorAuthProvider>
        <NodeStatusProvider readinessClient={resolvedReadinessClient}>
          <SettingsPage client={resolvedConfigClient} />
        </NodeStatusProvider>
      </OperatorAuthProvider>
    </MemoryRouter>,
  );

  return { resolvedConfigClient, resolvedReadinessClient };
}

describe("SettingsPage", () => {
  beforeEach(() => {
    window.localStorage.clear();
  });

  it("renders all 6 /v1/config fields in a strictly read-only section", async () => {
    renderSettingsPage();

    expect(
      await screen.findByText("Test SDF Network ; September 2015"),
    ).toBeInTheDocument();
    expect(screen.getByText("https://soroban-testnet.stellar.org")).toBeInTheDocument();
    expect(screen.getByText("quorum.example.com")).toBeInTheDocument();
    expect(screen.getByText("120 ledgers")).toBeInTheDocument();
    expect(screen.getByText("Configured")).toBeInTheDocument();
    expect(screen.getByText("Bearer Auth Enforced")).toBeInTheDocument();

    const runtimeSection = screen.getByRole("region", {
      name: "Coordinator Runtime Configuration",
    });
    expect(within(runtimeSection).queryAllByRole("textbox")).toHaveLength(0);
    expect(within(runtimeSection).queryAllByRole("combobox")).toHaveLength(0);
    expect(within(runtimeSection).queryAllByRole("checkbox")).toHaveLength(0);
  });

  it("re-checks node readiness when Re-check Readiness is clicked", async () => {
    const user = userEvent.setup();
    const getReadyMock = vi
      .fn()
      .mockResolvedValueOnce({ status: "ready", database: "ok", rpcLatestLedger: 4500 })
      .mockResolvedValueOnce({ status: "ready", database: "ok", rpcLatestLedger: 4512 });

    renderSettingsPage({
      readinessClient: { getReady: getReadyMock },
    });

    expect(await screen.findByText("#4500")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: /Re-check Readiness/i }));

    await waitFor(() => {
      expect(getReadyMock).toHaveBeenCalledTimes(2);
    });
    expect(await screen.findByText("#4512")).toBeInTheDocument();
  });

  it("sets and clears operator credentials strictly in memory without touching localStorage", async () => {
    const user = userEvent.setup();
    renderSettingsPage();

    await screen.findByText("No Token Set");

    const tokenInput = screen.getByLabelText("Operator Bearer Token");
    expect(tokenInput).toHaveAttribute("type", "password");

    const actorInput = screen.getByLabelText(/Actor Label/i);
    await user.clear(actorInput);
    await user.type(actorInput, "alice-ops");
    await user.type(tokenInput, "secret-operator-token");

    await user.click(screen.getByRole("button", { name: "Save Session Credentials" }));

    expect(await screen.findByText("Active (alice-ops)")).toBeInTheDocument();
    expect(window.localStorage.length).toBe(0);

    await user.click(screen.getByRole("button", { name: "Clear Credentials" }));

    expect(await screen.findByText("No Token Set")).toBeInTheDocument();
    expect(window.localStorage.length).toBe(0);
  });
});
