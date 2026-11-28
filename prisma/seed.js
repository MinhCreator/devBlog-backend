import bcrypt from "bcryptjs";
import { prisma } from "../src/prisma.js";

/**
 * Idempotent bootstrap + demo data for the Kernel developer community blog.
 *
 * Production: only the admin account is created.
 * Development: pass SEED_DEMO_DATA=true (the default outside production) to
 * also create demo authors, tags, posts, comments, reactions, and discussions.
 */
const isProduction = process.env.NODE_ENV === "production";
const withDemoData =
  process.env.SEED_DEMO_DATA === "true" ||
  (!isProduction && process.env.SEED_DEMO_DATA !== "false");

const adminEmail = (process.env.SEED_ADMIN_EMAIL || "admin@devblog.local").toLowerCase();
const adminPassword =
  process.env.SEED_ADMIN_PASSWORD || (isProduction ? null : "Admin-Pass-1234");
const demoPassword = process.env.SEED_DEMO_PASSWORD || "Demo-Pass-1234";

if (!adminPassword) {
  throw new Error("SEED_ADMIN_PASSWORD is required when NODE_ENV=production");
}

async function upsertUser({ email, password, role, firstName, lastName, name, handle, bio, isActive = true }) {
  const existing = await prisma.user.findUnique({ where: { email } });
  if (existing) {
    return prisma.user.update({
      where: { id: existing.id },
      data: { role, firstName, lastName, name, handle, bio, isActive },
    });
  }
  return prisma.user.create({
    data: {
      email,
      passwordHash: await bcrypt.hash(password, 10),
      firstName,
      lastName,
      name,
      handle,
      bio,
      role,
      isActive,
    },
  });
}

async function main() {
  await upsertUser({
    email: adminEmail,
    password: adminPassword,
    role: "ADMIN",
    firstName: "System",
    lastName: "Administrator",
    name: "System Administrator",
    handle: "admin",
    bio: "Kernel blog administrator.",
  });
  console.log(`[seed] admin ready: ${adminEmail}`);

  if (!withDemoData) {
    console.log("[seed] demo data disabled");
    return;
  }

  const demoAuthors = [
    {
      email: "alice@devblog.local",
      name: "Alice Chen",
      handle: "alicechen",
      bio: "Frontend engineer and open-source maintainer.",
      role: "VIEWER",
    },
    {
      email: "bob@devblog.local",
      name: "Bob Rivera",
      handle: "bobdev",
      bio: "Backend systems and distributed databases.",
      role: "VIEWER",
    },
    {
      email: "carol@devblog.local",
      name: "Carol Ng",
      handle: "carolng",
      bio: "DevOps and platform engineering.",
      role: "MANAGER",
    },
  ];

  const authorIds = {};
  for (const a of demoAuthors) {
    let user = await prisma.user.findUnique({ where: { email: a.email } });
    if (!user) {
      user = await prisma.user.create({
        data: {
          email: a.email,
          passwordHash: await bcrypt.hash(demoPassword, 10),
          name: a.name,
          handle: a.handle,
          bio: a.bio,
          role: a.role,
          isActive: true,
        },
      });
    } else {
      await prisma.user.update({
        where: { id: user.id },
        data: { handle: a.handle, name: a.name, bio: a.bio, role: a.role, isActive: true },
      });
    }
    authorIds[a.handle] = user.id;
    console.log(`[seed] author ready: ${a.handle}`);
  }

  const tagSlugs = ["typescript", "react", "node", "postgresql", "devops", "opensource"];
  const tags = {};
  for (const slug of tagSlugs) {
    tags[slug] = await prisma.tag.upsert({
      where: { slug },
      update: {},
      create: {
        slug,
        label: slug.charAt(0).toUpperCase() + slug.slice(1),
        tone: "blue",
      },
    });
  }

  const demoPosts = [
    {
      slug: "getting-started-with-typescript",
      title: "Getting started with TypeScript",
      dek: "A practical introduction to TypeScript for the Kernel community.",
      body: "# TypeScript\n\nThis is a demo article seeded for the Kernel developer blog.",
      status: "PUBLISHED",
      authorHandle: "alicechen",
      tagSlug: "typescript",
      readMinutes: 5,
      isFeatured: true,
    },
    {
      slug: "react-patterns-2026",
      title: "React Patterns in 2026",
      dek: "Modern React patterns for component-driven development.",
      body: "# React Patterns\n\nThis is a demo article seeded for the Kernel developer blog.",
      status: "PUBLISHED",
      authorHandle: "bobdev",
      tagSlug: "react",
      readMinutes: 7,
      isStaffPick: true,
    },
    {
      slug: "node-performance-tuning",
      title: "Node.js Performance Tuning",
      dek: "Diagnose and fix common Node.js performance regressions.",
      body: "# Node.js Performance\n\nThis is a demo article seeded for the Kernel developer blog.",
      status: "PUBLISHED",
      authorHandle: "carolng",
      tagSlug: "node",
      readMinutes: 6,
    },
    {
      slug: "postgresql-index-strategy",
      title: "PostgreSQL Index Strategy",
      dek: "Choosing the right indexes for your PostgreSQL schema.",
      body: "# PostgreSQL Indexes\n\nThis is a demo article seeded for the Kernel developer blog.",
      status: "DRAFT",
      authorHandle: "alicechen",
      tagSlug: "postgresql",
      readMinutes: 4,
    },
  ];

  for (const p of demoPosts) {
    const post = await prisma.post.create({
      data: {
        slug: p.slug,
        title: p.title,
        dek: p.dek,
        body: p.body,
        status: p.status,
        ...(p.status === "PUBLISHED" ? { publishedAt: new Date() } : {}),
        authorId: authorIds[p.authorHandle],
        readMinutes: p.readMinutes,
        isFeatured: p.isFeatured === true,
        isStaffPick: p.isStaffPick === true,
        tags: {
          create: [{ tag: { connect: { id: tags[p.tagSlug].id } } }],
        },
      },
    });

    // Add a comment and reaction from another author.
    const otherHandle =
      demoAuthors.find((a) => a.handle !== p.authorHandle)?.handle ?? p.authorHandle;
    await prisma.comment.create({
      data: {
        postId: post.id,
        authorId: authorIds[otherHandle],
        body: "Great write-up, thanks for sharing!",
      },
    });
    await prisma.reaction.create({
      data: { userId: authorIds[otherHandle], postId: post.id, type: "LIKE" },
    });
  }

  await prisma.discussion.create({
    data: {
      title: "What are you building this week?",
      authorId: authorIds.alicechen,
      tagSlugs: ["opensource"],
      isAnswered: false,
    },
  });

  console.log("[seed] blog demo data ready");
}

try {
  await main();
} catch (err) {
  console.error("[seed] failed:", err);
  process.exitCode = 1;
} finally {
  await prisma.$disconnect();
}
