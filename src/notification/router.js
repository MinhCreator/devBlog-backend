import { Router } from "express";
import { prisma } from "../prisma.js";
import { ApiError } from "../errors.js";
import { requireAuth } from "../middleware/require-auth.js";
import { requirePermission } from "../authz/policy.js";
import { rate_limit } from "../middleware/rate-limiting.js";
import { parsePagination, pagedResponse } from "../upload/common.js";

export const notificationRouter = Router();
notificationRouter.use(requireAuth);

/** List the current user's notifications. */
notificationRouter.get(
  "/",
  requirePermission("notification:read"),
  rate_limit(1, 120, undefined),
  async (req, res) => {
    const { page, limit, skip } = parsePagination(req.query, { maxLimit: 100 });
    const unreadOnly = req.query.unread === "true";
    const where = { userId: req.principal.userId };
    if (unreadOnly) where.read = false;

    const [items, total, unreadCount] = await Promise.all([
      prisma.notification.findMany({
        where,
        skip,
        take: limit,
        orderBy: { createdAt: "desc" },
      }),
      prisma.notification.count({ where }),
      prisma.notification.count({
        where: { userId: req.principal.userId, read: false },
      }),
    ]);

    res.json({
      data: items,
      meta: {
        total,
        page,
        limit,
        pages: Math.max(1, Math.ceil(total / limit)),
      },
      unreadCount,
    });
  },
);

/** Mark a single notification as read. */
notificationRouter.patch(
  "/:id/read",
  requirePermission("notification:write"),
  rate_limit(1, 60, undefined),
  async (req, res) => {
    const notification = await prisma.notification.findUnique({
      where: { id: req.params.id },
    });
    if (!notification) {
      throw ApiError.notFound("Notification not found");
    }
    if (notification.userId !== req.principal.userId) {
      throw ApiError.forbidden(
        "Cannot mark another user's notification as read",
      );
    }
    const updated = await prisma.notification.update({
      where: { id: req.params.id },
      data: { read: true },
    });
    res.json(updated);
  },
);

/** Mark all of the current user's notifications as read. */
notificationRouter.post(
  "/mark-all-read",
  requirePermission("notification:write"),
  rate_limit(1, 60, undefined),
  async (req, res) => {
    await prisma.notification.updateMany({
      where: { userId: req.principal.userId, read: false },
      data: { read: true },
    });
    res.json({ status: "OK" });
  },
);

/** Delete a single notification. */
notificationRouter.delete(
  "/:id",
  requirePermission("notification:write"),
  rate_limit(1, 60, undefined),
  async (req, res) => {
    const notification = await prisma.notification.findUnique({
      where: { id: req.params.id },
    });
    if (!notification) {
      throw ApiError.notFound("Notification not found");
    }
    if (notification.userId !== req.principal.userId) {
      throw ApiError.forbidden("Cannot delete another user's notification");
    }
    await prisma.notification.delete({ where: { id: req.params.id } });
    res.status(204).end();
  },
);

/**
 * Create a notification. Used internally by services and by tests.
 * Body: { userId, title, detail?, tone?, action?, entityType?, entityId?, link? }
 */
notificationRouter.post(
  "/",
  requirePermission("notification:write"),
  rate_limit(1, 60, undefined),
  async (req, res) => {
    const {
      userId,
      title,
      detail,
      tone = "info",
      action,
      entityType,
      entityId,
      link,
    } = req.body || {};
    if (!userId || !title) {
      throw ApiError.badRequest("userId and title are required");
    }
    const notification = await prisma.notification.create({
      data: {
        userId,
        title,
        detail: detail ?? null,
        tone,
        action: action ?? null,
        entityType: entityType ?? null,
        entityId: entityId ?? null,
        link: link ?? null,
      },
    });
    res.status(201).json(notification);
  },
);

export function createNotification(data) {
  return prisma.notification.create({ data });
}

export default notificationRouter;
