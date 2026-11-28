import { recordAudit } from "../authz/audit.js";
import { logger } from "../logger.js";

const MUTATING = new Set(["POST", "PUT", "PATCH", "DELETE"]);

/**
 * Safety net: every successful mutating request produces an audit row even if
 * a route handler forgot to add a domain-specific event. Route handlers should
 * still record richer before/after events for security-relevant changes.
 */
export function mutationAudit(req, res, next) {
  if (!MUTATING.has(req.method)) return next();
  res.on("finish", () => {
    if (res.statusCode >= 400) return;
    if (req.path === "/health" || req.path === "/ready") return;
    recordAudit(undefined, req, {
      action: "http.mutation",
      entityType: "HttpRoute",
      entityId: `${req.method} ${req.originalUrl.split("?")[0]}`.slice(0, 100),
      after: { status: res.statusCode },
    }).catch((err) => {
      logger.error({ err, reqId: req.requestId, path: req.path }, "mutation audit failed");
    });
  });
  next();
}
