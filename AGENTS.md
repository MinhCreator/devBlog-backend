# Kernel Blog API (backend)

A separate Express 5 + Prisma ORM v7 + PostgreSQL backend serving the **Kernel developer community blog** frontend (`/home/minhcreator/workdir/dev-blog`). It exposes a REST API under `/api` and `/api/v1` for posts, tags, comments, discussions, profiles, and image uploads, reusing the existing auth (JWT access/refresh cookies), rate-limiting, audit, and notification infrastructure.

Not part of the Next.js frontend build/deploy. Has its own `package.json`, `prisma/schema.prisma`, tests, and `.agents/skills`.

## Tech stack

- Runtime: Node.js (ES modules, `"type": "module"`)
- Framework: Express 5.2.1
- ORM: Prisma 7.10.0 + `@prisma/adapter-pg` (PostgreSQL / Supabase pgbouncer)
- Auth: `jsonwebtoken` access + refresh tokens (HttpOnly cookies), `bcryptjs` passwords
- Uploads: `@aws-sdk/client-s3` + presigner (Cloudflare R2 S3-compatible), mounted at `/api/uploads`
- Logging: `pino` + `pino-http` + `pino-pretty` (dev)
- Docs: `swagger-autogen` + `swagger-ui-express` (static artifact, not served by the app)
- Tests: Node `--test` + `supertest`, `embedded-postgres` for local DB in tests
- Package manager: bun 1.4.4 (also `npm` works); lockfile: `bun.lock` + `package-lock.json`

## Project structure (backend)

```
backend/
  index.js              App entry: createApp + listen on config.port (always listens); no config assertion
  server.js             Dev/prod entry (--watch): assertAuthConfig + assertR2Config, createApp, listen, graceful shutdown
  api/index.js          Serverless export (vercel.json maps all requests here): createApp + export default app
  vercel.json           Vercel deployment config
  .env / .env.example   Runtime config (copy .env.example to .env)
  prisma7.config.ts     Prisma config (datasource URL from DIRECT_URL)
  prisma/
    schema.prisma       Data model (single source of truth)
    migrations/         SQL migrations (in sync with schema; prisma migrate deploy applies them)
    seed.js             Idempotent bootstrap + Kernel blog demo data
  src/
    app.js              createApp(): security headers, request context, pino http,
                        mutation audit, CORS, json, cookies, rate limit, mounts routers
    config.js           config object + assertAuthConfig() / assertR2Config()
    errors.js           ApiError (status, code, message, details) + static helpers
    logger.js           shared pino logger
    prisma.js           PrismaClient instance (PrismaPg adapter over DATABASE_URL)
    middleware/         error-handler, rate-limiting, rate-limit-store, request-context,
                        pino-http, mutation-audit, require-auth, require-role
    authz/              policy (principalFromUser, principalFromStaff, can, requirePermission,
                        requireAnyPermission), permissions, roles, audit, scope
    auth/               router, service, token, validate (register/login/refresh/logout/
                        me, forgot-password, reset-password, logout-all)
    users/              router (user list/get/patch, revoke sessions)
    audit/              router (audit event listing)
    admin/              router (admin stats overview)
    notification/       router + index (notification listing, createNotification)
    posts/              router + service   (blog: list/get/me/admin-all/create/patch/delete/bulk-delete/reactions)
    tags/               router             (blog: tag list/get/search/create/patch/delete/bulk-delete)
    comments/           router             (blog: post comments + replies + reactions)
    discussions/        router             (blog: threads + replies + search + patch/delete/bulk-delete)
    profiles/           router             (blog: profile by handle + follow/unfollow + search)
    upload/             router + service + common + storage (R2 presigned uploads at /api/uploads)
    swagger/            swagger docGen
    lib/                env helpers (intEnv, boolEnv, listEnv) used by config
  tests/                auth, authz, rate-limit, upload (+ helpers/)
  docs/                 architecture.md, auth.md, upload.md, posts.md, tags.md,
                        comments.md, discussions.md, profiles.md, adr/, html visuals
  .agents/skills/       Prisma-focused agent skills
```

## Conventions

