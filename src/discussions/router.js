import { Router } from "express";
import { config } from "../config.js";
import { imageUrl } from "../lib/utils.js";
import { prisma } from "../prisma.js";
import { ApiError } from "../errors.js";
import { requireAuth } from "../middleware/require-auth.js";
import { requirePermission } from "../authz/policy.js";
import { writeLimiter, readLimiter } from "../middleware/rate-limiting.js";
import {
  assertUuid,
  parsePagination,
  requireString,
} from "../upload/common.js";

export const discussionsRouter = Router();

function authorBrief(user) {
  if (!user) return null;
  const first = user.firstName ?? "";
  const last = user.lastName ?? "";
  return {
    id: user.id,
    name:
      user.name ||
      (first || last ? `${first} ${last}`.trim() : user.email) ||
      null,
    handle: user.handle,
    avatarUrl: imageUrl(user.avatarUrl, config.imageDns),
  };
}

function serializeDiscussion(d, viewerId) {
  return {
    id: d.id,
    title: d.title,
    authorId: d.authorId,
    author: authorBrief(d.author),
    tagSlugs: d.tagSlugs || [],
    replies: d._count?.replies ?? d.replyCount ?? 0,
    isAnswered: d.isAnswered,
    activity: d.activity,
    createdAt: d.createdAt.toISOString(),
    updatedAt: d.updatedAt.toISOString(),
    isAuthor: d.authorId === viewerId,
  };
}

function serializeReply(r, viewerId) {
  return {
    id: r.id,
    discussionId: r.discussionId,
    authorId: r.authorId,
    author: authorBrief(r.author),
    body: r.body,
    createdAt: r.createdAt.toISOString(),
    isAuthor: r.authorId === viewerId,
  };
}

discussionsRouter.get("/", readLimiter, async (req, res) => {
  const { page, limit, skip } = parsePagination(req.query);
  const where = {};
  if (req.query.tag) where.tagSlugs = { has: req.query.tag };
  if (req.query.answered === "true") where.isAnswered = true;
  else if (req.query.answered === "false") where.isAnswered = false;
  const q = req.query.q?.trim();
  if (q) {
    where.OR = [
      { title: { contains: q, mode: "insensitive" } },
      { tagSlugs: { has: q.toLowerCase() } },
      { author: { OR: [
        { name: { contains: q, mode: "insensitive" } },
        { handle: { contains: q, mode: "insensitive" } },
      ] } },
    ];
  }

  const [items, total] = await Promise.all([
    prisma.discussion.findMany({
      where,
      skip,
      take: limit,
      orderBy: { updatedAt: "desc" },
      include: { author: true, _count: { select: { replies: true } } },
    }),
    prisma.discussion.count({ where }),
  ]);
  res.json({
    data: items.map((d) =>
      serializeDiscussion(d, req.principal?.userId ?? null),
    ),
    meta: { total, page, limit, pages: Math.ceil(total / limit) || 1 },
  });
});

discussionsRouter.get("/search", readLimiter, async (req, res) => {
  const { page, limit, skip } = parsePagination(req.query);
  const query = req.query.q?.trim();

  if (!query || query.length < 2) {
    return res.json({ data: [], meta: { total: 0, page, limit, pages: 0 } });
  }

  const where = {
    OR: [
      { title: { contains: query, mode: "insensitive" } },
      { tagSlugs: { has: query } },
    ],
  };

  const [items, total] = await Promise.all([
    prisma.discussion.findMany({
      where,
      skip,
      take: limit,
      orderBy: { updatedAt: "desc" },
      include: { author: true, _count: { select: { replies: true } } },
    }),
    prisma.discussion.count({ where }),
  ]);

  res.json({
    data: items.map((d) => serializeDiscussion(d, req.principal?.userId ?? null)),
    meta: { total, page, limit, pages: Math.ceil(total / limit) || 1 },
  });
});

discussionsRouter.get("/:id", readLimiter, async (req, res) => {
  const id = assertUuid(req.params.id, "id");
  const d = await prisma.discussion.findUnique({
    where: { id },
    include: {
      author: true,
      _count: { select: { replies: true } },
      replies: {
        orderBy: { createdAt: "asc" },
        take: 50,
        include: { author: true },
      },
    },
  });
  if (!d) throw ApiError.notFound("Discussion not found");
  res.json({
    ...serializeDiscussion(d, req.principal?.userId ?? null),
    replies: d.replies.map((r) =>
      serializeReply(r, req.principal?.userId ?? null),
    ),
  });
});

discussionsRouter.post(
  "/",
  requireAuth,
  requirePermission("discussion:write"),
  writeLimiter,
  async (req, res) => {
  const title = requireString(req.body, "title", { max: 200 });
  const tagSlugs = Array.isArray(req.body.tagSlugs)
    ? req.body.tagSlugs
        .filter((t) => typeof t === "string" && t.trim())
        .slice(0, 5)
    : [];

  const discussion = await prisma.discussion.create({
    data: { title, authorId: req.principal.userId, tagSlugs },
    include: { author: true },
  });
  res.status(201).json(serializeDiscussion(discussion, req.principal.userId));
});

