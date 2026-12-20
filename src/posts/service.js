import { prisma } from "../prisma.js";
import { ApiError } from "../errors.js";
import { assertUuid, toPrismaError } from "../upload/common.js";
import { config } from "../config.js";
import { createNotification } from "../notification/router.js";
import { imageUrl } from "../lib/utils.js";

const SLUG_RE = /[^a-z0-9]+/g;

function makeSlug(title) {
  return (
    title
      .toLowerCase()
      .replace(SLUG_RE, "-")
      .replace(/^-+|-+$/, "")
      .slice(0, 120) || "post"
  );
}

const SLUG_MAX_RETRIES = 5;

export async function uniqueSlug(title) {
  let candidate = makeSlug(title);
  let n = 1;
  for (let i = 0; i < SLUG_MAX_RETRIES; i++) {
    const existing = await prisma.post.findUnique({ where: { slug: candidate } });
    if (!existing) return candidate;
    candidate = `${makeSlug(title)}-${n++}`;
  }
  // Fallback: append a random suffix to break the race.
  return `${makeSlug(title)}-${Math.random().toString(36).slice(2, 8)}`;
}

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
    avatarUrl: imageUrl(user.avatarUrl, config.imageDns),
  };
}

export function serializePost(post) {
  return {
    id: post.id,
    slug: post.slug,
    title: post.title,
    dek: post.dek,
    body: post.body,
    cover: post.coverSeed
      ? { seed: imageUrl(post.coverSeed, config.imageDns), alt: post.coverAlt }
      : undefined,
    authorId: post.authorId,
    author: authorPublic(post.author),
    publishedAt: post.publishedAt ? post.publishedAt.toISOString() : null,
    readMinutes: post.readMinutes,
    reactions: post._count?.reactions ?? post.reactionCount ?? 0,
    comments: post._count?.comments ?? post.commentCount ?? 0,
    isFeatured: post.isFeatured,
    isStaffPick: post.isStaffPick,
    tags: (post.tags || [])
      .map((pt) => (pt.tag ? pt.tag.slug : null))
      .filter(Boolean),
    createdAt: post.createdAt.toISOString(),
    updatedAt: post.updatedAt.toISOString(),
  };
}

export const POST_INCLUDE = {
  author: {
    include: { _count: { select: { followers: true, following: true } } },
  },
  tags: { include: { tag: true } },
  _count: { select: { reactions: true, comments: true } },
};

export async function listPosts({
  page,
  limit,
  skip,
  tag,
  author,
  status,
  sort = "latest",
  onlyPublished = true,
}) {
  // Public listing always forces PUBLISHED. The `status` query param is
  // ignored here to prevent unauthenticated callers from leaking drafts via
  // ?status=DRAFT. Author-scoped and admin listing (listMyPosts) do not
  // pass status, so they are unaffected.
  const where = {};
  if (onlyPublished) where.status = "PUBLISHED";
  if (tag) where.tags = { some: { tag: { slug: tag } } };
  if (author) {
    where.OR = [{ authorId: author }, { author: { handle: author } }];
  }

  // Push sort into the database so pagination is correct for every sort.
  let orderBy;
  if (sort === "trending") {
    orderBy = [{ reactionCount: "desc" }, { commentCount: "desc" }, { createdAt: "desc" }];
  } else if (sort === "for-you") {
    orderBy = [{ isStaffPick: "desc" }, { isFeatured: "desc" }, { publishedAt: "desc" }, { createdAt: "desc" }];
  } else {
    orderBy = { createdAt: "desc" };
  }

  const [items, total] = await Promise.all([
    prisma.post.findMany({
      where,
      skip,
      take: limit,
      orderBy,
      include: POST_INCLUDE,
    }),
    prisma.post.count({ where }),
  ]);

  return {
    data: items.map(serializePost),
    meta: { total, page, limit, pages: Math.ceil(total / limit) || 1 },
  };
}