- Route files export a named `Router` (e.g. `export const postsRouter = Router()`) mounted in `src/app.js`.
- Literal routes must be declared before param routes (`/bulk` before `/:id` and `/:slug`, `/me` and `/admin/all` before `/:slug`): Express matches in declaration order, so a param route placed first swallows the literal and the handler throws "Invalid id". Applies to every router with a param route (posts, discussions, tags, upload).
- Booleans start with `is`/`has`.
- Errors use `ApiError` from `src/errors.js` (`badRequest`, `unauthorized`, `forbidden`, `conflict`, `notFound`, `tooManyRequests`) → JSON `{ error: { code, message, details? } }`.
- Auth: `requireAuth` verifies bearer JWT + re-checks DB `isActive`/`tokenVersion`/lockout every request; sets `req.auth` (token payload) and `req.principal` (authorization principal). `requirePermission(permission)` guards on `principal.permissions` (ADMIN bypasses). `AUTHZ_MODE=enforce` denies; `log` shadows.
- Pagination / validation helpers live in `src/upload/common.js`: `parsePagination`, `pagedResponse`, `assertUuid`, `optionalUuid`, `requireString`, `optionalString`, `requireEnum`, `toPrismaError`.
- Rate limiting: named tiers (`registerLimiter`, `authLimiter`, `sessionLimiter`, `readLimiter`, `writeLimiter`, `txnWriteLimiter`, `heavyLimiter`, `globalLimiter`, plus `limiter` alias); keyed by authenticated `user:<sub>` or IP+email; draft-8 headers; Postgres store by default, memory in tests.
- UUID primary keys (`@db.Uuid`), `createdAt`/`updatedAt` `@updatedAt`, soft patterns via `isActive`.
- Security roles: `ADMIN`, `MANAGER`, `VIEWER`, `AUTHOR`. Default `User.role` is `AUTHOR` (schema `@default(AUTHOR)`).

## Commands (run with `bun` from `backend/`)

- `bun dev` — `node --watch server.js`, http://localhost:3000
- `bun devMode` — `node --watch server.js` (asserts auth + R2 config too)
- `bun start` — production server (`node server.js`)
- `bun build` — `prisma generate`
- `bun test` — `NODE_ENV=test node --test tests/`
- `bun db:generate` — `prisma generate`
- `bunx prisma migrate deploy` — apply committed migrations (recommended path)
- `bun db:push` — `prisma db push` (dev-only schema sync)
- `bun db:studio` — Prisma Studio
- `bun db:local` — `node scripts/local-db.mjs` (embedded Postgres for local/dev)
- `bun docGen` — `node ./src/swagger/swagger.js` (regenerate Swagger docs)
- `bun seed` — `prisma db seed`
- `prisma validate` — validate `prisma/schema.prisma`

## Data model (blog-relevant; Prisma `prisma/schema.prisma`)

Kept existing auth models intact; added Kernel blog models:

- `User` (+blog fields): `id`, `email`, `passwordHash`, `firstName`, `lastName`, `role` (ADMIN/MANAGER/VIEWER/AUTHOR, default AUTHOR), `isActive`, `tokenVersion`, **`lastLoginAt`**, **`failedLoginCount`**, **`lockedUntil`**, **`name`**, **`handle`** (`@unique`), **`bio`**, **`location`**, **`website`**, **`github`**, **`twitter`**, **`avatarUrl`**, **`coverUrl`**, **`notificationsEnabled`** (default true), `createdAt`, `updatedAt`
- `Post`: `id`, `slug` (`@unique`), `title`, `dek?`, `body`, `coverSeed?`, `coverAlt?`, `status` (`PostStatus`: DRAFT|PUBLISHED), `publishedAt?`, `authorId → User`, `readMinutes`, `reactionCount`, `commentCount`, `isFeatured`, `isStaffPick`, `tags PostTag[]`, `comments Comment[]`, `reactions Reaction[]`, `createdAt`, `updatedAt`
- `Tag`: `id`, `slug` (`@unique`), `label`, `description?`, `tone`, `posts PostTag[]`
- `PostTag`: `postId`, `tagId` (`@@id([postId, tagId])`)
- `Comment`: `id`, `postId → Post`, `authorId → User`, `parentId? → Comment` (self-relation `CommentReplies`), `body`, `reactionCount`, `replies Comment[]`, `reactions Reaction[]`, `createdAt`, `updatedAt`
- `Reaction`: `id`, `userId → User`, `postId? → Post`, `commentId? → Comment`, `type` (`ReactionType`: LIKE|LOVE), `@@unique([userId,postId])`, `@@unique([userId,commentId])`, `createdAt`
- `Follow`: `id`, `followerId → User` (`Follower`), `followingId → User` (`Following`), `@@unique([followerId,followingId])`, `createdAt`
- `Discussion`: `id`, `title`, `authorId → User`, `tagSlugs String[]`, `isAnswered`, `replyCount`, `activity?`, `replies DiscussionReply[]`, `createdAt`, `updatedAt`
- `DiscussionReply`: `id`, `discussionId → Discussion`, `authorId → User`, `body`, `createdAt`

