# Kernel Blog API (backend)

A separate Express 5 + Prisma ORM v7 + PostgreSQL backend serving the **Kernel developer community blog** frontend (`/home/minhcreator/workdir/dev-blog`). It exposes a REST API under `/api` for posts, tags, comments, discussions, and profiles, reusing the existing auth (JWT access/refresh cookies), rate-limiting, audit, and notification infrastructure.

Not part of the Next.js frontend build/deploy. Has its own `package.json`, `prisma/schema.prisma`, tests, and `.agents/skills`.

## Tech stack

- Runtime: Node.js (ES modules, `"type": "module"`)
- Framework: Express 5.2.1
- ORM: Prisma 7.10.0 + `@prisma/adapter-pg` (PostgreSQL / Supabase pgbouncer)
- Auth: `jsonwebtoken` access + refresh tokens (HttpOnly cookies), `bcryptjs` passwords
- Uploads: `@aws-sdk/client-s3` + presigner (Cloudflare R2 S3-compatible)
- Docs: `swagger-autogen` + `swagger-ui-express`
- Tests: Node `--test` + `supertest`, `embedded-postgres` for local DB in tests
- Package manager: bun 1.4.4 (also `npm` works); lockfile: `bun.lock` + `package-lock.json`

## Project structure (backend)

```
backend/
  index.js              App entry: assertAuthConfig, createApp, listen, graceful shutdown
  server-dev.js         --watch dev entry
  vercel.json           Vercel deployment config
  .env / .env.example   Runtime config (copy .env.example to .env)
  prisma7.config.ts     Prisma config
  prisma/
    schema.prisma       Data model (single source of truth)
    migrations/         SQL migrations
    seed.js             Idempotent bootstrap + Kernel blog demo data
  src/
    app.js              createApp(): security headers, CORS, json, cookies, rate limit,
                        mounts /auth /users /audit /notifications /posts /tags
                        /comments /discussions /profiles under /api and /api/v1
    config.js           config object + assertAuthConfig() / assertR2Config()
    errors.js           ApiError (status, code, message, details) + static helpers
    prisma.js           PrismaClient instance (adapter over DATABASE_URL)
    middleware/         error-handler, rate-limiting, rate-limit-store, request-context,
                        require-auth, require-role, mutation-audit
    authz/              policy (principalFromUser, can, requirePermission, requireAnyPermission),
                        permissions, roles, audit, scope
    auth/               router, service, token, validate (register/login/refresh/logout/
                        invite/access-request/password-reset/staff-login)
    users/              router (user CRUD, sessions revoke)
    audit/              router
    notification/       router + index
    posts/              router + service   (blog: list/get/create/patch/delete/reactions)
    tags/               router             (blog: tag list/get)
    comments/           router             (blog: post comments + replies + reactions)
    discussions/        router             (blog: threads + replies)
    profiles/           router             (blog: profile by handle + follow/unfollow)
    domain/             WMS domain modules (retained, not mounted)
    inbound/ inventory/ wms/ ...           WMS domain modules (retained, not mounted)
    swagger/            swagger docGen
    outbound/ accuracy/
  tests/                auth, authz, rate-limit, fulfillment, ledger, upload, regressions, accuracy
  docs/                 architecture.md, auth.md, wms.md, upload.md, adr/, html visuals
  .agents/skills/       Prisma-focused agent skills
```

## Conventions

- Route files export a named `Router` (`export const postsRouter = Router()`) mounted in `src/app.js`.
- Booleans start with `is`/`has`. Every input takes `value`/`onChange` (UI convention shared with frontend).
- Errors use `ApiError` from `src/errors.js` (`badRequest`, `unauthorized`, `forbidden`, `conflict`, `notFound`, `tooManyRequests`) → JSON `{ error: { code, message, details? } }`.
- Auth: `requireAuth` verifies bearer JWT + re-checks DB `isActive`/`tokenVersion` every request; sets `req.principal`. `requirePermission(permission)` guards on `principal.permissions` (ADMIN bypasses). `AUTHZ_MODE=enforce` denies; `log` shadows.
- Pagination helpers in `src/wms/common.js`: `parsePagination`, `pagedResponse`, `assertUuid`, `optionalUuid`, `requireString`, `optionalString`, `requireEnum`, `toPrismaError`.
- Rate limiting: `readLimiter`/`writeLimiter`/named tiers in `src/middleware/rate-limiting.js`; keyed by authenticated `user:sub` or IP+email.
- UUID primary keys (`@db.Uuid`), `createdAt`/`updatedAt` `@updatedAt`, soft patterns via `isActive`.
- Style with component props first then Tailwind utilities (shared design tokens). No raw `<div>` in frontend; backend is API-only.

## Commands (run with `bun` from `backend/`)

- `bun dev` — `node --watch index.js`, http://localhost:3000
- `bun start` — production server (`node index.js`)
- `bun build` — `prisma generate`
- `bun test` — `NODE_ENV=test node --test tests/`
- `bun db:generate` — `prisma generate`
- `bun db:push` — `prisma db push` (apply schema to DB)
- `bun db:studio` — Prisma Studio
- `bun db:local` — `node scripts/local-db.mjs` (embedded Postgres for local/dev)
- `bun docGen` — `node ./src/swagger/swagger.js` (regenerate Swagger docs)
- `bun lint` — ESLint (config at `eslint.config.mjs`)
- `prisma validate` — validate `prisma/schema.prisma`

## Data model (blog-relevant; Prisma `prisma/schema.prisma`)

Kept existing WMS/auth models intact; added Kernel blog models:

