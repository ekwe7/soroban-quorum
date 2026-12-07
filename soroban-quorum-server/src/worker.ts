import path from "node:path";
import { fileURLToPath } from "node:url";
import pino from "pino";
import { loadConfig, redactConfigForLogs } from "./config/index.js";
import { createDatabase } from "./database/index.js";
import { StellarRpcClient } from "./integrations/stellar/index.js";
import { OpenZeppelinRelayerClient } from "./integrations/openzeppelin/index.js";
import { runWorkerTick } from "./workers/expiration-worker.js";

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

  logger.info(
    { config: redactConfigForLogs(config) },
    "Soroban Quorum worker started",
  );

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
      logger.info(res, "Worker tick complete");
    } catch (err) {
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
