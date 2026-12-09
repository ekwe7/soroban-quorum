import { act, renderHook } from "@testing-library/react";
import { createElement, type ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { OperatorAuthProvider, useOperatorAuth } from "../../src/context/OperatorAuthContext";
import {
  createApiClient,
  fetchAllSigningRequests,
  fetchAllSmartAccounts,
} from "../../src/services/api";
import { ApiClientError, normalizeApiError } from "../../src/services/apiErrors";

const VALID_REQUEST_UUID = "550e8400-e29b-41d4-a716-446655440000";
const VALID_ACCOUNT_UUID = "660e8400-e29b-41d4-a716-446655440001";
const VALID_SESSION_UUID = "770e8400-e29b-41d4-a716-446655440002";
const VALID_CONTRACT_ID = `C${"A".repeat(55)}`;
const VALID_FEE_PAYER = `G${"B".repeat(55)}`;
const VALID_HEX_64 = "a".repeat(64);
const VALID_ED25519_SIG_HEX = "b".repeat(128);

function createJsonResponse(payload: unknown, status = 200): Response {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

describe("createApiClient", () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("calls all 14 backend endpoints with expected paths and methods", async () => {
    const fetchMock = vi.fn<typeof fetch>().mockImplementation(async () => createJsonResponse({}));
    const client = createApiClient({
      baseUrl: "http://localhost:3001/",
      fetchImplementation: fetchMock,
    });

    await client.getHealth();
    await client.getReady();
    await client.listSmartAccounts({ limit: 20, offset: 0, search: "treasury" });
    await client.getSmartAccount(VALID_ACCOUNT_UUID);
    await client.registerSmartAccount({
      contractId: VALID_CONTRACT_ID,
      label: "Treasury Vault",
    });
    await client.listSigningRequests({ status: "OPEN", smartAccountId: VALID_ACCOUNT_UUID });
    await client.getSigningRequest(VALID_REQUEST_UUID);
    await client.createSigningRequest({
      smartAccountId: VALID_ACCOUNT_UUID,
      title: "Transfer USDC",
      requiredThreshold: 2,
      contextRuleIds: [0],
      simulatedTransactionXdr: "AAAA",
      participants: [
        {
          signerType: "DELEGATED_G",
          accountAddress: VALID_FEE_PAYER,
        },
      ],
    });
    await client.createSigningSession(VALID_REQUEST_UUID, { createdBy: "alice" });
    await client.submitSignature(VALID_REQUEST_UUID, {
      signerType: "ED25519_EXTERNAL",
      expectedFrozenContextHash: VALID_HEX_64,
      verifierAddress: VALID_CONTRACT_ID,
      publicKeyHex: VALID_HEX_64,
      signatureHex: VALID_ED25519_SIG_HEX,
    });
    await client.assembleAuthorization(VALID_REQUEST_UUID, VALID_SESSION_UUID);
    await client.resimulateTransaction(VALID_REQUEST_UUID, {
      feePayerAddress: VALID_FEE_PAYER,
    });
    await client.submitTransaction(VALID_REQUEST_UUID, {
      channel: "RPC",
      signedTransactionXdr: "AAAA",
    });
    await client.getAuditTrail(VALID_REQUEST_UUID, { limit: 50, offset: 0 });

    expect(fetchMock).toHaveBeenCalledTimes(14);

    const recordedCalls = fetchMock.mock.calls.map(([requestUrl, requestInit]) => ({
      url: String(requestUrl),
      method: requestInit?.method ?? "GET",
    }));

    expect(recordedCalls).toEqual([
      { url: "http://localhost:3001/health", method: "GET" },
      { url: "http://localhost:3001/ready", method: "GET" },
      {
        url: "http://localhost:3001/v1/smart-accounts?limit=20&offset=0&search=treasury",
        method: "GET",
      },
      { url: `http://localhost:3001/v1/smart-accounts/${VALID_ACCOUNT_UUID}`, method: "GET" },
      { url: "http://localhost:3001/v1/smart-accounts", method: "POST" },
      {
        url: `http://localhost:3001/v1/signing-requests?status=OPEN&smartAccountId=${VALID_ACCOUNT_UUID}`,
        method: "GET",
      },
      { url: `http://localhost:3001/v1/signing-requests/${VALID_REQUEST_UUID}`, method: "GET" },
      { url: "http://localhost:3001/v1/signing-requests", method: "POST" },
      {
        url: `http://localhost:3001/v1/signing-requests/${VALID_REQUEST_UUID}/sessions`,
        method: "POST",
      },
      {
        url: `http://localhost:3001/v1/signing-requests/${VALID_REQUEST_UUID}/signatures`,
        method: "POST",
      },
      {
        url: `http://localhost:3001/v1/signing-requests/${VALID_REQUEST_UUID}/assemble`,
        method: "POST",
      },
      {
        url: `http://localhost:3001/v1/signing-requests/${VALID_REQUEST_UUID}/resimulate`,
        method: "POST",
      },
      {
        url: `http://localhost:3001/v1/signing-requests/${VALID_REQUEST_UUID}/submit`,
        method: "POST",
      },
      {
        url: `http://localhost:3001/v1/signing-requests/${VALID_REQUEST_UUID}/audit?limit=50&offset=0`,
        method: "GET",
      },
    ]);
  });

  it("attaches Authorization Bearer and x-quorum-actor headers only when credentials exist", async () => {
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockImplementation(async () => createJsonResponse({ status: "ok" }));
    let currentCredentials: { token: string | null; actorLabel?: string } = {
      token: null,
      actorLabel: "",
    };

    const client = createApiClient({
      baseUrl: "http://localhost:3001",
      fetchImplementation: fetchMock,
      getCredentials: () => currentCredentials,
    });

    await client.getHealth();
    const unauthenticatedHeaders = fetchMock.mock.calls[0]?.[1]?.headers as Record<string, string>;
    expect(unauthenticatedHeaders["Authorization"]).toBeUndefined();
    expect(unauthenticatedHeaders["x-quorum-actor"]).toBeUndefined();

    currentCredentials = { token: "secret-operator-token", actorLabel: "alice@treasury" };
    await client.getHealth();
    const authenticatedHeaders = fetchMock.mock.calls[1]?.[1]?.headers as Record<string, string>;
    expect(authenticatedHeaders["Authorization"]).toBe("Bearer secret-operator-token");
    expect(authenticatedHeaders["x-quorum-actor"]).toBe("alice@treasury");
  });

  it("fails fast client-side on non-UUID route IDs without calling fetch", async () => {
    const fetchMock = vi.fn<typeof fetch>();
    const client = createApiClient({
      baseUrl: "http://localhost:3001",
      fetchImplementation: fetchMock,
    });

    await expect(client.getSmartAccount("not-a-uuid")).rejects.toMatchObject({
      status: 400,
      code: "VALIDATION_ERROR",
    });
    await expect(client.getSigningRequest("bad-id")).rejects.toBeInstanceOf(ApiClientError);
    await expect(client.getAuditTrail("bad-id")).rejects.toMatchObject({ status: 400 });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("applies a 60s timeout for /submit without aborting at 45s", async () => {
    vi.useFakeTimers();

    const fetchMock = vi.fn<typeof fetch>((_url, init) => {
      return new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener("abort", () => {
          const abortError = new Error("The operation was aborted.");
          abortError.name = "AbortError";
          reject(abortError);
        });
      });
    });

    const client = createApiClient({
      baseUrl: "http://localhost:3001",
      fetchImplementation: fetchMock,
    });

    const submitPromise = client.submitTransaction(VALID_REQUEST_UUID, {
      channel: "RELAYER",
    });

    let settledEarly = false;
    void submitPromise.catch(() => {
      settledEarly = true;
    });

    await vi.advanceTimersByTimeAsync(45_000);
    expect(settledEarly).toBe(false);

    const rejectionExpectation = expect(submitPromise).rejects.toMatchObject({
      status: 0,
      code: "TIMEOUT",
      isTimeout: true,
    });
    await vi.advanceTimersByTimeAsync(15_000);
    await rejectionExpectation;
  });

  it("maps HTML 502 gateway errors without throwing SyntaxError", async () => {
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(
      new Response("<html><body>502 Bad Gateway</body></html>", {
        status: 502,
        headers: { "Content-Type": "text/html" },
      }),
    );

    const client = createApiClient({
      baseUrl: "http://localhost:3001",
      fetchImplementation: fetchMock,
    });

    try {
      await client.getReady();
      expect.unreachable("Expected ApiClientError");
    } catch (caughtError) {
      expect(caughtError).toBeInstanceOf(ApiClientError);
      expect(caughtError).toMatchObject({
        status: 502,
        code: "BAD_GATEWAY",
      });
      expect(normalizeApiError(caughtError).recoveryAction).toBe("RETRY");
    }
  });

  it("parses 401/409/410/422 API errors, triggers onUnauthorized on 401, and normalizes recovery actions", async () => {
    const onUnauthorized = vi.fn();
    const errorResponses = [
      {
        status: 401,
        code: "UNAUTHORIZED",
        message: "Bearer token required",
        action: "AUTH_PROMPT",
      },
      {
        status: 409,
        code: "CONFLICT",
        message: "Submission already in progress",
        action: "RELOAD",
      },
      { status: 410, code: "EXPIRED_AUTHORIZATION", message: "Expired", action: "CLONE_EXPIRED" },
      {
        status: 422,
        code: "AUTHORIZATION_INTEGRITY_ERROR",
        message: "Frozen context mismatch",
        action: "CHECK_AUDIT",
      },
    ] as const;

    for (const scenario of errorResponses) {
      const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(
        createJsonResponse(
          {
            error: {
              code: scenario.code,
              message: scenario.message,
              details: { reason: "test" },
            },
          },
          scenario.status,
        ),
      );
      const client = createApiClient({
        baseUrl: "http://localhost:3001",
        fetchImplementation: fetchMock,
        onUnauthorized,
      });

      try {
        await client.getSigningRequest(VALID_REQUEST_UUID);
        expect.unreachable(`Expected status ${scenario.status} error`);
      } catch (caughtError) {
        expect(caughtError).toBeInstanceOf(ApiClientError);
        const normalized = normalizeApiError(caughtError);
        expect(normalized.status).toBe(scenario.status);
        expect(normalized.code).toBe(scenario.code);
        expect(normalized.recoveryAction).toBe(scenario.action);
      }
    }

    expect(onUnauthorized).toHaveBeenCalledTimes(1);
    expect(normalizeApiError(new TypeError("Failed to fetch"))).toMatchObject({
      code: "NETWORK_ERROR",
      isNetworkError: true,
      recoveryAction: "RETRY",
    });
  });

  it("wires GET /v1/smart-accounts/:id?inspectWasm=true and global GET /v1/audit with entityId UUID guard", async () => {
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        createJsonResponse({
          id: VALID_ACCOUNT_UUID,
          networkPassphrase: "Test SDF Network ; September 2015",
          contractId: "CAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAD2KM",
          label: "Treasury",
          currentWasmHash: "a".repeat(64),
          authDigestScheme: "preimage-v1",
          schemeOverride: false,
          createdAt: "2026-12-07T00:00:00.000Z",
          updatedAt: "2026-12-07T00:00:00.000Z",
          requestCounts: { open: 1, ready: 0, submitted: 0 },
          wasmInspection: {
            liveWasmHash: "b".repeat(64),
            inferredScheme: null,
            driftDetected: true,
            evaluation: {
              shouldUpdateAccount: true,
              isInitialWasmBaseline: false,
              wasmHashChanged: true,
              knownSchemeChanged: false,
              upgradedToUnknownWasm: true,
              overrideRequiresReconfirmation: false,
              shouldInvalidateOpenRequests: true,
              invalidationReason: "UNKNOWN_WASM_UPGRADE",
              nextAuthDigestScheme: "preimage-v1",
            },
          },
        }),
      )
      .mockResolvedValueOnce(
        createJsonResponse({
          chainIntegrity: { valid: true },
          chainValid: true,
          total: 1,
          limit: 20,
          offset: 0,
          events: [],
        }),
      );

    const client = createApiClient({
      baseUrl: "http://localhost:3001",
      fetchImplementation: fetchMock,
    });

    const accountDetail = await client.getSmartAccount(VALID_ACCOUNT_UUID, { inspectWasm: true });
    expect(accountDetail.requestCounts).toEqual({ open: 1, ready: 0, submitted: 0 });
    expect(accountDetail.wasmInspection?.driftDetected).toBe(true);
    expect(String(fetchMock.mock.calls[0]?.[0])).toBe(
      `http://localhost:3001/v1/smart-accounts/${VALID_ACCOUNT_UUID}?inspectWasm=true`,
    );

    const auditFeed = await client.listAuditEvents({
      entityType: "SMART_ACCOUNT",
      entityId: VALID_ACCOUNT_UUID,
      limit: 20,
      offset: 0,
    });
    expect(auditFeed.chainValid).toBe(true);
    expect(String(fetchMock.mock.calls[1]?.[0])).toBe(
      `http://localhost:3001/v1/audit?entityType=SMART_ACCOUNT&entityId=${VALID_ACCOUNT_UUID}&limit=20&offset=0`,
    );

    await expect(client.listAuditEvents({ entityId: "not-a-uuid" })).rejects.toMatchObject({
      status: 400,
      code: "VALIDATION_ERROR",
    });
  });
});

