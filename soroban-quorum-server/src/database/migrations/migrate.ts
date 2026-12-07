import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import pg from "pg";
import { loadConfig } from "../../config/index.js";

const MIGRATION_ADVISORY_LOCK_ID = 77441122;

function resolveMigrationsDir(): string {
  const thisDir = path.dirname(fileURLToPath(import.meta.url));
  const direct = thisDir;
  if (fs.readdirSync(direct).some((f) => f.endsWith(".sql"))) {
    return direct;
  }
  const srcFallback = path.resolve(thisDir, "../../../src/database/migrations");
  if (fs.existsSync(srcFallback)) {
    return srcFallback;
  }
  throw new Error(`Could not locate SQL migrations directory from ${thisDir}`);
}

export async function runMigrations(databaseUrl: string): Promise<string[]> {
  const migrationsDir = resolveMigrationsDir();
  const files = fs
    .readdirSync(migrationsDir)
    .filter((f) => f.endsWith(".sql"))
    .sort();

  const client = new pg.Client({ connectionString: databaseUrl });
  await client.connect();
  const applied: string[] = [];

  try {
    await client.query("SELECT pg_advisory_lock($1)", [MIGRATION_ADVISORY_LOCK_ID]);
    await client.query(`
      CREATE TABLE IF NOT EXISTS _quorum_migrations (
        filename TEXT PRIMARY KEY,
        applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
    `);

    for (const file of files) {
      const existing = await client.query(
        "SELECT filename FROM _quorum_migrations WHERE filename = $1",
        [file],
      );
      if (existing.rowCount && existing.rowCount > 0) {
        continue;
      }
      const sqlContent = fs.readFileSync(path.join(migrationsDir, file), "utf8");
      await client.query("BEGIN");
      try {
        await client.query(sqlContent);
        await client.query("INSERT INTO _quorum_migrations (filename) VALUES ($1)", [file]);
        await client.query("COMMIT");
        applied.push(file);
      } catch (err) {
        await client.query("ROLLBACK");
        throw err;
      }
    }
    return applied;
  } finally {
    await client
      .query("SELECT pg_advisory_unlock($1)", [MIGRATION_ADVISORY_LOCK_ID])
      .catch(() => {});
    await client.end();
  }
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const cfg = loadConfig();
  runMigrations(cfg.databaseUrl)
    .then((applied) => {
      console.log(
        applied.length === 0
          ? "Migrations up to date."
          : `Applied migrations: ${applied.join(", ")}`,
      );
      process.exit(0);
    })
    .catch((err) => {
      console.error("Migration failed:", err);
      process.exit(1);
    });
}
