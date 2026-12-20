# Kernel Blog API

**Express 5 + Prisma ORM v7 + PostgreSQL** backend for the [Kernel developer community blog](https://github.com/MinhCreator/dev-blog).

Serves a REST API under `/api` and `/api/v1` for posts, tags, comments, discussions, profiles, image uploads, auth, audit, and notifications. Reuses JWT access/refresh (HttpOnly cookies), rate-limiting, mutation audit, and notification infrastructure.

## Tech Stack

| Layer | Technology |
|-------|------------|
| Runtime | Node.js (ES modules, `"type": "module"`) |
| Framework | Express 5.2.1 |
| ORM | Prisma 7.10.0 + `@prisma/adapter-pg` (PostgreSQL / Supabase pgbouncer) |
| Auth | `jsonwebtoken` access + refresh tokens (HttpOnly cookies), `bcryptjs` passwords |
| Uploads | `@aws-sdk/client-s3` + presigner (Cloudflare R2 S3-compatible) |
| Logging | `pino` + `pino-http` + `pino-pretty` (dev) |
| Docs | `swagger-autogen` + `swagger-ui-express` (static artifact) |
| Tests | Node `--test` + `supertest`, `embedded-postgres` for local DB |
| Package Manager | bun 1.4.4 (npm also works); lockfiles: `bun.lock` + `package-lock.json` |

## Project Structure

```
blog-backend/
├── index.js              # Traditional entry: createApp() + listen on config.port (always listens; no config assertion)
├── server.js             # Dev/prod entry (--watch): assertAuthConfig + assertR2Config, listen, graceful shutdown
├── api/index.js          # Vercel route handler (maps all requests to createApp): createApp + export default app
├── vercel.json           # Vercel deployment config
├── .env / .env.example   # Runtime config (copy .env.example to .env)
├── prisma7.config.ts     # Prisma config (datasource URL from DIRECT_URL)
├── prisma/
│   ├── schema.prisma     # Data model (single source of truth)
│   ├── migrations/       # SQL migrations (in sync with schema; prisma migrate deploy applies them)
│   └── seed.js           # Idempotent bootstrap + Kernel blog demo data
├── src/
│   ├── app.js            # createApp(): security headers, request context, pino http,
│   │                     # mutation audit, CORS, json, cookies, rate limit, mounts routers
│   ├── config.js         # config object + assertAuthConfig() / assertR2Config()
│   ├── errors.js         # ApiError (status, code, message, details) + static helpers
│   ├── logger.js         # shared pino logger
│   ├── prisma.js         # PrismaClient instance (PrismaPg adapter over DATABASE_URL)
│   ├── middleware/       # error-handler, rate-limiting, rate-limit-store, request-context,
│   │                     # pino-http, mutation-audit, require-auth, require-role
│   ├── authz/            # policy (principalFromUser, can, requirePermission, requireAnyPermission),
│   │                     # permissions, roles, audit, scope
│   ├── auth/             # router, service, token, validate (register/login/refresh/logout/me,
│   │                     # forgot-password, reset-password, logout-all)
│   ├── users/            # router (user list/get/patch, revoke sessions)
│   ├── audit/            # router (audit event listing)
│   ├── admin/            # router (administration stats overview)
│   ├── notification/     # router + index (notification listing, createNotification)
│   ├── posts/            # router + service   (blog: list/get/me/admin-all/create/patch/delete/bulk-delete/reactions)
│   ├── tags/             # router             (blog: tag list/get/search/create/patch/delete/bulk-delete)
│   ├── comments/         # router             (blog: post comments + replies + reactions)
│   ├── discussions/      # router             (blog: threads + replies + search + delete/answer/bulk-delete)
│   ├── profiles/         # router             (blog: profile by handle + follow/unfollow + search)
│   ├── upload/           # router + service + common + storage (R2 presigned uploads at /api/uploads)
│   ├── swagger/          # swagger docGen
│   └── lib/              # env helpers (intEnv, boolEnv, listEnv) used by config
├── tests/                # auth, authz, rate-limit, upload (+ helpers/)
├── docs/                 # architecture.md, auth.md, upload.md, posts.md, tags.md,
│   │                     # comments.md, discussions.md, profiles.md, adr/, html visuals
├── .agents/skills/       # Prisma-focused agent skills
└── scripts/              # local-db.mjs (embedded Postgres for local/dev)
```

## Conventions

- Route files export a named `Router` (e.g. `export const postsRouter = Router()`) mounted in `src/app.js`.
- Literal routes must be declared before param routes (`/bulk` before `/:id` and `/:slug`, `/me` and `/admin/all` before `/:slug`): Express matches in declaration order, so a param route placed first swallows the literal and the handler throws "Invalid id". Applies to every router with a param route (posts, discussions, tags, upload).
- Booleans start with `is`/`has`.
- Errors use `ApiError` from `src/errors.js` (`badRequest`, `unauthorized`, `forbidden`, `conflict`, `notFound`, `tooManyRequests`) → JSON `{ error: { code, message, details? } }`.
- Auth: `requireAuth` verifies bearer JWT + re-checks DB `isActive`/`tokenVersion`/`lockedUntil` every request; sets `req.auth` (token payload) and `req.principal` (authorization principal). `requirePermission(permission)` guards on `principal.permissions` (ADMIN bypasses). `AUTHZ_MODE=enforce` denies; `log` shadows.
- Pagination / validation helpers live in `src/upload/common.js`: `parsePagination`, `pagedResponse`, `assertUuid`, `optionalUuid`, `requireString`, `optionalString`, `requireEnum`, `toPrismaError`.
- Rate limiting: named tiers (`registerLimiter`, `authLimiter`, `sessionLimiter`, `readLimiter`, `writeLimiter`, `txnWriteLimiter`, `heavyLimiter`, `globalLimiter`, plus `limiter` alias); keyed by authenticated `user:<sub>` or IP+email; draft-8 headers; Postgres store by default, memory in tests.
- UUID primary keys (`@db.Uuid`), `createdAt`/`updatedAt` `@updatedAt`, soft patterns via `isActive`.
- Security roles: `ADMIN`, `MANAGER`, `VIEWER`, `AUTHOR` (default `User.role` is `AUTHOR`).

## Commands (run with `bun` from `blog-backend/`)

| Command | Description |
|---------|-------------|
| `bun dev` | `node --watch server.js`, http://localhost:3000 |
| `bun devMode` | `node --watch server.js` (asserts auth + R2 config too) |
| `bun start` | production server (`node server.js`) |
| `bun build` | `prisma generate` |
| `bun test` | `NODE_ENV=test node --test tests/` |
| `bun db:generate` | `prisma generate` |
| `bunx prisma migrate deploy` | apply committed migrations (recommended) |
| `bun db:push` | `prisma db push` (dev-only schema sync) |
| `bun db:studio` | Prisma Studio |
| `bun db:local` | `node scripts/local-db.mjs` (embedded Postgres for local/dev) |
| `bun docGen` | `node ./src/swagger/swagger.js` (regenerate Swagger docs) |
| `bun seed` | `prisma db seed` |
| `prisma validate` | validate `prisma/schema.prisma` |

## Quick Start

```bash
# 1. Install dependencies
bun install

# 2. Configure environment
cp .env.example .env
# Edit .env: set DATABASE_URL, JWT_SECRET (min 16 chars), R2 creds if using uploads

# 3. Generate a JWT secret (if not set)
node -e "console.log('JWT_SECRET='+require('node:crypto').randomBytes(48).toString('base64url'))" >> .env

# 4. Start local Postgres (embedded, no Docker needed)
bun db:local   # runs on :5432, keep this terminal open

# 5. Apply migrations + seed (in another terminal)
bunx prisma migrate deploy
bun seed       # creates admin + demo users/posts/tags if SEED_DEMO_DATA=true
# Alternative: Python seeder for Supabase — see ../db-seeding/README.md

# 6. Start dev server
bun dev        # http://localhost:3000
```

### Smoke Test

```bash
BASE=http://localhost:3000
curl -s $BASE/health
# {"status":"ok","uptime":...}

curl -s -X POST $BASE/api/auth/register \
  -H 'Content-Type: application/json' \
  -d '{"email":"demo@kernel.test","password":"secret-pass-1"}'
# 201 with user + accessToken; refreshToken set as HttpOnly cookie on /api/auth
```

**Expected:** `200` health · `201` register · `200` login/me/refresh · `204` logout · `401` reuse after logout.

## Environment Variables

| Variable | Default | Notes |
|----------|---------|-------|
| `DATABASE_URL` | — | Postgres string, e.g. `postgresql://postgres:postgres@127.0.0.1:5432/kernel?pgbouncer=true` |
| `DIRECT_URL` | — | Postgres string for Prisma 7 config / migrations |
| `JWT_SECRET` | — (required) | HS256, ≥16 chars, enforced by `assertAuthConfig()` |
| `JWT_ACCESS_TTL` | `15m` | any jsonwebtoken lifetime |
| `JWT_STAFF_ACCESS_TTL` | `8h` | short-lived token lifetime for badge/PIN staff logins |
| `JWT_REFRESH_TTL_DAYS` | `7` | opaque token, SHA-256 stored |
| `BCRYPT_ROUNDS` | `10` | passwords + staff PINs (12+ for production) |
| `PORT` / `CORS_ORIGIN` | `3000` / `http://localhost:3000` | comma-separated origins allowed |
| `PUBLIC_APP_URL` | `http://localhost:5173` | browser origin for invite/reset links (local/demo only) |
| `RATE_LIMIT_STORE` | `postgres` | shared counter store; `memory` in test |
| `AUTHZ_MODE` | `enforce` | `log` shadows denials, `enforce` denies |
| `ALLOW_SELF_REGISTRATION` | `false` | invite-only by default; `true` only for local/demo |
| `COOKIE_SAME_SITE` | `lax` | `none` requires `NODE_ENV=production` + HTTPS |
| `TRUST_PROXY_HOPS` | `0` | reverse-proxy hops in front of the app (express `trust proxy`) |
| `IMAGE_URL` | — | public image DNS |
| `R2_ACCOUNT_ID` / `R2_ACCESS_KEY_ID` / `R2_SECRET_ACCESS_KEY` | — | Cloudflare R2 credentials (required by `server.js`) |
| `R2_BUCKET_NAME` | `devblog-images` | R2 bucket name |
| `R2_ENDPOINT` | — | optional S3 endpoint override (local MinIO / tests) |
| `UPLOAD_URL_TTL_SECONDS` | `300` | presigned PUT lifetime |
| `UPLOAD_GET_URL_TTL_SECONDS` | `600` | presigned GET lifetime |
| `UPLOAD_PENDING_TTL_MINUTES` | `30` | pending-upload TTL before sweep |
| `UPLOAD_IMAGE_MAX_MB` | `5` | max upload size |
| `UPLOAD_ALLOWED_MIME` | `image/jpeg,image/png,image/webp,image/avif` | allowed MIME types |

See `.env.example` for all rate-limit and R2 upload variables.

## Data Model (Prisma `prisma/schema.prisma`)

### Core Auth Models
- **User** — email, passwordHash, role (`ADMIN`/`MANAGER`/`VIEWER`/`AUTHOR`, default `AUTHOR`), isActive, tokenVersion, lockedUntil, blog fields (name, handle, bio, location, website, github, twitter, avatarUrl, coverUrl, notificationsEnabled)
- **RefreshToken** — tokenHash (SHA-256), userId, tokenVersion, expiresAt, revokedAt
- **PasswordResetToken** — tokenHash, userId, expiresAt, usedAt
- **Invite** — email, role, tokenHash, invitedById, expiresAt, acceptedAt
- **AccessRequest** — email, firstName, lastName, reason, status, reviewedById, reviewedAt

### Blog Models
- **Post** — slug (@unique), title, dek, body, coverSeed, coverAlt, status (DRAFT/PUBLISHED), publishedAt, authorId, readMinutes, reactionCount, commentCount, isFeatured, isStaffPick, tags (PostTag[])
- **Tag** — slug (@unique), label, description, tone, posts (PostTag[])
- **PostTag** — composite PK (postId, tagId)
- **Comment** — postId, authorId, parentId (self-relation), body, reactionCount, replies, reactions
- **Reaction** — userId, postId?/commentId?, type (LIKE/LOVE), unique per user+post/comment
- **Follow** — followerId, followingId, unique composite
- **Discussion** — title, authorId, tagSlugs[], isAnswered, replyCount, activity, replies
- **DiscussionReply** — discussionId, authorId, body

### System Models
- **AuditEvent** — action, entityType, entityId, actorUserId, before/after (JSON), ip, userAgent, requestId
- **Notification** — userId, title, detail, tone, read, action, entityType, entityId, link
- **FileUpload** — purpose (POST_COVER/POST_IMAGE/AVATAR), entityType, entityId, mime, sizeBytes, storagePath (@unique → R2 key), status (PENDING/COMPLETED/FAILED/EXPIRED), expiresAt, uploadedById
- **RateLimitCounter** — key, totalHits, resetAt

### Enums (Postgres-native)
- `UserRole`: `ADMIN`, `MANAGER`, `VIEWER`, `AUTHOR`
- `PostStatus`: `DRAFT`, `PUBLISHED`
- `ReactionType`: `LIKE`, `LOVE`
- `FileUploadStatus`: `PENDING`, `COMPLETED`, `FAILED`, `EXPIRED`
- `ImagePurpose`: `POST_COVER`, `POST_IMAGE`, `AVATAR`

## API Reference (mounted under `/api` and `/api/v1`)

### Auth
| Method | Path | Guard | Description |
|--------|------|-------|-------------|
| GET | `/health` | PUB | Liveness `{status, uptime}` |
| GET | `/ready` | PUB | Readiness DB ping |
| POST | `/auth/register` | PUB | Email+password → 201 user+accessToken + refresh cookie · 409 dup · `403 REGISTRATION_DISABLED` by default |
| POST | `/auth/login` | PUB | 200 user+accessToken + refresh cookie · 401 generic (no user enumeration) |
| GET | `/auth/me` | BEARER | Returns user + permissions |
| POST | `/auth/refresh` | PUB | Rotates refresh cookie + accessToken · reuse burns family → 401 |
| POST | `/auth/logout` | PUB | Revokes refresh cookie, idempotent, 204 |
| POST | `/auth/forgot-password` | PUB | 202 accepted · reset link (demo only) |
| POST | `/auth/reset-password` | PUB | {token, password} → {status: OK} |
| POST | `/auth/logout-all` | BEARER | Revoke all sessions, new tokenVersion |

**Not implemented in current codebase:** `/auth/invites`, `/auth/accept-invite`, `/auth/request-access` — models exist in Prisma but are not wired in `src/auth/router.js`.

### Users (`requireAuth` + `user:read`/`user:write`)
| Method | Path | Guard | Description |
|--------|------|-------|-------------|
| GET | `/users` | PERM `user:read` | Paged list, filter by role/isActive/search |
| GET | `/users/:id` | PERM `user:read` | User by id |
| PATCH | `/users/me` | BEARER | Current user partial update |
| PATCH | `/users/:id` | PERM `user:write` | Partial update (security change revokes sessions) |
| POST | `/users/:id/revoke-sessions` | PERM `user:write` | Revoke all user sessions |

### Posts (public reads; `requireAuth` + `post:write` for writes)
| Method | Path | Guard | Description |
|--------|------|-------|-------------|
| GET | `/posts` | PUB | `?tag ?author ?status ?sort=latest\|trending\|for-you ?page ?limit` → paged |
| GET | `/posts/me` | BEARER | Author's own posts incl. drafts |
| GET | `/posts/admin/all` | PERM `post:read` | Admin listing across all posts incl. drafts; `?status ?author ?tag ?q ?page ?limit` → paged (`q` searches title/slug/dek/author) |
| GET | `/posts/search` | PUB | `?q ?tag ?sort ?page ?limit` → paged search |
| GET | `/posts/:slug` | PUB | Published post by slug |
| GET | `/posts/trending/tags` | PUB | `?limit` → trending tags |
| GET | `/posts/trending/topics` | PUB | `?limit` → trending topics |
| GET | `/posts/trending/developers` | PUB | `?limit` → popular developers |
| GET | `/posts/trending/weekly` | PUB | `?limit` → weekly highlights |
| POST | `/posts` | PERM `post:write` | Create: title, body, dek?, coverSeed?, coverAlt?, readMinutes?, isFeatured?, isStaffPick?, status, tags[] |
| PATCH | `/posts/:id` | PERM `post:write` + owner/admin | Partial update |
| DELETE | `/posts/:id` | PERM `post:write` + owner/admin | Delete |
| DELETE | `/posts/bulk` | ADMIN only | `{ids}` → `{deleted}` bulk delete |
| POST | `/posts/:id/reactions` | PERM `post:write` | `{type: LIKE\|LOVE}` toggle |

### Tags (public reads; `requireAuth` + `post:write` for writes)
| Method | Path | Description |
|--------|------|-------------|
| GET | `/tags` | `?q ?page ?limit` → paged (`q` searches slug/label/description) |
| GET | `/tags/search` | `?q ?page ?limit` → search by slug/label/description |
| GET | `/tags/:slug` | Tag by slug |
| POST | `/tags` | `{slug, label, description?, tone?}` → 201 · 409 duplicate slug |
| PATCH | `/tags/:slug` | Partial update: `label`, `description`, `tone` |
| DELETE | `/tags/:slug` | Delete tag (detaches from posts via cascade) → 204 |
| DELETE | `/tags/bulk` | ADMIN only · `{slugs}` → `{deleted}` bulk delete |

### Comments (public reads; `requireAuth` + `comment:write` for writes)
| Method | Path | Description |
|--------|------|-------------|
| GET | `/posts/:postId/comments` | `?page ?limit` → paged top-level + replies (25) |
| POST | `/comments` | `{postId, body, parentId?}` → 201 |
| POST | `/comments/:id/reactions` | `{type?: LIKE\|LOVE}` toggle |

### Discussions (public reads; `requireAuth` + `discussion:write` for writes)
| Method | Path | Description |
|--------|------|-------------|
| GET | `/discussions` | `?tag ?answered ?q ?page ?limit` → paged (`q` searches title/tagSlugs/author) |
| GET | `/discussions/search` | `?q ?page ?limit` → search by title/tagSlugs |
| GET | `/discussions/:id` | Thread with replies (50) |
| POST | `/discussions` | `{title, tagSlugs[]}` → 201 |
| POST | `/discussions/:id/replies` | `{body}` → 201 |
| PATCH | `/discussions/:id` | PERM `discussion:write` + owner/admin | Partial update: `title`, `isAnswered`, and/or `tagSlugs` |
| DELETE | `/discussions/:id` | PERM `discussion:write` + owner/admin | Delete thread |
| DELETE | `/discussions/bulk` | ADMIN only | `{ids}` → `{deleted}` bulk delete (replies cascade) |

### Profiles (public reads; `requireAuth` + `profile:write` for follow/unfollow)
| Method | Path | Description |
|--------|------|-------------|
| GET | `/profiles/search` | `?q ?page ?limit` → search by handle/name/bio |
| GET | `/profiles/:handle` | Public profile + recent posts + isFollowing |
| POST | `/profiles/:handle/follow` | Follow (400 if self) |
| DELETE | `/profiles/:handle/follow` | Unfollow |

### Audit (`requireAuth` + `audit:read`)
| Method | Path | Description |
|--------|------|-------------|
| GET | `/audit` | Admin sees all; others see own events only |
| GET | `/audit/:id` | Admin or actor only |

### Administration (`requireAuth` + `admin:read`, ADMIN only)
| Method | Path | Description |
|--------|------|-------------|
| GET | `/admin/stats` | Site counts: users total/active/by role, posts published/drafts/total, comments, discussions, tags |

### Notifications (`requireAuth` + `notification:read`/`notification:write`)
| Method | Path | Description |
|--------|------|-------------|
| GET | `/notifications` | User's notifications (unreadCount included) |
| PATCH | `/notifications/:id/read` | Mark single as read |
| POST | `/notifications/mark-all-read` | Mark all as read |
| DELETE | `/notifications/:id` | Delete single |
| POST | `/notifications` | Create notification (internal) |

### Uploads (`requireAuth` + `upload:read`/`upload:write`)
| Method | Path | Description |
|--------|------|-------------|
| POST | `/uploads/images/presign` | `{purpose,contentType,sizeBytes,entityType?,entityId?,width?,height?}` → `{uploadUrl,headers,expiresIn}` |
| POST | `/uploads/images/:id/confirm` | Verify upload → COMPLETED |
| GET | `/uploads/images` | Paged, filter by purpose/status/entity/`q` (storagePath/mime/uploader) |
| GET | `/uploads/images/:id/content` | 302 redirect to signed GET URL |
| DELETE | `/uploads/images/:id` | Delete upload + object |
| DELETE | `/uploads/images/bulk` | ADMIN only · `{ids}` → `{deleted}`; removes R2 objects and rows |

**Upload flow:** presign → PUT directly to R2 (with returned headers) → confirm. Server verifies size, content-type, and magic bytes before marking COMPLETED.

## Auth & Security

- **Access token**: JWT (HS256), 15m TTL, payload `{ kind, role, email, tokenVersion, sub, iat, exp }`, issuer `devblog-auth`, sent as `Authorization: Bearer <token>`
- **Refresh token**: Opaque 48-byte base64url, SHA-256 stored in DB, 7d TTL, HttpOnly `refreshToken` cookie scoped to `/api/auth` (SameSite=lax, Secure in production); never returned in response bodies
- **Rotation**: `/auth/refresh` revokes old token atomically in same transaction; reuse of a revoked/expired token revokes **all** user sessions → 401
- **Lockout**: 5 failed logins → 15min lock (`AUTH_MAX_FAILED_LOGINS`, `AUTH_LOCK_MINUTES`)
- **No user enumeration**: Unknown email, wrong password, inactive account all return `401 Invalid email or password`
- **Token version**: Incremented on security changes (role, isActive, password reset, logout-all) → invalidates all existing access tokens immediately

## Rate Limiting

| Tier | Window | Max | Applied To |
|------|--------|-----|------------|
| `registerLimiter` | 60m | 5 | `/auth/register`, `/auth/forgot-password` |
| `authLimiter` | 15m | 10 | `/auth/login` (skipSuccessfulRequests) |
| `sessionLimiter` | 15m | 60 | `/auth/refresh`, `/auth/logout`, `/auth/reset-password` |
| `readLimiter` | 1m | 120 | All GET list/detail endpoints |
| `writeLimiter` | 1m | 60 | All POST/PATCH/DELETE blog endpoints |
| `txnWriteLimiter` | 1m | 120 | Transactional write endpoints that opt in |
| `heavyLimiter` | 1m | 30 | Heavy endpoints that opt in |
| `globalLimiter` | 15m | 1000 | All requests (except /health, /api-docs) |

Keyed by authenticated `user:<sub>` or IP+email (NAT-safe). Draft-8 `RateLimit-*` headers on responses.

## Error Envelope

All errors return JSON:
```json
{
  "error": {
    "code": "VALIDATION_ERROR",
    "message": "Invalid title",
    "details": [{ "field": "title", "message": "title is required" }]
  }
}
```

| HTTP | Code | Typical Cause |
|------|------|---------------|
| 400 | `VALIDATION_ERROR` | missing field, bad UUID/enum, empty title/body, P2003 FK |
| 400 | `INVALID_JSON` | malformed body |
| 401 | `UNAUTHORIZED` | no/malformed/expired bearer · bad login · revoked refresh |
| 403 | `FORBIDDEN` | editing another user's post · self-deactivation · ownership violations |
| 403 | `PERMISSION_DENIED` | missing permission from `requirePermission` |
| 404 | `NOT_FOUND` | unknown id/route · P2025 |
| 409 | `CONFLICT` | dup email, handle, slug · P2002 |
| 410 | `UPLOAD_EXPIRED` | presigned URL expired |
| 413 | `PAYLOAD_TOO_LARGE` | JSON body > 64 KB or upload size mismatch |
| 429 | `TOO_MANY_REQUESTS` | rate limit tier exceeded |
| 500 | `INTERNAL_ERROR` | logged server-side, never leaked |

Prisma errors mapped in `src/upload/common.js`: `P2002`→409, `P2025`→404, `P2003`→400.

## Testing

```bash
# All tests
bun test

# Single file
node --test tests/auth.test.js

# Pattern
node --test --test-name-pattern="logout" tests/
```

**Harness** (`tests/helpers/db.js`): Boots embedded PG on `5600+pid%300` → sets env → `npx prisma migrate deploy` → dynamic `import()` app **after** env. One DB per file. Always `$disconnect + stop()` in `after()`.

## Deployment

### Vercel (Serverless)
- `vercel.json` routes all requests to `api/index.js`
- `api/index.js` exports `createApp()` directly (no config assertion, always listens)
- Set env vars in Vercel dashboard: `DATABASE_URL`, `JWT_SECRET`, `CORS_ORIGIN`, `R2_*`, etc.

### Traditional (pm2 / systemd / Docker)
```bash
bun install
bun db:generate
bunx prisma migrate deploy     # once per deploy, before traffic
bun start       # node server.js
```

**Graceful shutdown**: SIGINT/SIGTERM drains, disconnects Prisma, 10s hard timeout — safe for `pm2 reload` and rolling restarts.

### Swagger/OpenAPI
```bash
bun docGen
# Static artifact at src/swagger/swagger-output.json (not served by the app)
```

## Related Documentation

| File | Description |
|------|-------------|
| `docs/architecture.md` | System architecture |
| `docs/auth.md` | Auth flow details |
| `docs/upload.md` | R2 presigned uploads |
| `docs/posts.md` | Posts API |
| `docs/tags.md` | Tags API |
| `docs/comments.md` | Comments API |
| `docs/discussions.md` | Discussions API |
| `docs/profiles.md` | Profiles & follow API |
| `docs/adr/` | Architecture Decision Records |
| `docs/api-flow-analyst.html` | Interactive middleware trace + flow replay + ledger |
| `docs/kernel-blog-api-visual.html` | Visual manifest: run, lifecycle, map, data model, lab, endpoints, auth, errors, ops |

## Frontend Integration

The separate Next.js 16 frontend (`../dev-blog`) calls this API through its same-origin `/api/proxy/*` route, which forwards to server-only `BACKEND_URL` (default `http://localhost:3000/api`). It uses a fetch client in `src/lib/api.ts` (Zod schemas for response types) with the access token stored in `localStorage` under `devblog_access_token` and sent as `Authorization: Bearer`.

List calls return the paged envelope `{data, meta:{total,page,limit,pages}}`.

## License

MIT — see `package.json` for author.