import pino from "pino";
import { config } from "./config.js";

const isTest = process.env.NODE_ENV === "test";
const isDev = process.env.NODE_ENV !== "production";

/**
 * Shared pino logger for the Kernel Blog API.
 *
 * Development (NODE_ENV != production, not test): pretty-printed, colorized
 * output via the pino-pretty transport so dev sessions are easy to read.
 * Production: structured JSON to stdout (one log object per line).
 * Test: level "silent" so test runs stay quiet.
 */
const transport = isDev && !isTest
  ? {
      target: "pino-pretty",
      options: {
        colorize: true,
        translateTime: "SYS:standard",
        ignore: "pid,hostname",
      },
    }
  : undefined;

const opts = {
  level: config.logLevel,
  redact: ["req.headers.authorization", "req.headers.cookie"],
};
if (transport) opts.transport = transport;

export const logger = pino(opts);
