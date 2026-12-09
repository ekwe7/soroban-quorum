import { Networks } from "@stellar/stellar-sdk";
import { describe, expect, it, vi } from "vitest";
import {
  APPROVED_HOSTED_TESTNET_RELAYER_URL,
  assertLiveHostedRelayerTestnetReady,
  verifyLiveHostedRelayerTestnetEnvironment,
  type LiveHostedRelayerGateConfig,
} from "../../src/integrations/openzeppelin/index.js";
import { ValidationError } from "../../src/shared/errors.js";

function buildValidConfig(
  overrides: Partial<LiveHostedRelayerGateConfig> = {},
): LiveHostedRelayerGateConfig {
  return {
    stellarNetworkPassphrase: Networks.TESTNET,
    sorobanRpcUrl: "https://soroban-testnet.stellar.org",
    relayerUrl: APPROVED_HOSTED_TESTNET_RELAYER_URL,
    relayerApiKey: "oz-testnet-api-key-placeholder",
    relayerId: undefined,
    ...overrides,
  };
}

describe("Testnet-Only Hosted Relayer Safety Gate (PR-R4E-1)", () => {
  it("accepts a valid approved Testnet configuration with explicit opt-in", () => {
    const result = assertLiveHostedRelayerTestnetReady({
      config: buildValidConfig({ relayerUrl: "https://channels.openzeppelin.com/testnet/" }),
      env: { RUN_LIVE_RELAYER_TESTS: "1" },
    });

    expect(result).toEqual({
      relayerUrl: APPROVED_HOSTED_TESTNET_RELAYER_URL,
      rpcUrl: "https://soroban-testnet.stellar.org",
      networkPassphrase: Networks.TESTNET,
    });
  });

  it("rejects missing or invalid RUN_LIVE_RELAYER_TESTS opt-in flag", () => {
    expect(() =>
      assertLiveHostedRelayerTestnetReady({
        config: buildValidConfig(),
        env: {},
      }),
    ).toThrow(ValidationError);

    for (const invalidFlag of ["", "0", "true", "false", "yes", " 1", "1 "]) {
      expect(() =>
        assertLiveHostedRelayerTestnetReady({
          config: buildValidConfig(),
          env: { RUN_LIVE_RELAYER_TESTS: invalidFlag },
        }),
      ).toThrow(ValidationError);
    }
  });

  it("rejects Mainnet or non-Testnet network passphrases", () => {
    expect(() =>
      assertLiveHostedRelayerTestnetReady({
        config: buildValidConfig({ stellarNetworkPassphrase: Networks.PUBLIC }),
        env: { RUN_LIVE_RELAYER_TESTS: "1" },
      }),
    ).toThrow(ValidationError);

    expect(() =>
      assertLiveHostedRelayerTestnetReady({
        config: buildValidConfig({ stellarNetworkPassphrase: "Custom Network" }),
        env: { RUN_LIVE_RELAYER_TESTS: "1" },
      }),
    ).toThrow(ValidationError);
  });

  it("rejects Mainnet or unapproved RPC endpoints", () => {
    for (const badRpc of [
      "https://soroban.stellar.org",
      "https://mainnet.sorobanrpc.com",
      "http://soroban-testnet.stellar.org",
      "https://soroban-testnet.stellar.org/extra",
      "https://user:pass@soroban-testnet.stellar.org",
      "https://soroban-testnet.stellar.org?foo=bar",
    ]) {
      expect(() =>
        assertLiveHostedRelayerTestnetReady({
          config: buildValidConfig({ sorobanRpcUrl: badRpc }),
          env: { RUN_LIVE_RELAYER_TESTS: "1" },
        }),
      ).toThrow(ValidationError);
    }
  });

  it("rejects missing, Mainnet, unapproved, HTTP, malformed, or credential-bearing RELAYER_URL", () => {
    const secretKey = "oz-super-secret-do-not-leak";
    for (const badRelayerUrl of [
      undefined,
      "",
      "   ",
      "https://channels.openzeppelin.com",
      "https://channels.openzeppelin.com/",
      "https://channels.openzeppelin.com/mainnet",
      "https://channels.openzeppelin.com/testnet/extra",
      "https://evil-channels.openzeppelin.com/testnet",
      "https://channels.openzeppelin.com.evil.example/testnet",
      "http://channels.openzeppelin.com/testnet",
      "https://channels.openzeppelin.com:8443/testnet",
      "https://user:secret@channels.openzeppelin.com/testnet",
      "https://channels.openzeppelin.com/testnet?network=mainnet",
      "https://channels.openzeppelin.com/testnet#frag",
      "not-a-valid-url",
    ]) {
      expect(() =>
        assertLiveHostedRelayerTestnetReady({
          config: buildValidConfig({
            relayerUrl: badRelayerUrl,
            relayerApiKey: secretKey,
          }),
          env: { RUN_LIVE_RELAYER_TESTS: "1" },
        }),
      ).toThrow(ValidationError);

      try {
        assertLiveHostedRelayerTestnetReady({
          config: buildValidConfig({
            relayerUrl: badRelayerUrl,
            relayerApiKey: secretKey,
          }),
          env: { RUN_LIVE_RELAYER_TESTS: "1" },
        });
      } catch (err) {
        const msg = (err as Error).message;
        expect(msg).not.toContain(secretKey);
        expect(msg).not.toContain("user:secret");
      }
    }
  });

  it("rejects RELAYER_ID or missing RELAYER_API_KEY without leaking secrets", () => {
    expect(() =>
      assertLiveHostedRelayerTestnetReady({
        config: buildValidConfig({ relayerId: "self-hosted-relayer-1" }),
        env: { RUN_LIVE_RELAYER_TESTS: "1" },
      }),
    ).toThrow(ValidationError);

    expect(() =>
      assertLiveHostedRelayerTestnetReady({
        config: buildValidConfig({ relayerApiKey: undefined }),
        env: { RUN_LIVE_RELAYER_TESTS: "1" },
      }),
    ).toThrow(ValidationError);
  });

  it("verifies live RPC passphrase only after local safety gate passes and rejects conflicting rpcClient", async () => {
    const verifyNetworkPassphrase = vi.fn(async () => {});

    // Fails closed before calling RPC if opt-in is missing
    await expect(
      verifyLiveHostedRelayerTestnetEnvironment({
        config: buildValidConfig(),
        rpcClient: {
          rpcUrl: "https://soroban-testnet.stellar.org",
          networkPassphrase: Networks.TESTNET,
          verifyNetworkPassphrase,
        },
        env: {},
      }),
    ).rejects.toThrow(ValidationError);
    expect(verifyNetworkPassphrase).not.toHaveBeenCalled();

    // Fails on conflicting rpcClient networkPassphrase
    await expect(
      verifyLiveHostedRelayerTestnetEnvironment({
        config: buildValidConfig(),
        rpcClient: {
          rpcUrl: "https://soroban-testnet.stellar.org",
          networkPassphrase: Networks.PUBLIC,
          verifyNetworkPassphrase,
        },
        env: { RUN_LIVE_RELAYER_TESTS: "1" },
      }),
    ).rejects.toThrow(ValidationError);
    expect(verifyNetworkPassphrase).not.toHaveBeenCalled();

    // Passes and invokes verifyNetworkPassphrase when aligned
    const verified = await verifyLiveHostedRelayerTestnetEnvironment({
      config: buildValidConfig(),
      rpcClient: {
        rpcUrl: "https://soroban-testnet.stellar.org",
        networkPassphrase: Networks.TESTNET,
        verifyNetworkPassphrase,
      },
      env: { RUN_LIVE_RELAYER_TESTS: "1" },
    });
    expect(verified.relayerUrl).toBe(APPROVED_HOSTED_TESTNET_RELAYER_URL);
    expect(verifyNetworkPassphrase).toHaveBeenCalledTimes(1);
  });
});
