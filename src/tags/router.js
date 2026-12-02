import { Router } from "express";
import { prisma } from "../prisma.js";
import { ApiError } from "../errors.js";
import { readLimiter } from "../middleware/rate-limiting.js";
import { parsePagination } from "../upload/common.js";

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
  const [items, total] = await Promise.all([
    prisma.tag.findMany({
      skip,
      take: limit,
      orderBy: { label: "asc" },
      include: { _count: { select: { posts: true } } },
    }),
    prisma.tag.count(),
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
