import fs from "node:fs";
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

const envSchema = z.object({
  NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
  PORT: z.coerce.number().int().min(1).max(65535).default(3001),
  HOST: z.string().min(1).default("0.0.0.0"),
  LOG_LEVEL: z.enum(["fatal", "error", "warn", "info", "debug", "trace"]).default("info"),
  CORS_ORIGIN: z.string().min(1).default("http://localhost:5173"),
  DATABASE_URL: z
    .string()
    .min(1)
    .default("postgresql://quorum:quorum_dev_password@localhost:5437/soroban_quorum"),
  STELLAR_NETWORK_PASSPHRASE: z
    .string()
    .min(1)
    .default("Test SDF Network ; September 2015"),
  SOROBAN_RPC_URL: z.string().url().default("https://soroban-testnet.stellar.org"),
  AUTH_EXPIRATION_MIN_BUFFER_LEDGERS: z.coerce.number().int().min(1).default(120),
  WEBAUTHN_RP_ID: z.string().min(1).default("localhost"),
  WEBAUTHN_ALLOWED_ORIGINS: z
    .string()
    .default("http://localhost:5173,http://localhost:3001"),
  RELAYER_URL: z
    .string()
    .optional()
    .transform((v) => (v && v.trim().length > 0 ? v.trim() : undefined))
    .refine((v) => !v || /^https?:\/\//.test(v), "RELAYER_URL must be an http(s) URL"),
  RELAYER_API_KEY: z
    .string()
    .optional()
    .transform((v) => (v && v.trim().length > 0 ? v.trim() : undefined)),
  WORKER_POLL_INTERVAL_MS: z.coerce.number().int().min(500).default(5000),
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
}).superRefine((parsedEnvironment, refinementContext) => {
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
  corsOrigin: string;
  databaseUrl: string;
  stellarNetworkPassphrase: string;
  sorobanRpcUrl: string;
  authExpirationMinBufferLedgers: number;
  webauthnRpId: string;
  webauthnAllowedOrigins: string[];
  relayerUrl?: string;
  relayerApiKey?: string;
  workerPollIntervalMs: number;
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
  const allowedOrigins = raw.WEBAUTHN_ALLOWED_ORIGINS.split(",")
    .map((s) => s.trim())
    .filter((s) => s.length > 0);

  return {
    nodeEnv: raw.NODE_ENV,
    port: raw.PORT,
    host: raw.HOST,
    logLevel: raw.LOG_LEVEL,
    corsOrigin: raw.CORS_ORIGIN,
    databaseUrl: raw.DATABASE_URL,
    stellarNetworkPassphrase: raw.STELLAR_NETWORK_PASSPHRASE,
    sorobanRpcUrl: raw.SOROBAN_RPC_URL,
    authExpirationMinBufferLedgers: raw.AUTH_EXPIRATION_MIN_BUFFER_LEDGERS,
    webauthnRpId: raw.WEBAUTHN_RP_ID,
    webauthnAllowedOrigins: allowedOrigins,
    relayerUrl: raw.RELAYER_URL,
    relayerApiKey: raw.RELAYER_API_KEY,
    workerPollIntervalMs: raw.WORKER_POLL_INTERVAL_MS,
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
    corsOrigin: config.corsOrigin,
    databaseUrl: redactDatabaseUrl(config.databaseUrl),
    stellarNetworkPassphrase: config.stellarNetworkPassphrase,
    sorobanRpcUrl: config.sorobanRpcUrl,
    authExpirationMinBufferLedgers: config.authExpirationMinBufferLedgers,
    webauthnRpId: config.webauthnRpId,
    webauthnAllowedOrigins: config.webauthnAllowedOrigins,
    relayerUrl: config.relayerUrl ?? null,
    relayerApiKeyConfigured: Boolean(config.relayerApiKey),
    workerPollIntervalMs: config.workerPollIntervalMs,
    workerRunOnce: config.workerRunOnce,
    operatorAuthConfigured: Boolean(config.operatorApiToken),
    allowUnauthenticatedProxyMode: config.allowUnauthenticatedProxyMode,
  };
}
