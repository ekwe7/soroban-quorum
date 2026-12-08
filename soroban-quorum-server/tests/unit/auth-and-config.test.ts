import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import { Address, Keypair, StrKey, xdr } from "@stellar/stellar-sdk";
import { buildApp } from "../../src/app.js";
import {
  loadConfig,
  parseCommaSeparatedList,
  parseTrustProxySetting,
  redactConfigForLogs,
} from "../../src/config/index.js";
import { isWorkerHeartbeatHealthy, writeWorkerHeartbeat } from "../../src/worker.js";
import type { QuorumDb } from "../../src/database/index.js";
import { StellarRpcClient } from "../../src/integrations/stellar/index.js";
import { OpenZeppelinRelayerClient } from "../../src/integrations/openzeppelin/index.js";
import { BlockchainSubmissionError } from "../../src/shared/errors.js";
import {
  extractBearerToken,
  resolveAuthenticatedActorHeader,
  verifyBearerTokenConstantTime,
} from "../../src/middleware/auth.js";
import { buildPublicRuntimeConfig, sanitizePublicRpcUrl } from "../../src/routes/health.js";
import {
  escapeLikePattern,
  getAuditTrailQuerySchema,
  listSigningRequestsQuerySchema,
  listSmartAccountsQuerySchema,
} from "../../src/shared/schemas.js";
import { partitionAuthorizationEntriesByAccount } from "../../src/services/co-signing-service.js";

