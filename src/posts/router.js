import { Router } from "express";
import { prisma } from "../prisma.js";
import { ApiError } from "../errors.js";
import { requireAuth } from "../middleware/require-auth.js";
import { requirePermission } from "../authz/policy.js";
import { readLimiter, writeLimiter } from "../middleware/rate-limiting.js";
import {
  assertUuid,
  parsePagination,
  requireString,
  optionalString,
  requireEnum,
} from "../upload/common.js";
import * as service from "./service.js";
import { POST_INCLUDE } from "./service.js";

export const postsRouter = Router();

postsRouter.get("/", readLimiter, async (req, res) => {
  const { page, limit, skip } = parsePagination(req.query);
  const result = await service.listPosts({
    page,
    limit,
    skip,
    tag: req.query.tag,
    author: req.query.author,
    status: req.query.status,
    sort: req.query.sort,
    onlyPublished: true,
  });
  res.json(result);
});

postsRouter.get("/admin/all", requireAuth, requirePermission("post:read"), readLimiter, async (req, res) => {
  const { page, limit, skip } = parsePagination(req.query);
  const where = {};
  const status = req.query.status;
  if (status && ["DRAFT", "PUBLISHED"].includes(status)) where.status = status;
  if (req.query.author) where.authorId = req.query.author;
  if (req.query.tag) where.tags = { some: { tag: { slug: req.query.tag } } };
  const q = req.query.q?.trim();
  if (q) {
    where.OR = [
      { title: { contains: q, mode: "insensitive" } },
      { slug: { contains: q, mode: "insensitive" } },
      { dek: { contains: q, mode: "insensitive" } },
      { author: { OR: [
        { name: { contains: q, mode: "insensitive" } },
        { handle: { contains: q, mode: "insensitive" } },
      ] } },
    ];
  }
  const [items, total] = await Promise.all([
    prisma.post.findMany({
      where,
      skip,
      take: limit,
      orderBy: { createdAt: "desc" },
      include: POST_INCLUDE,
    }),
    prisma.post.count({ where }),
  ]);
  res.json({
    data: items.map(service.serializePost),
    meta: { total, page, limit, pages: Math.ceil(total / limit) || 1 },
  });
});

postsRouter.get("/me", requireAuth, readLimiter, async (req, res) => {
  const { page, limit, skip } = parsePagination(req.query);
  const result = await service.listMyPosts(req.principal.userId, {
    page,
    limit,
    skip,
  });
  res.json(result);
});

postsRouter.get("/search", readLimiter, async (req, res) => {
  const { page, limit, skip } = parsePagination(req.query);
  const result = await service.searchPosts({
    query: req.query.q,
    page,
    limit,
    skip,
    tag: req.query.tag,
    sort: req.query.sort,
  });
  res.json(result);
});

postsRouter.get("/:slug", readLimiter, async (req, res) => {
  const post = await service.getPostBySlug(req.params.slug);
  res.json(post);
});

postsRouter.post(
  "/",
  requireAuth,
  requirePermission("post:write"),
  writeLimiter,
  async (req, res) => {
  const title = requireString(req.body, "title", { max: 200 });
  const body = requireString(req.body, "body", { max: 200000 });
  const dek = optionalString(req.body, "dek", 500);
  const coverSeed = optionalString(req.body, "coverSeed", 100);
  const coverAlt = optionalString(req.body, "coverAlt", 200);
  const readMinutes = Number.parseInt(req.body.readMinutes, 10) || 0;
  const isFeatured = Boolean(req.body.isFeatured);
  const isStaffPick = Boolean(req.body.isStaffPick);
  const status =
    requireEnum(req.body, "status", ["DRAFT", "PUBLISHED"], {
      optional: true,
    }) || "DRAFT";
  const tags = Array.isArray(req.body.tags)
    ? req.body.tags.filter((t) => typeof t === "string" && t.trim())
    : [];

  const post = await service.createPost(
    {
      title,
      dek,
      body,
      coverSeed,
      coverAlt,
      readMinutes,
      isFeatured,
      isStaffPick,
      status,
      tags,
    },
    req.principal.userId,
  );
  res.status(201).json(post);
});