Auth models retained: `RefreshToken`, `PasswordResetToken`, `Invite`, `AccessRequest`, `AuditEvent`, `Notification`, `FileUpload`, `RateLimitCounter`.

Migrations: `prisma/migrations/` is in sync with `prisma/schema.prisma` (including the devblog models and cleanup of legacy WMS tables/columns/enums). Apply with `bunx prisma migrate deploy`; `bun db:push` remains available for local schema iteration.

## API (mounted under `/api` and `/api/v1`)

Auth (existing): `POST /auth/register`, `/auth/login`, `/auth/refresh`, `/auth/logout`, `/auth/me`, `/auth/forgot-password`, `/auth/reset-password`, `/auth/logout-all`
(Invite / request-access / accept-invite routes are modeled in Prisma but not wired in `src/auth/router.js`.)

Users (existing, all `requireAuth`): `GET /users`, `GET /users/:id`, `PATCH /users/me`, `PATCH /users/:id`, `POST /users/:id/revoke-sessions`
Audit (existing, `requireAuth` + `audit:read`): `GET /audit`, `GET /audit/:id`
Admin (`requireAuth` + `admin:read`, ADMIN only): `GET /admin/stats` — site counts (users by role/active, posts published/drafts, comments, discussions, tags)
Notifications (existing, `requireAuth`): `GET /notifications`, `PATCH /notifications/:id/read`, `POST /notifications/mark-all-read`, `DELETE /notifications/:id`, `POST /notifications`
Uploads (new, `requireAuth` + `upload:read`/`upload:write`): `POST /uploads/images/presign`, `POST /uploads/images/:id/confirm`, `GET /uploads/images` (`?q=` search), `GET /uploads/images/:id/content`, `DELETE /uploads/images/:id`, `DELETE /uploads/images/bulk` (ADMIN only)
Blog (new):
- `GET /posts` — query `?tag=`, `?author=`, `?status=`, `?sort=latest|trending|for-you`, `?page=`, `?limit=` (public reads)
- `GET /posts/admin/all` (auth, `post:read`) — admin listing incl. drafts; query `?status=`, `?author=`, `?tag=`, `?q=` (title/slug/dek/author), `?page=`, `?limit=`
- `GET /posts/search` — query `?q=`, `?tag=`, `?sort=`, `?page=`, `?limit=` (public reads)
- `GET /posts/:slug` — published post by slug (public reads)
- `GET /posts/me` (auth, BEARER) — author's own posts incl. drafts
- `GET /posts/trending/tags`, `GET /posts/trending/topics`, `GET /posts/trending/developers`, `GET /posts/trending/weekly` (public reads)
- `POST /posts` (auth, `post:write`) — create; body: `title`, `body`, `dek?`, `coverSeed?`, `coverAlt?`, `readMinutes?`, `isFeatured?`, `isStaffPick?`, `status` (DRAFT|PUBLISHED), `tags string[]`
- `PATCH /posts/:id` (auth, `post:write`, owner or ADMIN)
- `DELETE /posts/:id` (auth, `post:write`, owner or ADMIN)
- `DELETE /posts/bulk` (auth, ADMIN only) — body `{ ids }` → `{ deleted }`
- `POST /posts/:id/reactions` (auth, `post:write`) — body `{ type: "LIKE"|"LOVE" }`
- `GET /tags` — `?q=`, `?page=`, `?limit=` (public reads; `q` searches slug/label/description)
- `GET /tags/search` — `?q=`, `?page=`, `?limit=` (public reads)
- `GET /tags/:slug` (public reads)
- `GET /posts/:postId/comments` — `?page=`, `?limit=` (public reads)
- `POST /comments` (auth, `comment:write`) — body: `postId`, `body`, `parentId?`
- `POST /comments/:id/reactions` (auth, `comment:write`) — body `{ type?: "LIKE"|"LOVE" }`
- `GET /discussions` — `?tag=`, `?answered=true|false`, `?q=` (title/tagSlugs/author), `?page=`, `?limit=` (public reads)
- `GET /discussions/search` — `?q=`, `?page=`, `?limit=` (public reads)
- `GET /discussions/:id` — with replies (public reads)
- `POST /discussions` (auth, `discussion:write`) — body: `title`, `tagSlugs string[]`
- `POST /discussions/:id/replies` (auth, `discussion:write`) — body: `body`
- `PATCH /discussions/:id` (auth, `discussion:write`, owner or ADMIN) — body: `title?`, `isAnswered?`, `tagSlugs?`
- `DELETE /discussions/bulk` (auth, ADMIN only) — body `{ ids }` → `{ deleted }` (replies cascade)
- `DELETE /tags/bulk` (auth, ADMIN only) — body `{ slugs }` → `{ deleted }`
- `GET /profiles/:handle` (public reads)
- `GET /profiles/search` — `?q=`, `?page=`, `?limit=` (public reads)
- `POST /profiles/:handle/follow` (auth, `profile:write`)
- `DELETE /profiles/:handle/follow` (auth, `profile:write`)
- `GET /health`, `GET /ready`