export async function searchPosts({
  query,
  page = 1,
  limit = 10,
  skip = 0,
  tag,
  sort = "relevance",
}) {
  if (!query || !query.trim()) {
    return { data: [], meta: { total: 0, page, limit, pages: 0 } };
  }

  const searchQuery = query.trim();
  const where = { status: "PUBLISHED" };
  if (tag) where.tags = { some: { tag: { slug: tag } } };

  // Use PostgreSQL full-text search with ranking
  const tsQuery = `plainto_tsquery('english', '${searchQuery.replace(/'/g, "''")}')`;
  const tsVector = `to_tsvector('english', COALESCE(title, '') || ' ' || COALESCE(dek, '') || ' ' || COALESCE(body, ''))`;

  let tagJoin = "";
  if (tag) {
    tagJoin = `AND EXISTS (
      SELECT 1 FROM "post_tags" pt JOIN "tags" t ON pt."tagId" = t.id
      WHERE pt."postId" = p.id AND t.slug = '${tag.replace(/'/g, "''")}'
    )`;
  }

  let orderByClause = "";
  if (sort === "relevance") {
    orderByClause = `ORDER BY ts_rank_cd(${tsVector}, ${tsQuery}) DESC, p.published_at DESC`;
  } else if (sort === "latest") {
    orderByClause = `ORDER BY p.published_at DESC`;
  } else if (sort === "trending") {
    orderByClause = `ORDER BY p.reaction_count DESC, p.comment_count DESC, p.published_at DESC`;
  }

  const [results, totalResult] = await Promise.all([
    prisma.$queryRawUnsafe(`
      SELECT p.*, 
        ts_rank_cd(${tsVector}, ${tsQuery}) as rank
      FROM "posts" p
      WHERE p.status = 'PUBLISHED'
      AND ${tsVector} @@ ${tsQuery}
      ${tagJoin}
      ${orderByClause}
      LIMIT ${limit} OFFSET ${skip}
    `),
    prisma.$queryRawUnsafe(`
      SELECT COUNT(*) as count FROM "posts" p
      WHERE p.status = 'PUBLISHED'
      AND ${tsVector} @@ ${tsQuery}
      ${tagJoin}
    `),
  ]);

  const total = Number(totalResult[0]?.count || 0);

  // Fetch full post data with includes for the results
  const postIds = results.map((r) => r.id);
  let posts = [];
  if (postIds.length > 0) {
    posts = await prisma.post.findMany({
      where: { id: { in: postIds } },
      include: POST_INCLUDE,
    });
    // Preserve the search rank order
    const postMap = new Map(posts.map(p => [p.id, p]));
    posts = postIds.map(id => postMap.get(id)).filter(Boolean);
  }

  return {
    data: posts.map(serializePost),
    meta: { total, page, limit, pages: Math.ceil(total / limit) || 1 },
  };
}

export async function getPostBySlug(slug) {
  const post = await prisma.post.findUnique({
    where: { slug },
    include: POST_INCLUDE,
  });
  if (!post) throw ApiError.notFound("Post not found");
  if (post.status !== "PUBLISHED") throw ApiError.notFound("Post not found");
  return serializePost(post);
}

export async function getPostById(id, { requirePublished = false } = {}) {
  const post = await prisma.post.findUnique({
    where: { id },
    include: POST_INCLUDE,
  });
  if (!post) throw ApiError.notFound("Post not found");
  if (requirePublished && post.status !== "PUBLISHED")
    throw ApiError.notFound("Post not found");
  return post;
}

export async function createPost(data, authorId) {
  const P2002 = "P2002";
  let lastErr;
  for (let attempt = 0; attempt < SLUG_MAX_RETRIES; attempt++) {
    const slug = await uniqueSlug(data.title);
    try {
      const post = await prisma.$transaction(async (tx) => {
        const created = await tx.post.create({
          data: {
            slug,
            title: data.title,
            dek: data.dek ?? null,
            body: data.body,
            coverSeed: data.coverSeed ?? null,
            coverAlt: data.coverAlt ?? null,
            status: data.status || "DRAFT",
            publishedAt: data.status === "PUBLISHED" ? new Date() : null,
            authorId,
            readMinutes: Number(data.readMinutes || 0),
            isFeatured: Boolean(data.isFeatured),
            isStaffPick: Boolean(data.isStaffPick),
            tags:
              data.tags && data.tags.length
                ? {
                    create: data.tags.map((tagSlug) => ({
                      tag: {
                        connectOrCreate: {
                          where: { slug: tagSlug },
                          create: { slug: tagSlug, label: tagSlug, tone: "blue" },
                        },
                      },
                    })),
                  }
                : undefined,
          },
          include: POST_INCLUDE,
        });
        return serializePost(created);
      });
      if (data.status === "PUBLISHED") {
        await notifyFollowersOfNewPost(authorId, post.id, post.slug, post.title).catch(() => {});
      }
      return post;
    } catch (err) {
      lastErr = err;
      if (err.code === P2002 && err.meta?.target?.includes("slug")) {
        // Slug collision: retry with a new candidate.
        continue;
      }
      toPrismaError(err, "Post");
    }
  }
  toPrismaError(lastErr, "Post");
}

