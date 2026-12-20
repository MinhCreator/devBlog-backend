# System Architecture — Kernel Blog API

Express 5 + Prisma 7 + PostgreSQL backend for the Kernel developer community blog.
Mounted under `/api` and the compatibility alias `/api/v1`. Not part of the Next.js
frontend build/deploy; it has its own `package.json`, `prisma/schema.prisma`, tests,
and AGENTS.md.

```
Backend entry points
  index.js   App entry: createApp() + listen on config.port (always listens; no config assertion)
  server.js  Dev/prod entry (--watch): assertAuthConfig + assertR2Config, createApp, listen, graceful shutdown
  api/index.js  Serverless export (vercel.json maps all requests here): createApp + export default app
```

Base URL in development: `http://localhost:3000`. Production domain:
`https://dev-blog-backend-topaz.vercel.app/`

---

## 1. Runtime & request lifecycle

Per-request middleware order (`src/app.js`):

1. `securityHeaders` — `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`,
   `Referrer-Policy: no-referrer`, `Permissions-Policy`, `Cross-Origin-Resource-Policy: same-site`,
   plus `Strict-Transport-Security` in production.
2. `requestContext` — attaches `req.requestId` (from `X-Request-Id` header or a fresh UUID)
   and echoes it as a response header.
3. `pinoHttpMiddleware` — structured request/response logging (pino-http), levels: error (5xx),
   warn (4xx), info (else). Redacts `authorization` and `cookie` headers.
4. `mutationAudit` — safety-net audit row for every successful mutating request
   (POST/PUT/PATCH/DELETE) via `recordAudit`.
5. CORS (`config.corsOrigins`, credentials), `express.json({ limit: "64kb" })`,
   cookie-parser, body normalization (`req.body = {}` when undefined).
6. `globalLimiter` — draft-8 rate-limit headers, Postgres-backed store by default
   (memory in tests), keyed by `user:<sub>` when authenticated, else `ip:<ip>:<email>`.
7. Route routers mounted under `/api` and `/api/v1`.
8. `errorHandler` — `ApiError` → `{ error: { code, message, details? } }`; invalid JSON → 400;
   payload too large → 413; unhandled → 500 `INTERNAL_ERROR`.
9. 404 catch-all for unmatched routes.

Health/ready are mounted on the app directly (not under `/api`):
- `GET /health` → `{ status: "ok", uptime }`
- `GET /ready` → `{ status: "ready" }` (runs `SELECT 1` against Postgres)

---

## 2. Module map

| Module | File | Responsibility |
|---|---|---|
| Config | `src/config.js` | `config` object, `assertAuthConfig()`, `assertR2Config()`, env helpers (`lib/utils.js`) |
| Errors | `src/errors.js` | `ApiError` (status/code/message/details) + static helpers |
| Logger | `src/logger.js` | Shared pino logger (pretty in dev, JSON in prod, silent in test) |
| Prisma client | `src/prisma.js` | `PrismaClient` with `PrismaPg` adapter over `DATABASE_URL` |
| Auth router | `src/auth/router.js` | register, login, refresh, logout, me, forgot-password, reset-password, logout-all |
| Auth service | `src/auth/service.js` | bcrypt, sessions, refresh rotation, lockout, password reset |
| Auth token | `src/auth/token.js` | JWT sign/verify (issuer `devblog-auth`), refresh-token hash, cookie set/clear |
| Auth validate | `src/auth/validate.js` | payload validation for register/login/reset |
| Users router | `src/users/router.js` | list/get/patch user, revoke sessions (`user:read`, `user:write`) |
| Audit router | `src/audit/router.js` | list/get audit events (`audit:read`) |
| Admin router | `src/admin/router.js` | administration overview counts (`admin:read`, ADMIN only) |
| Notifications | `src/notification/router.js` + `index.js` | list/mark-read/delete/create notifications (`notification:read|write`) |
| Posts router | `src/posts/router.js` | list/search/get/me/admin-all/create/patch/delete/bulk-delete/reactions/trending |
| Posts service | `src/posts/service.js` | business logic: slug generation, full-text search, trending helpers |
| Tags router | `src/tags/router.js` | list/get/search tags, create/patch/delete/bulk-delete (`post:write`; bulk ADMIN only) |
| Comments router | `src/comments/router.js` | list post comments, create, reactions |
| Discussions router | `src/discussions/router.js` | list/search/get/create threads, create replies, patch (title/answered/tagSlugs), delete, bulk-delete |
| Profiles router | `src/profiles/router.js` | profile by handle, follow/unfollow, search profiles |
| Upload router | `src/upload/router.js` | presign/confirm/content/delete/bulk-delete images (`upload:read|write`; bulk ADMIN only) |
| Upload common | `src/upload/common.js` | `parsePagination`, `pagedResponse`, `assertUuid`, `requireString/optionalString/requireEnum`, `toPrismaError` |
| Upload service | `src/upload/service.js` | intent validation, magic-byte enforcement, sweep expired uploads |
| Upload storage | `src/upload/storage.js` | R2 S3 client, presigned PUT/GET URLs, head/get/delete object |
| Authz policy | `src/authz/policy.js` | principals, `can`/`canAny`/`canAll`, `requirePermission`, `requireAnyPermission` |
| Authz roles | `src/authz/roles.js` | `SECURITY_ROLES` (ADMIN/MANAGER/VIEWER/AUTHOR), permission catalog |
| Authz permissions | `src/authz/permissions.js` | `PERMISSIONS` (`domain:action` strings) |
| Authz audit | `src/authz/audit.js` | `recordAudit`, `safeAudit` (append-only `AuditEvent`) |
| Authz scope | `src/authz/scope.js` | UUID validation |
| Middleware | `src/middleware/require-auth.js` | bearer JWT verify + re-check DB (`isActive`, `tokenVersion`, `lockedUntil`) |
| Middleware | `src/middleware/require-role.js` | deprecated role-based guard |
| Middleware | `src/middleware/rate-limiting.js` | named tiers (`registerLimiter`, `authLimiter`, `sessionLimiter`, `readLimiter`, `writeLimiter`, `txnWriteLimiter`, `heavyLimiter`, `globalLimiter`) |
| Middleware | `src/middleware/rate-limit-store.js` | Postgres-backed shared rate-limit counter store |
| Middleware | `src/middleware/error-handler.js` | centralized error → JSON |
| Middleware | `src/middleware/mutation-audit.js` | safety-net audit on mutations |
| Middleware | `src/middleware/pino-http.js` | pino-http wiring |
| Middleware | `src/middleware/request-context.js` | request ID |
| Swagger docGen | `src/swagger/swagger.js` | regenerates static `swagger-output.json` (`bun run docGen`; not served by the app) |
| Swagger UI factory | `src/swagger/doc.js` | mounts `swagger-ui-express` at `/api-docs` (not wired into `app.js`) |

