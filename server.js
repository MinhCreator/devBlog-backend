import createApp from "./src/app.js";
import { assertAuthConfig, config, assertR2Config } from "./src/config.js";
import { prisma } from "./src/prisma.js";
import { logger } from "./src/logger.js";

// Use for testing
assertAuthConfig();
assertR2Config();

const app = createApp();

export const server = app.listen(config.port, () => {
  logger.info({ port: config.port }, "🚀 Kernel Blog API launching");
});

async function shutdown(signal) {
  logger.info({ signal }, "shutting down");
  server.close(async () => {
    await prisma.$disconnect();
    process.exit(0);
  });
  setTimeout(() => process.exit(1), 10_000).unref();
}

process.on("SIGINT", () => shutdown("SIGINT"));
process.on("SIGTERM", () => shutdown("SIGTERM"));
