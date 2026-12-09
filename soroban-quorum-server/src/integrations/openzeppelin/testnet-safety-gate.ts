import { Networks } from "@stellar/stellar-sdk";
import type { QuorumConfig } from "../../config/index.js";
import { ValidationError } from "../../shared/errors.js";
import type { StellarRpcClient } from "../stellar/rpc-client.js";

export const RUN_LIVE_RELAYER_TESTS_ENV = "RUN_LIVE_RELAYER_TESTS";
export const APPROVED_HOSTED_TESTNET_RELAYER_URL = "https://channels.openzeppelin.com/testnet";
export const APPROVED_HOSTED_TESTNET_RELAYER_HOST = "channels.openzeppelin.com";
export const APPROVED_HOSTED_TESTNET_RELAYER_PATH = "/testnet";
export const APPROVED_TESTNET_RPC_HOSTS = new Set(["soroban-testnet.stellar.org"]);

export type LiveHostedRelayerGateConfig = Pick<
  QuorumConfig,
  "stellarNetworkPassphrase" | "sorobanRpcUrl" | "relayerUrl" | "relayerApiKey" | "relayerId"
>;

function sanitizeUrlForError(rawUrl: string): string {
  try {
    const parsed = new URL(rawUrl.trim());
    return `${parsed.protocol}//${parsed.host}${parsed.pathname}`;
  } catch {
    return "[invalid URL]";
  }
}

function parseStrictHttpsUrl(rawUrl: string, label: string): URL {
  const trimmed = rawUrl.trim();
  if (!trimmed) {
    throw new ValidationError(`${label} is required for live hosted Testnet Relayer tests`);
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new ValidationError(`${label} is malformed`);
  }

  if (parsed.protocol !== "https:") {
    throw new ValidationError(
      `${label} must use HTTPS (got ${parsed.protocol.replace(":", "")} for ${sanitizeUrlForError(trimmed)})`,
    );
  }

  if (parsed.username !== "" || parsed.password !== "") {
    throw new ValidationError(`${label} must not contain embedded URL credentials`);
  }

  if (parsed.port !== "") {
    throw new ValidationError(`${label} must not specify a custom port`);
  }

  if (parsed.search !== "" || parsed.hash !== "") {
    throw new ValidationError(`${label} must not contain query parameters or URL fragments`);
  }

  return parsed;
}

/**
 * Validates that the configured Soroban RPC endpoint is an approved HTTPS Stellar Testnet URL.
 */
export function validateTestnetRpcUrl(rawRpcUrl: string): string {
  const parsed = parseStrictHttpsUrl(rawRpcUrl, "SOROBAN_RPC_URL");
  const normalizedHost = parsed.hostname.toLowerCase();
  if (!APPROVED_TESTNET_RPC_HOSTS.has(normalizedHost) || parsed.pathname !== "/") {
    throw new ValidationError(
      `SOROBAN_RPC_URL must target an approved Stellar Testnet RPC endpoint (got ${sanitizeUrlForError(rawRpcUrl)})`,
    );
  }
  return `https://${normalizedHost}`;
}

/**
 * Validates that the configured Relayer URL strictly matches the approved hosted Testnet
 * Stellar Channels endpoint (`https://channels.openzeppelin.com/testnet`).
 */
export function validateHostedTestnetRelayerUrl(rawRelayerUrl?: string): string {
  if (!rawRelayerUrl || !rawRelayerUrl.trim()) {
    throw new ValidationError("RELAYER_URL is required for live hosted Testnet Relayer tests");
  }

  const parsed = parseStrictHttpsUrl(rawRelayerUrl, "RELAYER_URL");
  const normalizedHost = parsed.hostname.toLowerCase();
  const normalizedPath = parsed.pathname.replace(/\/+$/, "");

  if (
    normalizedHost !== APPROVED_HOSTED_TESTNET_RELAYER_HOST ||
    normalizedPath !== APPROVED_HOSTED_TESTNET_RELAYER_PATH
  ) {
    throw new ValidationError(
      `RELAYER_URL must strictly match ${APPROVED_HOSTED_TESTNET_RELAYER_URL} (got ${sanitizeUrlForError(rawRelayerUrl)})`,
    );
  }

  return APPROVED_HOSTED_TESTNET_RELAYER_URL;
}

/**
 * Fail-closed configuration gate for live hosted Stellar Channels Testnet tests.
 * Requires explicit `RUN_LIVE_RELAYER_TESTS=1`, Stellar Testnet passphrase, approved
 * Testnet RPC URL, `https://channels.openzeppelin.com/testnet`, unset `RELAYER_ID`,
 * and a configured `RELAYER_API_KEY` (never included in logs or errors).
 */
export function assertLiveHostedRelayerTestnetReady(opts: {
  config: LiveHostedRelayerGateConfig;
  env?: Record<string, string | undefined>;
}): {
  relayerUrl: string;
  rpcUrl: string;
  networkPassphrase: string;
} {
  const envSource = opts.env ?? process.env;
  const optInFlag = envSource[RUN_LIVE_RELAYER_TESTS_ENV];
  if (optInFlag !== "1") {
    throw new ValidationError(
      `Live hosted Relayer tests are disabled by default; set ${RUN_LIVE_RELAYER_TESTS_ENV}=1 to opt in`,
    );
  }

  if (opts.config.stellarNetworkPassphrase !== Networks.TESTNET) {
    throw new ValidationError(
      `Live hosted Relayer tests require Stellar Testnet passphrase ("${Networks.TESTNET}")`,
    );
  }

  const rpcUrl = validateTestnetRpcUrl(opts.config.sorobanRpcUrl);
  const relayerUrl = validateHostedTestnetRelayerUrl(opts.config.relayerUrl);

  if (opts.config.relayerId?.trim()) {
    throw new ValidationError(
      "Hosted Testnet Relayer safety gate requires RELAYER_ID to be unset (Channels mode only)",
    );
  }

  if (!opts.config.relayerApiKey?.trim()) {
    throw new ValidationError("RELAYER_API_KEY is required for live hosted Testnet Relayer tests");
  }

  return {
    relayerUrl,
    rpcUrl,
    networkPassphrase: opts.config.stellarNetworkPassphrase,
  };
}

/**
 * Verifies both local configuration policy and live RPC network passphrase consistency
 * before any live hosted Relayer request is permitted.
 */
export async function verifyLiveHostedRelayerTestnetEnvironment(opts: {
  config: LiveHostedRelayerGateConfig;
  rpcClient: Pick<StellarRpcClient, "rpcUrl" | "networkPassphrase" | "verifyNetworkPassphrase">;
  env?: Record<string, string | undefined>;
}): Promise<{
  relayerUrl: string;
  rpcUrl: string;
  networkPassphrase: string;
}> {
  const validated = assertLiveHostedRelayerTestnetReady({
    config: opts.config,
    env: opts.env,
  });

  if (opts.rpcClient.networkPassphrase !== Networks.TESTNET) {
    throw new ValidationError("StellarRpcClient networkPassphrase must be Stellar Testnet");
  }
  const clientRpcUrl = validateTestnetRpcUrl(opts.rpcClient.rpcUrl);
  if (clientRpcUrl !== validated.rpcUrl) {
    throw new ValidationError("StellarRpcClient rpcUrl conflicts with configured SOROBAN_RPC_URL");
  }

  await opts.rpcClient.verifyNetworkPassphrase();
  return validated;
}
