import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { config as loadDotenv } from "dotenv";
import { z } from "zod";

function loadServerDotenv(): void {
  const candidates = [
    path.resolve(process.cwd(), ".env"),
    path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../.env"),
  ];
  for (const p of candidates) {
    if (fs.existsSync(p)) {
      loadDotenv({ path: p, quiet: true });
      return;
    }
  }
}

/**
 * Parses a comma-separated configuration string into trimmed, non-empty, deduplicated values.
 */
export function parseCommaSeparatedList(rawValue: string): string[] {
  const uniqueValues: string[] = [];
  const seenValues = new Set<string>();
  for (const rawEntry of rawValue.split(",")) {
    const trimmedEntry = rawEntry.trim();
    if (trimmedEntry.length === 0 || seenValues.has(trimmedEntry)) {
      continue;
    }
    seenValues.add(trimmedEntry);
    uniqueValues.push(trimmedEntry);
  }
  return uniqueValues;
}

function isValidIpOrCidr(candidate: string): boolean {
  const slashIdx = candidate.indexOf("/");
  if (slashIdx === -1) {
    return net.isIP(candidate) !== 0;
  }
  if (candidate.indexOf("/", slashIdx + 1) !== -1) {
    return false;
  }
  const ipPart = candidate.slice(0, slashIdx);
  const prefixPart = candidate.slice(slashIdx + 1);
  if (!/^\d+$/.test(prefixPart)) {
    return false;
  }
  const ipVersion = net.isIP(ipPart);
  if (ipVersion === 0) {
    return false;
  }
  const prefix = Number(prefixPart);
  return ipVersion === 4 ? prefix >= 0 && prefix <= 32 : prefix >= 0 && prefix <= 128;
}

export type TrustProxySetting = false | string[] | ((address: string, hop: number) => boolean);

/**
 * Parses and validates `TRUST_PROXY` using Fastify 5's supported proxy-trust semantics:
 * - `"false"` (default): do not trust forwarded headers
 * - positive integer string (e.g. `"1"`): trust up to N proxy hops via `TrustProxyFunction`
 * - comma-separated IP/CIDR list (e.g. `"127.0.0.1,10.0.0.0/8"`): passed to Fastify `proxy-addr`
 * Rejects `"true"` (blind trust) and malformed/negative/fractional values.
 */
export function parseTrustProxySetting(rawValue: string): {
  trustProxy: TrustProxySetting;
  trustProxySummary: string | false;
} {
  const trimmed = rawValue.trim();
  if (trimmed.length === 0 || trimmed.toLowerCase() === "false") {
    return { trustProxy: false, trustProxySummary: false };
  }
  if (trimmed.toLowerCase() === "true") {
    throw new Error(
      'Invalid TRUST_PROXY value "true": blind trustProxy=true is disallowed; specify trusted proxy IPs/CIDRs or a positive hop-count',
    );
  }
  if (/^-?\d+(?:\.\d+)?$/.test(trimmed)) {
    const hopCount = Number(trimmed);
    if (!Number.isInteger(hopCount) || hopCount < 1) {
      throw new Error(
        `Invalid TRUST_PROXY hop-count "${trimmed}": expected a positive integer >= 1`,
      );
    }
    return {
      trustProxy: (_address: string, hop: number) => hop < hopCount,
      trustProxySummary: `hops:${hopCount}`,
    };
  }

  const rawSegments = trimmed.split(",");
  if (rawSegments.some((segment) => segment.trim().length === 0)) {
    throw new Error(`Invalid TRUST_PROXY list "${trimmed}": empty entries are not allowed`);
  }
  const entries = parseCommaSeparatedList(trimmed);
  for (const entry of entries) {
    if (!isValidIpOrCidr(entry)) {
      throw new Error(
        `Invalid TRUST_PROXY entry "${entry}": expected a valid IPv4/IPv6 address or CIDR range`,
      );
    }
  }
  return {
    trustProxy: entries,
    trustProxySummary: entries.join(","),
  };
}

function isValidHttpOrigin(originCandidate: string): boolean {
  try {
    const parsedUrl = new URL(originCandidate);
    return (
      (parsedUrl.protocol === "http:" || parsedUrl.protocol === "https:") &&
      parsedUrl.origin === originCandidate
    );
  } catch {
    return false;
  }
}

