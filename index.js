import createApp from "./src/app.js";
import { config } from "./src/config.js";
import { prisma } from "./src/prisma.js";
import { logger } from "./src/logger.js";

const app = createApp();

export const server = app.listen(config.port, () => {
  logger.info({ port: config.port }, "🚀 Kernel Blog API launching");
});
export default app;
