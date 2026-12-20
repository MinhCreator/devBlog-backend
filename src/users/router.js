import { Router } from "express";
import { config } from "../config.js";
import { imageUrl } from "../lib/utils.js";
import { prisma } from "../prisma.js";
import { ApiError } from "../errors.js";
import { requireAuth } from "../middleware/require-auth.js";
import { requirePermission } from "../authz/policy.js";
import { recordAudit } from "../authz/audit.js";
import { SECURITY_ROLES } from "../authz/roles.js";
import { rate_limit } from "../middleware/rate-limiting.js";
import {
  parsePagination,
  pagedResponse,
  toPrismaError,
} from "../upload/common.js";

export const usersRouter = Router();
usersRouter.use(requireAuth);

function publicUser(user) {
  return {
    id: user.id,
    email: user.email,
    firstName: user.firstName,
    lastName: user.lastName,
    role: user.role,
    isActive: user.isActive,
    lastLoginAt: user.lastLoginAt,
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
    notificationsEnabled: user.notificationsEnabled,
    followers: user._count?.followers ?? 0,
    following: user._count?.following ?? 0,
  };
}

function uuidParam(value) {
  if (typeof value !== "string" || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value)) {
    throw ApiError.badRequest("Invalid id", [
      { field: "id", message: "id must be a UUID" },
    ]);
  }
  return value;
}

usersRouter.get(
  "/",
  requirePermission("user:read"),
  rate_limit(1, 120, undefined),
  async (req, res) => {
    const { page, limit, skip } = parsePagination(req.query);
    const where = {};
    if (req.query.role && SECURITY_ROLES.includes(req.query.role))
      where.role = req.query.role;
    if (req.query.isActive !== undefined)
      where.isActive = req.query.isActive === "true";
    if (req.query.search) {
      where.OR = [
        { email: { contains: req.query.search, mode: "insensitive" } },
        { firstName: { contains: req.query.search, mode: "insensitive" } },
        { lastName: { contains: req.query.search, mode: "insensitive" } },
      ];
    }
    const [items, total] = await Promise.all([
      prisma.user.findMany({
        where,
        skip,
        take: limit,
        orderBy: { createdAt: "desc" },
      }),
      prisma.user.count({ where }),
    ]);
    res.json(pagedResponse(items.map(publicUser), total, page, limit));
  },
);

usersRouter.get(
  "/:id",
  requirePermission("user:read"),
  rate_limit(1, 120, undefined),
  async (req, res) => {
    const user = await prisma.user.findUnique({
      where: { id: uuidParam(req.params.id) },
    });
    if (!user) throw ApiError.notFound("User not found");
    res.json(publicUser(user));
  },
);

usersRouter.patch(
  "/me",
  requireAuth,
  rate_limit(1, 60, undefined),
  async (req, res) => {
    const id = req.principal.userId;
    const existing = await prisma.user.findUnique({
      where: { id },
    });
    if (!existing) throw ApiError.notFound("User not found");

    const data = {};
    if (req.body.name !== undefined) data.name = req.body.name || null;
    if (req.body.handle !== undefined) data.handle = req.body.handle || null;
    if (req.body.bio !== undefined) data.bio = req.body.bio || null;
    if (req.body.location !== undefined) data.location = req.body.location || null;
    if (req.body.website !== undefined) data.website = req.body.website || null;
    if (req.body.github !== undefined) data.github = req.body.github || null;
    if (req.body.twitter !== undefined) data.twitter = req.body.twitter || null;
    if (req.body.avatarUrl !== undefined) data.avatarUrl = req.body.avatarUrl || null;
    if (req.body.coverUrl !== undefined) data.coverUrl = req.body.coverUrl || null;

    if (req.body.notificationsEnabled !== undefined) data.notificationsEnabled = Boolean(req.body.notificationsEnabled);
    try {
      const updated = await prisma.$transaction(async (tx) => {
        const user = await tx.user.update({
          where: { id },
          data,
        });
        await recordAudit(tx, req, {
          action: "user.update_me",
          entityType: "User",
          entityId: id,
          before: publicUser(existing),
          after: publicUser(user),
        });
        return user;
      });
      res.json(publicUser(updated));
    } catch (err) {
      toPrismaError(err, "User");
    }
  },
);