const envSchema = z
  .object({
    NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
    PORT: z.coerce.number().int().min(1).max(65535).default(3001),
    HOST: z.string().min(1).default("0.0.0.0"),
    LOG_LEVEL: z.enum(["fatal", "error", "warn", "info", "debug", "trace"]).default("info"),
    CORS_ORIGIN: z.string().min(1).default("http://localhost:5173"),
    DATABASE_URL: z
      .string()
      .min(1)
      .default("postgresql://quorum:quorum_dev_password@localhost:5437/soroban_quorum"),
    STELLAR_NETWORK_PASSPHRASE: z.string().min(1).default("Test SDF Network ; September 2015"),
    SOROBAN_RPC_URL: z.string().url().default("https://soroban-testnet.stellar.org"),
    AUTH_EXPIRATION_MIN_BUFFER_LEDGERS: z.coerce.number().int().min(1).default(120),
    WEBAUTHN_RP_ID: z.string().min(1).default("localhost"),
    WEBAUTHN_ALLOWED_ORIGINS: z.string().default("http://localhost:5173,http://localhost:3001"),
    RELAYER_URL: z
      .string()
      .optional()
      .transform((v) => (v && v.trim().length > 0 ? v.trim() : undefined))
      .refine((v) => !v || /^https?:\/\//.test(v), "RELAYER_URL must be an http(s) URL"),
    RELAYER_API_KEY: z
      .string()
      .optional()
      .transform((v) => (v && v.trim().length > 0 ? v.trim() : undefined)),
    RELAYER_ID: z
      .string()
      .optional()
      .transform((v) => (v && v.trim().length > 0 ? v.trim() : undefined)),
    WORKER_POLL_INTERVAL_MS: z.coerce.number().int().min(500).default(5000),
    WORKER_HEARTBEAT_FILE: z
      .string()
      .optional()
      .transform((v) =>
        v && v.trim().length > 0
          ? v.trim()
          : path.join(os.tmpdir(), "soroban-quorum-worker.heartbeat"),
      ),
    OUTBOUND_HTTP_TIMEOUT_MS: z.coerce.number().int().min(1000).max(60000).default(15000),
    BODY_LIMIT_BYTES: z.coerce.number().int().min(1024).max(10_485_760).default(1_048_576),
    RATE_LIMIT_MAX: z.coerce.number().int().min(0).max(100_000).default(120),
    RATE_LIMIT_WINDOW_MS: z.coerce.number().int().min(1000).max(3_600_000).default(60_000),
    TRUST_PROXY: z.string().default("false"),
    WORKER_RUN_ONCE: z
      .enum(["true", "false"])
      .default("false")
      .transform((rawFlag) => rawFlag === "true"),
    OPERATOR_API_TOKEN: z
      .string()
      .optional()
      .transform((rawToken) =>
        rawToken && rawToken.trim().length > 0 ? rawToken.trim() : undefined,
      )
      .refine(
        (trimmedToken) => !trimmedToken || trimmedToken.length >= 16,
        "OPERATOR_API_TOKEN must be at least 16 characters when configured",
      ),
    ALLOW_UNAUTHENTICATED_PROXY_MODE: z
      .enum(["true", "false"])
      .default("false")
      .transform((rawFlag) => rawFlag === "true"),
  })
  .superRefine((parsedEnvironment, refinementContext) => {
    const parsedCorsOrigins = parseCommaSeparatedList(parsedEnvironment.CORS_ORIGIN);
    if (parsedCorsOrigins.length === 0) {
      refinementContext.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["CORS_ORIGIN"],
        message: "CORS_ORIGIN must include at least one valid origin or '*'",
      });
    } else if (parsedCorsOrigins.includes("*") && parsedCorsOrigins.length > 1) {
      refinementContext.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["CORS_ORIGIN"],
        message: "CORS_ORIGIN cannot mix wildcard '*' with explicit origins",
      });
    } else {
      for (const originEntry of parsedCorsOrigins) {
        if (originEntry !== "*" && !isValidHttpOrigin(originEntry)) {
          refinementContext.addIssue({
            code: z.ZodIssueCode.custom,
            path: ["CORS_ORIGIN"],
            message: `Invalid CORS_ORIGIN entry "${originEntry}": expected http(s) origin without path`,
          });
        }
      }
    }

    try {
      parseTrustProxySetting(parsedEnvironment.TRUST_PROXY);
    } catch (trustProxyError) {
      refinementContext.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["TRUST_PROXY"],
        message:
          trustProxyError instanceof Error ? trustProxyError.message : String(trustProxyError),
      });
    }

    if (
      parsedEnvironment.NODE_ENV === "production" &&
      !parsedEnvironment.OPERATOR_API_TOKEN &&
      !parsedEnvironment.ALLOW_UNAUTHENTICATED_PROXY_MODE
    ) {
      refinementContext.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["OPERATOR_API_TOKEN"],
        message:
          "NODE_ENV=production requires OPERATOR_API_TOKEN (min 16 characters) or explicit ALLOW_UNAUTHENTICATED_PROXY_MODE=true",
      });
    }
  });

