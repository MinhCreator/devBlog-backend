import bcrypt from "bcryptjs";
import crypto from "node:crypto";
import { config } from "../config.js";
import { imageUrl } from "../lib/utils.js";
import { prisma } from "../prisma.js";
import { ApiError } from "../errors.js";
import { permissionsForRole, SECURITY_ROLES } from "../authz/roles.js";
import {
  generateRefreshTokenValue,
  hashRefreshToken,
  refreshExpiryDate,
  signAccessToken,
} from "./token.js";

const INVITE_TTL_DAYS = 7;
const RESET_TTL_MINUTES = 60;

/**
 * Generate a unique handle from email or name.
 * Uses the local part of email (before @) or firstName+lastName,
 * sanitized to alphanumeric + underscore/hyphen, and appends a
 * number if needed to ensure uniqueness.
 */
async function generateUniqueHandle(tx, email, firstName, lastName) {
  // Start with email local part or name
  let base = email.split("@")[0].toLowerCase();
  if ((!base || base.length < 2) && (firstName || lastName)) {
    base = `${firstName ?? ""}${lastName ?? ""}`
      .toLowerCase()
      .replace(/[^a-z0-9]/g, "");
  }
  // Sanitize: only alphanumeric, underscore, hyphen; max 30 chars
  base = base.replace(/[^a-z0-9_-]/g, "").slice(0, 30);
  if (!base) base = "user";

  let handle = base;
  let counter = 1;
  while (true) {
    const existing = await tx.user.findUnique({ where: { handle } });
    if (!existing) return handle;
    counter++;
    handle = `${base}${counter}`;
    if (handle.length > 30) handle = handle.slice(0, 30);
  }
}

function publicUser(user) {
  return {
    id: user.id,
    email: user.email,
    firstName: user.firstName,
    lastName: user.lastName,
    role: user.role,
    isActive: user.isActive,
    lastLoginAt: user.lastLoginAt ?? null,
    createdAt: user.createdAt,
    // Blog profile fields
    name: user.name,
    handle: user.handle,
    bio: user.bio,
    location: user.location,
    website: user.website,
    github: user.github,
    twitter: user.twitter,
    avatarUrl: imageUrl(user.avatarUrl, config.imageDns),
    coverUrl: imageUrl(user.coverUrl, config.imageDns),
    followers: user._count?.followers ?? 0,
    following: user._count?.following ?? 0,
  };
}

async function sessionPayload(db, user, accessToken, refreshToken) {
  return {
    user: publicUser(user),
    accessToken,
    refreshToken,
    permissions: permissionsForRole(user.role),
  };
}

async function createSession(db, user, meta = {}) {
  const value = generateRefreshTokenValue();
  await db.refreshToken.create({
    data: {
      tokenHash: hashRefreshToken(value),
      userId: user.id,
      tokenVersion: user.tokenVersion ?? 0,
      expiresAt: refreshExpiryDate(),
      userAgent: meta.userAgent || null,
    },
  });
  return sessionPayload(db, user, signAccessToken(user), value);
}

function lockoutError() {
  return ApiError.unauthorized(
    "Invalid credentials, or the account is temporarily locked",
  );
}

async function registerFailure(user) {
  if (!user) return;
  const failedLoginCount = (user.failedLoginCount ?? 0) + 1;
  const lockedUntil =
    failedLoginCount >= config.accountLockout.maxFailures
      ? new Date(Date.now() + config.accountLockout.lockMinutes * 60 * 1000)
      : null;
  await prisma.user.update({
    where: { id: user.id },
    data: { failedLoginCount: lockedUntil ? 0 : failedLoginCount, lockedUntil },
  });
}

async function clearFailures(userId) {
  await prisma.user.update({
    where: { id: userId },
    data: { failedLoginCount: 0, lockedUntil: null, lastLoginAt: new Date() },
  });
}

/**
 * Legacy self-registration. Disabled by default and, when enabled, can only
 * create VIEWER accounts. Real onboarding goes through invites or an approved
 * access request.
 */
export async function register(input, meta = {}) {
  if (!config.allowSelfRegistration) {
    throw new ApiError(
      403,
      "REGISTRATION_DISABLED",
      "Self-registration is disabled. Ask an administrator for an invite.",
    );
  }
  const existing = await prisma.user.findUnique({
    where: { email: input.email },
  });
  if (existing)
    throw ApiError.conflict("An account with this email already exists");

  const passwordHash = await bcrypt.hash(input.password, config.bcryptRounds);
  // return prisma.$transaction(async (tx) => {
  //   const user = await tx.user.create({
  //     data: {
  //       email: input.email,
  //       passwordHash,
  //       firstName: input.firstName,
  //       lastName: input.lastName,
  //       role: "VIEWER",
  //     },
  //   });
  //   return createSession(tx, user, meta);
  // });
  return prisma.$transaction(async (tx) => {
    const handle = await generateUniqueHandle(
      tx,
      input.email,
      input.firstName,
      input.lastName,
    );
    const user = await tx.user.create({
      data: {
        email: input.email,
        passwordHash,
        firstName: input.firstName,
        lastName: input.lastName,
        role: "AUTHOR",
        handle, // ← ADD THIS
      },
    });
    return createSession(tx, user, meta);
  });
}