usersRouter.patch(
  "/:id",
  requirePermission("user:write"),
  rate_limit(1, 60, undefined),
  async (req, res) => {
    const id = uuidParam(req.params.id);
    const existing = await prisma.user.findUnique({
      where: { id },
    });
    if (!existing) throw ApiError.notFound("User not found");

    const data = {};
    if (req.body.firstName !== undefined)
      data.firstName = req.body.firstName || null;
    if (req.body.lastName !== undefined)
      data.lastName = req.body.lastName || null;
    if (req.body.role !== undefined) {
      if (!SECURITY_ROLES.includes(req.body.role)) {
        throw ApiError.badRequest("Invalid role", [
          {
            field: "role",
            message: `role must be one of: ${SECURITY_ROLES.join(", ")}`,
          },
        ]);
      }
      data.role = req.body.role;
    }
    if (req.body.isActive !== undefined) {
      if (id === req.principal.userId && req.body.isActive === false) {
        throw ApiError.badRequest("You cannot deactivate your own account");
      }
      data.isActive = Boolean(req.body.isActive);
    }
    // Blog profile fields
    if (req.body.name !== undefined) data.name = req.body.name || null;
    if (req.body.handle !== undefined) data.handle = req.body.handle || null;
    if (req.body.bio !== undefined) data.bio = req.body.bio || null;
    if (req.body.location !== undefined) data.location = req.body.location || null;
    if (req.body.website !== undefined) data.website = req.body.website || null;
    if (req.body.github !== undefined) data.github = req.body.github || null;
    if (req.body.twitter !== undefined) data.twitter = req.body.twitter || null;
    if (req.body.avatarUrl !== undefined) data.avatarUrl = req.body.avatarUrl || null;
    if (req.body.coverUrl !== undefined) data.coverUrl = req.body.coverUrl || null;

    const securityChange =
      (data.role !== undefined && data.role !== existing.role) ||
      (data.isActive !== undefined && data.isActive !== existing.isActive);
    if (securityChange) data.tokenVersion = { increment: 1 };

    try {
      const updated = await prisma.$transaction(async (tx) => {
        const user = await tx.user.update({
          where: { id },
          data,
        });
        if (securityChange) {
          await tx.refreshToken.updateMany({
            where: { userId: id, revokedAt: null },
            data: { revokedAt: new Date() },
          });
        }
        await recordAudit(tx, req, {
          action: "user.update",
          entityType: "User",
          entityId: id,
          before: publicUser(existing),
          after: publicUser(user),
        });
        return user;
      });
      res.json(publicUser(updated));
    } catch (err) {
      toPrismaError(err, "User");
    }
  },
);

usersRouter.post(
  "/:id/revoke-sessions",
  requirePermission("user:write"),
  rate_limit(1, 30, undefined),
  async (req, res) => {
    const id = uuidParam(req.params.id);
    const user = await prisma.user.findUnique({ where: { id } });
    if (!user) throw ApiError.notFound("User not found");
    const updated = await prisma.$transaction(async (tx) => {
      const next = await tx.user.update({
        where: { id },
        data: { tokenVersion: { increment: 1 } },
      });
      await tx.refreshToken.updateMany({
        where: { userId: id, revokedAt: null },
        data: { revokedAt: new Date() },
      });
      await recordAudit(tx, req, {
        action: "user.sessions_revoked",
        entityType: "User",
        entityId: id,
      });
      return next;
    });
    res.json({ status: "OK", tokenVersion: updated.tokenVersion });
  },
);
