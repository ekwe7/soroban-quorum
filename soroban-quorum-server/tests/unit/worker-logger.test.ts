import { PassThrough } from "node:stream";
import Fastify from "fastify";
import { describe, expect, it } from "vitest";
import { createWorkerLogger, LOG_REDACT_PATHS } from "../../src/worker.js";

describe("Worker and API Pino logger redaction", () => {
  it("redacts top-level, deeply nested, array, error-response, and WebAuthn sensitive fields while preserving diagnostics", () => {
    const stream = new PassThrough();
    const chunks: string[] = [];
    stream.on("data", (chunk: Buffer) => {
      chunks.push(chunk.toString("utf8"));
    });

    const logger = createWorkerLogger("info", stream);
    logger.info(
      {
        expiredCount: 2,
        reconciledCount: 1,
        requestId: "req-diagnostic-123",
        signatureSummary: "ed25519-count-2",
        token: "top-secret-bearer-token",
        apiKey: "top-secret-api-key",
        password: "top-secret-db-password",
        privateKey: "top-secret-ed25519-key",
        databaseUrl: "postgresql://quorum:supersecret@postgres:5432/soroban_quorum",
        deep: {
          nested: {
            token: "deep-nested-secret-token",
            apiKey: "deep-nested-api-key",
            level3: {
              secret: "level3-nested-secret",
            },
          },
        },
        items: [
          { label: "safe-item-label", token: "array-secret-token", apiKey: "array-secret-key" },
        ],
        req: {
          headers: {
            authorization: "Bearer operator-secret-123",
            cookie: "session=secret-cookie",
            "x-api-key": "req-x-api-key-secret",
          },
        },
        res: {
          headers: {
            "set-cookie": "sid=secret-set-cookie",
          },
        },
        err: {
          message: "Upstream error",
          response: {
            headers: {
              authorization: "Bearer err-response-secret-auth",
              "x-api-key": "err-response-x-api-key",
            },
          },
        },
        relayer: {
          relayerApiKey: "oz-relayer-secret-key",
          relayerAuth: "Bearer oz-auth",
        },
        webauthn: {
          signature: "webauthn-assertion-signature-bytes",
          clientDataJSON: "webauthn-client-data-json",
          authenticatorData: "webauthn-authenticator-data",
        },
        walletPayload: {
          signatureHex: "ab".repeat(64),
          signedAuthEntryXdr: "AAAAAQAAAA==",
          signedTransactionXdr: "AAAAAgAAAA==",
        },
      },
      "Diagnostic worker event",
    );

    const serialized = chunks.join("");
    const parsed = JSON.parse(serialized.trim()) as Record<string, unknown>;

    expect(parsed.msg).toBe("Diagnostic worker event");
    expect(parsed.expiredCount).toBe(2);
    expect(parsed.reconciledCount).toBe(1);
    expect(parsed.requestId).toBe("req-diagnostic-123");
    expect(parsed.signatureSummary).toBe("ed25519-count-2");

    for (const secretValue of [
      "top-secret-bearer-token",
      "top-secret-api-key",
      "top-secret-db-password",
      "top-secret-ed25519-key",
      "supersecret",
      "deep-nested-secret-token",
      "deep-nested-api-key",
      "level3-nested-secret",
      "array-secret-token",
      "array-secret-key",
      "operator-secret-123",
      "secret-cookie",
      "req-x-api-key-secret",
      "secret-set-cookie",
      "err-response-secret-auth",
      "err-response-x-api-key",
      "oz-relayer-secret-key",
      "Bearer oz-auth",
      "webauthn-assertion-signature-bytes",
      "webauthn-client-data-json",
      "webauthn-authenticator-data",
      "ab".repeat(64),
      "AAAAAQAAAA==",
      "AAAAAgAAAA==",
    ]) {
      expect(serialized).not.toContain(secretValue);
    }

    expect(parsed.token).toBe("[Redacted]");
    expect(((parsed.deep as Record<string, unknown>).nested as Record<string, unknown>).token).toBe(
      "[Redacted]",
    );
    expect(((parsed.items as Array<Record<string, unknown>>)[0] ?? {}).label).toBe(
      "safe-item-label",
    );
    expect(((parsed.items as Array<Record<string, unknown>>)[0] ?? {}).token).toBe("[Redacted]");
    expect((parsed.webauthn as Record<string, unknown>).signature).toBe("[Redacted]");
    expect((parsed.webauthn as Record<string, unknown>).clientDataJSON).toBe("[Redacted]");
    expect((parsed.webauthn as Record<string, unknown>).authenticatorData).toBe("[Redacted]");
  });

  it("initializes Fastify logger cleanly with shared LOG_REDACT_PATHS", async () => {
    const stream = new PassThrough();
    const chunks: string[] = [];
    stream.on("data", (chunk: Buffer) => {
      chunks.push(chunk.toString("utf8"));
    });

    const app = Fastify({
      logger: {
        level: "info",
        redact: LOG_REDACT_PATHS,
        stream,
      },
    });
    app.log.info(
      {
        err: { response: { headers: { authorization: "Bearer fastify-leak-test" } } },
        webauthn: { signature: "fastify-webauthn-sig" },
      },
      "Fastify redaction check",
    );
    await app.close();

    const serialized = chunks.join("");
    expect(serialized).not.toContain("fastify-leak-test");
    expect(serialized).not.toContain("fastify-webauthn-sig");
  });
});