export async function login(credentials, meta = {}) {
  const user = await prisma.user.findUnique({
    where: { email: credentials.email },
  });

  if (user?.lockedUntil && user.lockedUntil.getTime() > Date.now()) {
    throw lockoutError();
  }

  const valid =
    user &&
    user.isActive &&
    (await bcrypt.compare(credentials.password, user.passwordHash));

  if (!valid) {
    await registerFailure(user);
    throw ApiError.unauthorized("Invalid email or password");
  }

  await clearFailures(user.id);
  return createSession(prisma, user, meta);
}

export async function refresh(rawToken) {
  const record = await prisma.refreshToken.findUnique({
    where: { tokenHash: hashRefreshToken(rawToken) },
    include: { user: true },
  });

  if (!record) throw ApiError.unauthorized("Invalid refresh token");

  const reuse =
    Boolean(record.revokedAt) || record.expiresAt.getTime() < Date.now();
  if (reuse) {
    await prisma.refreshToken.updateMany({
      where: { userId: record.userId, revokedAt: null },
      data: { revokedAt: new Date() },
    });
    throw ApiError.unauthorized(
      "Refresh token reuse detected, all sessions revoked",
    );
  }

  if (!record.user.isActive)
    throw ApiError.unauthorized("Account is no longer active");
  if ((record.tokenVersion ?? 0) !== record.user.tokenVersion) {
    await prisma.refreshToken.updateMany({
      where: { userId: record.userId, revokedAt: null },
      data: { revokedAt: new Date() },
    });
    throw ApiError.unauthorized("Session has been revoked; sign in again");
  }

  return prisma.$transaction(async (tx) => {
    await tx.refreshToken.update({
      where: { id: record.id },
      data: { revokedAt: new Date() },
    });
    return createSession(tx, record.user, { userAgent: record.userAgent });
  });
}

export async function logout(rawToken) {
  await prisma.refreshToken.updateMany({
    where: { tokenHash: hashRefreshToken(rawToken), revokedAt: null },
    data: { revokedAt: new Date() },
  });
}

export async function logoutAll(userId) {
  const user = await prisma.$transaction(async (tx) => {
    const updated = await tx.user.update({
      where: { id: userId },
      data: { tokenVersion: { increment: 1 } },
    });
    await tx.refreshToken.updateMany({
      where: { userId, revokedAt: null },
      data: { revokedAt: new Date() },
    });
    return updated;
  });
  return { tokenVersion: user.tokenVersion };
}

export async function currentSession(userId) {
  const user = await prisma.user.findUnique({
    where: { id: userId },
  });
  if (!user || !user.isActive)
    throw ApiError.unauthorized("Account no longer active");
  return {
    user: publicUser(user),
    permissions: permissionsForRole(user.role),
  };
}

export async function currentUser(userId) {
  return (await currentSession(userId)).user;
}

export async function forgotPassword(email) {
  const user = await prisma.user.findUnique({ where: { email } });
  if (!user || !user.isActive) return null;

  const token = crypto.randomBytes(32).toString("base64url");
  await prisma.passwordResetToken.create({
    data: {
      tokenHash: hashRefreshToken(token),
      userId: user.id,
      expiresAt: new Date(Date.now() + RESET_TTL_MINUTES * 60 * 1000),
    },
  });
  return { token, user };
}

export async function resetPassword(input) {
  const record = await prisma.passwordResetToken.findUnique({
    where: { tokenHash: hashRefreshToken(input.token) },
    include: { user: true },
  });
  if (
    !record ||
    record.usedAt ||
    record.expiresAt.getTime() < Date.now() ||
    !record.user.isActive
  ) {
    throw ApiError.badRequest("Reset token is invalid or has expired");
  }

  const passwordHash = await bcrypt.hash(input.password, config.bcryptRounds);
  await prisma.$transaction(async (tx) => {
    await tx.user.update({
      where: { id: record.userId },
      data: {
        passwordHash,
        tokenVersion: { increment: 1 },
        failedLoginCount: 0,
        lockedUntil: null,
      },
    });
    await tx.passwordResetToken.update({
      where: { id: record.id },
      data: { usedAt: new Date() },
    });
    await tx.refreshToken.updateMany({
      where: { userId: record.userId, revokedAt: null },
      data: { revokedAt: new Date() },
    });
  });
  return { ok: true };
}