discussionsRouter.post(
  "/:id/replies",
  requireAuth,
  requirePermission("discussion:write"),
  writeLimiter,
  async (req, res) => {
    const id = assertUuid(req.params.id, "id");
    const body = requireString(req.body, "body", { max: 5000 });
    const discussion = await prisma.discussion.findUnique({ where: { id } });
    if (!discussion) throw ApiError.notFound("Discussion not found");

    const reply = await prisma.$transaction(async (tx) => {
      const created = await tx.discussionReply.create({
        data: { discussionId: id, authorId: req.principal.userId, body },
        include: { author: true },
      });
      await tx.discussion.update({
        where: { id },
        data: {
          replyCount: { increment: 1 },
          activity: new Date().toISOString(),
        },
      });
      return created;
    });
    res.status(201).json(serializeReply(reply, req.principal.userId));
  },
);

// NOTE: /bulk must be registered before /:id — Express matches in declaration
// order, so a param route placed first would swallow "bulk" as an id.
discussionsRouter.delete(
  "/bulk",
  requireAuth,
  requirePermission("discussion:write"),
  writeLimiter,
  async (req, res) => {
    if (req.principal.role !== "ADMIN") {
      throw ApiError.forbidden("Only admins can bulk delete discussions");
    }
    const ids = Array.isArray(req.body?.ids) ? req.body.ids : [];
    const validIds = ids.filter((id) => {
      try {
        assertUuid(id, "id");
        return true;
      } catch {
        return false;
      }
    });
    if (validIds.length === 0) {
      throw ApiError.badRequest("ids must contain at least one valid id");
    }
    const { count } = await prisma.discussion.deleteMany({
      where: { id: { in: validIds } },
    });
    res.json({ deleted: count });
  },
);

discussionsRouter.delete(
  "/:id",
  requireAuth,
  requirePermission("discussion:write"),
  writeLimiter,
  async (req, res) => {
    const id = assertUuid(req.params.id, "id");
    const discussion = await prisma.discussion.findUnique({ where: { id } });
    if (!discussion) throw ApiError.notFound("Discussion not found");
    if (
      req.principal.role !== "ADMIN" &&
      discussion.authorId !== req.principal.userId
    ) {
      throw ApiError.forbidden(
        "You can only delete your own discussions",
      );
    }
    await prisma.discussion.delete({ where: { id } });
    res.status(204).end();
  },
);

discussionsRouter.patch(
  "/:id",
  requireAuth,
  requirePermission("discussion:write"),
  writeLimiter,
  async (req, res) => {
    const id = assertUuid(req.params.id, "id");
    const discussion = await prisma.discussion.findUnique({
      where: { id },
      include: { author: true, _count: { select: { replies: true } } },
    });
    if (!discussion) throw ApiError.notFound("Discussion not found");
    if (
      req.principal.role !== "ADMIN" &&
      discussion.authorId !== req.principal.userId
    ) {
      throw ApiError.forbidden(
        "You can only edit your own discussions",
      );
    }
    const data = {};
    if (req.body.isAnswered !== undefined) {
      if (typeof req.body.isAnswered !== "boolean") {
        throw ApiError.badRequest("isAnswered must be a boolean");
      }
      data.isAnswered = req.body.isAnswered;
    }
    if (req.body.title !== undefined) {
      data.title = requireString(req.body, "title", { max: 200 });
    }
    if (req.body.tagSlugs !== undefined) {
      if (!Array.isArray(req.body.tagSlugs)) {
        throw ApiError.badRequest("tagSlugs must be an array");
      }
      data.tagSlugs = req.body.tagSlugs
        .filter((t) => typeof t === "string" && t.trim())
        .slice(0, 5);
    }
    if (Object.keys(data).length === 0) {
      throw ApiError.badRequest("Nothing to update");
    }
    const updated = await prisma.discussion.update({
      where: { id },
      data,
      include: { author: true, _count: { select: { replies: true } } },
    });
    res.json(serializeDiscussion(updated, req.principal.userId));
  },
);

discussionsRouter.get("/search", readLimiter, async (req, res) => {
  const { page, limit, skip } = parsePagination(req.query);
  const query = req.query.q?.trim();

  if (!query || query.length < 2) {
    return res.json({ data: [], meta: { total: 0, page, limit, pages: 0 } });
  }

  const where = {
    OR: [
      { title: { contains: query, mode: "insensitive" } },
      { tagSlugs: { has: query } },
    ],
  };

  const [items, total] = await Promise.all([
    prisma.discussion.findMany({
      where,
      skip,
      take: limit,
      orderBy: { updatedAt: "desc" },
      include: { author: true, _count: { select: { replies: true } } },
    }),
    prisma.discussion.count({ where }),
  ]);

  res.json({
    data: items.map((d) => serializeDiscussion(d, req.principal?.userId ?? null)),
    meta: { total, page, limit, pages: Math.ceil(total / limit) || 1 },
  });
});
