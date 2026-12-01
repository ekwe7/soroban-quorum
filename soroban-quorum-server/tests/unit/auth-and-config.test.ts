import { describe, expect, it } from "vitest";
import { loadConfig, redactConfigForLogs } from "../../src/config/index.js";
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
});
