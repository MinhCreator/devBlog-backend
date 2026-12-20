import { Router } from "express";
import { prisma } from "../prisma.js";
import { ApiError } from "../errors.js";
import { requireAuth } from "../middleware/require-auth.js";
import { requirePermission } from "../authz/policy.js";
import { readLimiter, writeLimiter } from "../middleware/rate-limiting.js";
import { parsePagination, requireString } from "../upload/common.js";

export const tagsRouter = Router();

function serializeTag(tag) {
  return {
    slug: tag.slug,
    label: tag.label,
    description: tag.description,
    tone: tag.tone,
    postCount: tag._count?.posts ?? 0,
  };
}

tagsRouter.get("/", readLimiter, async (req, res) => {
  const { page, limit, skip } = parsePagination(req.query);
  const where = {};
  const q = req.query.q?.trim();
  if (q) {
    where.OR = [
      { slug: { contains: q, mode: "insensitive" } },
      { label: { contains: q, mode: "insensitive" } },
      { description: { contains: q, mode: "insensitive" } },
    ];
  }
  const [items, total] = await Promise.all([
    prisma.tag.findMany({
      where,
      skip,
      take: limit,
      orderBy: { label: "asc" },
      include: { _count: { select: { posts: true } } },
    }),
    prisma.tag.count({ where }),
  ]);
  res.json({
    data: items.map(serializeTag),
    meta: { total, page, limit, pages: Math.ceil(total / limit) || 1 },
  });
});

tagsRouter.get("/search", readLimiter, async (req, res) => {
  const { page, limit, skip } = parsePagination(req.query);
  const query = req.query.q?.trim();
  
  if (!query || query.length < 2) {
    return res.json({ data: [], meta: { total: 0, page, limit, pages: 0 } });
  }

  const where = {
    OR: [
      { slug: { contains: query, mode: "insensitive" } },
      { label: { contains: query, mode: "insensitive" } },
      { description: { contains: query, mode: "insensitive" } },
    ],
  };

  const [items, total] = await Promise.all([
    prisma.tag.findMany({
      where,
      skip,
      take: limit,
      orderBy: { posts: { _count: "desc" } },
      include: { _count: { select: { posts: true } } },
    }),
    prisma.tag.count({ where }),
  ]);

  res.json({
    data: items.map(serializeTag),
    meta: { total, page, limit, pages: Math.ceil(total / limit) || 1 },
  });
});

tagsRouter.get("/:slug", readLimiter, async (req, res) => {
  const tag = await prisma.tag.findUnique({
    where: { slug: req.params.slug },
    include: { _count: { select: { posts: true } } },
  });
  if (!tag) throw ApiError.notFound("Tag not found");
  res.json(serializeTag(tag));
});

tagsRouter.post(
  "/",
  requireAuth,
  requirePermission("post:write"),
  writeLimiter,
  async (req, res) => {
    const slug = req.body?.slug;
    const label = req.body?.label;
    if (typeof slug !== "string" || !slug.trim()) {
      throw ApiError.badRequest("Invalid slug", [
        { field: "slug", message: "slug is required" },
      ]);
    }
    if (typeof label !== "string" || !label.trim()) {
      throw ApiError.badRequest("Invalid label", [
        { field: "label", message: "label is required" },
      ]);
    }
    const normalizedSlug = slug.trim().toLowerCase();
    const existing = await prisma.tag.findUnique({
      where: { slug: normalizedSlug },
    });
    if (existing) {
      throw ApiError.conflict("Tag already exists");
    }
    const tag = await prisma.tag.create({
      data: {
        slug: normalizedSlug,
        label: label.trim(),
        description:
          typeof req.body?.description === "string" && req.body.description.trim()
            ? req.body.description.trim()
            : null,
        tone:
          typeof req.body?.tone === "string" && req.body.tone.trim()
            ? req.body.tone.trim()
            : "blue",
      },
      include: { _count: { select: { posts: true } } },
    });
    res.status(201).json(serializeTag(tag));
  },
);

tagsRouter.patch(
  "/:slug",
  requireAuth,
  requirePermission("post:write"),
  writeLimiter,
  async (req, res) => {
    const existing = await prisma.tag.findUnique({
      where: { slug: req.params.slug },
    });
    if (!existing) throw ApiError.notFound("Tag not found");
    const data = {};
    if (req.body?.label !== undefined) {
      data.label = requireString(req.body, "label", { max: 100 });
    }
    if (req.body?.description !== undefined) {
      data.description =
        typeof req.body.description === "string" && req.body.description.trim()
          ? req.body.description.trim()
          : null;
    }
    if (req.body?.tone !== undefined) {
      data.tone = requireString(req.body, "tone", { max: 20 });
    }
    if (Object.keys(data).length === 0) {
      throw ApiError.badRequest("Nothing to update");
    }
    const tag = await prisma.tag.update({
      where: { slug: req.params.slug },
      data,
      include: { _count: { select: { posts: true } } },
    });
    res.json(serializeTag(tag));
  },
);

// NOTE: /bulk must be registered before /:slug — Express matches in declaration
// order, so a param route placed first would swallow "bulk" as a slug.
tagsRouter.delete(
  "/bulk",
  requireAuth,
  requirePermission("post:write"),
  writeLimiter,
  async (req, res) => {
    if (req.principal.role !== "ADMIN") {
      throw ApiError.forbidden("Only admins can bulk delete tags");
    }
    const slugs = Array.isArray(req.body?.slugs) ? req.body.slugs : [];
    const validSlugs = slugs.filter((slug) => typeof slug === "string" && slug.trim());
    if (validSlugs.length === 0) {
      throw ApiError.badRequest("slugs must contain at least one valid slug");
    }
    const { count } = await prisma.tag.deleteMany({
      where: { slug: { in: validSlugs } },
    });
    res.json({ deleted: count });
  },
);

tagsRouter.delete(
  "/:slug",
  requireAuth,
  requirePermission("post:write"),
  writeLimiter,
  async (req, res) => {
    const existing = await prisma.tag.findUnique({
      where: { slug: req.params.slug },
    });
    if (!existing) throw ApiError.notFound("Tag not found");
    await prisma.tag.delete({ where: { slug: req.params.slug } });
    res.status(204).end();
  },
);
