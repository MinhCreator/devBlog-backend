import { execSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import EmbeddedPostgres from "embedded-postgres";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");

// The bundled Postgres links against libraries shipped inside the package.
// npm does not always run its symlink-hydration postinstall (and ld.so needs
// an LD_LIBRARY_PATH hint), so prepare them here before initdb runs.
const embeddedRoot = path.resolve(
  path.dirname(fileURLToPath(import.meta.resolve("@embedded-postgres/linux-x64"))),
  "..",
);
const embeddedLib = path.join(embeddedRoot, "native", "lib");
for (const { source, target } of JSON.parse(
  readFileSync(path.join(embeddedRoot, "native", "pg-symlinks.json"), "utf8"),
)) {
  const targetPath = path.join(embeddedRoot, target);
  if (existsSync(targetPath)) continue;
  mkdirSync(path.dirname(targetPath), { recursive: true });
  symlinkSync(path.relative(path.dirname(targetPath), path.join(embeddedRoot, source)), targetPath);
}
process.env.LD_LIBRARY_PATH = [embeddedLib, process.env.LD_LIBRARY_PATH]
  .filter(Boolean)
  .join(path.delimiter);

export async function startTestDatabase() {
  const databaseDir = mkdtempSync(path.join(os.tmpdir(), "devblog-pg-"));
  const port = 5600 + (process.pid % 300);
  const password = "test-password";

  const postgres = new EmbeddedPostgres({
    databaseDir,
    user: "postgres",
    password,
    port,
    persistent: false,
  });

  await postgres.initialise();
  await postgres.start();
  await postgres.createDatabase("devblog_test");

  process.env.DATABASE_URL = `postgresql://postgres:${password}@127.0.0.1:${port}/devblog_test`;
  // prisma7.config.ts points the datasource at DIRECT_URL — mirror the
  // embedded URL there or `prisma db push` migrates whatever .env targets.
  process.env.DIRECT_URL = process.env.DATABASE_URL;
  process.env.JWT_SECRET ||= "test-secret-do-not-use-in-production-123456";

  // Apply the checked-in migrations. The initial migration creates the
  // uuid-ossp extension required by the schema's uuid_generate_v4() defaults.
  execSync("npx prisma migrate deploy", {
    cwd: repoRoot,
    env: process.env,
    stdio: "pipe",
  });

  return {
    url: process.env.DATABASE_URL,
    async stop() {
      await postgres.stop();
      rmSync(databaseDir, { recursive: true, force: true });
    },
  };
}
