import { rateLimit, ipKeyGenerator } from "express-rate-limit";
import { config } from "../config.js";
import { PostgresRateLimitStore } from "./rate-limit-store.js";

const DEFAULT_MESSAGE = "Too many requests, please try again later.";

function toPositiveInt(value, fallback) {
  const n = Number(value);
  if (Number.isFinite(n) && n > 0) return Math.floor(n);
  return fallback;
}

// In the test env the auth suite performs ~8 registrations from one IP,
// which would 429 against the strict register tier. Skip shared tiers
// under test unless the rate-limit suite explicitly opts back in.
function isBypassedForTests() {
  return process.env.NODE_ENV === "test" && !process.env.RATE_LIMIT_TESTING;
}

function jsonHandler(req, res, next, options) {
  res.status(options.statusCode).json({
    error: { code: "TOO_MANY_REQUESTS", message: options.message },
  });
}

// Smart default key: authenticated users share nothing (NAT-safe),
// anonymous brute-force surfaces key by IP + account identifier.
function defaultKeyGenerator(req) {
  const sub = req.auth?.sub;
  if (typeof sub === "string" && sub) return `user:${sub}`;
  const id = (req.body?.email ?? req.body?.staffId ?? "").toString().trim().toLowerCase().slice(0, 254);
  const ip = ipKeyGenerator(req.ip);
  return id ? `ip:${ip}:${id}` : `ip:${ip}`;
}

function buildLimiter({ windowMin, max, message, ...rest }) {
  const windowMs = toPositiveInt(windowMin, 15) * 60 * 1000;
  return rateLimit({
    windowMs,
    max: toPositiveInt(max, 100),
    message: message ?? DEFAULT_MESSAGE,
    standardHeaders: "draft-8",
    legacyHeaders: false,
    keyGenerator: defaultKeyGenerator,
    handler: jsonHandler,
    skip: (req) => isBypassedForTests() || req.path === "/health",
    ...(config.rateLimit.store === "memory"
      ? {}
      : { store: new PostgresRateLimitStore() }),
    ...rest,
  });
}

/**
 * Generic per-route limiter (kept for the ~70 existing call sites).
 * @param {number} window_min window in minutes
 * @param {number} maxReq max requests per window
 * @param {string} [messageRes] custom message (JSON `error.message`)
 * @param {object} [overrides] express-rate-limit options (e.g. skipSuccessfulRequests)
 */
export function rate_limit(window_min, maxReq, messageRes, overrides = {}) {
  return buildLimiter({
    windowMin: window_min,
    max: maxReq,
    message: messageRes ?? undefined,
    ...overrides,
  });
}

// ---- Named tiers (prefer these for new routes) ----
const rl = config.rateLimit;
export const registerLimiter = buildLimiter({ windowMin: rl.registerWindowMin, max: rl.registerMax });
export const authLimiter = buildLimiter({
  windowMin: rl.authWindowMin,
  max: rl.authMax,
  skipSuccessfulRequests: true,
});
export const sessionLimiter = buildLimiter({ windowMin: rl.sessionWindowMin, max: rl.sessionMax });
export const readLimiter = buildLimiter({ windowMin: rl.readWindowMin, max: rl.readMax });
export const writeLimiter = buildLimiter({ windowMin: rl.writeWindowMin, max: rl.writeMax });
export const txnWriteLimiter = buildLimiter({ windowMin: rl.txnWriteWindowMin, max: rl.txnWriteMax });
export const heavyLimiter = buildLimiter({ windowMin: rl.heavyWindowMin, max: rl.heavyMax });

export const globalLimiter = buildLimiter({
  windowMin: rl.globalWindowMin,
  max: rl.globalMax,
  skip: (req) =>
    isBypassedForTests() || req.path === "/health" || req.path.startsWith("/api-docs"),
});

// Backwards-compatible global (generous DoS net; replaces the old 100/15min).
export const limiter = globalLimiter;
