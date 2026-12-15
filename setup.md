# Kernel Blog Backend — setup

Express 5 + Prisma ORM v7 + PostgreSQL REST API under `/api` and `/api/v1`. Package manager: **bun 1.4.4**. Serves the Next.js frontend (`/home/minhcreator/workdir/dev-blog`). Not part of the frontend build/deploy.

## Prerequisites

- Node.js / Bun installed (`bun --version` → 1.4.4)
- PostgreSQL: Supabase (pgbouncer session mode for `DATABASE_URL`, direct port 5432 for `DIRECT_URL`) or local via `bun db:local` (embedded-postgres)
- Cloudflare R2 bucket (or S3-compatible MinIO for local) for image presigned uploads

## Install

```bash
cd /home/minhcreator/workdir/dev-blog/blog-backend
bun install
```

## Environment

Copy `.env.example` to `.env` and adjust:

```bash
cp .env.example .env
```

`.env.example` sections:

| Section | Key | Notes |
|---|---|---|
| App/server | `PORT` | Default 3000 |
| | `CORS_ORIGIN` | Frontend origin, e.g. `http://localhost:3000`. Production: your Vercel frontend URL |
| | `PUBLIC_APP_URL` | Invite/reset link origin in local/demo only |
| | `LOG_LEVEL` | pino level; pretty-printed unless `NODE_ENV=production` |
| | `IMAGE_URL` | Public image DNS (e.g. `https://wmsos.dpdns.org/`) |
| Database | `DATABASE_URL` | App connection, pgbouncer session mode (`?pgbouncer=true`) |
| | `DIRECT_URL` | Prisma 7 config / migrations, direct port 5432 |
| Auth/JWT | `JWT_SECRET` | Generate: `node -e "console.log(require('crypto').randomBytes(48).toString('base64url'))"` |
| | `JWT_ACCESS_TTL` | e.g. `15m` |
| | `JWT_REFRESH_TTL_DAYS` | e.g. `7` |
| | `BCRYPT_ROUNDS` | e.g. `10` |
| Security | `AUTHZ_MODE` | `enforce` (deny) or `log` (shadow) |
| | `ALLOW_SELF_REGISTRATION` | `true` only for local/demo |
| | `TRUST_PROXY_HOPS` | Reverse-proxy hops; `0` = direct exposure (safest) |
| | `COOKIE_SAME_SITE` | `lax` same site; `none` needs HTTPS + production |
| Rate limit | `RATE_LIMIT_STORE` | `postgres` (shared) or `memory` (single process/tests) |
| | Per-tier window/max vars | e.g. `RATE_LIMIT_READ_MAX`, `RATE_LIMIT_WRITE_MAX` |
| R2 uploads | `R2_ACCOUNT_ID`, `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY` | R2 API token with "Object Read & Write" |
| | `R2_BUCKET_NAME` | e.g. `image-bucket` |
| | `R2_ENDPOINT` | Optional override (MinIO). Defaults to R2 |
| | `UPLOAD_URL_TTL_SECONDS`, `UPLOAD_GET_URL_TTL_SECONDS`, `UPLOAD_PENDING_TTL_MINUTES` | Presigned lifetimes |
| | `UPLOAD_IMAGE_MAX_MB`, `UPLOAD_ALLOWED_MIME` | 5 MB, jpeg/png/webp/avif |

`.env` (local, already present) uses `PORT=3001`, Supabase pgbouncer + direct URLs, `ALLOW_SELF_REGISTRATION=true`, `TRUST_PROXY_HOPS=1`, R2 bucket `image-bucket`.

Never commit real secrets to `.env`.

## Database

```bash
# Generate Prisma client
bun db:generate

# Push schema to DB (working path; migrations in prisma/migrations/ are not in sync)
bun db:push

# Optional local Postgres for dev
bun db:local
```

`prisma/schema.prisma` is the single source of truth. `prisma/migrations/` holds legacy WMS tables plus `20261127062228_devblog` — not currently in sync with the schema; use `db:push`.

Seed demo data (idempotent):