## Auth / security notes

- `config.corsOrigins` defaults to `["http://localhost:3000"]`; set `CORS_ORIGIN` to the frontend origin in production. (`.env.example` uses `http://localhost:5173` for the SPA.)
- `config.publicAppUrl` builds invite/reset links in local/demo only; production never leaks tokens in responses.
- Refresh-token cookie `COOKIE_SAME_SITE` (`lax` same-site, `none` requires `NODE_ENV=production` + HTTPS).
- `ALLOW_SELF_REGISTRATION=false` by default (invite-only); set `true` only for local/demo.
- `assertAuthConfig()` requires `DATABASE_URL` and `JWT_SECRET` (≥16 chars) before the server starts. `assertR2Config()` (dev entry only) requires R2 credentials.
- Access-token payload: `{ kind, role, email, tokenVersion, sub, iat, exp }`, issuer `devblog-auth`.
- `requireAuth` re-validates `isActive`, `tokenVersion`, and `lockedUntil` every request; sets `req.auth` and `req.principal`.

## Database

Set `DATABASE_URL` (PostgreSQL, e.g. Supabase with pgbouncer: `?pgbouncer=true`) and `DIRECT_URL` in `.env`. Then:
1. `bun db:generate`
2. `bunx prisma migrate deploy` (or `bun db:push` for local iteration)
3. `bun db:studio` to inspect, or `SEED_DEMO_DATA=true` via seed for demo users/posts.

The backend is gitignored by the root repo (`/backend`); changes here are tracked in the backend's own git context. Do not conflate with the Next.js frontend build/deploy.

## Related docs and visualizing doc (backend/)

- `docs/architecture.md` — system architecture
- `docs/auth.md` — auth flow
- `docs/upload.md` — R2 presigned uploads (`/api/uploads`)
- `docs/posts.md` — posts API
- `docs/tags.md` — tags API
- `docs/comments.md` — comments API
- `docs/discussions.md` — discussions API
- `docs/profiles.md` — profiles & follow API
- `docs/adr/` — architecture decision records
- `docs/api-flow-analyst.html` — api flow analyst
- `docs/kernel-blog-api-visual.html` — Main kernel blog api visualized
## Production (needed carefully testing new feature/fix/patched before push)
- `master` branch is alive on production (must be carefull when merging other to master)
- `https://dev-blog-backend-topaz.vercel.app/` this main domain of `dev-blog-backend`
- `<new feature/test feature/patched>/bug fix` template for new branch creation to separated `master` branch and keep stable `master`
- `wmsos.dpdns.org` is link to access image after upload
