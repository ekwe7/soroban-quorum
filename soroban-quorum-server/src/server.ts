import { loadConfig, redactConfigForLogs } from "./config/index.js";
import { createDatabase } from "./database/index.js";
import { StellarRpcClient } from "./integrations/stellar/index.js";
import { OpenZeppelinRelayerClient } from "./integrations/openzeppelin/index.js";
import { buildApp } from "./app.js";

async function main() {
  const config = loadConfig();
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

  const app = await buildApp({ config, db, rpcClient, relayerClient });

  const shutdown = async () => {
    await app.close();
    await pool.end();
    process.exit(0);
  };
  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);

  await app.listen({ port: config.port, host: config.host });
  app.log.info(
    { config: redactConfigForLogs(config) },
    `Soroban Quorum API listening on http://${config.host}:${config.port}`,
  );
}

main().catch((err) => {
  console.error("Failed to start Soroban Quorum API:", err);
  process.exit(1);
});