```bash
bun seed
```

`SEED_ADMIN_EMAIL` / `SEED_ADMIN_PASSWORD` (required in production); `SEED_DEMO_DATA` defaults to true outside production.

## Run

```bash
# dev with --watch, asserts auth + R2 config
bun devMode

# dev, no config assertion
bun dev

# production
bun start

# build (prisma generate)
bun build

# tests (embedded Postgres)
bun test

# Prisma Studio
bun db:studio

# regenerate Swagger docs (static artifact, not served by app)
bun docGen
```

`server.js` runs `assertAuthConfig()` + `assertR2Config()` then `createApp()` + listen with graceful shutdown (SIGINT/SIGTERM). `index.js` (used by `bun start`) listens without config assertion. `api/index.js` is the Vercel serverless export (`vercel.json` maps all requests here).

## Auth / security

- JWT access + refresh tokens (HttpOnly cookie on backend). Access-token payload: `{ kind, role, email, tokenVersion, sub, iat, exp }`, issuer `devblog-auth`.
- `requireAuth` verifies bearer JWT + re-checks DB `isActive`/`tokenVersion`/lockout every request; sets `req.auth` and `req.principal`.
- `requirePermission(permission)` guards on `principal.permissions`; ADMIN bypasses.
- Roles: `ADMIN`, `MANAGER`, `VIEWER`, `AUTHOR` (default `AUTHOR`).
- Errors use `ApiError` → JSON `{ error: { code, message, details? } }`.

## Routes (mounted under `/api` and `/api/v1`)

Auth: `POST /auth/register`, `/login`, `/refresh`, `/logout`, `GET /auth/me`, `/forgot-password`, `/reset-password`, `POST /auth/logout-all`  
Users (requireAuth): `GET /users`, `GET /users/:id`, `PATCH /users/me`, `PATCH /users/:id`, `POST /users/:id/revoke-sessions`  
Audit (requireAuth + `audit:read`): `GET /audit`, `GET /audit/:id`  
Notifications (requireAuth): `GET /notifications`, `PATCH /notifications/:id/read`, `POST /notifications/mark-all-read`, `DELETE /notifications/:id`, `POST /notifications`  
Uploads (requireAuth + `upload:read`/`upload:write`): `POST /uploads/images/presign`, `POST /uploads/images/:id/confirm`, `GET /uploads/images`, `GET /uploads/images/:id/content`, `DELETE /uploads/images/:id`  
Blog: `GET /posts` (`?tag=`, `?author=`, `?status=`, `?sort=latest|trending|for-you`, `?page=`, `?limit=`), `GET /posts/search`, `GET /posts/:slug`, `GET /posts/me` (auth, BEARER), `GET /posts/trending/tags|topics|developers|weekly`, `POST /posts` (auth + `post:write`), `PATCH /posts/:id`, `DELETE /posts/:id`, `POST /posts/:id/reactions`  
Tags: `GET /tags`, `GET /tags/search`, `GET /tags/:slug`  
Comments: `GET /posts/:postId/comments`, `POST /comments` (auth + `comment:write`), `POST /comments/:id/reactions`  
Discussions: `GET /discussions`, `GET /discussions/search`, `GET /discussions/:id`, `POST /discussions` (auth + `discussion:write`), `POST /discussions/:id/replies`  
Profiles: `GET /profiles/:handle`, `GET /profiles/search`, `POST /profiles/:handle/follow`, `DELETE /profiles/:handle/follow`  
Health: `GET /health`, `GET /ready`

Invite / request-access / accept-invite routes are modeled in Prisma but not wired in `src/auth/router.js`.

## Production

- `master` is live on production (`https://dev-blog-backend-topaz.vercel.app/`). Create feature/bugfix branches off master; merge carefully.
- Set `NODE_ENV=production` for Secure (HTTPS-only) refresh-token cookies.
- `COOKIE_SAME_SITE=none` only with HTTPS + production (split frontend/backend deployments).
- Image access after upload via `wmsos.dpdns.org` (`IMAGE_URL`).
