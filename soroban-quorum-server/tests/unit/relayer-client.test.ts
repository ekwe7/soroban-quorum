import { afterEach, describe, expect, it } from "vitest";
import {
  mapRelayerStatus,
  OpenZeppelinRelayerClient,
} from "../../src/integrations/openzeppelin/index.js";
import { BlockchainSubmissionError, ValidationError } from "../../src/shared/errors.js";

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
        url: "https://relayer.example.test",
        relayerId: "stellar-testnet-1",
        apiKey: "secret-relayer-key",
      });

      const result = await client.submitSponsored({
        func: "AAAA_FUNC",
        auth: ["AAAA_AUTH_1"],
      });

      expect(capturedUrl).toBe(
        "https://relayer.example.test/api/v1/relayers/stellar-testnet-1/transactions",
      );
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
        BlockchainSubmissionError,
      );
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
});