describe("OperatorAuthContext", () => {
  it("keeps credentials strictly in memory without touching localStorage or sessionStorage", () => {
    const localStorageSetSpy = vi.spyOn(Storage.prototype, "setItem");
    const wrapper = ({ children }: { children: ReactNode }) =>
      createElement(OperatorAuthProvider, null, children);

    const { result } = renderHook(() => useOperatorAuth(), { wrapper });

    expect(result.current.token).toBeNull();
    expect(result.current.isAuthenticated).toBe(false);

    act(() => {
      result.current.onUnauthorized();
    });
    expect(result.current.isAuthModalOpen).toBe(true);

    act(() => {
      result.current.setCredentials("in-memory-token", "ops-lead");
    });
    expect(result.current.token).toBe("in-memory-token");
    expect(result.current.actorLabel).toBe("ops-lead");
    expect(result.current.isAuthenticated).toBe(true);
    expect(result.current.isAuthModalOpen).toBe(false);

    act(() => {
      result.current.clearCredentials();
    });
    expect(result.current.token).toBeNull();
    expect(result.current.actorLabel).toBe("operator");
    expect(localStorageSetSpy).not.toHaveBeenCalled();
  });

  it("retrieves smart accounts with valid pagination and rejects invalid pagination bounds", async () => {
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(
      createJsonResponse({
        accounts: [
          {
            id: VALID_ACCOUNT_UUID,
            networkPassphrase: "Test SDF Network ; September 2015",
            contractId: VALID_CONTRACT_ID,
            label: "Treasury Vault",
            currentWasmHash: VALID_HEX_64,
            authDigestScheme: "preimage-v1",
            schemeOverride: false,
            createdAt: "2026-12-01T00:00:00.000Z",
            updatedAt: "2026-12-01T00:00:00.000Z",
          },
        ],
        total: 1,
        limit: 100,
        offset: 0,
      }),
    );

    const client = createApiClient({
      baseUrl: "http://localhost:3001",
      fetchImplementation: fetchMock,
    });

    const response = await client.listSmartAccounts({ limit: 100, offset: 0 });
    expect(response.accounts).toHaveLength(1);
    expect(response.total).toBe(1);
    expect(response.limit).toBe(100);
    expect(fetchMock).toHaveBeenCalledWith(
      "http://localhost:3001/v1/smart-accounts?limit=100&offset=0",
      expect.objectContaining({ method: "GET" }),
    );

    await expect(client.listSmartAccounts({ limit: 200 })).rejects.toMatchObject({
      status: 400,
      code: "VALIDATION_ERROR",
    });
    await expect(client.listSmartAccounts({ limit: 0 })).rejects.toMatchObject({
      status: 400,
      code: "VALIDATION_ERROR",
    });
    await expect(client.listSmartAccounts({ offset: -1 })).rejects.toMatchObject({
      status: 400,
      code: "VALIDATION_ERROR",
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("parses backend 400 VALIDATION_ERROR responses on smart-account queries", async () => {
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(
      createJsonResponse(
        {
          error: {
            code: "VALIDATION_ERROR",
            message: "Invalid smart accounts query parameters",
            details: { issues: [{ path: ["limit"], message: "Too big" }] },
          },
        },
        400,
      ),
    );

    const client = createApiClient({
      baseUrl: "http://localhost:3001",
      fetchImplementation: fetchMock,
    });

    await expect(client.listSmartAccounts({ limit: 50 })).rejects.toMatchObject({
      status: 400,
      code: "VALIDATION_ERROR",
      message: "Invalid smart accounts query parameters",
    });
  });

  it("serializes optional fullVerify on audit endpoints and preserves default omission", async () => {
    const fetchMock = vi.fn<typeof fetch>().mockImplementation(async () => createJsonResponse({}));
    const client = createApiClient({
      baseUrl: "http://localhost:3001",
      fetchImplementation: fetchMock,
    });

    await client.getAuditTrail(VALID_REQUEST_UUID, { limit: 50, offset: 0 });
    await client.getAuditTrail(VALID_REQUEST_UUID, { limit: 50, offset: 0, fullVerify: true });
    await client.listAuditEvents({ limit: 25, offset: 0 });
    await client.listAuditEvents({ limit: 25, offset: 0, fullVerify: true });

    expect(fetchMock).toHaveBeenNthCalledWith(
      1,
      `http://localhost:3001/v1/signing-requests/${VALID_REQUEST_UUID}/audit?limit=50&offset=0`,
      expect.objectContaining({ method: "GET" }),
    );
    expect(fetchMock).toHaveBeenNthCalledWith(
      2,
      `http://localhost:3001/v1/signing-requests/${VALID_REQUEST_UUID}/audit?limit=50&offset=0&fullVerify=true`,
      expect.objectContaining({ method: "GET" }),
    );
    expect(fetchMock).toHaveBeenNthCalledWith(
      3,
      "http://localhost:3001/v1/audit?limit=25&offset=0",
      expect.objectContaining({ method: "GET" }),
    );
    expect(fetchMock).toHaveBeenNthCalledWith(
      4,
      "http://localhost:3001/v1/audit?limit=25&offset=0&fullVerify=true",
      expect.objectContaining({ method: "GET" }),
    );
  });

  it("fetchAllSmartAccounts paginates across pages until total is reached", async () => {
    const pageOne = Array.from({ length: 100 }, (_, index) => ({
      id: `550e8400-e29b-41d4-a716-${String(index).padStart(12, "0")}`,
      networkPassphrase: "Test SDF Network ; September 2015",
      contractId: VALID_CONTRACT_ID,
      label: `Account ${index + 1}`,
      currentWasmHash: VALID_HEX_64,
      authDigestScheme: "preimage-v1" as const,
      schemeOverride: false,
      createdAt: "2026-12-01T00:00:00.000Z",
      updatedAt: "2026-12-01T00:00:00.000Z",
    }));
    const pageTwo = [
      {
        ...pageOne[0],
        id: VALID_ACCOUNT_UUID,
        label: "Account 101",
      },
    ];

    const fetchPage = vi
      .fn()
      .mockResolvedValueOnce({ accounts: pageOne, total: 101 })
      .mockResolvedValueOnce({ accounts: pageTwo, total: 101 });

    const allAccounts = await fetchAllSmartAccounts(fetchPage);
    expect(allAccounts).toHaveLength(101);
    expect(fetchPage).toHaveBeenNthCalledWith(1, { limit: 100, offset: 0 });
    expect(fetchPage).toHaveBeenNthCalledWith(2, { limit: 100, offset: 100 });
  });

  it("returns exact backend DTO shapes for createSigningSession, closeSigningSession, and RELAYER submitTransaction with null txHash", async () => {
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        createJsonResponse(
          {
            sessionId: VALID_SESSION_UUID,
            request: {
              id: VALID_REQUEST_UUID,
              status: "OPEN",
            },
          },
          201,
        ),
      )
      .mockResolvedValueOnce(
        createJsonResponse({
          sessionId: VALID_SESSION_UUID,
          signingRequestId: VALID_REQUEST_UUID,
          status: "CLOSED",
          closedAt: "2026-12-09T12:00:00.000Z",
        }),
      )
      .mockResolvedValueOnce(
        createJsonResponse(
          {
            attemptId: "attempt-relayer-1",
            txHash: null,
            relayerTransactionId: "relayer-tx-123",
            status: "SUBMITTED",
            ledgerNumber: null,
          },
          202,
        ),
      );

    const client = createApiClient({
      baseUrl: "http://localhost:3001",
      fetchImplementation: fetchMock,
    });

    const created = await client.createSigningSession(VALID_REQUEST_UUID, {});
    expect(created.sessionId).toBe(VALID_SESSION_UUID);
    expect(created.request.id).toBe(VALID_REQUEST_UUID);

    const closed = await client.closeSigningSession(VALID_REQUEST_UUID, VALID_SESSION_UUID, {
      reason: "Done",
    });
    expect(closed).toEqual({
      sessionId: VALID_SESSION_UUID,
      signingRequestId: VALID_REQUEST_UUID,
      status: "CLOSED",
      closedAt: "2026-12-09T12:00:00.000Z",
    });

    const submitted = await client.submitTransaction(VALID_REQUEST_UUID, {
      channel: "RELAYER",
      sessionId: VALID_SESSION_UUID,
    });
    expect(submitted).toEqual({
      attemptId: "attempt-relayer-1",
      txHash: null,
      relayerTransactionId: "relayer-tx-123",
      status: "SUBMITTED",
      ledgerNumber: null,
    });
  });

  it("fetchAllSigningRequests paginates zero-based offsets across pages and forwards smartAccountId", async () => {
    const pageOne = Array.from({ length: 100 }, (_, index) => ({
      id: `550e8400-e29b-41d4-a716-${String(index).padStart(12, "0")}`,
      smartAccountId: VALID_ACCOUNT_UUID,
      smartAccountContractId: VALID_CONTRACT_ID,
      title: `Request ${index + 1}`,
      status: "OPEN" as const,
      requiredThreshold: 2,
      verifiedSignatureCount: 1,
      minExpirationLedger: 1200 + index,
      isWalletMutation: false,
      frozenContextHash: VALID_HEX_64,
      createdAt: "2026-12-01T00:00:00.000Z",
      updatedAt: "2026-12-01T00:00:00.000Z",
    }));
    const pageTwo = [
      {
        ...pageOne[0],
        id: VALID_REQUEST_UUID,
        title: "Request 101",
      },
    ];

    const fetchPage = vi
      .fn()
      .mockResolvedValueOnce({ requests: pageOne, total: 101 })
      .mockResolvedValueOnce({ requests: pageTwo, total: 101 });

    const allRequests = await fetchAllSigningRequests(fetchPage, {
      smartAccountId: VALID_ACCOUNT_UUID,
    });
    expect(allRequests).toHaveLength(101);
    expect(fetchPage).toHaveBeenNthCalledWith(1, {
      smartAccountId: VALID_ACCOUNT_UUID,
      limit: 100,
      offset: 0,
    });
    expect(fetchPage).toHaveBeenNthCalledWith(2, {
      smartAccountId: VALID_ACCOUNT_UUID,
      limit: 100,
      offset: 100,
    });

    const emptyPage = vi.fn().mockResolvedValueOnce({ requests: [], total: 0 });
    await expect(fetchAllSigningRequests(emptyPage)).resolves.toEqual([]);
  });

  it("fetches GET /v1/metrics with operator Bearer auth and JSON Accept header", async () => {
    const snapshot = {
      timestamp: "2026-12-09T18:30:00.000Z",
      counters: {
        relayer_submission_accepted_total: 10,
        relayer_submission_ambiguous_total: 1,
        relayer_submission_rejected_total: 0,
        relayer_submission_recovered_total: 1,
        relayer_duplicate_conflict_total: 0,
        relayer_rate_limited_total: 0,
        relayer_retry_scheduled_total: 2,
        relayer_retry_delayed_total: 1,
        relayer_retry_cap_reached_total: 0,
        relayer_idempotency_gone_total: 0,
        relayer_reconciliation_success_total: 9,
        relayer_reconciliation_failure_total: 0,
        relayer_worker_lease_acquired_total: 12,
        relayer_worker_claim_conflict_total: 0,
        relayer_worker_lease_expired_takeover_total: 0,
        relayer_worker_tick_error_total: 0,
      },
      gauges: {
        relayer_attempts_submitted_gauge: 2,
        relayer_attempts_timeout_gauge: 0,
        relayer_attempts_active_lease_gauge: 1,
        relayer_attempts_expired_lease_gauge: 0,
        relayer_attempts_scheduled_backoff_gauge: 1,
        relayer_attempts_idempotency_gone_gauge: 0,
      },
    };

    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(createJsonResponse(snapshot))
      .mockResolvedValueOnce(
        createJsonResponse({ error: { code: "FORBIDDEN", message: "Forbidden" } }, 403),
      );

    const client = createApiClient({
      baseUrl: "http://localhost:3001",
      getCredentials: () => ({ token: "op-secret", actorLabel: "ops" }),
      fetchImplementation: fetchMock,
    });

    const result = await client.getOperationalMetrics();
    expect(result).toEqual(snapshot);
    expect(fetchMock).toHaveBeenNthCalledWith(
      1,
      "http://localhost:3001/v1/metrics",
      expect.objectContaining({
        method: "GET",
        headers: expect.objectContaining({
          Accept: "application/json",
          Authorization: "Bearer op-secret",
        }),
      }),
    );

    await expect(client.getOperationalMetrics()).rejects.toMatchObject({
      status: 403,
      code: "FORBIDDEN",
    });
  });
});
