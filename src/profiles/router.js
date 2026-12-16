import { Router } from "express";
import { prisma } from "../prisma.js";
import { ApiError } from "../errors.js";
import { requireAuth } from "../middleware/require-auth.js";
import { requirePermission } from "../authz/policy.js";
import { writeLimiter, readLimiter } from "../middleware/rate-limiting.js";
import { createNotification } from "../notification/router.js";
import { parsePagination } from "../upload/common.js";
import { serializePost } from "../posts/service.js";
import { config } from "../config.js";

export const profilesRouter = Router();

function authorPublic(user) {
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
    role: user.role,
    bio: user.bio,
    location: user.location,
    links: {
      github: user.github,
      website: user.website,
      twitter: user.twitter,
    },
    followers: user._count?.followers ?? 0,
    following: user._count?.following ?? 0,
    joined: user.createdAt ? user.createdAt.toISOString() : null,
    avatarUrl:
      user.avatarUrl !== ""
        ? `${config.imageDns}${user.avatarUrl}`
        : user.avatarUrl,
    coverUrl:
      user.coverUrl !== ""
        ? `${config.imageDns}${user.coverUrl}`
        : user.coverUrl,
  };
}

profilesRouter.get("/search", readLimiter, async (req, res) => {
  const { page, limit, skip } = parsePagination(req.query);
  const query = req.query.q?.trim();

  if (!query || query.length < 2) {
    return res.json({ data: [], meta: { total: 0, page, limit, pages: 0 } });
  }

  const where = {
    isActive: true,
    OR: [
      { handle: { contains: query, mode: "insensitive" } },
      { name: { contains: query, mode: "insensitive" } },
      { firstName: { contains: query, mode: "insensitive" } },
      { lastName: { contains: query, mode: "insensitive" } },
      { bio: { contains: query, mode: "insensitive" } },
    ],
  };

  const [items, total] = await Promise.all([
    prisma.user.findMany({
      where,
      skip,
      take: limit,
      orderBy: { followers: { _count: "desc" } },
      include: {
        _count: {
          select: {
            followers: true,
            following: true,
            posts: { where: { status: "PUBLISHED" } },
          },
        },
      },
    }),
    prisma.user.count({ where }),
  ]);

  const data = items.map((user) => ({
    ...authorPublic(user),
    postCount: user._count?.posts ?? 0,
  }));

  res.json({
    data,
    meta: { total, page, limit, pages: Math.ceil(total / limit) || 1 },
  });
});

profilesRouter.get("/:handle", readLimiter, async (req, res) => {
  const viewerId = req.principal?.userId ?? null;
  const user = await prisma.user.findUnique({
    where: { handle: req.params.handle },
    include: {
      _count: {
        select: {
          followers: true,
          following: true,
          posts: { where: { status: "PUBLISHED" } },
        },
      },
    },
  });
  if (!user) throw ApiError.notFound("Profile not found");

  let isFollowing = false;
  if (viewerId && viewerId !== user.id) {
    const follow = await prisma.follow.findFirst({
      where: { followerId: viewerId, followingId: user.id },
    });
    isFollowing = Boolean(follow);
  }

  const recent = await prisma.post.findMany({
    where: { authorId: user.id, status: "PUBLISHED" },
    take: 6,
    orderBy: [{ publishedAt: "desc" }, { createdAt: "desc" }],
    include: {
      tags: { include: { tag: true } },
      _count: { select: { reactions: true, comments: true } },
    },
  });

  res.json({
    ...authorPublic(user),
    isFollowing,
    recentPosts: recent.map(serializePost),
  });
});

profilesRouter.post(
  "/:handle/follow",
  requireAuth,
  requirePermission("profile:write"),
  writeLimiter,
  async (req, res) => {
    const viewerId = req.principal.userId;
    const target = await prisma.user.findUnique({
      where: { handle: req.params.handle },
    });
    if (!target) throw ApiError.notFound("Profile not found");
    if (target.id === viewerId) {
      throw ApiError.badRequest("You cannot follow yourself");
    }
    const follow = await prisma.follow.create({
      data: { followerId: viewerId, followingId: target.id },
    });
    if (viewerId !== target.id && target.notificationsEnabled) {
      await createNotification({
        userId: target.id,
        title: "New follower",
        detail: `${viewerId} started following you`,
        action: "followed",
        entityType: "user",
        entityId: viewerId,
        link: `/profile/${viewerId}`,
      }).catch(() => {});
    }
    res.status(201).json({
      following: target.id,
      createdAt: follow.createdAt.toISOString(),
    });
  },
);

profilesRouter.delete(
  "/:handle/follow",
  requireAuth,
  requirePermission("profile:write"),
  writeLimiter,
  async (req, res) => {
    const viewerId = req.principal.userId;
    const target = await prisma.user.findUnique({
      where: { handle: req.params.handle },
    });
    if (!target) throw ApiError.notFound("Profile not found");
    await prisma.follow.deleteMany({
      where: { followerId: viewerId, followingId: target.id },
    });
    res.status(204).end();
  },
);
