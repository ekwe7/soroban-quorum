import { afterEach, describe, expect, it } from "vitest";
import {
  mapRelayerStatus,
  MAX_RETRY_AFTER_MS,
  OpenZeppelinRelayerClient,
  parseRetryAfterMs,
  RelayerSubmissionError,
} from "../../src/integrations/openzeppelin/index.js";
import { ValidationError } from "../../src/shared/errors.js";
import {
  computeBackoffDelayMs,
  computeEffectiveRetryDelayMs,
  INITIAL_RETRY_DELAY_MS,
  MAX_RETRY_DELAY_MS,
  RETRY_BUDGET_WARN_THRESHOLD,
} from "../../src/workers/retry-schedule.js";

describe("OpenZeppelinRelayerClient API contract & status mapping (PR-R2)", () => {
  const originalFetch = globalThis.fetch;

  afterEach(() => {
    globalThis.fetch = originalFetch;
  });

  describe("submitSponsored", () => {
    it("sends Channels { func, auth } payload with Bearer auth and parses data.id + null hash without fabrication", async () => {
      let capturedUrl = "";
      let capturedMethod = "";
      let capturedHeaders: Record<string, string> = {};
      let capturedBody = "";

      globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
        capturedUrl = String(input);
        capturedMethod = init?.method ?? "";
        capturedHeaders = (init?.headers as Record<string, string>) ?? {};
        capturedBody = String(init?.body ?? "");
        return new Response(
          JSON.stringify({
            success: true,
            data: {
              id: "oz-relayer-uuid-001",
              status: "submitted",
            },
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }) as typeof fetch;

      const client = new OpenZeppelinRelayerClient({
        url: "https://channels.example.test/testnet",
        apiKey: "secret-relayer-key",
      });

      const result = await client.submitSponsored({
        func: "AAAA_FUNC",
        auth: ["AAAA_AUTH_1"],
      });

      expect(capturedUrl).toBe("https://channels.example.test/testnet");
      expect(capturedMethod).toBe("POST");
      expect(capturedHeaders.Authorization).toBe("Bearer secret-relayer-key");
      expect(capturedHeaders["Content-Type"]).toBe("application/json");
      expect(JSON.parse(capturedBody)).toEqual({
        func: "AAAA_FUNC",
        auth: ["AAAA_AUTH_1"],
      });
      expect(result).toEqual({
        relayerTransactionId: "oz-relayer-uuid-001",
        txHash: null,
        rawStatus: "submitted",
        status: "PROCESSING",
      });
    });

    it("supports Relayer REST { transaction_xdr, network, fee_bump } payload and parses distinct data.id + data.hash", async () => {
      let capturedBody = "";
      globalThis.fetch = (async (_input: string | URL | Request, init?: RequestInit) => {
        capturedBody = String(init?.body ?? "");
        return new Response(
          JSON.stringify({
            data: {
              id: "oz-rest-id-777",
              hash: "a".repeat(64),
              status: "pending",
            },
          }),
          { status: 201 },
        );
      }) as typeof fetch;

      const client = new OpenZeppelinRelayerClient({
        url: "https://relayer.example.test/api/v1/relayers/my-relayer/transactions/",
      });

      const result = await client.submitSponsored({
        transactionXdr: "AAAA_TX_XDR",
        network: "testnet",
        feeBump: true,
        maxFee: 200_000,
      });

      expect(JSON.parse(capturedBody)).toEqual({
        transaction_xdr: "AAAA_TX_XDR",
        network: "testnet",
        fee_bump: true,
        max_fee: 200_000,
      });
      expect(result).toEqual({
        relayerTransactionId: "oz-rest-id-777",
        txHash: "a".repeat(64),
        rawStatus: "pending",
        status: "PENDING",
      });
    });

    it("rejects responses missing relayer transaction ID even if hash is present", async () => {
      globalThis.fetch = (async () =>
        new Response(JSON.stringify({ data: { hash: "b".repeat(64), status: "submitted" } }), {
          status: 200,
        })) as typeof fetch;

      const client = new OpenZeppelinRelayerClient({
        url: "https://channels.example.test/testnet",
      });

      await expect(client.submitSponsored({ func: "AAAA", auth: [] })).rejects.toThrow(
        "did not include relayer transaction ID",
      );
    });

    it("rejects malformed JSON and schema-invalid responses", async () => {
      const client = new OpenZeppelinRelayerClient({
        url: "https://channels.example.test/testnet",
      });

      globalThis.fetch = (async () => new Response("not-json", { status: 200 })) as typeof fetch;
      await expect(client.submitSponsored({ func: "AAAA", auth: [] })).rejects.toThrow(
        "malformed JSON",
      );

      globalThis.fetch = (async () =>
        new Response(JSON.stringify({ data: { id: 12345 } }), { status: 200 })) as typeof fetch;
      await expect(client.submitSponsored({ func: "AAAA", auth: [] })).rejects.toThrow(
        "malformed submission response",
      );
    });

    it("classifies HTTP 400, 401, 429, 5xx, network errors, and timeouts as BlockchainSubmissionError", async () => {
      const client = new OpenZeppelinRelayerClient({
        url: "https://channels.example.test/testnet",
        timeoutMs: 25,
      });

      globalThis.fetch = (async () =>
        new Response(JSON.stringify({ error: "Invalid XDR" }), { status: 400 })) as typeof fetch;
      await expect(client.submitSponsored({ func: "AAAA", auth: [] })).rejects.toThrow(
        "returned HTTP 400: Invalid XDR",
      );

      globalThis.fetch = (async () => new Response("Denied", { status: 401 })) as typeof fetch;
      await expect(client.submitSponsored({ func: "AAAA", auth: [] })).rejects.toThrow(
        "authentication failed (HTTP 401)",
      );

      globalThis.fetch = (async () =>
        new Response(JSON.stringify({ message: "Slow down" }), { status: 429 })) as typeof fetch;
      await expect(client.submitSponsored({ func: "AAAA", auth: [] })).rejects.toThrow(
        "rate limited (HTTP 429): Slow down",
      );

      globalThis.fetch = (async () =>
        new Response("Upstream down", { status: 502 })) as typeof fetch;
      await expect(client.submitSponsored({ func: "AAAA", auth: [] })).rejects.toThrow(
        "returned HTTP 502: Upstream down",
      );

      globalThis.fetch = (async () => {
        throw new TypeError("fetch failed");
      }) as typeof fetch;
      await expect(client.submitSponsored({ func: "AAAA", auth: [] })).rejects.toThrow(
        "submission failed: fetch failed",
      );

      globalThis.fetch = ((_input: string | URL | Request, init?: RequestInit) =>
        new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener("abort", () => {
            reject(init.signal?.reason ?? new DOMException("Aborted", "TimeoutError"));
          });
        })) as typeof fetch;
      await expect(client.submitSponsored({ func: "AAAA", auth: [] })).rejects.toBeInstanceOf(
        RelayerSubmissionError,
      );
    });

    it("forwards Idempotency-Key & X-Correlation-Id, handles 409 recovery/conflict, 429 Retry-After, and tracks metrics", async () => {
      let capturedHeaders: Record<string, string> = {};
      globalThis.fetch = (async (_input: string | URL | Request, init?: RequestInit) => {
        capturedHeaders = (init?.headers as Record<string, string>) ?? {};
        return new Response(JSON.stringify({ data: { id: "oz-idem-1", status: "pending" } }), {
          status: 200,
        });
      }) as typeof fetch;

      const client = new OpenZeppelinRelayerClient({
        url: "https://channels.example.test/testnet",
        apiKey: "secret-key",
      });

      await client.submitSponsored({
        func: "AAAA",
        auth: [],
        idempotencyKey: "idem-key-123",
        correlationId: "attempt-corr-456",
      });
      expect(capturedHeaders["Idempotency-Key"]).toBe("idem-key-123");
      expect(capturedHeaders["X-Correlation-Id"]).toBe("attempt-corr-456");

      // 409 with existing record recovers relayerTransactionId cleanly
      globalThis.fetch = (async () =>
        new Response(
          JSON.stringify({ data: { id: "oz-existing-409", hash: "f".repeat(64), status: "sent" } }),
          { status: 409 },
        )) as typeof fetch;
      const recovered = await client.submitSponsored({
        func: "AAAA",
        auth: [],
        idempotencyKey: "idem-key-123",
      });
      expect(recovered).toEqual({
        relayerTransactionId: "oz-existing-409",
        txHash: "f".repeat(64),
        rawStatus: "sent",
        status: "PROCESSING",
        duplicateConflict: true,
      });

      // 409 without record throws ambiguous RelayerSubmissionError
      globalThis.fetch = (async () =>
        new Response(JSON.stringify({ error: "Duplicate in flight" }), {
          status: 409,
        })) as typeof fetch;
      try {
        await client.submitSponsored({ func: "AAAA", auth: [], idempotencyKey: "idem-key-123" });
        expect.unreachable("Expected 409 error");
      } catch (err) {
        expect(err).toBeInstanceOf(RelayerSubmissionError);
        expect((err as RelayerSubmissionError).isAmbiguous).toBe(true);
        expect((err as RelayerSubmissionError).httpStatus).toBe(409);
      }

      // 429 with Retry-After throws ambiguous RelayerSubmissionError with retryAfterMs
      globalThis.fetch = (async () =>
        new Response("Rate limit", {
          status: 429,
          headers: { "Retry-After": "12" },
        })) as typeof fetch;
      try {
        await client.submitSponsored({ func: "AAAA", auth: [] });
        expect.unreachable("Expected 429 error");
      } catch (err) {
        expect(err).toBeInstanceOf(RelayerSubmissionError);
        expect((err as RelayerSubmissionError).isAmbiguous).toBe(true);
        expect((err as RelayerSubmissionError).httpStatus).toBe(429);
        expect((err as RelayerSubmissionError).retryAfterMs).toBe(12_000);
      }

      // 400 rejection is NOT ambiguous
      globalThis.fetch = (async () =>
        new Response(JSON.stringify({ error: "Bad XDR" }), { status: 400 })) as typeof fetch;
      try {
        await client.submitSponsored({ func: "AAAA", auth: [] });
        expect.unreachable("Expected 400 error");
      } catch (err) {
        expect(err).toBeInstanceOf(RelayerSubmissionError);
        expect((err as RelayerSubmissionError).isAmbiguous).toBe(false);
      }

      const metrics = client.getMetricsSnapshot();
      expect(metrics.submissionAttempts).toBe(5);
      expect(metrics.submissionAccepted).toBe(2);
      expect(metrics.duplicateConflicts).toBe(2);
      expect(metrics.rateLimitedCount).toBe(1);
      expect(metrics.ambiguousOutcomes).toBe(2);
    });

    it("PR-R4C: guards REST vs Channels payloads, classifies 404 (idempotent vs non-idempotent) and 422, and validates Idempotency-Key", async () => {
      let fetchCalls = 0;
      globalThis.fetch = (async () => {
        fetchCalls += 1;
        return new Response(JSON.stringify({ data: { id: "oz-ok", status: "pending" } }), {
          status: 200,
        });
      }) as typeof fetch;

      // 1. REST client (relayerId set) rejects Channels { func, auth } with zero HTTP requests
      const restClient = new OpenZeppelinRelayerClient({
        url: "https://relayer.example.test",
        relayerId: "stellar-testnet",
      });
      await expect(restClient.submitSponsored({ func: "AAAA", auth: [] })).rejects.toBeInstanceOf(
        ValidationError,
      );
      expect(fetchCalls).toBe(0);

      // REST client accepts { transactionXdr, network }
      await restClient.submitSponsored({ transactionXdr: "AAAA", network: "testnet" });
      expect(fetchCalls).toBe(1);

      // Channels client (relayerId unset) accepts { func, auth }
      const channelsClient = new OpenZeppelinRelayerClient({
        url: "https://channels.example.test/testnet",
      });
      await channelsClient.submitSponsored({ func: "AAAA", auth: [] });
      expect(fetchCalls).toBe(2);

      // 2. Idempotency-Key boundary validation (1..255 visible ASCII) before fetch
      for (const badKey of ["", "   ", "a".repeat(256), "bad\nkey", "non-ascii-é"]) {
        await expect(
          channelsClient.submitSponsored({ func: "AAAA", auth: [], idempotencyKey: badKey }),
        ).rejects.toBeInstanceOf(ValidationError);
      }
      expect(fetchCalls).toBe(2);

      for (const okKey of ["a", "k".repeat(255), "6f1c2a9e-3b6d-4f2e-9c1a-0d7e5b2f8a41"]) {
        await channelsClient.submitSponsored({ func: "AAAA", auth: [], idempotencyKey: okKey });
      }
      expect(fetchCalls).toBe(5);

      // 3. 404 with idempotencyKey is ambiguous; 404 without idempotencyKey is non-ambiguous
      globalThis.fetch = (async () =>
        new Response(JSON.stringify({ error: "Transaction gone" }), {
          status: 404,
        })) as typeof fetch;
      try {
        await channelsClient.submitSponsored({
          func: "AAAA",
          auth: [],
          idempotencyKey: "6f1c2a9e-3b6d-4f2e-9c1a-0d7e5b2f8a41",
        });
        expect.unreachable("Expected 404 error");
      } catch (err) {
        expect(err).toBeInstanceOf(RelayerSubmissionError);
        expect((err as RelayerSubmissionError).isAmbiguous).toBe(true);
        expect((err as RelayerSubmissionError).httpStatus).toBe(404);
      }

      try {
        await channelsClient.submitSponsored({ func: "AAAA", auth: [] });
        expect.unreachable("Expected non-idempotent 404 error");
      } catch (err) {
        expect(err).toBeInstanceOf(RelayerSubmissionError);
        expect((err as RelayerSubmissionError).isAmbiguous).toBe(false);
        expect((err as RelayerSubmissionError).httpStatus).toBe(404);
      }

      // 4. 422 payload mismatch is definitive non-ambiguous rejection
      globalThis.fetch = (async () =>
        new Response(
          JSON.stringify({ error: "Idempotency-Key reused with a different request payload" }),
          { status: 422 },
        )) as typeof fetch;
      try {
        await channelsClient.submitSponsored({
          func: "AAAA",
          auth: [],
          idempotencyKey: "6f1c2a9e-3b6d-4f2e-9c1a-0d7e5b2f8a41",
        });
        expect.unreachable("Expected 422 error");
      } catch (err) {
        expect(err).toBeInstanceOf(RelayerSubmissionError);
        expect((err as RelayerSubmissionError).isAmbiguous).toBe(false);
        expect((err as RelayerSubmissionError).httpStatus).toBe(422);
      }
    });
  });

  describe("getTransactionStatus & mapRelayerStatus", () => {
    it("maps pending, processing (sent/submitted/mined), confirmed, failed/expired/canceled, and unknown statuses accurately", () => {
      expect(mapRelayerStatus("pending")).toEqual({ status: "PENDING", rawStatus: "pending" });
      expect(mapRelayerStatus("sent")).toEqual({ status: "PROCESSING", rawStatus: "sent" });
      expect(mapRelayerStatus("submitted")).toEqual({
        status: "PROCESSING",
        rawStatus: "submitted",
      });
      expect(mapRelayerStatus("mined")).toEqual({ status: "PROCESSING", rawStatus: "mined" });
      expect(mapRelayerStatus("confirmed")).toEqual({
        status: "CONFIRMED",
        rawStatus: "confirmed",
      });
      expect(mapRelayerStatus("failed")).toEqual({ status: "FAILED", rawStatus: "failed" });
      expect(mapRelayerStatus("expired")).toEqual({ status: "FAILED", rawStatus: "expired" });
      expect(mapRelayerStatus("canceled")).toEqual({ status: "FAILED", rawStatus: "canceled" });
      expect(mapRelayerStatus("rejected")).toEqual({ status: "FAILED", rawStatus: "rejected" });
      expect(mapRelayerStatus("custom_relayer_state")).toEqual({
        status: "UNKNOWN",
        rawStatus: "custom_relayer_state",
      });
    });

    it("constructs GET URL with relayerId and handles processing, unknown, expired, 404, 5xx, and malformed responses", async () => {
      const requestedUrls: string[] = [];
      const client = new OpenZeppelinRelayerClient({
        url: "https://relayer.example.test",
        relayerId: "stellar-prod",
        apiKey: "secret-key",
      });

      await expect(client.getTransactionStatus("   ")).rejects.toBeInstanceOf(ValidationError);

      globalThis.fetch = (async (input: string | URL | Request) => {
        requestedUrls.push(String(input));
        return new Response(
          JSON.stringify({
            data: { id: "tx-id/with space", status: "sent", hash: null },
          }),
          { status: 200 },
        );
      }) as typeof fetch;

      const processing = await client.getTransactionStatus("tx-id/with space");
      expect(requestedUrls[0]).toBe(
        "https://relayer.example.test/api/v1/relayers/stellar-prod/transactions/tx-id%2Fwith%20space",
      );
      expect(processing).toEqual({
        status: "PROCESSING",
        rawStatus: "sent",
        txHash: null,
        ledgerNumber: null,
      });

      globalThis.fetch = (async () =>
        new Response(JSON.stringify({ data: { status: "new_beta_state" } }), {
          status: 200,
        })) as typeof fetch;
      await expect(client.getTransactionStatus("id-unknown")).resolves.toEqual({
        status: "UNKNOWN",
        rawStatus: "new_beta_state",
        txHash: null,
        ledgerNumber: null,
      });

      globalThis.fetch = (async () =>
        new Response(
          JSON.stringify({ data: { status: "expired", status_reason: "TTL exceeded" } }),
          { status: 200 },
        )) as typeof fetch;
      await expect(client.getTransactionStatus("id-expired")).resolves.toEqual({
        status: "FAILED",
        rawStatus: "expired",
        txHash: null,
        ledgerNumber: null,
        errorMessage: "TTL exceeded",
      });

      globalThis.fetch = (async () => new Response("Not Found", { status: 404 })) as typeof fetch;
      await expect(client.getTransactionStatus("id-missing")).rejects.toThrow(
        "transaction not found (HTTP 404)",
      );

      globalThis.fetch = (async () => new Response("Bad Gateway", { status: 502 })) as typeof fetch;
      await expect(client.getTransactionStatus("id-502")).resolves.toEqual({
        status: "PENDING",
        rawStatus: "http_502",
        txHash: null,
        ledgerNumber: null,
      });

      globalThis.fetch = (async () => new Response("{bad-json", { status: 200 })) as typeof fetch;
      await expect(client.getTransactionStatus("id-bad-json")).rejects.toThrow("malformed JSON");
    });
  });

  describe("PR-R4D: Retry-After parsing, clamping, and bounded backoff with equal jitter", () => {
    it("parses delta-seconds, HTTP-date, past dates, invalid values, and clamps at 300_000 ms", () => {
      expect(parseRetryAfterMs(null)).toBeUndefined();
      expect(parseRetryAfterMs("")).toBeUndefined();
      expect(parseRetryAfterMs("not-a-date")).toBeUndefined();
      expect(parseRetryAfterMs("-5")).toBeUndefined();
      expect(parseRetryAfterMs("0")).toBe(0);
      expect(parseRetryAfterMs("12")).toBe(12_000);
      expect(parseRetryAfterMs("999999999")).toBe(MAX_RETRY_AFTER_MS);

      const pastDate = new Date(Date.now() - 30_000).toUTCString();
      expect(parseRetryAfterMs(pastDate)).toBe(0);

      const futureDate = new Date(Date.now() + 25_000).toUTCString();
      const parsedFuture = parseRetryAfterMs(futureDate)!;
      expect(parsedFuture).toBeGreaterThanOrEqual(20_000);
      expect(parsedFuture).toBeLessThanOrEqual(26_000);

      const farFutureDate = new Date(Date.now() + 3_600_000).toUTCString();
      expect(parseRetryAfterMs(farFutureDate)).toBe(MAX_RETRY_AFTER_MS);
    });

    it("computes bounded exponential backoff with equal jitter in [base/2, base] and handles invalid retryCount", () => {
      expect(computeBackoffDelayMs(0, () => 0)).toBe(INITIAL_RETRY_DELAY_MS / 2);
      expect(computeBackoffDelayMs(0, () => 1)).toBe(INITIAL_RETRY_DELAY_MS);
      expect(computeBackoffDelayMs(1, () => 0)).toBe(5_000);
      expect(computeBackoffDelayMs(1, () => 1)).toBe(10_000);
      expect(computeBackoffDelayMs(2, () => 1)).toBe(20_000);
      expect(computeBackoffDelayMs(4, () => 1)).toBe(MAX_RETRY_DELAY_MS);
      expect(computeBackoffDelayMs(99, () => 0)).toBe(MAX_RETRY_DELAY_MS / 2);
      expect(computeBackoffDelayMs(-5, () => 1)).toBe(INITIAL_RETRY_DELAY_MS);
      expect(computeBackoffDelayMs(Number.NaN, () => 1)).toBe(INITIAL_RETRY_DELAY_MS);

      const withRetryAfter = computeEffectiveRetryDelayMs({
        retryCount: 0,
        retryAfterMs: 45_000,
        randomFn: () => 0.5,
      });
      expect(withRetryAfter.delayMs).toBe(45_000);
      expect(withRetryAfter.usedRetryAfter).toBe(true);
      expect(withRetryAfter.capReached).toBe(false);

      const capped = computeEffectiveRetryDelayMs({
        retryCount: RETRY_BUDGET_WARN_THRESHOLD,
        retryAfterMs: 900_000,
        randomFn: () => 1,
      });
      expect(capped.delayMs).toBe(MAX_RETRY_AFTER_MS);
      expect(capped.capReached).toBe(true);
    });
  });
});
