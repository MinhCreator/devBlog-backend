import pinoHttp from "pino-http";
import { logger } from "../logger.js";

/**
 * Request logger built on pino-http, wired to the shared pino logger.
 *
 * Logs every incoming request (and its response) once the response finishes.
 * Relies on `req.requestId`, which is set by the request-context middleware
 * that must run before this one. Levels:
 *  - error: 5xx responses or thrown errors
 *  - warn:  4xx responses
 *  - info:  everything else
 *
 * `req.log` and `res.log` are also available to route handlers for
 * application-level log lines within a request.
 */
export const pinoHttpMiddleware = pinoHttp({
  logger,
  genReqId: (req) => req.requestId,
  customAttributes: (req, res) => ({
    requestId: req.requestId,
  }),
});
