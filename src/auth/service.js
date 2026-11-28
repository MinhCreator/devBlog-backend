import bcrypt from "bcryptjs";
import crypto from "node:crypto";
import { config } from "../config.js";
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
    avatarUrl: user.avatarUrl,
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
  const existing = await prisma.user.findUnique({ where: { email: input.email } });
  if (existing) throw ApiError.conflict("An account with this email already exists");

  const passwordHash = await bcrypt.hash(input.password, config.bcryptRounds);
  return prisma.$transaction(async (tx) => {
    const user = await tx.user.create({
      data: {
        email: input.email,
        passwordHash,
        firstName: input.firstName,
        lastName: input.lastName,
        role: "VIEWER",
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

  const reuse = Boolean(record.revokedAt) || record.expiresAt.getTime() < Date.now();
  if (reuse) {
    await prisma.refreshToken.updateMany({
      where: { userId: record.userId, revokedAt: null },
      data: { revokedAt: new Date() },
    });
    throw ApiError.unauthorized("Refresh token reuse detected, all sessions revoked");
  }

  if (!record.user.isActive) throw ApiError.unauthorized("Account is no longer active");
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
  if (!user || !user.isActive) throw ApiError.unauthorized("Account no longer active");
  return {
    user: publicUser(user),
    permissions: permissionsForRole(user.role),
  };
}

export async function currentUser(userId) {
  return (await currentSession(userId)).user;
}

function inviteExpiry() {
  return new Date(Date.now() + INVITE_TTL_DAYS * 24 * 60 * 60 * 1000);
}

function assertInviteAllowed(principal, role) {
  if (!SECURITY_ROLES.includes(role)) {
    throw ApiError.badRequest("Invalid role", [
      { field: "role", message: `role must be one of: ${SECURITY_ROLES.join(", ")}` },
    ]);
  }
  if (principal.role === "MANAGER") {
    if (["ADMIN", "MANAGER"].includes(role)) {
      throw new ApiError(403, "PERMISSION_DENIED", "Managers cannot invite administrators or managers");
    }
  }
}

export async function createInvite(input, principal) {
  assertInviteAllowed(principal, input.role);
  const existing = await prisma.user.findUnique({ where: { email: input.email } });
  if (existing) throw ApiError.conflict("An account with this email already exists");

  const token = crypto.randomBytes(32).toString("base64url");
  const invite = await prisma.invite.create({
    data: {
      email: input.email,
      role: input.role,
      tokenHash: hashRefreshToken(token),
      invitedById: principal.userId ?? null,
      expiresAt: inviteExpiry(),
    },
  });
  return {
    invite: {
      id: invite.id,
      email: invite.email,
      role: invite.role,
      expiresAt: invite.expiresAt,
    },
    token,
  };
}

export async function acceptInvite(input, meta = {}) {
  const tokenHash = hashRefreshToken(input.token);
  const invite = await prisma.invite.findUnique({ where: { tokenHash } });
  if (!invite || invite.acceptedAt || invite.expiresAt.getTime() < Date.now()) {
    throw ApiError.unauthorized("Invite is invalid or has expired");
  }
  const existing = await prisma.user.findUnique({ where: { email: invite.email } });
  if (existing) throw ApiError.conflict("An account with this email already exists");

  const passwordHash = await bcrypt.hash(input.password, config.bcryptRounds);
  return prisma.$transaction(async (tx) => {
    const user = await tx.user.create({
      data: {
        email: invite.email,
        passwordHash,
        firstName: input.firstName ?? null,
        lastName: input.lastName ?? null,
        role: invite.role,
      },
    });
    await tx.invite.update({
      where: { id: invite.id },
      data: { acceptedAt: new Date() },
    });
    return createSession(tx, user, meta);
  });
}

export async function requestAccess(input) {
  const existingUser = await prisma.user.findUnique({ where: { email: input.email } });
  if (existingUser) return { status: "PENDING" };
  await prisma.accessRequest.upsert({
    where: { email: input.email },
    update: {
      firstName: input.firstName ?? null,
      lastName: input.lastName ?? null,
      reason: input.reason ?? null,
      status: "PENDING",
    },
    create: {
      email: input.email,
      firstName: input.firstName ?? null,
      lastName: input.lastName ?? null,
      reason: input.reason ?? null,
    },
  });
  return { status: "PENDING" };
}

export async function listAccessRequests(principal) {
  return prisma.accessRequest.findMany({
    where: principal.role === "ADMIN" ? {} : { status: "PENDING" },
    orderBy: { createdAt: "desc" },
  });
}

export async function approveAccessRequest(id, input, principal) {
  const request = await prisma.accessRequest.findUnique({ where: { id } });
  if (!request) throw ApiError.notFound("Access request not found");
  if (request.status !== "PENDING") throw ApiError.conflict("Access request already reviewed");

  const role = input.role ?? "VIEWER";
  assertInviteAllowed(principal, role);

  const result = await createInvite(
    { email: request.email, role },
    principal,
  );
  await prisma.accessRequest.update({
    where: { id },
    data: {
      status: "APPROVED",
      reviewedById: principal.userId ?? null,
      reviewedAt: new Date(),
    },
  });
  return result;
}

export async function rejectAccessRequest(id, principal) {
  const request = await prisma.accessRequest.findUnique({ where: { id } });
  if (!request) throw ApiError.notFound("Access request not found");
  if (request.status !== "PENDING") throw ApiError.conflict("Access request already reviewed");
  return prisma.accessRequest.update({
    where: { id },
    data: {
      status: "REJECTED",
      reviewedById: principal.userId ?? null,
      reviewedAt: new Date(),
    },
  });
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
