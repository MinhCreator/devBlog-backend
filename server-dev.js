import createApp from "./src/app.js";
import { assertAuthConfig, assertR2Config, config} from "./src/config.js";
import { prisma } from "./src/prisma.js";

// Use for testing
assertAuthConfig();
assertR2Config();

const app = createApp();

export const server = app.listen(config.port, () => {
  console.log(`🚀 Kernel Blog API launching at http://localhost:${config.port}`);
});
async function shutdown(signal) {
  console.log(`\n${signal} received, shutting down...`);
  server.close(async () => {
    await prisma.$disconnect();
    process.exit(0);
  });
  setTimeout(() => process.exit(1), 10_000).unref();
}

process.on("SIGINT", () => shutdown("SIGINT"));
process.on("SIGTERM", () => shutdown("SIGTERM"));
