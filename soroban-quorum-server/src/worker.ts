import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import pino from "pino";
import { loadConfig, redactConfigForLogs } from "./config/index.js";
import { createDatabase } from "./database/index.js";
import { StellarRpcClient } from "./integrations/stellar/index.js";
import { OpenZeppelinRelayerClient } from "./integrations/openzeppelin/index.js";
import { runWorkerTick } from "./workers/expiration-worker.js";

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
  const logger = pino({ level: config.logLevel });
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
      const res = await runWorkerTick({ db, rpcClient, relayerClient, logger });
      await writeWorkerHeartbeat(config.workerHeartbeatFile, "ok");
      logger.info(res, "Worker tick complete");
    } catch (err) {
      await writeWorkerHeartbeat(config.workerHeartbeatFile, "tick_error").catch(() => {});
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
