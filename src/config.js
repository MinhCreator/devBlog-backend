import "dotenv/config";
import dotenv from "dotenv";
import { intEnv, boolEnv, listEnv } from "./lib/utils.js";

// ── Default config ───────────────────────────────────────────────────────
const DEFAULT_PORT = 3000;
const DEFAULT_LOG_LEVEL =
  process.env.NODE_ENV === "production" ? "info" : "debug";
const DEFAULT_COOKIE_SAME_SITE = "lax";
const DEFAULT_AUTHZ_MODE = "enforce";
const DEFAULT_RATE_LIMIT_STORE =
  process.env.NODE_ENV === "test" ? "memory" : "postgres";

export const config = {
  // ── server ───────────────────────────────────────────────────────
  port: intEnv("PORT", DEFAULT_PORT),
  isProduction: process.env.NODE_ENV === "production",
  trustProxyHops: intEnv("TRUST_PROXY_HOPS", 0),
  logLevel: process.env.LOG_LEVEL || DEFAULT_LOG_LEVEL,

  // ── database ─────────────────────────────────────────────────────
  databaseUrl: process.env.DATABASE_URL || "",

  // ── auth ─────────────────────────────────────────────────────────
  jwtSecret: process.env.JWT_SECRET || "",
  accessTtl: process.env.JWT_ACCESS_TTL || "15m",
  staffAccessTtl: process.env.JWT_STAFF_ACCESS_TTL || "8h",
  refreshTtlDays: intEnv("JWT_REFRESH_TTL_DAYS", 7),
  bcryptRounds: intEnv("BCRYPT_ROUNDS", 10),
  accountLockout: {
    maxFailures: intEnv("AUTH_MAX_FAILED_LOGINS", 5),
    lockMinutes: intEnv("AUTH_LOCK_MINUTES", 15),
  },

  // ── authorization ────────────────────────────────────────────────
  // "log" = shadow mode (record would-be denials, allow), "enforce" = deny.
  authzMode: (process.env.AUTHZ_MODE || DEFAULT_AUTHZ_MODE).toLowerCase(),
  // Invite-only by default. Set to "true" only for local/demo environments.
  allowSelfRegistration: boolEnv("ALLOW_SELF_REGISTRATION", false),

  // ── CORS / app origin ────────────────────────────────────────────
  /** Browser origin used to build invite/reset links in local environments. */
  publicAppUrl: process.env.PUBLIC_APP_URL || "http://localhost:5173",
  corsOrigins: listEnv("CORS_ORIGIN", ["http://localhost:3000"]),
  imageDns: process.env.IMAGE_URL || "",
  // ── cookie ───────────────────────────────────────────────────────
  cookieSameSite: (
    process.env.COOKIE_SAME_SITE || DEFAULT_COOKIE_SAME_SITE
  ).toLowerCase(),

  // ── rate limit ───────────────────────────────────────────────────
  rateLimit: {
    store: (
      process.env.RATE_LIMIT_STORE || DEFAULT_RATE_LIMIT_STORE
    ).toLowerCase(),
    registerWindowMin: intEnv("RATE_LIMIT_REGISTER_WINDOW_MIN", 60),
    registerMax: intEnv("RATE_LIMIT_REGISTER_MAX", 5),
    authWindowMin: intEnv("RATE_LIMIT_AUTH_WINDOW_MIN", 15),
    authMax: intEnv("RATE_LIMIT_AUTH_MAX", 10),
    sessionWindowMin: intEnv("RATE_LIMIT_SESSION_WINDOW_MIN", 15),
    sessionMax: intEnv("RATE_LIMIT_SESSION_MAX", 60),
    readWindowMin: intEnv("RATE_LIMIT_READ_WINDOW_MIN", 1),
    readMax: intEnv("RATE_LIMIT_READ_MAX", 120),
    writeWindowMin: intEnv("RATE_LIMIT_WRITE_WINDOW_MIN", 1),
    writeMax: intEnv("RATE_LIMIT_WRITE_MAX", 60),
    txnWriteWindowMin: intEnv("RATE_LIMIT_TXN_WRITE_WINDOW_MIN", 1),
    txnWriteMax: intEnv("RATE_LIMIT_TXN_WRITE_MAX", 120),
    heavyWindowMin: intEnv("RATE_LIMIT_HEAVY_WINDOW_MIN", 1),
    heavyMax: intEnv("RATE_LIMIT_HEAVY_MAX", 30),
    globalWindowMin: intEnv("RATE_LIMIT_GLOBAL_WINDOW_MIN", 15),
    globalMax: intEnv("RATE_LIMIT_GLOBAL_MAX", 1000),
  },

  // ── R2 / S3 ──────────────────────────────────────────────────────
  r2: {
    accountId: process.env.R2_ACCOUNT_ID || "",
    accessKeyId: process.env.R2_ACCESS_KEY_ID || "",
    secretAccessKey: process.env.R2_SECRET_ACCESS_KEY || "",
    bucket: process.env.R2_BUCKET_NAME || "devblog-images",
    // Optional S3 endpoint override (local MinIO, tests). Defaults to
    // https://<account_id>.r2.cloudflarestorage.com.
    endpoint: process.env.R2_ENDPOINT || "",
  },

  // ── uploads ──────────────────────────────────────────────────────
  imageMaxBytes: intEnv("UPLOAD_IMAGE_MAX_MB", 5) * 1024 * 1024,
  allowedMime: listEnv("UPLOAD_ALLOWED_MIME", [
    "image/jpeg",
    "image/png",
    "image/webp",
    "image/avif",
  ]),
  upload: {
    putUrlTtlSeconds: intEnv("UPLOAD_URL_TTL_SECONDS", 300),
    getUrlTtlSeconds: intEnv("UPLOAD_GET_URL_TTL_SECONDS", 600),
    pendingTtlMinutes: intEnv("UPLOAD_PENDING_TTL_MINUTES", 30),
  },

  // ── Other ──────────────────────────────────────────────────────
};

export function assertAuthConfig() {
  if (!config.databaseUrl) {
    throw new Error(
      "DATABASE_URL is not set. Copy .env.example to .env and configure it.",
    );
  }
  if (config.jwtSecret.length < 16) {
    throw new Error(
      "JWT_SECRET must be set to at least 16 characters. Copy .env.example to .env and generate one.",
    );
  }
  if (!["log", "enforce"].includes(config.authzMode)) {
    throw new Error('AUTHZ_MODE must be either "log" or "enforce"');
  }
  if (!["postgres", "memory"].includes(config.rateLimit.store)) {
    throw new Error('RATE_LIMIT_STORE must be either "postgres" or "memory"');
  }
  if (!["strict", "lax", "none"].includes(config.cookieSameSite)) {
    throw new Error(
      'COOKIE_SAME_SITE must be one of "strict", "lax", or "none"',
    );
  }
  if (config.cookieSameSite === "none" && !config.isProduction) {
    throw new Error(
      'COOKIE_SAME_SITE="none" requires NODE_ENV=production (Secure cookies)',
    );
  }
}

export function assertR2Config() {
  const missing = [];
  if (!config.r2.endpoint && !config.r2.accountId)
    missing.push("R2_ACCOUNT_ID");
  if (!config.r2.accessKeyId) missing.push("R2_ACCESS_KEY_ID");
  if (!config.r2.secretAccessKey) missing.push("R2_SECRET_ACCESS_KEY");
  if (missing.length > 0) {
    throw new Error(
      `Cloudflare R2 is not configured: set ${missing.join(", ")}. Copy .env.example to .env and configure them.`,
    );
  }
}