---

## 3. Data model (single source of truth: `prisma/schema.prisma`)

All IDs are UUID (`@db.Uuid`); `createdAt`/`updatedAt` use `@map("created_at")`/`@updatedAt`.

**Identity & auth**
- `User` — `id`, `email`(@unique), `passwordHash`, `firstName`, `lastName`, `role` (ADMIN\|MANAGER\|VIEWER\|AUTHOR, default AUTHOR), `isActive`, `tokenVersion`, `lastLoginAt`, `failedLoginCount`, `lockedUntil`, plus blog fields `name`, `handle`(@unique), `bio`, `location`, `website`, `github`, `twitter`, `avatarUrl`, `coverUrl`, `notificationsEnabled` (default true).
- `RefreshToken` — hashed token, `userId` FK cascade, `tokenVersion`, `expiresAt`, `revokedAt`.
- `PasswordResetToken` — hashed token, `userId`, `expiresAt`, `usedAt`.
- `Invite` — `email`, `role`, `tokenHash`, `invitedById`, `expiresAt`, `acceptedAt`.
- `AccessRequest` — `email`(@unique), `firstName`, `lastName`, `reason`, `status` (default PENDING), `reviewedById`, `reviewedAt`.

**Audit & notifications**
- `AuditEvent` — `actorUserId`, `action`, `entityType`, `entityId`, `before`/`after` JSON, `ip`, `userAgent`, `requestId`.
- `Notification` — `userId`, `title`, `detail`, `tone`, `read`, `action`, `entityType`, `entityId`, `link`.

**Uploads (Cloudflare R2)**
- `FileUpload` — `uploadedById`, `purpose` (POST_COVER\|POST_IMAGE\|AVATAR), `entityType` (POST\|PROFILE), `entityId`, `mime`, `sizeBytes`, `width`, `height`, `storagePath`(@unique), `publicUrl`, `status` (PENDING\|COMPLETED\|FAILED\|EXPIRED), `expiresAt`, `confirmedAt`.
- `RateLimitCounter` — shared Postgres rate-limit store.

**Kernel community blog**
- `Post` — `slug`(@unique), `title`, `dek?`, `body`, `coverSeed?`, `coverAlt?`, `status` (DRAFT\|PUBLISHED), `publishedAt?`, `authorId`, `readMinutes`, `reactionCount`, `commentCount`, `isFeatured`, `isStaffPick`, `tags`, `comments`, `reactions`.
- `Tag` — `slug`(@unique), `label`, `description?`, `tone`.
- `PostTag` — `postId` + `tagId` (@@id).
- `Comment` — `postId`, `authorId`, `parentId?` (self-relation `CommentReplies`), `body`, `reactionCount`, `replies`, `reactions`.
- `Reaction` — `userId`, `postId?`, `commentId?`, `type` (LIKE\|LOVE), unique per (user,post) and (user,comment).
- `Follow` — `followerId`/`followingId` (@@unique), self-relations on User.
- `Discussion` — `title`, `authorId`, `tagSlugs` (String[]), `isAnswered`, `replyCount`, `activity?`, `replies`.
- `DiscussionReply` — `discussionId`, `authorId`, `body`.

