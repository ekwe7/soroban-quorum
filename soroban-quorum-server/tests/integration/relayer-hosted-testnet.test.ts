import { beforeAll, describe, expect, it } from "vitest";
import { loadConfig, type QuorumConfig } from "../../src/config/index.js";
import {
  assertLiveHostedRelayerTestnetReady,
  RUN_LIVE_RELAYER_TESTS_ENV,
  verifyLiveHostedRelayerTestnetEnvironment,
} from "../../src/integrations/openzeppelin/index.js";
import { StellarRpcClient } from "../../src/integrations/stellar/index.js";

const RUN_LIVE_RELAYER = process.env[RUN_LIVE_RELAYER_TESTS_ENV] === "1";

/**
 * Isolated entry point for future live hosted Stellar Channels Testnet verification (PR-R4E-2+).
 * Disabled by default; fails closed before constructing any RPC/Relayer client if Testnet policy is violated.
 */
describe.skipIf(!RUN_LIVE_RELAYER)(
  "Hosted Stellar Channels Live Testnet Entry Point (PR-R4E)",
  () => {
    let config: QuorumConfig | undefined;
    let rpcClient: StellarRpcClient | undefined;

    beforeAll(async () => {
      const loadedConfig = loadConfig();
      const validated = assertLiveHostedRelayerTestnetReady({ config: loadedConfig });
      const candidateRpcClient = new StellarRpcClient(
        validated.rpcUrl,
        validated.networkPassphrase,
        loadedConfig.outboundHttpTimeoutMs,
      );
      await verifyLiveHostedRelayerTestnetEnvironment({
        config: loadedConfig,
        rpcClient: candidateRpcClient,
      });
      config = loadedConfig;
      rpcClient = candidateRpcClient;
    });

    it("has verified Testnet-only hosted Relayer environment readiness", () => {
      expect(config?.relayerId).toBeUndefined();
      expect(config?.relayerUrl).toBeTruthy();
      expect(rpcClient).toBeDefined();
    });
  },
);
