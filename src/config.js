import "dotenv/config";
import dotenv from "dotenv";

export function int(name, fallback) {
  const raw = process.env[name];
  if (raw === undefined || raw === "") return fallback;
  const value = Number(raw);
  if (Number.isNaN(value))
    throw new Error(`${name} must be a number, got "${raw}"`);
  return value;
}

export const config = {
  port: int("PORT", 3000),
  databaseUrl: process.env.DATABASE_URL || "",
  /** Browser origin used to build invite/reset links in local environments. */
  publicAppUrl: process.env.PUBLIC_APP_URL || "http://localhost:5173",
  corsOrigins: (process.env.CORS_ORIGIN || "http://localhost:3000")
    .split(",")
    .map((origin) => origin.trim())
    .filter(Boolean),
  jwtSecret: process.env.JWT_SECRET || "",
  accessTtl: process.env.JWT_ACCESS_TTL || "15m",
  staffAccessTtl: process.env.JWT_STAFF_ACCESS_TTL || "8h",
  refreshTtlDays: int("JWT_REFRESH_TTL_DAYS", 7),
  bcryptRounds: int("BCRYPT_ROUNDS", 10),
  isProduction: process.env.NODE_ENV === "production",
  trustProxyHops: int("TRUST_PROXY_HOPS", 0),
  logLevel: process.env.LOG_LEVEL || (process.env.NODE_ENV === "production" ? "info" : "debug"),
  cookieSameSite: (process.env.COOKIE_SAME_SITE || "lax").toLowerCase(),
  // "log" = shadow mode (record would-be denials, allow), "enforce" = deny.
  authzMode: (process.env.AUTHZ_MODE || "enforce").toLowerCase(),
  // Invite-only by default. Set to "true" only for local/demo environments.
  allowSelfRegistration: process.env.ALLOW_SELF_REGISTRATION === "true",
  accountLockout: {
    maxFailures: int("AUTH_MAX_FAILED_LOGINS", 5),
    lockMinutes: int("AUTH_LOCK_MINUTES", 15),
  },
  rateLimit: {
    store: (
      process.env.RATE_LIMIT_STORE ||
      (process.env.NODE_ENV === "test" ? "memory" : "postgres")
    ).toLowerCase(),
    registerWindowMin: int("RATE_LIMIT_REGISTER_WINDOW_MIN", 60),
    registerMax: int("RATE_LIMIT_REGISTER_MAX", 5),
    authWindowMin: int("RATE_LIMIT_AUTH_WINDOW_MIN", 15),
    authMax: int("RATE_LIMIT_AUTH_MAX", 10),
    sessionWindowMin: int("RATE_LIMIT_SESSION_WINDOW_MIN", 15),
    sessionMax: int("RATE_LIMIT_SESSION_MAX", 60),
    readWindowMin: int("RATE_LIMIT_READ_WINDOW_MIN", 1),
    readMax: int("RATE_LIMIT_READ_MAX", 120),
    writeWindowMin: int("RATE_LIMIT_WRITE_WINDOW_MIN", 1),
    writeMax: int("RATE_LIMIT_WRITE_MAX", 60),
    txnWriteWindowMin: int("RATE_LIMIT_TXN_WRITE_WINDOW_MIN", 1),
    txnWriteMax: int("RATE_LIMIT_TXN_WRITE_MAX", 120),
    heavyWindowMin: int("RATE_LIMIT_HEAVY_WINDOW_MIN", 1),
    heavyMax: int("RATE_LIMIT_HEAVY_MAX", 30),
    globalWindowMin: int("RATE_LIMIT_GLOBAL_WINDOW_MIN", 15),
    globalMax: int("RATE_LIMIT_GLOBAL_MAX", 1000),
  },
  isRender: process.env.IS_RENDER === "y",
  imageMaxBytes: int("UPLOAD_IMAGE_MAX_MB", 5) * 1024 * 1024,
  allowedMime: (
    process.env.UPLOAD_ALLOWED_MIME ||
    process.env.UPLOAD_ALLOWED_MINE ||
    "image/jpeg,image/png,image/webp,image/avif"
  )
    .split(/\s*,\s*/)
    .map((m) => m.trim())
    .filter(Boolean),
  r2: {
    accountId: process.env.R2_ACCOUNT_ID || "",
    accessKeyId: process.env.R2_ACCESS_KEY_ID || "",
    secretAccessKey: process.env.R2_SECRET_ACCESS_KEY || "",
    bucket: process.env.R2_BUCKET_NAME || "devblog-images",
    // Optional S3 endpoint override (local MinIO, tests). Defaults to
    // https://<account_id>.r2.cloudflarestorage.com.
    endpoint: process.env.R2_ENDPOINT || "",
  },
  upload: {
    putUrlTtlSeconds: int("UPLOAD_URL_TTL_SECONDS", 300),
    getUrlTtlSeconds: int("UPLOAD_GET_URL_TTL_SECONDS", 600),
    pendingTtlMinutes: int("UPLOAD_PENDING_TTL_MINUTES", 30),
  },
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
    throw new Error('COOKIE_SAME_SITE must be one of "strict", "lax", or "none"');
  }
  if (config.cookieSameSite === "none" && !config.isProduction) {
    throw new Error('COOKIE_SAME_SITE="none" requires NODE_ENV=production (Secure cookies)');
  }
}

export function assertR2Config() {
  const missing = [];
  if (!config.r2.endpoint && !config.r2.accountId) missing.push("R2_ACCOUNT_ID");
  if (!config.r2.accessKeyId) missing.push("R2_ACCESS_KEY_ID");
  if (!config.r2.secretAccessKey) missing.push("R2_SECRET_ACCESS_KEY");
  if (missing.length > 0) {
    throw new Error(
      `Cloudflare R2 is not configured: set ${missing.join(", ")}. Copy .env.example to .env and configure them.`,
    );
  }
}