export async function updatePost(id, data, userId, isAdmin) {
  const post = await getPostById(id);
  if (post.authorId !== userId && !isAdmin) {
    throw ApiError.forbidden("You can only edit your own posts");
  }
  const update = {};
  if (data.title !== undefined) {
    update.title = data.title;
    update.slug = await uniqueSlug(data.title);
  }
  if (data.dek !== undefined) update.dek = data.dek === null ? null : data.dek;
  if (data.body !== undefined) update.body = data.body;
  if (data.coverSeed !== undefined) update.coverSeed = data.coverSeed;
  if (data.coverAlt !== undefined) update.coverAlt = data.coverAlt;
  if (data.readMinutes !== undefined)
    update.readMinutes = Number(data.readMinutes || 0);
  if (data.isFeatured !== undefined)
    update.isFeatured = Boolean(data.isFeatured);
  if (data.isStaffPick !== undefined)
    update.isStaffPick = Boolean(data.isStaffPick);
  if (data.status !== undefined) {
    update.status = data.status;
    if (data.status === "PUBLISHED" && !post.publishedAt)
      update.publishedAt = new Date();
    if (data.status !== "PUBLISHED") update.publishedAt = null;
  }
  if (data.tags !== undefined) {
    const existingTags = await prisma.postTag.findMany({
      where: { postId: id },
      select: { tagId: true },
    });
    const existingSlugs = new Set(
      (await prisma.tag.findMany({
        where: { id: { in: existingTags.map((t) => t.tagId) } },
        select: { slug: true },
      })).map((t) => t.slug)
    );
    const newTags = data.tags.filter((t) => !existingSlugs.has(t));
    const removedTags = data.tags.length
      ? [...existingSlugs].filter((s) => !data.tags.includes(s))
      : [];
    if (removedTags.length) {
      await prisma.postTag.deleteMany({
        where: { postId: id, tag: { slug: { in: removedTags } } },
      });
    }
    if (newTags.length) {
      update.tags = {
        create: newTags.map((tagSlug) => ({
          tag: {
            connectOrCreate: {
              where: { slug: tagSlug },
              create: { slug: tagSlug, label: tagSlug, tone: "blue" },
            },
          },
        })),
      };
    }
  }
  try {
    const updated = await prisma.post.update({
      where: { id },
      data: update,
      include: POST_INCLUDE,
    });
    return serializePost(updated);
  } catch (err) {
    toPrismaError(err, "Post");
  }
}

export async function removePost(id, userId, isAdmin) {
  const post = await getPostById(id);
  if (post.authorId !== userId && !isAdmin) {
    throw ApiError.forbidden("You can only delete your own posts");
  }
  await prisma.post.delete({ where: { id } });
  return { id };
}

export async function listMyPosts(authorId, { page, limit, skip }) {
  const [items, total] = await Promise.all([
    prisma.post.findMany({
      where: { authorId },
      skip,
      take: limit,
      orderBy: { createdAt: "desc" },
      include: POST_INCLUDE,
    }),
    prisma.post.count({ where: { authorId } }),
  ]);
  return {
    data: items.map(serializePost),
    meta: { total, page, limit, pages: Math.ceil(total / limit) || 1 },
  };
}

