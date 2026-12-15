import { Router } from "express";
import { prisma } from "../prisma.js";
import { requireAuth } from "../middleware/require-auth.js";
import { requirePermission } from "../authz/policy.js";
import { readLimiter } from "../middleware/rate-limiting.js";

export const adminRouter = Router();
adminRouter.use(requireAuth);

adminRouter.get(
  "/stats",
  requirePermission("admin:read"),
  readLimiter,
  async (req, res) => {
    const [
      userTotal,
      activeUsers,
      usersByRole,
      postsByStatus,
      commentTotal,
      discussionTotal,
      tagTotal,
    ] = await Promise.all([
      prisma.user.count(),
      prisma.user.count({ where: { isActive: true } }),
      prisma.user.groupBy({ by: ["role"], _count: { _all: true } }),
      prisma.post.groupBy({ by: ["status"], _count: { _all: true } }),
      prisma.comment.count(),
      prisma.discussion.count(),
      prisma.tag.count(),
    ]);

    const postCount = (status) => {
      const row = postsByStatus.find((item) => item.status === status);
      return row?._count?._all ?? 0;
    };
    const roles = {};
    for (const row of usersByRole) {
      roles[row.role] = row._count?._all ?? 0;
    }

    res.json({
      users: {
        total: userTotal,
        active: activeUsers,
        byRole: roles,
      },
      posts: {
        total: postsByStatus.reduce(
          (sum, row) => sum + (row._count?._all ?? 0),
          0,
        ),
        published: postCount("PUBLISHED"),
        drafts: postCount("DRAFT"),
      },
      comments: { total: commentTotal },
      discussions: { total: discussionTotal },
      tags: { total: tagTotal },
    });
  },
);