---

## 4. Key flows

**Create a post** (`POST /api/posts`)
`requireAuth` → `requirePermission("post:write")` → validate `title`/`body`/`status`/`tags` → create `Post` (DRAFT by default; PUBLISHED sets `published_at`) → connect-or-create `PostTag` rows → return serialized post.

**Admin listing** (`GET /api/posts/admin/all`)
`requireAuth` → `requirePermission("post:read")` → filter by `status`/`author`/`tag` → paged listing across all posts including drafts. Declared before `/:slug` so Express does not swallow it.

**React to a post** (`POST /api/posts/:id/reactions`)
`requireAuth` → `requirePermission("post:write")` → upsert `Reaction` (unique user+post) → toggle/add `LIKE`/`LOVE`, adjust `reactionCount`.

**Follow a user** (`POST /api/profiles/:handle/follow`)
`requireAuth` → `requirePermission("profile:write")` → resolve handle → reject self-follow → create `Follow` row → `201`.

**Presign an upload** (`POST /api/uploads/images/presign`)
`requireAuth` → `requirePermission("upload:write")` → validate intent (purpose, contentType, sizeBytes) → assert entity access (POST/PROFILE) → sweep expired uploads → create PENDING `FileUpload` → return presigned PUT URL + required headers. Client PUTs bytes directly to R2, then `POST /api/uploads/images/:id/confirm` runs HEAD + magic-byte + size/mime checks before marking `COMPLETED`.

**Auth session**
`register/login` → bcrypt → `{ user, accessToken (JWT, issuer `devblog-auth`, TTL `JWT_ACCESS_TTL`), permissions }` plus an opaque 7d refresh token (SHA-256 stored) set only as the HttpOnly `refreshToken` cookie. `requireAuth` verifies the bearer on every authenticated call and re-checks DB `isActive`/`tokenVersion`/`lockedUntil`. `refresh` reads the cookie and rotates it; reuse of a revoked/expired refresh token revokes all sessions for that user.

---

## 5. Cross-cutting concerns

| Concern | Current state |
|---|---|
| RBAC / authorization | `requirePermission(permission)` guards routes; `ADMIN` bypasses all checks; `requireAuth` re-validates `isActive`/`tokenVersion`/lockout every request; `AUTHZ_MODE=enforce` denies, `log` shadows |
| Rate limiting | Named tiers (global 1000/15min + read/write/auth/session/txn-write/heavy/register); NAT-safe keys (`user:<sub>` authenticated, `ip:<ip>:<email>` anonymous); draft-8 headers; shared Postgres store by default (memory in tests) |
| Audit | `AuditEvent` rows via `mutationAudit` middleware (safety net) + domain-specific `recordAudit` calls in handlers |
| Migrations | `prisma/migrations/` is in sync with `prisma/schema.prisma`; apply with `bunx prisma migrate deploy`. Prisma 7 config in `prisma7.config.ts` (`DIRECT_URL`); `bun db:push` remains for local iteration |
| Tests | `bun test` — auth, authz, rate-limit, upload suites against ephemeral embedded Postgres (`embedded-postgres`) |
| API docs | `bun run docGen` regenerates static `swagger-output.json` from `#swagger` annotations; the generated JSON is a static artifact, not served by the Express app (`/api-docs` is not mounted) |

---

## 6. Operations pointers

- Setup & env vars: see `docs/auth.md` §1 (same process, same database, same bearer tokens).
- Deploy: `master` is the production branch. Feature/test/bug-fix branches should be created from `master` and merged back only after careful testing. Production domain: `https://dev-blog-backend-topaz.vercel.app/`.
- Frontend calls the same-origin `/api/proxy/*` route, which forwards to server-only `BACKEND_URL` (default `http://localhost:3000/api`), via the fetch client in `src/lib/api.ts`; access token stored in `localStorage` under `devblog_access_token`, sent as `Authorization: Bearer`.
- Image uploads use the two-phase presign flow of `docs/upload.md` (mounted at `/api/uploads`).
- Add new routes: annotate handlers with `#swagger.tags = ['Blog - <Domain>']`, then `bun run docGen`.
- Branch convention: `<new feature/test feature/patched>/bug fix` from `master`, keep `master` stable.