export async function togglePostReaction(postId, userId, type = "LIKE") {
  await assertUuid(postId, "postId");
  let postAuthorId, postSlug, postAuthorNotifications;
  const result = await prisma.$transaction(async (tx) => {
    const post = await tx.post.findUnique({
      where: { id: postId },
      include: { author: { select: { notificationsEnabled: true } } },
    });
    if (!post) throw ApiError.notFound("Post not found");
    postAuthorId = post.authorId;
    postSlug = post.slug;
    postAuthorNotifications = post.author.notificationsEnabled;
    const existing = await tx.reaction.findFirst({
      where: { userId, postId },
    });
    if (existing) {
      if (existing.type === type) {
        await tx.reaction.delete({ where: { id: existing.id } });
        await tx.post.update({
          where: { id: postId },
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
    await tx.reaction.create({ data: { userId, postId, type } });
    await tx.post.update({
      where: { id: postId },
      data: { reactionCount: { increment: 1 } },
    });
    return { action: "added", type };
  });
  if (result.action === "removed") return result;
  if (userId !== postAuthorId && postAuthorNotifications) {
    const actor = await prisma.user.findUnique({
      where: { id: userId },
      select: { name: true, handle: true },
    });
    const actorName = actor?.name ?? actor?.handle ?? userId;
    await createNotification({
      userId: postAuthorId,
      title:
        result.action === "added"
          ? "New reaction on your post"
          : "Reaction on your post",
      detail: `${actorName} reacted to your post`,
      action: "reacted",
      entityType: "post",
      entityId: postId,
      link: `/post/${postSlug}`,
    });
  }
  return result;
}

export async function getTrendingTags(limit = 10) {
  const oneWeekAgo = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000);
  // Query from Post side to filter by status and publishedAt
  const postTags = await prisma.postTag.findMany({
    where: {
      post: { status: "PUBLISHED", publishedAt: { gte: oneWeekAgo } },
    },
    include: { tag: true },
  });
  
  // Aggregate by tag
  const tagCounts = new Map();
  for (const pt of postTags) {
    const count = tagCounts.get(pt.tag.slug) || 0;
    tagCounts.set(pt.tag.slug, count + 1);
  }
  
  // Get top tags by count
  const topTags = Array.from(tagCounts.entries())
    .sort((a, b) => b[1] - a[1])
    .slice(0, limit)
    .map(([slug, count]) => {
      const tag = postTags.find((pt) => pt.tag.slug === slug)?.tag;
      return { slug, label: tag?.label ?? slug, postCount: count };
    });
  
  return topTags;
}

export async function getTrendingTopics(limit = 10) {
  const oneWeekAgo = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000);
  // Query from Post side to filter by status and publishedAt
  const postTags = await prisma.postTag.findMany({
    where: {
      post: { status: "PUBLISHED", publishedAt: { gte: oneWeekAgo } },
    },
    include: { tag: true },
  });
  
  // Aggregate by tag
  const tagCounts = new Map();
  for (const pt of postTags) {
    const count = tagCounts.get(pt.tag.slug) || 0;
    tagCounts.set(pt.tag.slug, count + 1);
  }
  
  // Get top tags by count
  const topTags = Array.from(tagCounts.entries())
    .sort((a, b) => b[1] - a[1])
    .slice(0, limit)
    .map(([slug, count]) => {
      const tag = postTags.find((pt) => pt.tag.slug === slug)?.tag;
      return { 
        slug, 
        label: tag?.label ?? slug, 
        description: tag?.description ?? "", 
        postCount: count, 
        tone: tag?.tone ?? "blue" 
      };
    });
  
  return topTags;
}

export async function getPopularDevelopers(limit = 10) {
  const users = await prisma.user.findMany({
    take: limit,
    where: { isActive: true },
    include: {
      _count: {
        select: {
          followers: true,
          following: true,
          posts: { where: { status: "PUBLISHED" } },
        },
      },
    },
    orderBy: {
      followers: { _count: "desc" },
    },
  });
  return users.map((u) => ({
    id: u.id,
    name: u.name || u.handle,
    handle: u.handle,
    bio: u.bio,
    avatarUrl: u.avatarUrl,
    followers: u._count?.followers ?? 0,
    following: u._count?.following ?? 0,
    postCount: u._count?.posts ?? 0,
  }));
}

export async function getWeeklyHighlights(limit = 3) {
  const oneWeekAgo = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000);
  const posts = await prisma.post.findMany({
    where: { status: "PUBLISHED", publishedAt: { gte: oneWeekAgo } },
    take: 20,
    orderBy: { reactionCount: "desc" },
    include: {
      author: true,
      tags: { include: { tag: true } },
      _count: { select: { reactions: true, comments: true } },
    },
  });

  const highlights = [];
  
  // Featured article
  const featured = posts.find((p) => p.isFeatured);
  if (featured) {
    highlights.push({
      type: "featured",
      label: "Featured article",
      title: featured.title,
      author: featured.author?.name || featured.author?.handle,
      slug: featured.slug,
      reactions: featured.reactionCount,
    });
  }

  // Staff pick
  const staffPick = posts.find((p) => p.isStaffPick && !p.isFeatured);
  if (staffPick) {
    highlights.push({
      type: "staff-pick",
      label: "Staff pick",
      title: staffPick.title,
      author: staffPick.author?.name || staffPick.author?.handle,
      slug: staffPick.slug,
      reactions: staffPick.reactionCount,
    });
  }

  // Most reacted
  const topReacted = posts[0];
  if (topReacted && (!featured || topReacted.id !== featured.id) && (!staffPick || topReacted.id !== staffPick.id)) {
    highlights.push({
      type: "trending",
      label: "Most reacted",
      title: topReacted.title,
      author: topReacted.author?.name || topReacted.author?.handle,
      slug: topReacted.slug,
      reactions: topReacted.reactionCount,
    });
  }

  return highlights.slice(0, limit);
}

/** Notify all followers of an author that they published a new post. */
export async function notifyFollowersOfNewPost(authorId, postId, slug, title) {
  const BATCH = 50;
  const follows = await prisma.follow.findMany({
    where: { followingId: authorId },
    select: { followerId: true },
  });
  for (let i = 0; i < follows.length; i += BATCH) {
    const chunk = follows.slice(i, i + BATCH);
    await Promise.all(
      chunk.map(({ followerId }) =>
        createNotification({
          userId: followerId,
          title: "New post from someone you follow",
          detail: title,
          action: "published",
          entityType: "post",
          entityId: postId,
          link: `/post/${slug}`,
        }),
      ),
    );
  }
}
