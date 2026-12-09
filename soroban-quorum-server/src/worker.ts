import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import pino from "pino";
import { loadConfig, redactConfigForLogs } from "./config/index.js";
import { createDatabase } from "./database/index.js";
import { StellarRpcClient } from "./integrations/stellar/index.js";
import { OpenZeppelinRelayerClient } from "./integrations/openzeppelin/index.js";
import { getRelayerOperationalMetrics, incrementRelayerMetrics } from "./modules/metrics/index.js";
import { runWorkerTick } from "./workers/expiration-worker.js";

const SENSITIVE_SECRET_KEYS = [
  "authorization",
  "cookie",
  "token",
  "accessToken",
  "bearerToken",
  "refreshToken",
  "operatorApiToken",
  "apiKey",
  "relayerApiKey",
  "relayerAuth",
  "privateKey",
  "secretKey",
  "signingKey",
  "secret",
  "password",
  "databaseUrl",
  "credentials",
  "signatureHex",
  "signedAuthEntryXdr",
  "signedTransactionXdr",
  "clientDataJSON",
  "authenticatorData",
  "attestationObject",
] as const;

export const LOG_REDACT_PATHS: string[] = [
  "req.headers.authorization",
  "req.headers.cookie",
  'req.headers["x-api-key"]',
  "res.headers.set-cookie",
  'res.headers["set-cookie"]',
  "headers.authorization",
  "headers.cookie",
  'headers["x-api-key"]',
  "*.headers.authorization",
  "*.headers.cookie",
  '*.headers["x-api-key"]',
  "*.*.headers.authorization",
  "*.*.headers.cookie",
  '*.*.headers["x-api-key"]',
  '*.["set-cookie"]',
  '["x-api-key"]',
  '*.["x-api-key"]',
  '*.*.["x-api-key"]',
  "err.headers.authorization",
  "err.config.headers.authorization",
  "err.response.headers.authorization",
  "err.response.config.headers.authorization",
  "err.request.headers.authorization",
  'err.headers["x-api-key"]',
  'err.config.headers["x-api-key"]',
  'err.response.headers["x-api-key"]',
  'err.response.config.headers["x-api-key"]',
  "webauthn.signature",
  "*.webauthn.signature",
  "*.*.webauthn.signature",
  "assertion.signature",
  "*.assertion.signature",
  "response.signature",
  "*.response.signature",
  ...SENSITIVE_SECRET_KEYS.flatMap((key) => [
    key,
    `*.${key}`,
    `*.*.${key}`,
    `*.*.*.${key}`,
    `*.[*].${key}`,
    `[*].${key}`,
  ]),
];

/**
 * Creates the Pino logger for the background worker with secret/credential redaction enabled.
 */
export function createWorkerLogger(
  level: string,
  destination?: pino.DestinationStream,
): pino.Logger {
  const options: pino.LoggerOptions = {
    level,
    redact: {
      paths: LOG_REDACT_PATHS,
      censor: "[Redacted]",
    },
  };
  return destination ? pino(options, destination) : pino(options);
}

export interface WorkerHeartbeatPayload {
  status: "started" | "ok" | "tick_error";
  pid: number;
  updatedAt: string;
}

/**
 * Writes a liveness heartbeat JSON file atomically so container healthchecks can verify the worker loop is active.
 */
export async function writeWorkerHeartbeat(
  heartbeatFile: string,
  status: WorkerHeartbeatPayload["status"] = "ok",
  now: Date = new Date(),
): Promise<void> {
  const payload: WorkerHeartbeatPayload = {
    status,
    pid: process.pid,
    updatedAt: now.toISOString(),
  };
  await fs.promises.mkdir(path.dirname(heartbeatFile), { recursive: true });
  const tempPath = `${heartbeatFile}.${process.pid}.tmp`;
  await fs.promises.writeFile(tempPath, `${JSON.stringify(payload)}\n`, "utf8");
  await fs.promises.rename(tempPath, heartbeatFile);
}

/**
 * Returns true if the heartbeat file exists, parses cleanly, and its `updatedAt` timestamp is within `maxAgeMs`.
 */
export async function isWorkerHeartbeatHealthy(
  heartbeatFile: string,
  maxAgeMs: number,
  nowMs: number = Date.now(),
): Promise<boolean> {
  try {
    const raw = await fs.promises.readFile(heartbeatFile, "utf8");
    const parsed = JSON.parse(raw) as Partial<WorkerHeartbeatPayload>;
    if (typeof parsed.updatedAt !== "string") {
      return false;
    }
    const updatedMs = Date.parse(parsed.updatedAt);
    if (!Number.isFinite(updatedMs)) {
      return false;
    }
    return nowMs - updatedMs <= maxAgeMs;
  } catch {
    return false;
  }
}

async function main() {
  const config = loadConfig();
  const logger = createWorkerLogger(config.logLevel);
  const { pool, db } = createDatabase(config.databaseUrl);
  const rpcClient = new StellarRpcClient(
    config.sorobanRpcUrl,
    config.stellarNetworkPassphrase,
    config.outboundHttpTimeoutMs,
  );
  const relayerClient = config.relayerUrl
    ? new OpenZeppelinRelayerClient({
        url: config.relayerUrl,
        apiKey: config.relayerApiKey,
        relayerId: config.relayerId,
        timeoutMs: config.outboundHttpTimeoutMs,
      })
    : undefined;

  logger.info({ config: redactConfigForLogs(config) }, "Soroban Quorum worker started");
  await writeWorkerHeartbeat(config.workerHeartbeatFile, "started");

  let running = true;
  const shutdown = async () => {
    running = false;
    await pool.end();
    process.exit(0);
  };
  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);

  do {
    try {
      const res = await runWorkerTick({
        db,
        rpcClient,
        relayerClient,
        logger,
        outboundHttpTimeoutMs: config.outboundHttpTimeoutMs,
      });
      await writeWorkerHeartbeat(config.workerHeartbeatFile, "ok");
      logger.info(res, "Worker tick complete");
      const metricsSnapshot = await getRelayerOperationalMetrics(db).catch(() => null);
      if (metricsSnapshot) {
        logger.info(
          { event: "WORKER_METRICS_SNAPSHOT", metrics: metricsSnapshot },
          "WORKER_METRICS_SNAPSHOT",
        );
      }
    } catch (err) {
      await writeWorkerHeartbeat(config.workerHeartbeatFile, "tick_error").catch(() => {});
      await incrementRelayerMetrics(db, { relayer_worker_tick_error_total: 1 }, logger);
      logger.error({ err: err instanceof Error ? err.message : String(err) }, "Worker tick failed");
    }
    if (config.workerRunOnce) break;
    await new Promise((resolve) => setTimeout(resolve, config.workerPollIntervalMs));
  } while (running);

  await pool.end();
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  main().catch((err) => {
    console.error("Worker crashed:", err);
    process.exit(1);
  });
}