- `User` (+blog fields): `id`, `email`, `passwordHash`, `firstName`, `lastName`, `role`, `isActive`, `tokenVersion`, **`name`**, **`handle`** (`@unique`), **`bio`**, **`location`**, **`website`**, **`github`**, **`twitter`**, **`avatarUrl`**, `createdAt`, `updatedAt`
- `Post`: `id`, `slug` (`@unique`), `title`, `dek?`, `body`, `coverSeed?`, `coverAlt?`, `status` (`PostStatus`: DRAFT|PUBLISHED), `publishedAt?`, `authorId → User`, `readMinutes`, `reactionCount`, `commentCount`, `isFeatured`, `isStaffPick`, `tags PostTag[]`, `comments Comment[]`, `reactions Reaction[]`, `createdAt`, `updatedAt`
- `Tag`: `id`, `slug` (`@unique`), `label`, `description?`, `tone`, `posts PostTag[]`
- `PostTag`: `postId`, `tagId` (`@@id([postId, tagId])`)
- `Comment`: `id`, `postId → Post`, `authorId → User`, `parentId? → Comment` (self-relation `CommentReplies`), `body`, `reactionCount`, `replies Comment[]`, `createdAt`, `updatedAt`
- `Reaction`: `id`, `userId → User`, `postId? → Post`, `commentId? → Comment`, `type` (`ReactionType`: LIKE|LOVE), `@@unique([userId,postId])`, `@@unique([userId,commentId])`, `createdAt`
- `Follow`: `id`, `followerId → User` (`Following`), `followingId → User` (`FollowedBy`), `@@unique([followerId,followingId])`, `createdAt`
- `Discussion`: `id`, `title`, `authorId → User`, `tagSlugs String[]`, `isAnswered`, `replyCount`, `activity?`, `replies DiscussionReply[]`, `createdAt`, `updatedAt`
- `DiscussionReply`: `id`, `discussionId → Discussion`, `authorId → User`, `body`, `createdAt`

Auth models retained: `RefreshToken`, `PasswordResetToken`, `Invite`, `AccessRequest`, `AuditEvent`, `Notification`, `FileUpload`, `RateLimitCounter`.

## API (mounted under `/api` and `/api/v1`)

Auth (existing): `POST /auth/register`, `/auth/login`, `/auth/refresh`, `/auth/logout`, `/auth/me`, `/auth/request-access`, `/auth/invites`, `/auth/accept-invite`, `/auth/access-requests`, `/auth/forgot-password`, `/auth/reset-password`, `/auth/logout-all`, `/auth/staff-login`
Users (existing): `GET|PATCH|DELETE /users/:id`, `POST /users/:id/revoke-sessions`
Blog (new):
- `GET /posts` — query `?tag=`, `?author=`, `?status=`, `?sort=latest|trending|for-you`, `?page=`, `?limit=`
- `GET /posts/:slug`
- `GET /posts/me` (auth) — author's own posts incl. drafts
- `POST /posts` (auth) — create; body: `title`, `body`, `dek?`, `coverSeed?`, `coverAlt?`, `readMinutes?`, `isFeatured?`, `isStaffPick?`, `status` (DRAFT|PUBLISHED), `tags string[]`
- `PATCH /posts/:id` (auth, owner or ADMIN)
- `DELETE /posts/:id` (auth, owner or ADMIN)
- `POST /posts/:id/reactions` (auth) — body `{ type: "LIKE"|"LOVE" }`
- `GET /tags` — `?page=`, `?limit=`
- `GET /tags/:slug`
- `GET /posts/:postId/comments` — `?page=`, `?limit=`
- `POST /comments` (auth) — body: `postId`, `body`, `parentId?`
- `POST /comments/:id/reactions` (auth)
- `GET /discussions` — `?tag=`, `?answered=true|false`, `?page=`, `?limit=`
- `GET /discussions/:id` — with replies
- `POST /discussions` (auth) — body: `title`, `tagSlugs string[]`
- `POST /discussions/:id/replies` (auth) — body: `body`
- `GET /profiles/:handle`
- `POST /profiles/:handle/follow` (auth)
- `DELETE /profiles/:handle/follow` (auth)
- `GET /health`, `GET /ready`

## Auth / security notes

- `config.corsOrigins` defaults to `http://localhost:5173`; set `CORS_ORIGIN` to the frontend origin in production.
- `config.publicAppUrl` builds invite/reset links in local/demo only; production never leaks tokens in responses.
- Refresh-token cookie `COOKIE_SAME_SITE` (`lax` same-site, `none` requires `NODE_ENV=production` + HTTPS).
- `ALLOW_SELF_REGISTRATION=false` by default (invite-only); set `true` only for local/demo.
- `assertAuthConfig()` requires `DATABASE_URL` and `JWT_SECRET` (≥16 chars) before the server starts.

## Database

Set `DATABASE_URL` (PostgreSQL, e.g. Supabase with pgbouncer: `?pgbouncer=true`) in `.env`. Then:
1. `bun db:generate`
2. `bun db:push` (or run migrations in `prisma/migrations/`)
3. `bun db:studio` to inspect, or `SEED_DEMO_DATA=true` via seed for demo users/posts.

The backend is gitignored by the root repo (`/backend`); changes here are tracked in the backend's own git context. Do not conflate with the Next.js frontend build/deploy.

## Related docs (backend/)

- `docs/architecture.md` — system architecture
- `docs/auth.md` — auth flow
- `docs/wms.md` — legacy WMS domain (retained, not mounted)
- `docs/upload.md` — R2 presigned uploads
- `docs/adr/` — architecture decision records