describe("Operator Auth Configuration & Constant-Time Bearer Helpers", () => {
  it("fails closed in production when neither OPERATOR_API_TOKEN nor ALLOW_UNAUTHENTICATED_PROXY_MODE is set", () => {
    expect(() =>
      loadConfig({
        NODE_ENV: "production",
        DATABASE_URL: "postgresql://quorum:secret@localhost:5437/soroban_quorum",
      }),
    ).toThrow(/NODE_ENV=production requires OPERATOR_API_TOKEN/);
  });

  it("rejects OPERATOR_API_TOKEN shorter than 16 characters", () => {
    expect(() =>
      loadConfig({
        NODE_ENV: "development",
        OPERATOR_API_TOKEN: "too-short-123",
      }),
    ).toThrow(/at least 16 characters/);
  });

  it("allows production startup with a valid OPERATOR_API_TOKEN and never leaks token characters in redactConfigForLogs", () => {
    const secretOperatorToken = "super-secret-quorum-operator-token-2026";
    const loadedConfig = loadConfig({
      NODE_ENV: "production",
      OPERATOR_API_TOKEN: `  ${secretOperatorToken}  `,
    });

    expect(loadedConfig.operatorApiToken).toBe(secretOperatorToken);
    expect(loadedConfig.allowUnauthenticatedProxyMode).toBe(false);

    const redactedLogs = redactConfigForLogs(loadedConfig);
    expect(redactedLogs.operatorAuthConfigured).toBe(true);
    expect(redactedLogs.allowUnauthenticatedProxyMode).toBe(false);
    expect(JSON.stringify(redactedLogs)).not.toContain(secretOperatorToken);
    expect("operatorApiToken" in redactedLogs).toBe(false);
  });

  it("allows production startup when ALLOW_UNAUTHENTICATED_PROXY_MODE=true is explicitly set", () => {
    const loadedConfig = loadConfig({
      NODE_ENV: "production",
      ALLOW_UNAUTHENTICATED_PROXY_MODE: "true",
    });

    expect(loadedConfig.operatorApiToken).toBeUndefined();
    expect(loadedConfig.allowUnauthenticatedProxyMode).toBe(true);

    const redactedLogs = redactConfigForLogs(loadedConfig);
    expect(redactedLogs.operatorAuthConfigured).toBe(false);
    expect(redactedLogs.allowUnauthenticatedProxyMode).toBe(true);
  });

  it("verifies Bearer tokens in constant time and handles mismatched/empty inputs safely", () => {
    const expectedToken = "operator-token-with-sufficient-length";
    expect(verifyBearerTokenConstantTime(expectedToken, expectedToken)).toBe(true);
    expect(verifyBearerTokenConstantTime(expectedToken, "wrong-token")).toBe(false);
    expect(
      verifyBearerTokenConstantTime(expectedToken, "operator-token-with-sufficient-lengtx"),
    ).toBe(false);
    expect(verifyBearerTokenConstantTime(expectedToken, "")).toBe(false);
    expect(verifyBearerTokenConstantTime("", expectedToken)).toBe(false);
  });

  it("extracts Bearer tokens and normalizes x-quorum-actor headers cleanly", () => {
    expect(extractBearerToken("Bearer valid-token-123")).toBe("valid-token-123");
    expect(extractBearerToken("bearer   valid-token-123  ")).toBe("valid-token-123");
    expect(extractBearerToken("Basic dXNlcjpwYXNz")).toBeNull();
    expect(extractBearerToken("Bearer   ")).toBeNull();
    expect(extractBearerToken(undefined)).toBeNull();

    expect(resolveAuthenticatedActorHeader("  treasury-lead  ")).toBe("treasury-lead");
    expect(resolveAuthenticatedActorHeader("   ")).toBeUndefined();
    expect(resolveAuthenticatedActorHeader(undefined)).toBeUndefined();
    expect(resolveAuthenticatedActorHeader("x".repeat(200))).toHaveLength(128);
  });

  it("parses, deduplicates, and validates multi-origin CORS_ORIGIN configuration", () => {
    expect(
      parseCommaSeparatedList(
        " http://localhost:5173 , , https://quorum.internal , http://localhost:5173 ",
      ),
    ).toEqual(["http://localhost:5173", "https://quorum.internal"]);

    const defaultConfig = loadConfig({});
    expect(defaultConfig.corsOrigins).toEqual(["http://localhost:5173"]);

    const multiOriginConfig = loadConfig({
      CORS_ORIGIN: " http://localhost:5173 , https://quorum.internal , http://localhost:5173 ",
    });
    expect(multiOriginConfig.corsOrigins).toEqual([
      "http://localhost:5173",
      "https://quorum.internal",
    ]);
    expect(redactConfigForLogs(multiOriginConfig).corsOrigins).toEqual([
      "http://localhost:5173",
      "https://quorum.internal",
    ]);

    const wildcardConfig = loadConfig({ CORS_ORIGIN: " * " });
    expect(wildcardConfig.corsOrigins).toEqual(["*"]);

    expect(() => loadConfig({ CORS_ORIGIN: "" })).toThrow(/CORS_ORIGIN/);
    expect(() => loadConfig({ CORS_ORIGIN: " , , " })).toThrow(/CORS_ORIGIN/);
    expect(() => loadConfig({ CORS_ORIGIN: "not-a-url" })).toThrow(/Invalid CORS_ORIGIN entry/);
    expect(() => loadConfig({ CORS_ORIGIN: "ftp://quorum.internal" })).toThrow(
      /Invalid CORS_ORIGIN entry/,
    );
    expect(() => loadConfig({ CORS_ORIGIN: "https://quorum.internal/path" })).toThrow(
      /Invalid CORS_ORIGIN entry/,
    );
    expect(() => loadConfig({ CORS_ORIGIN: "*,http://localhost:5173" })).toThrow(
      /cannot mix wildcard/,
    );
  });

  it("enforces multi-origin CORS allowlist headers in Fastify while withholding unlisted origins", async () => {
    const multiOriginConfig = loadConfig({
      CORS_ORIGIN: "http://localhost:5173,https://quorum.internal",
    });
    const stubDatabase = {} as QuorumDb;
    const stubRpcClient = {} as StellarRpcClient;

    const application = await buildApp({
      config: multiOriginConfig,
      db: stubDatabase,
      rpcClient: stubRpcClient,
    });

    const firstAllowedResponse = await application.inject({
      method: "GET",
      url: "/health",
      headers: { origin: "http://localhost:5173" },
    });
    expect(firstAllowedResponse.statusCode).toBe(200);
    expect(firstAllowedResponse.headers["access-control-allow-origin"]).toBe(
      "http://localhost:5173",
    );

    const secondAllowedResponse = await application.inject({
      method: "GET",
      url: "/health",
      headers: { origin: "https://quorum.internal" },
    });
    expect(secondAllowedResponse.statusCode).toBe(200);
    expect(secondAllowedResponse.headers["access-control-allow-origin"]).toBe(
      "https://quorum.internal",
    );

    const disallowedOriginResponse = await application.inject({
      method: "GET",
      url: "/health",
      headers: { origin: "https://evil.example" },
    });
    expect(disallowedOriginResponse.statusCode).toBe(200);
    expect(disallowedOriginResponse.headers["access-control-allow-origin"]).toBeUndefined();

    await application.close();

    const wildcardApplication = await buildApp({
      config: loadConfig({ CORS_ORIGIN: "*" }),
      db: stubDatabase,
      rpcClient: stubRpcClient,
    });
    const wildcardOriginResponse = await wildcardApplication.inject({
      method: "GET",
      url: "/health",
      headers: { origin: "https://preview.example" },
    });
    expect(wildcardOriginResponse.statusCode).toBe(200);
    expect(wildcardOriginResponse.headers["access-control-allow-origin"]).toBe(
      "https://preview.example",
    );
    await wildcardApplication.close();
  });

  it("sanitizes RPC URLs and builds strictly allow-listed PublicRuntimeConfigDto objects", () => {
    expect(sanitizePublicRpcUrl("https://soroban-testnet.stellar.org")).toBe(
      "https://soroban-testnet.stellar.org",
    );
    expect(
      sanitizePublicRpcUrl(
        "https://rpcuser:rpcsecret@rpc.example.org:8443/soroban/v1?apiKey=secret-query-token#frag",
      ),
    ).toBe("https://rpc.example.org:8443/soroban/v1");

    const configuredRuntime = loadConfig({
      NODE_ENV: "production",
      DATABASE_URL: "postgresql://quorum:quorum_dev_password@localhost:5437/soroban_quorum",
      STELLAR_NETWORK_PASSPHRASE: "Test SDF Network ; September 2015",
      SOROBAN_RPC_URL: "https://nodeuser:nodepass@soroban-testnet.stellar.org/rpc?key=topsecret",
      WEBAUTHN_RP_ID: "quorum.example.org",
      AUTH_EXPIRATION_MIN_BUFFER_LEDGERS: "180",
      RELAYER_URL: "https://relayer.internal.example.org/channels",
      RELAYER_API_KEY: "relayer-secret-api-key-999",
      OPERATOR_API_TOKEN: "operator-secret-bearer-token-2026",
    });

    const publicConfig = buildPublicRuntimeConfig(configuredRuntime);
    expect(publicConfig).toEqual({
      networkPassphrase: "Test SDF Network ; September 2015",
      sorobanRpcUrl: "https://soroban-testnet.stellar.org/rpc",
      webauthnRpId: "quorum.example.org",
      authExpirationMinBufferLedgers: 180,
      relayerConfigured: true,
      authRequired: true,
    });
    expect(Object.keys(publicConfig).sort()).toEqual([
      "authExpirationMinBufferLedgers",
      "authRequired",
      "networkPassphrase",
      "relayerConfigured",
      "sorobanRpcUrl",
      "webauthnRpId",
    ]);

    const serializedPublicConfig = JSON.stringify(publicConfig);
    expect(serializedPublicConfig).not.toContain("quorum_dev_password");
    expect(serializedPublicConfig).not.toContain("nodeuser");
    expect(serializedPublicConfig).not.toContain("nodepass");
    expect(serializedPublicConfig).not.toContain("topsecret");
    expect(serializedPublicConfig).not.toContain("relayer.internal.example.org");
    expect(serializedPublicConfig).not.toContain("relayer-secret-api-key-999");
    expect(serializedPublicConfig).not.toContain("operator-secret-bearer-token-2026");
  });

  it("escapes SQL LIKE wildcards and validates list and audit pagination query schemas", () => {
    expect(escapeLikePattern("100%_treasury\\vault")).toBe("100\\%\\_treasury\\\\vault");

    expect(listSmartAccountsQuerySchema.parse({})).toEqual({
      limit: 50,
      offset: 0,
      search: undefined,
    });
    expect(
      listSmartAccountsQuerySchema.parse({ search: "   ", limit: "25", offset: "10" }),
    ).toEqual({
      limit: 25,
      offset: 10,
      search: undefined,
    });
    expect(listSmartAccountsQuerySchema.safeParse({ limit: "0" }).success).toBe(false);
    expect(listSmartAccountsQuerySchema.safeParse({ limit: "101" }).success).toBe(false);
    expect(listSmartAccountsQuerySchema.safeParse({ offset: "-1" }).success).toBe(false);

    expect(
      listSigningRequestsQuerySchema.safeParse({
        status: "OPEN",
        smartAccountId: "not-a-uuid",
      }).success,
    ).toBe(false);
    expect(
      listSigningRequestsQuerySchema.safeParse({
        status: "UNKNOWN_STATUS",
      }).success,
    ).toBe(false);

    expect(getAuditTrailQuerySchema.parse({})).toEqual({
      limit: 100,
      offset: 0,
    });
    expect(getAuditTrailQuerySchema.safeParse({ limit: "201" }).success).toBe(false);
    expect(getAuditTrailQuerySchema.safeParse({ offset: "-5" }).success).toBe(false);
  });

  it("partitions SmartAccount vs external contract, account, and source-account authorization entries without throwing", () => {
    const smartAccountContractId = StrKey.encodeContract(Buffer.alloc(32, 0x11));
    const externalContractId = StrKey.encodeContract(Buffer.alloc(32, 0x22));
    const externalAccountAddress = Keypair.random().publicKey();

    const buildRootInvocation = (targetContractId: string) =>
      new xdr.SorobanAuthorizedInvocation({
        function: xdr.SorobanAuthorizedFunction.sorobanAuthorizedFunctionTypeContractFn(
          new xdr.InvokeContractArgs({
            contractAddress: Address.fromString(targetContractId).toScAddress(),
            functionName: "transfer",
            args: [],
          }),
        ),
        subInvocations: [],
      });

    const smartAccountEntry = new xdr.SorobanAuthorizationEntry({
      credentials: xdr.SorobanCredentials.sorobanCredentialsAddressV2(
        new xdr.SorobanAddressCredentials({
          address: Address.fromString(smartAccountContractId).toScAddress(),
          nonce: xdr.Int64.fromString("101"),
          signatureExpirationLedger: 200_000,
          signature: xdr.ScVal.scvVoid(),
        }),
      ),
      rootInvocation: buildRootInvocation(externalContractId),
    });

    const externalContractEntry = new xdr.SorobanAuthorizationEntry({
      credentials: xdr.SorobanCredentials.sorobanCredentialsAddress(
        new xdr.SorobanAddressCredentials({
          address: Address.fromString(externalContractId).toScAddress(),
          nonce: xdr.Int64.fromString("102"),
          signatureExpirationLedger: 200_000,
          signature: xdr.ScVal.scvVoid(),
        }),
      ),
      rootInvocation: buildRootInvocation(externalContractId),
    });

    const externalAccountEntry = new xdr.SorobanAuthorizationEntry({
      credentials: xdr.SorobanCredentials.sorobanCredentialsAddress(
        new xdr.SorobanAddressCredentials({
          address: Address.fromString(externalAccountAddress).toScAddress(),
          nonce: xdr.Int64.fromString("103"),
          signatureExpirationLedger: 200_000,
          signature: xdr.ScVal.scvVoid(),
        }),
      ),
      rootInvocation: buildRootInvocation(externalContractId),
    });

    const sourceAccountEntry = new xdr.SorobanAuthorizationEntry({
      credentials: xdr.SorobanCredentials.sorobanCredentialsSourceAccount(),
      rootInvocation: buildRootInvocation(externalContractId),
    });

    const partitioned = partitionAuthorizationEntriesByAccount(
      [smartAccountEntry, externalContractEntry, externalAccountEntry, sourceAccountEntry],
      smartAccountContractId,
    );

    expect(partitioned.smartAccountEntries).toHaveLength(1);
    expect(partitioned.smartAccountEntries[0]?.originalIndex).toBe(0);
    expect(partitioned.externalEntries).toHaveLength(3);
    expect(partitioned.externalAddresses).toEqual([
      externalContractId,
      externalAccountAddress,
      "SOURCE_ACCOUNT",
    ]);
  });

  it("maps OpenZeppelin Relayer getTransactionStatus responses across confirmed, failed, pending, 404, 500, and 401", async () => {
    const originalFetch = globalThis.fetch;
    const secretRelayerKey = "relayer-secret-token-should-never-leak";
    const relayerClient = new OpenZeppelinRelayerClient({
      url: "https://relayer.example.com/v1/transactions/",
      apiKey: secretRelayerKey,
    });

    try {
      const requestedUrls: string[] = [];
      let mockStatus = 200;
      let mockBody: unknown = {
        data: { status: "confirmed", hash: "a".repeat(64), ledger: 102_500 },
      };

      globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
        requestedUrls.push(String(input));
        const headers = init?.headers as Record<string, string> | undefined;
        expect(headers?.Authorization).toBe(`Bearer ${secretRelayerKey}`);
        return new Response(JSON.stringify(mockBody), {
          status: mockStatus,
          headers: { "Content-Type": "application/json" },
        });
      }) as typeof fetch;

      await expect(relayerClient.getTransactionStatus("relayer-tx-1")).resolves.toEqual({
        status: "CONFIRMED",
        rawStatus: "confirmed",
        txHash: "a".repeat(64),
        ledgerNumber: 102_500,
      });
      expect(requestedUrls[0]).toBe("https://relayer.example.com/v1/transactions/relayer-tx-1");

      mockBody = {
        status: "failed",
        statusReason: "Insufficient fee sponsorship balance",
        ledgerNumber: 102_501,
      };
      await expect(relayerClient.getTransactionStatus("relayer-tx-2")).resolves.toEqual({
        status: "FAILED",
        rawStatus: "failed",
        txHash: null,
        ledgerNumber: 102_501,
        errorMessage: "Insufficient fee sponsorship balance",
      });

      mockBody = { data: { status: "pending" } };
      await expect(relayerClient.getTransactionStatus("relayer-tx-3")).resolves.toEqual({
        status: "PENDING",
        rawStatus: "pending",
        txHash: null,
        ledgerNumber: null,
      });

      mockStatus = 404;
      await expect(relayerClient.getTransactionStatus("relayer-tx-404")).rejects.toThrow(
        "OpenZeppelin Relayer transaction not found (HTTP 404)",
      );

      mockStatus = 503;
      await expect(relayerClient.getTransactionStatus("relayer-tx-503")).resolves.toEqual({
        status: "PENDING",
        rawStatus: "http_503",
        txHash: null,
        ledgerNumber: null,
      });

      mockStatus = 401;
      globalThis.fetch = (async () =>
        new Response("Unauthorized", { status: 401 })) as typeof fetch;
      await expect(relayerClient.getTransactionStatus("relayer-tx-401")).rejects.toThrow(
        "OpenZeppelin Relayer status check returned HTTP 401",
      );
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  it("validates OUTBOUND_HTTP_TIMEOUT_MS bounds and enforces bounded timeouts on Relayer and RPC clients", async () => {
    const defaultCfg = loadConfig({
      NODE_ENV: "test",
      DATABASE_URL: "postgresql://quorum:secret@localhost:5437/soroban_quorum",
    });
    expect(defaultCfg.outboundHttpTimeoutMs).toBe(15_000);

    const customCfg = loadConfig({
      NODE_ENV: "test",
      DATABASE_URL: "postgresql://quorum:secret@localhost:5437/soroban_quorum",
      OUTBOUND_HTTP_TIMEOUT_MS: "5000",
    });
    expect(customCfg.outboundHttpTimeoutMs).toBe(5_000);

    expect(() =>
      loadConfig({
        NODE_ENV: "test",
        DATABASE_URL: "postgresql://quorum:secret@localhost:5437/soroban_quorum",
        OUTBOUND_HTTP_TIMEOUT_MS: "999",
      }),
    ).toThrow("Invalid environment configuration");

    expect(() =>
      loadConfig({
        NODE_ENV: "test",
        DATABASE_URL: "postgresql://quorum:secret@localhost:5437/soroban_quorum",
        OUTBOUND_HTTP_TIMEOUT_MS: "60001",
      }),
    ).toThrow("Invalid environment configuration");

    // Relayer client aborts stalled fetch and throws BlockchainSubmissionError
    const originalFetch = globalThis.fetch;
    try {
      globalThis.fetch = ((_input: string | URL | Request, init?: RequestInit) =>
        new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener("abort", () => {
            reject(init.signal?.reason ?? new DOMException("Aborted", "TimeoutError"));
          });
        })) as typeof fetch;

      const relayerClient = new OpenZeppelinRelayerClient({
        url: "https://relayer.example.test/v1/transactions",
        timeoutMs: 25,
      });

      await expect(
        relayerClient.submitSponsored({ func: "AAAA", auth: [] }),
      ).rejects.toBeInstanceOf(BlockchainSubmissionError);
    } finally {
      globalThis.fetch = originalFetch;
    }

    // StellarRpcClient times out stalled RPC calls with BlockchainSubmissionError
    const slowRpcClient = new StellarRpcClient(
      "https://soroban-testnet.stellar.org",
      "Test SDF Network ; September 2015",
      25,
    );
    slowRpcClient.server.getLatestLedger = () => new Promise(() => {});

    await expect(slowRpcClient.getLatestLedgerSequence()).rejects.toThrow(
      "Soroban RPC getLatestLedger timed out after 25ms",
    );

    // Fast RPC calls clear their timeout handle cleanly in finally
    const clearTimeoutSpy = vi.spyOn(globalThis, "clearTimeout");
    try {
      const fastRpcClient = new StellarRpcClient(
        "https://soroban-testnet.stellar.org",
        "Test SDF Network ; September 2015",
        60_000,
      );
      fastRpcClient.server.getLatestLedger = async () =>
        ({ sequence: 555_000 }) as Awaited<ReturnType<typeof fastRpcClient.server.getLatestLedger>>;

      await expect(fastRpcClient.getLatestLedgerSequence()).resolves.toBe(555_000);
      expect(clearTimeoutSpy).toHaveBeenCalled();
    } finally {
      clearTimeoutSpy.mockRestore();
    }
  });

  it("enforces bodyLimitBytes (413), security response headers, and per-IP rate limiting (429) while exempting health probes", async () => {
    const config = loadConfig({
      NODE_ENV: "test",
      DATABASE_URL: "postgresql://quorum:secret@localhost:5437/soroban_quorum",
      BODY_LIMIT_BYTES: "1024",
      RATE_LIMIT_MAX: "2",
      RATE_LIMIT_WINDOW_MS: "60000",
    });
    expect(config.bodyLimitBytes).toBe(1024);
    expect(config.rateLimitMax).toBe(2);
    expect(config.rateLimitWindowMs).toBe(60_000);

    const app = await buildApp({
      config,
      db: {} as QuorumDb,
      rpcClient: {} as StellarRpcClient,
    });

    try {
      // 1. Security headers on /v1/* and /health
      const firstV1Res = await app.inject({ method: "GET", url: "/v1/config" });
      expect(firstV1Res.statusCode).toBe(200);
      expect(firstV1Res.headers["x-content-type-options"]).toBe("nosniff");
      expect(firstV1Res.headers["x-frame-options"]).toBe("DENY");
      expect(firstV1Res.headers["referrer-policy"]).toBe("no-referrer");
      expect(firstV1Res.headers["cache-control"]).toBe("no-store");
      expect(firstV1Res.headers["x-ratelimit-limit"]).toBe("2");
      expect(firstV1Res.headers["x-ratelimit-remaining"]).toBe("1");

      const secondV1Res = await app.inject({ method: "GET", url: "/v1/config" });
      expect(secondV1Res.statusCode).toBe(200);
      expect(secondV1Res.headers["x-ratelimit-remaining"]).toBe("0");

      // 2. Third /v1/* request exceeds rateLimitMax -> 429 RATE_LIMIT_EXCEEDED + Retry-After
      const throttledRes = await app.inject({ method: "GET", url: "/v1/config" });
      expect(throttledRes.statusCode).toBe(429);
      expect(throttledRes.headers["retry-after"]).toBeDefined();
      expect(throttledRes.json().error.code).toBe("RATE_LIMIT_EXCEEDED");

      // 3. /health remains unthrottled and carries security headers without Cache-Control: no-store
      const healthRes = await app.inject({ method: "GET", url: "/health" });
      expect(healthRes.statusCode).toBe(200);
      expect(healthRes.headers["x-content-type-options"]).toBe("nosniff");
      expect(healthRes.headers["x-frame-options"]).toBe("DENY");
      expect(healthRes.headers["cache-control"]).toBeUndefined();

      // 4. Oversized request payload exceeding bodyLimitBytes (1024) -> 413
      const disabledRateLimitApp = await buildApp({
        config: { ...config, rateLimitMax: 0 },
        db: {} as QuorumDb,
        rpcClient: {} as StellarRpcClient,
      });
      try {
        const oversizedRes = await disabledRateLimitApp.inject({
          method: "POST",
          url: "/v1/signing-requests/00000000-0000-0000-0000-000000000000/signatures",
          payload: { oversized: "x".repeat(2048) },
        });
        expect(oversizedRes.statusCode).toBe(413);
      } finally {
        await disabledRateLimitApp.close();
      }
    } finally {
      await app.close();
    }
  });

  it("parses and validates TRUST_PROXY defaults, hop counts, and IP/CIDR allowlists safely", () => {
    const defaultCfg = loadConfig({ NODE_ENV: "development" });
    expect(defaultCfg.trustProxy).toBe(false);
    expect(defaultCfg.trustProxySummary).toBe(false);
    expect(redactConfigForLogs(defaultCfg).trustProxy).toBe(false);

    const hopCfg = loadConfig({ NODE_ENV: "development", TRUST_PROXY: "1" });
    expect(hopCfg.trustProxySummary).toBe("hops:1");
    expect(typeof hopCfg.trustProxy).toBe("function");
    if (typeof hopCfg.trustProxy === "function") {
      expect(hopCfg.trustProxy("127.0.0.1", 0)).toBe(true);
      expect(hopCfg.trustProxy("1.2.3.4", 1)).toBe(false);
    }

    const cidrCfg = loadConfig({
      NODE_ENV: "development",
      TRUST_PROXY: "127.0.0.1, 10.0.0.0/8, ::1",
    });
    expect(cidrCfg.trustProxy).toEqual(["127.0.0.1", "10.0.0.0/8", "::1"]);
    expect(cidrCfg.trustProxySummary).toBe("127.0.0.1,10.0.0.0/8,::1");

    for (const invalidValue of [
      "true",
      "0",
      "-1",
      "1.5",
      "999.999.999.999",
      "10.0.0.0/33",
      "127.0.0.1,",
      "not-an-ip",
    ]) {
      expect(() => parseTrustProxySetting(invalidValue)).toThrow(/TRUST_PROXY/);
      expect(() => loadConfig({ NODE_ENV: "development", TRUST_PROXY: invalidValue })).toThrow(
        /TRUST_PROXY/,
      );
    }
  });

  it("enforces TRUST_PROXY per-IP rate-limit isolation and rejects untrusted X-Forwarded-For spoofing", async () => {
    // 1. Default trustProxy=false ignores X-Forwarded-For: different headers share socket IP bucket
    const defaultApp = await buildApp({
      config: {
        ...loadConfig({ NODE_ENV: "development" }),
        rateLimitMax: 1,
        rateLimitWindowMs: 60_000,
      },
      db: {} as QuorumDb,
      rpcClient: {} as StellarRpcClient,
    });
    try {
      const r1 = await defaultApp.inject({
        method: "GET",
        url: "/v1/config",
        headers: { "x-forwarded-for": "203.0.113.10" },
      });
      expect(r1.statusCode).toBe(200);
      const r2 = await defaultApp.inject({
        method: "GET",
        url: "/v1/config",
        headers: { "x-forwarded-for": "203.0.113.11" },
      });
      expect(r2.statusCode).toBe(429);
    } finally {
      await defaultApp.close();
    }

    // 2. Trusted proxy CIDR (127.0.0.1) isolates buckets by X-Forwarded-For client IP
    const trustedProxyApp = await buildApp({
      config: {
        ...loadConfig({ NODE_ENV: "development", TRUST_PROXY: "127.0.0.1" }),
        rateLimitMax: 1,
        rateLimitWindowMs: 60_000,
      },
      db: {} as QuorumDb,
      rpcClient: {} as StellarRpcClient,
    });
    try {
      expect(
        (
          await trustedProxyApp.inject({
            method: "GET",
            url: "/v1/config",
            headers: { "x-forwarded-for": "203.0.113.10" },
          })
        ).statusCode,
      ).toBe(200);
      expect(
        (
          await trustedProxyApp.inject({
            method: "GET",
            url: "/v1/config",
            headers: { "x-forwarded-for": "203.0.113.11" },
          })
        ).statusCode,
      ).toBe(200);
      expect(
        (
          await trustedProxyApp.inject({
            method: "GET",
            url: "/v1/config",
            headers: { "x-forwarded-for": "203.0.113.10" },
          })
        ).statusCode,
      ).toBe(429);
    } finally {
      await trustedProxyApp.close();
    }

    // 3. Untrusted CIDR (10.0.0.0/8) does NOT trust 127.0.0.1 inject socket -> spoofing blocked
    const untrustedPeerApp = await buildApp({
      config: {
        ...loadConfig({ NODE_ENV: "development", TRUST_PROXY: "10.0.0.0/8" }),
        rateLimitMax: 1,
        rateLimitWindowMs: 60_000,
      },
      db: {} as QuorumDb,
      rpcClient: {} as StellarRpcClient,
    });
    try {
      expect(
        (
          await untrustedPeerApp.inject({
            method: "GET",
            url: "/v1/config",
            headers: { "x-forwarded-for": "203.0.113.20" },
          })
        ).statusCode,
      ).toBe(200);
      expect(
        (
          await untrustedPeerApp.inject({
            method: "GET",
            url: "/v1/config",
            headers: { "x-forwarded-for": "203.0.113.21" },
          })
        ).statusCode,
      ).toBe(429);
    } finally {
      await untrustedPeerApp.close();
    }
  });

  it("writes and validates worker heartbeat liveness files across fresh and stale timestamps", async () => {
    const tempDir = await fs.promises.mkdtemp(path.join(os.tmpdir(), "sq-hb-"));
    const hbFile = path.join(tempDir, "worker.heartbeat");
    try {
      expect(await isWorkerHeartbeatHealthy(hbFile, 15_000)).toBe(false);

      const now = new Date("2026-12-07T18:00:00.000Z");
      await writeWorkerHeartbeat(hbFile, "ok", now);
      expect(await isWorkerHeartbeatHealthy(hbFile, 15_000, now.getTime() + 5_000)).toBe(true);
      expect(await isWorkerHeartbeatHealthy(hbFile, 15_000, now.getTime() + 20_000)).toBe(false);
    } finally {
      await fs.promises.rm(tempDir, { recursive: true, force: true });
    }
  });
});