postsRouter.patch(
  "/:id",
  requireAuth,
  requirePermission("post:write"),
  writeLimiter,
  async (req, res) => {
  const id = assertUuid(req.params.id, "id");
  const post = await service.getPostById(id);
  if (
    post.authorId !== req.principal.userId &&
    req.principal.role !== "ADMIN"
  ) {
    throw ApiError.forbidden("You can only edit your own posts");
  }
  const data = {};
  if (req.body.title !== undefined)
    data.title = requireString(req.body, "title", { max: 200 });
  if (req.body.dek !== undefined)
    data.dek = optionalString(req.body, "dek", 500);
  if (req.body.body !== undefined)
    data.body = requireString(req.body, "body", { max: 200000 });
  if (req.body.coverSeed !== undefined)
    data.coverSeed = optionalString(req.body, "coverSeed", 100);
  if (req.body.coverAlt !== undefined)
    data.coverAlt = optionalString(req.body, "coverAlt", 200);
  if (req.body.readMinutes !== undefined)
    data.readMinutes = req.body.readMinutes;
  if (req.body.isFeatured !== undefined) data.isFeatured = req.body.isFeatured;
  if (req.body.isStaffPick !== undefined)
    data.isStaffPick = req.body.isStaffPick;
  if (req.body.status !== undefined) {
    data.status = requireEnum(req.body, "status", ["DRAFT", "PUBLISHED"]);
  }
  if (Array.isArray(req.body.tags)) {
    data.tags = req.body.tags.filter((t) => typeof t === "string" && t.trim());
  }
  const updated = await service.updatePost(
    id,
    data,
    req.principal.userId,
    req.principal.role === "ADMIN",
  );
  res.json(updated);
});

// NOTE: /bulk must be registered before /:id — Express matches in declaration
// order, so a param route placed first would swallow "bulk" as an id and throw
// "Invalid id" before this handler runs.
postsRouter.delete(
  "/bulk",
  requireAuth,
  requirePermission("post:write"),
  writeLimiter,
  async (req, res) => {
  if (req.principal.role !== "ADMIN") {
    throw ApiError.forbidden("Only admins can bulk delete posts");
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
  const { count } = await prisma.post.deleteMany({
    where: { id: { in: validIds } },
  });
  res.json({ deleted: count });
});

postsRouter.delete(
  "/:id",
  requireAuth,
  requirePermission("post:write"),
  writeLimiter,
  async (req, res) => {
  const id = assertUuid(req.params.id, "id");
  const post = await service.getPostById(id);
  if (
    post.authorId !== req.principal.userId &&
    req.principal.role !== "ADMIN"
  ) {
    throw ApiError.forbidden("You can only delete your own posts");
  }
  await service.removePost(
    id,
    req.principal.userId,
    req.principal.role === "ADMIN",
  );
  res.status(204).end();
});

postsRouter.post(
  "/:id/reactions",
  requireAuth,
  requirePermission("post:write"),
  writeLimiter,
  async (req, res) => {
    const id = assertUuid(req.params.id, "id");
    const type =
      requireEnum(req.body, "type", ["LIKE", "LOVE"], { optional: true }) ||
      "LIKE";
    const result = await service.togglePostReaction(
      id,
      req.principal.userId,
      type,
    );
    res.json(result);
  },
);

postsRouter.get("/trending/tags", readLimiter, async (req, res) => {
  const limit = Math.min(Number(req.query.limit) || 10, 20);
  const tags = await service.getTrendingTags(limit);
  res.json({ data: tags });
});

postsRouter.get("/trending/topics", readLimiter, async (req, res) => {
  const limit = Math.min(Number(req.query.limit) || 10, 20);
  const topics = await service.getTrendingTopics(limit);
  res.json({ data: topics });
});

postsRouter.get("/trending/developers", readLimiter, async (req, res) => {
  const limit = Math.min(Number(req.query.limit) || 10, 20);
  const developers = await service.getPopularDevelopers(limit);
  res.json({ data: developers });
});

postsRouter.get("/trending/weekly", readLimiter, async (req, res) => {
  const limit = Math.min(Number(req.query.limit) || 3, 10);
  const highlights = await service.getWeeklyHighlights(limit);
  res.json({ data: highlights });
});
