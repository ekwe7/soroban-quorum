import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router-dom";
import { describe, expect, it, vi } from "vitest";
import { OperatorAuthModal } from "../../src/components/modals/OperatorAuthModal";
import { OperatorAuthProvider } from "../../src/context/OperatorAuthContext";
import {
  OperationalMetricsPage,
  type OperationalMetricsClient,
} from "../../src/pages/OperationalMetricsPage";
import { ApiClientError } from "../../src/services/apiErrors";
import type { RelayerOperationalMetricsDto } from "../../src/types/api";

function buildMetricsSnapshot(
  overrides: Partial<RelayerOperationalMetricsDto> = {},
): RelayerOperationalMetricsDto {
  return {
    timestamp: "2026-12-09T18:30:00.000Z",
    counters: {
      relayer_submission_accepted_total: 14,
      relayer_submission_ambiguous_total: 2,
      relayer_submission_rejected_total: 1,
      relayer_submission_recovered_total: 3,
      relayer_duplicate_conflict_total: 0,
      relayer_rate_limited_total: 1,
      relayer_retry_scheduled_total: 4,
      relayer_retry_delayed_total: 2,
      relayer_retry_cap_reached_total: 0,
      relayer_idempotency_gone_total: 1,
      relayer_reconciliation_success_total: 12,
      relayer_reconciliation_failure_total: 1,
      relayer_worker_lease_acquired_total: 25,
      relayer_worker_claim_conflict_total: 0,
      relayer_worker_lease_expired_takeover_total: 1,
      relayer_worker_tick_error_total: 0,
    },
    gauges: {
      relayer_attempts_submitted_gauge: 5,
      relayer_attempts_timeout_gauge: 1,
      relayer_attempts_active_lease_gauge: 2,
      relayer_attempts_expired_lease_gauge: 0,
      relayer_attempts_scheduled_backoff_gauge: 3,
      relayer_attempts_idempotency_gone_gauge: 0,
    },
    ...overrides,
  };
}

function buildMetricsClient(
  overrides: Partial<OperationalMetricsClient> = {},
): OperationalMetricsClient {
  return {
    getPublicConfig: vi.fn().mockResolvedValue({
      networkPassphrase: "Test SDF Network ; September 2015",
      sorobanRpcUrl: "https://soroban-testnet.stellar.org",
      webauthnRpId: "localhost",
      authExpirationMinBufferLedgers: 120,
      relayerConfigured: true,
      authRequired: true,
    }),
    getOperationalMetrics: vi.fn().mockResolvedValue(buildMetricsSnapshot()),
    ...overrides,
  };
}

function renderMetricsPage({
  client,
  initialToken = "operator-secret-token",
}: {
  client?: OperationalMetricsClient;
  initialToken?: string | null;
} = {}) {
  const resolvedClient = client ?? buildMetricsClient();
  return render(
    <MemoryRouter initialEntries={["/metrics"]}>
      <OperatorAuthProvider initialToken={initialToken}>
        <OperatorAuthModal />
        <OperationalMetricsPage client={resolvedClient} />
      </OperatorAuthProvider>
    </MemoryRouter>,
  );
}

describe("OperationalMetricsPage", () => {
  it("renders gauges and counters separately from exact backend snapshot", async () => {
    renderMetricsPage();

    expect(await screen.findByText("Current Gauges (Point-in-Time State)")).toBeInTheDocument();
    expect(screen.getByText("Cumulative Counters (Monotonic Totals)")).toBeInTheDocument();
    expect(screen.getByText("relayer_attempts_submitted_gauge")).toBeInTheDocument();
    expect(screen.getByText("relayer_submission_accepted_total")).toBeInTheDocument();
    expect(screen.getByText("relayer_worker_lease_acquired_total")).toBeInTheDocument();
    expect(screen.getByText("(2026-12-09T18:30:00.000Z)")).toBeInTheDocument();
  });

  it("blocks direct unauthenticated access when authRequired is true and loads after configuring token", async () => {
    const user = userEvent.setup();
    const client = buildMetricsClient();

    renderMetricsPage({ client, initialToken: null });

    expect(await screen.findByText("Operator Authentication Required")).toBeInTheDocument();
    expect(client.getOperationalMetrics).not.toHaveBeenCalled();

    await user.click(screen.getByRole("button", { name: "Configure Operator Token" }));
    const tokenInput = await screen.findByLabelText(/Operator Bearer Token/i);
    await user.type(tokenInput, "valid-operator-token");
    await user.click(screen.getByRole("button", { name: /Save Credentials/i }));

    expect(await screen.findByText("Current Gauges (Point-in-Time State)")).toBeInTheDocument();
    expect(client.getOperationalMetrics).toHaveBeenCalledTimes(1);
  });

  it("handles 403 Forbidden without exposing metrics", async () => {
    const client = buildMetricsClient({
      getOperationalMetrics: vi.fn().mockRejectedValue(
        new ApiClientError({
          status: 403,
          code: "FORBIDDEN",
          message: "Operator role required",
        }),
      ),
    });

    renderMetricsPage({ client });

    expect(await screen.findByText("Access Forbidden (403)")).toBeInTheDocument();
    expect(screen.queryByText("Current Gauges (Point-in-Time State)")).not.toBeInTheDocument();
  });

  it("clears stale metrics on refresh failure and recovers on Retry", async () => {
    const user = userEvent.setup();
    const getOperationalMetrics = vi
      .fn()
      .mockResolvedValueOnce(buildMetricsSnapshot())
      .mockRejectedValueOnce(
        new ApiClientError({
          status: 500,
          code: "INTERNAL_ERROR",
          message: "Database query failed",
        }),
      )
      .mockResolvedValueOnce(
        buildMetricsSnapshot({
          timestamp: "2026-12-09T18:35:00.000Z",
        }),
      );

    renderMetricsPage({ client: buildMetricsClient({ getOperationalMetrics }) });

    expect(await screen.findByText("(2026-12-09T18:30:00.000Z)")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Refresh Metrics" }));

    expect(await screen.findByText("Failed to load operational metrics")).toBeInTheDocument();
    expect(screen.queryByText("(2026-12-09T18:30:00.000Z)")).not.toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Retry" }));

    await waitFor(() => {
      expect(screen.getByText("(2026-12-09T18:35:00.000Z)")).toBeInTheDocument();
    });
  });
});
