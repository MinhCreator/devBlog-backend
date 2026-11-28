import crypto from "node:crypto";
import jwt from "jsonwebtoken";
import { config } from "../config.js";

const ISSUER = "devblog-auth";
const REFRESH_COOKIE = "refreshToken";

function refreshCookieOptions() {
  return {
    httpOnly: true,
    secure: config.isProduction,
    sameSite: config.cookieSameSite,
    path: "/api/auth",
    maxAge: config.refreshTtlDays * 24 * 60 * 60 * 1000,
  };
}

export function signAccessToken(user) {
  return jwt.sign(
    {
      kind: "user",
      role: user.role,
      email: user.email,
      tokenVersion: user.tokenVersion ?? 0,
    },
    config.jwtSecret,
    {
      subject: user.id,
      issuer: ISSUER,
      expiresIn: config.accessTtl,
    },
  );
}

/** Short-lived floor token issued by badge number + PIN. */
export function signStaffAccessToken(staff) {
  return jwt.sign(
    {
      kind: "staff",
      role: "STAFF",
      staffId: staff.id,
      tokenVersion: 0,
    },
    config.jwtSecret,
    {
      subject: staff.id,
      issuer: ISSUER,
      expiresIn: config.staffAccessTtl,
    },
  );
}

export function verifyAccessToken(token) {
  return jwt.verify(token, config.jwtSecret, { issuer: ISSUER });
}

export function generateRefreshTokenValue() {
  return crypto.randomBytes(48).toString("base64url");
}

export function hashRefreshToken(value) {
  return crypto.createHash("sha256").update(value).digest("hex");
}

export function refreshExpiryDate() {
  return new Date(Date.now() + config.refreshTtlDays * 24 * 60 * 60 * 1000);
}

export function setRefreshTokenCookie(res, token) {
  res.cookie(REFRESH_COOKIE, token, refreshCookieOptions());
}

export function clearRefreshTokenCookie(res) {
  res.clearCookie(REFRESH_COOKIE, refreshCookieOptions());
}