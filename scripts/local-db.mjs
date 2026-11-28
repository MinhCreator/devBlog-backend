import { existsSync } from "node:fs";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";
import EmbeddedPostgres from "embedded-postgres";

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));

const databaseDir = process.env.PG_DATA_DIR || path.join(root, ".pgdata");
const port = Number(process.env.PG_PORT || 5432);
const user = process.env.PG_USER || "postgres";
const password = process.env.PG_PASSWORD || "postgres";
const database = process.env.PG_DATABASE || "wms";

const postgres = new EmbeddedPostgres({
  databaseDir,
  user,
  password,
  port,
  persistent: true,
});

if (!existsSync(path.join(databaseDir, "PG_VERSION"))) {
  await postgres.initialise();
}

await postgres.start();

try {
  await postgres.createDatabase(database);
} catch (error) {
  if (!String(error?.message || error).toLowerCase().includes("already exists")) throw error;
}

const url = `postgresql://${user}:${password}@127.0.0.1:${port}/${database}`;
console.log(`Postgres ready on port ${port} (data dir: ${databaseDir})`);
console.log(`DATABASE_URL=${url}`);
console.log("Press Ctrl+C to stop.");

async function shutdown() {
  try {
    await postgres.stop();
  } finally {
    process.exit(0);
  }
}

process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
