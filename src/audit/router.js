import { Router } from "express";
import { prisma } from "../prisma.js";
import { requireAuth } from "../middleware/require-auth.js";
import { requirePermission } from "../authz/policy.js";
import { rate_limit } from "../middleware/rate-limiting.js";
import { parsePagination, pagedResponse } from "../upload/common.js";

export const auditRouter = Router();
auditRouter.use(requireAuth);

auditRouter.get(
  "/",
  requirePermission("audit:read"),
  rate_limit(1, 60, undefined),
  async (req, res) => {
    const { page, limit, skip } = parsePagination(req.query, { maxLimit: 200 });
    const where = {};

    if (req.principal.role !== "ADMIN") {
      // Non-admins see only events they performed themselves.
      where.actorUserId = req.principal.userId;
    }

    if (req.query.action)
      where.action = { contains: req.query.action, mode: "insensitive" };
    if (req.query.entityType) where.entityType = req.query.entityType;
    if (req.query.entityId) where.entityId = req.query.entityId;
    if (req.query.from || req.query.to) {
      where.createdAt = {};
      if (req.query.from) where.createdAt.gte = new Date(req.query.from);
      if (req.query.to) where.createdAt.lte = new Date(req.query.to);
    }

    const [items, total] = await Promise.all([
      prisma.auditEvent.findMany({
        where,
        skip,
        take: limit,
        orderBy: { createdAt: "desc" },
      }),
      prisma.auditEvent.count({ where }),
    ]);
    res.json(pagedResponse(items, total, page, limit));
  },
);

auditRouter.get(
  "/:id",
  requirePermission("audit:read"),
  rate_limit(1, 120, undefined),
  async (req, res) => {
    const event = await prisma.auditEvent.findUnique({
      where: { id: req.params.id },
    });
    if (!event)
      return res
        .status(404)
        .json({
          error: { code: "NOT_FOUND", message: "Audit event not found" },
        });
    if (req.principal.role !== "ADMIN" && event.actorUserId !== req.principal.userId) {
      return res
        .status(403)
        .json({ error: { code: "FORBIDDEN", message: "Forbidden" } });
    }
    res.json(event);
  },
);
