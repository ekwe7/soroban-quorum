import { describe, expect, it } from "vitest";
import { buildApp } from "../../src/app.js";
import {
  loadConfig,
  parseCommaSeparatedList,
  redactConfigForLogs,
} from "../../src/config/index.js";
import type { QuorumDb } from "../../src/database/index.js";
import type { StellarRpcClient } from "../../src/integrations/stellar/index.js";
import {
  extractBearerToken,
  resolveAuthenticatedActorHeader,
  verifyBearerTokenConstantTime,
} from "../../src/middleware/auth.js";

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
    expect(parseCommaSeparatedList(" http://localhost:5173 , , https://quorum.internal , http://localhost:5173 ")).toEqual([
      "http://localhost:5173",
      "https://quorum.internal",
    ]);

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
});
