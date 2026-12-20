import { Router } from "express";
import { config } from "../config.js";
import { imageUrl } from "../lib/utils.js";
import { prisma } from "../prisma.js";
import { ApiError } from "../errors.js";
import { requireAuth } from "../middleware/require-auth.js";
import { requirePermission } from "../authz/policy.js";
import { writeLimiter, readLimiter } from "../middleware/rate-limiting.js";
import { createNotification } from "../notification/router.js";
import {
  assertUuid,
  parsePagination,
  requireString,
  optionalUuid,
  requireEnum,
} from "../upload/common.js";

export const commentsRouter = Router();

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

function serializeComment(comment, viewerId) {
  const isAuthor = comment.authorId === viewerId;
  return {
    id: comment.id,
    postId: comment.postId,
    authorId: comment.authorId,
    author: authorBrief(comment.author),
    parentId: comment.parentId,
    body: comment.body,
    reactions: comment._count?.reactions ?? comment.reactionCount ?? 0,
    isAuthor,
    createdAt: comment.createdAt.toISOString(),
    updatedAt: comment.updatedAt.toISOString(),
    replies: (comment.replies || []).map((r) => serializeComment(r, viewerId)),
  };
}

commentsRouter.get("/posts/:postId/comments", readLimiter, async (req, res) => {
  const postId = assertUuid(req.params.postId, "postId");
  const { page, limit, skip } = parsePagination(req.query, { maxLimit: 100 });
  const viewerId = req.principal?.userId ?? null;

  const comments = await prisma.comment.findMany({
    where: { postId, parentId: null },
    skip,
    take: limit,
    orderBy: { createdAt: "asc" },
    include: {
      author: true,
      _count: { select: { reactions: true } },
      replies: {
        orderBy: { createdAt: "asc" },
        take: 25,
        include: { author: true, _count: { select: { reactions: true } } },
      },
    },
  });

  const total = await prisma.comment.count({
    where: { postId, parentId: null },
  });

  res.json({
    data: comments.map((c) => serializeComment(c, viewerId)),
    meta: { total, page, limit, pages: Math.ceil(total / limit) || 1 },
  });
});

commentsRouter.post(
  "/",
  requireAuth,
  requirePermission("comment:write"),
  writeLimiter,
  async (req, res) => {
  const postId = assertUuid(req.body.postId, "postId");
  const body = requireString(req.body, "body", { max: 5000 });
  const parentId = optionalUuid(req.body.parentId, "parentId");

  const post = await prisma.post.findUnique({
    where: { id: postId },
    include: { author: { select: { notificationsEnabled: true } } },
  });
  if (!post) throw ApiError.notFound("Post not found");

  if (parentId) {
    const parent = await prisma.comment.findUnique({ where: { id: parentId } });
    if (!parent || parent.postId !== postId) {
      throw ApiError.badRequest("Invalid parent comment", [
        { field: "parentId", message: "parentId must belong to this post" },
      ]);
    }
  }

  const comment = await prisma.$transaction(async (tx) => {
    const created = await tx.comment.create({
      data: { postId, authorId: req.principal.userId, body, parentId },
      include: { author: true },
    });
    await tx.post.update({
      where: { id: postId },
      data: { commentCount: { increment: 1 } },
    });
    return created;
  });
  if (
    req.principal.userId !== post.authorId &&
    post.author.notificationsEnabled
  ) {
    await createNotification({
      userId: post.authorId,
      title: "New comment on your post",
      detail: `${comment.author?.name ?? comment.authorId} commented on your post`,
      action: "commented",
      entityType: "post",
      entityId: post.id,
      link: `/post/${post.slug}`,
    }).catch(() => {});
  }
  res.status(201).json(serializeComment(comment, req.principal.userId));
});

commentsRouter.post(
  "/:id/reactions",
  requireAuth,
  requirePermission("comment:write"),
  writeLimiter,
  async (req, res) => {
    const id = assertUuid(req.params.id, "id");
    const type =
      requireEnum(req.body, "type", ["LIKE", "LOVE"], { optional: true }) ||
      "LIKE";
    const comment = await prisma.comment.findUnique({ where: { id } });
    if (!comment) throw ApiError.notFound("Comment not found");
    const result = await prisma.$transaction(async (tx) => {
      const existing = await tx.reaction.findFirst({
        where: { userId: req.principal.userId, commentId: id },
      });
      if (existing) {
        if (existing.type === type) {
          await tx.reaction.delete({ where: { id: existing.id } });
          await tx.comment.update({
            where: { id },
            data: { reactionCount: { decrement: 1 } },
          });
          return { action: "removed", type };
        }
        await tx.reaction.update({
          where: { id: existing.id },
          data: { type },
        });
        return { action: "updated", type };
      }
      await tx.reaction.create({
        data: { userId: req.principal.userId, commentId: id, type },
      });
      await tx.comment.update({
        where: { id },
        data: { reactionCount: { increment: 1 } },
      });
      return { action: "added", type };
    });
    res.json(result);
  },
);