export interface QuorumConfig {
  nodeEnv: "development" | "test" | "production";
  port: number;
  host: string;
  logLevel: "fatal" | "error" | "warn" | "info" | "debug" | "trace";
  corsOrigins: string[];
  databaseUrl: string;
  stellarNetworkPassphrase: string;
  sorobanRpcUrl: string;
  authExpirationMinBufferLedgers: number;
  webauthnRpId: string;
  webauthnAllowedOrigins: string[];
  relayerUrl?: string;
  relayerApiKey?: string;
  relayerId?: string;
  workerPollIntervalMs: number;
  workerHeartbeatFile: string;
  outboundHttpTimeoutMs: number;
  bodyLimitBytes: number;
  rateLimitMax: number;
  rateLimitWindowMs: number;
  trustProxy: TrustProxySetting;
  trustProxySummary: string | false;
  workerRunOnce: boolean;
  operatorApiToken?: string;
  allowUnauthenticatedProxyMode: boolean;
}

export function loadConfig(env: Record<string, string | undefined> = process.env): QuorumConfig {
  if (env === process.env) {
    loadServerDotenv();
  }
  const parsed = envSchema.safeParse(env);
  if (!parsed.success) {
    const details = parsed.error.issues
      .map((i) => `${i.path.join(".") || "env"}: ${i.message}`)
      .join("; ");
    throw new Error(`Invalid environment configuration: ${details}`);
  }

  const raw = parsed.data;
  const corsOrigins = parseCommaSeparatedList(raw.CORS_ORIGIN);
  const allowedOrigins = parseCommaSeparatedList(raw.WEBAUTHN_ALLOWED_ORIGINS);
  const parsedTrustProxy = parseTrustProxySetting(raw.TRUST_PROXY);

  return {
    nodeEnv: raw.NODE_ENV,
    port: raw.PORT,
    host: raw.HOST,
    logLevel: raw.LOG_LEVEL,
    corsOrigins,
    databaseUrl: raw.DATABASE_URL,
    stellarNetworkPassphrase: raw.STELLAR_NETWORK_PASSPHRASE,
    sorobanRpcUrl: raw.SOROBAN_RPC_URL,
    authExpirationMinBufferLedgers: raw.AUTH_EXPIRATION_MIN_BUFFER_LEDGERS,
    webauthnRpId: raw.WEBAUTHN_RP_ID,
    webauthnAllowedOrigins: allowedOrigins,
    relayerUrl: raw.RELAYER_URL,
    relayerApiKey: raw.RELAYER_API_KEY,
    relayerId: raw.RELAYER_ID,
    workerPollIntervalMs: raw.WORKER_POLL_INTERVAL_MS,
    workerHeartbeatFile: raw.WORKER_HEARTBEAT_FILE,
    outboundHttpTimeoutMs: raw.OUTBOUND_HTTP_TIMEOUT_MS,
    bodyLimitBytes: raw.BODY_LIMIT_BYTES,
    rateLimitMax: raw.RATE_LIMIT_MAX,
    rateLimitWindowMs: raw.RATE_LIMIT_WINDOW_MS,
    trustProxy: parsedTrustProxy.trustProxy,
    trustProxySummary: parsedTrustProxy.trustProxySummary,
    workerRunOnce: raw.WORKER_RUN_ONCE,
    operatorApiToken: raw.OPERATOR_API_TOKEN,
    allowUnauthenticatedProxyMode: raw.ALLOW_UNAUTHENTICATED_PROXY_MODE,
  };
}

export function redactDatabaseUrl(url: string): string {
  try {
    const parsedUrl = new URL(url);
    if (parsedUrl.password) parsedUrl.password = "***";
    return parsedUrl.toString();
  } catch {
    return "[REDACTED_DB_URL]";
  }
}

export function redactConfigForLogs(config: QuorumConfig): Record<string, unknown> {
  return {
    nodeEnv: config.nodeEnv,
    port: config.port,
    host: config.host,
    logLevel: config.logLevel,
    corsOrigins: config.corsOrigins,
    databaseUrl: redactDatabaseUrl(config.databaseUrl),
    stellarNetworkPassphrase: config.stellarNetworkPassphrase,
    sorobanRpcUrl: config.sorobanRpcUrl,
    authExpirationMinBufferLedgers: config.authExpirationMinBufferLedgers,
    webauthnRpId: config.webauthnRpId,
    webauthnAllowedOrigins: config.webauthnAllowedOrigins,
    relayerUrl: config.relayerUrl ?? null,
    relayerId: config.relayerId ?? null,
    relayerApiKeyConfigured: Boolean(config.relayerApiKey),
    workerPollIntervalMs: config.workerPollIntervalMs,
    outboundHttpTimeoutMs: config.outboundHttpTimeoutMs,
    bodyLimitBytes: config.bodyLimitBytes,
    rateLimitMax: config.rateLimitMax,
    rateLimitWindowMs: config.rateLimitWindowMs,
    trustProxy: config.trustProxySummary,
    workerRunOnce: config.workerRunOnce,
    operatorAuthConfigured: Boolean(config.operatorApiToken),
    allowUnauthenticatedProxyMode: config.allowUnauthenticatedProxyMode,
  };
}
