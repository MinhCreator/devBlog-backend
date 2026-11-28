import crypto from "node:crypto";

/** Attach a request id for logs, audit rows, and support investigations. */
export function requestContext(req, res, next) {
  const incoming = req.get("X-Request-Id");
  req.requestId =
    typeof incoming === "string" && incoming.length > 0 && incoming.length <= 100
      ? incoming
      : crypto.randomUUID();
  res.setHeader("X-Request-Id", req.requestId);
  next();
}
