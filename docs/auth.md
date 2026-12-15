# Authentication API

JWT-based authentication for the Kernel Blog API — Express 5 + Prisma 7 + PostgreSQL.

- **Access token**: short-lived JWT (default 15m), sent as `Authorization: Bearer <token>`. Issuer: `devblog-auth`.
- **Refresh token**: opaque random string (default 7d), stored **hashed (SHA-256)** in the database, rotated on every refresh, revoked on logout. Delivered only as an HttpOnly `refreshToken` cookie scoped to `/api/auth` (never in response bodies).
- **Password storage**: bcrypt hashes (`BCRYPT_ROUNDS`, default 10).
- **Reuse detection**: presenting a revoked/expired refresh token revokes every active session for that user.
- **Account lockout**: after `AUTH_MAX_FAILED_LOGINS` (default 5) failed logins, the account is locked for `AUTH_LOCK_MINUTES` (default 15).
- **Self-registration**: disabled by default (`ALLOW_SELF_REGISTRATION=false`); disabled calls return `403 REGISTRATION_DISABLED`. When enabled, accounts are created with role `AUTHOR` and a generated unique `handle`.

---

## Quickstart

Prerequisites: Node.js 20+ and bun. No local PostgreSQL install needed — `db:local` ships one (embedded, dev-only).

```bash
cp .env.example .env
node -e "console.log('JWT_SECRET='+require('node:crypto').randomBytes(48).toString('base64url'))" >> .env   # or paste a value into .env
bun install
bun db:local     # terminal 1: local Postgres on :5432 (keep running)
bunx prisma migrate deploy     # terminal 2: apply committed migrations
bun dev          # terminal 2: API on http://localhost:3000
```

First API calls (paste into one shell):

```bash
BASE=http://localhost:3000

curl -s $BASE/health
curl -s $BASE/ready

# self-registration is disabled by default; enable ALLOW_SELF_REGISTRATION=true in .env to use this:
curl -s -X POST $BASE/api/auth/register -H 'Content-Type: application/json' \
  -d '{"email":"demo@kernel.test","password":"secret-pass-1","firstName":"Demo","lastName":"User"}'

LOGIN=$(curl -s -c cookies.txt -X POST $BASE/api/auth/login -H 'Content-Type: application/json' \
  -d '{"email":"demo@kernel.test","password":"secret-pass-1"}')
ACCESS=$(node -pe "JSON.parse(process.argv[1]).accessToken" "$LOGIN")

curl -s $BASE/api/auth/me -H "Authorization: Bearer $ACCESS"

# refresh uses the HttpOnly refreshToken cookie and rotates it
curl -s -b cookies.txt -c cookies.txt -X POST $BASE/api/auth/refresh

curl -s -o /dev/null -w '%{http_code}\n' -b cookies.txt -c cookies.txt -X POST $BASE/api/auth/logout  # 204
curl -s -o /dev/null -w '%{http_code}\n' -b cookies.txt -X POST $BASE/api/auth/refresh             # 401 (revoked)
```

Expected: `200` health/ready, `201` register, `200` login/me/refresh, `204` logout, `401` after logout.

Verify everything at once:

```bash
bun test    # integration tests against an ephemeral Postgres
```

Next: full setup reference → §1 · endpoints & payloads → §4 · errors → §5 · rate limiting → §6 · deployment → §7.

---

## 1. Setup

### Environment variables (`.env`)

| Variable | Required | Default | Description |
|---|---|---|---|
| `DATABASE_URL` | yes | — | PostgreSQL connection string, e.g. `postgresql://postgres:postgres@127.0.0.1:5432/kernel_blog` |
| `DIRECT_URL` | yes | — | PostgreSQL connection string for local / Prisma 7 config |
| `JWT_SECRET` | yes | — | HS256 signing secret, minimum 16 characters |
| `JWT_ACCESS_TTL` | no | `15m` | Access token lifetime (any value accepted by `jsonwebtoken`) |
| `JWT_STAFF_ACCESS_TTL` | no | `8h` | Short-lived token lifetime for staff badge/PIN logins |
| `JWT_REFRESH_TTL_DAYS` | no | `7` | Refresh token lifetime in days |
| `BCRYPT_ROUNDS` | no | `10` | bcrypt cost factor |
| `PORT` | no | `3000` | HTTP port |
| `CORS_ORIGIN` | no | `http://localhost:3000` | Allowed origins, comma-separated for multiple (`.env.example` uses `http://localhost:5173` for the SPA) |
| `PUBLIC_APP_URL` | no | `http://localhost:5173` | Browser origin for invite/reset links (local/demo only) |
| `ALLOW_SELF_REGISTRATION` | no | `false` | Invite-only by default; set `true` only for local/demo |
| `AUTHZ_MODE` | no | `enforce` | `enforce` denies missing permissions; `log` shadows |
| `AUTH_MAX_FAILED_LOGINS` | no | `5` | Failed logins before account lockout |
| `AUTH_LOCK_MINUTES` | no | `15` | Lockout duration in minutes |
| `TRUST_PROXY_HOPS` | no | `0` | Reverse-proxy hops in front of the app (express `trust proxy`) |
| `COOKIE_SAME_SITE` | no | `lax` | Refresh-cookie SameSite mode (`strict`/`lax`/`none`; `none` requires production) |
| `RATE_LIMIT_STORE` | no | `postgres` | `postgres` shares limits across replicas; `memory` for single process |
| `R2_ACCOUNT_ID` / `R2_ACCESS_KEY_ID` / `R2_SECRET_ACCESS_KEY` | no | — | Cloudflare R2 credentials (required by `server.js`) |
| `R2_BUCKET_NAME` | no | `devblog-images` | R2 bucket name |
| `R2_ENDPOINT` | no | — | optional S3 endpoint override (local MinIO, tests) |

Generate a secret:

```bash
node -e "console.log(require('node:crypto').randomBytes(48).toString('base64url'))"
```

### Commands

```bash
cp .env.example .env       # then fill JWT_SECRET, DATABASE_URL, DIRECT_URL
bun db:local           # optional: local Postgres (embedded, no install)
bunx prisma migrate deploy  # apply committed migrations
bun db:generate        # regenerate the Prisma client
bun dev                # start API with --watch (index.js)
bun devMode            # start dev server (server.js, asserts auth + R2 config)
bun test               # integration tests (spins up its own Postgres)
```

---

## 2. Data model

Prisma schema: [`prisma/schema.prisma`](./../prisma/schema.prisma)

**`users`**
| Column | Type | Notes |
|---|---|---|
| `id` | uuid PK | generated by Prisma |
| `email` | varchar unique | normalized to lowercase |
| `password_hash` | varchar | bcrypt, never returned by the API |
| `first_name`, `last_name` | varchar nullable | |
| `last_login_at` | timestamptz nullable | |
| `failed_login_count` | int | default 0 |
| `locked_until` | timestamptz nullable | |
| `name` | varchar nullable | display name for blog profile |
| `handle` | varchar unique nullable | blog handle / slug (auto-generated from email on self-registration) |
| `bio` | text nullable | short bio |
| `location`, `website`, `github`, `twitter` | varchar nullable | profile/social links |
| `avatar_url` | varchar nullable | profile picture URL |
| `cover_url` | varchar nullable | profile cover image URL |
| `notifications_enabled` | boolean | notification preference, default true |
| `role` | enum `Role` | `ADMIN` \| `MANAGER` \| `VIEWER` \| `AUTHOR`, default `AUTHOR` |
| `is_active` | boolean | inactive accounts cannot log in or refresh |
| `token_version` | int | incremented on security changes, revokes all sessions |
| `created_at`, `updated_at` | timestamptz | |

**`refresh_tokens`**
| Column | Type | Notes |
|---|---|---|
| `id` | uuid PK | |
| `token_hash` | varchar unique | SHA-256 hex of the raw token (DB leak ≠ token leak) |
| `user_id` | uuid FK → users | `ON DELETE CASCADE` |
| `token_version` | int | default 0 |
| `expires_at` | timestamptz | |
| `revoked_at` | timestamptz nullable | set on rotation/logout/reuse |
| `user_agent` | varchar nullable | captured at issuance |
| `created_at` | timestamptz | |

---

## 3. Token flow

```
register/login
      │
      ▼
{ accessToken (JWT 15m), refreshToken (opaque 7d) }
      │
      ├─► Authorization: Bearer <accessToken>   →  GET /api/auth/me
      │
      └─► POST /api/auth/refresh   (HttpOnly refreshToken cookie)
                │
                ├─ valid   → old token revoked (rotated), new pair returned
                ├─ revoked → reuse detected → ALL sessions revoked → 401
                └─ expired → ALL sessions revoked → 401
POST /api/auth/logout   (refreshToken cookie) → revoked (idempotent, 204)
POST /api/auth/logout-all (auth) → revokes all sessions → new tokenVersion
```

**Access token payload** (HS256, `issuer: devblog-auth`):
```json
{ "kind": "user", "role": "AUTHOR", "email": "ana@kernel.test", "sub": "<user uuid>", "iat": 0, "exp": 0 }
```

Refresh tokens are delivered only as the HttpOnly `refreshToken` cookie scoped to `/api/auth`; login/register/refresh responses return `{ user, accessToken, permissions }` (plus the `Set-Cookie` header).

`requireAuth` middleware (`src/middleware/require-auth.js`) verifies signature, issuer and expiry, then re-checks the DB row (`is_active`, `token_version`, `locked_until`) and exposes the principal as `req.principal` (and the raw payload as `req.auth`).

---

## 4. Endpoints

Base URL examples use `http://localhost:3000`. All auth routes are also available under the versioned alias `/api/v1/auth/...`.

### GET `/health`
```bash
curl http://localhost:3000/health
# {"status":"ok","uptime":29.18}
```

### GET `/ready`
```bash
curl http://localhost:3000/ready
# {"status":"ready"}
```
Checks DB connectivity (`SELECT 1`).

### POST `/api/auth/register`
Body: `email` (required, valid format), `password` (required, 8–128 chars), `firstName?`, `lastName?`

```bash
curl -X POST http://localhost:3000/api/auth/register \
  -H 'Content-Type: application/json' \
  -d '{"email":"ana@kernel.test","password":"secret-pass-1","firstName":"Ana","lastName":"Silva"}'
```

`201 Created`
```json
{
  "user": {
    "id": "d528c5ac-0825-454f-991a-1bafd12ce622",
    "email": "ana@kernel.test",
    "firstName": "Ana",
    "lastName": "Silva",
    "name": null,
    "handle": "ana",
    "role": "AUTHOR",
    "isActive": true,
    "createdAt": "2026-10-06T15:54:14.286Z"
  },
  "accessToken": "eyJhbGciOiJIUzI1NiIs...",
  "permissions": ["post:read", "post:write", "..."]
}
```
The `handle` is auto-generated from the email local part (uniqueified with a numeric suffix if needed). The refresh token is set as an HttpOnly cookie (`Set-Cookie: refreshToken=...; Path=/api/auth`). Errors: `409 CONFLICT` (email already registered), `400 VALIDATION_ERROR` (bad email/short password), `403 REGISTRATION_DISABLED` when self-registration is disabled, `429 TOO_MANY_REQUESTS` (register tier).

### POST `/api/auth/login`
Body: `email`, `password`

```bash
curl -X POST http://localhost:3000/api/auth/login \
  -H 'Content-Type: application/json' \
  -d '{"email":"ana@kernel.test","password":"secret-pass-1"}'
```

`200 OK` — same shape as register (`user`, `accessToken`, `permissions`); the new refresh token is set as the HttpOnly `refreshToken` cookie.
Errors: `401 UNAUTHORIZED` with the generic message `Invalid credentials, or the account is temporarily locked` / `Invalid email or password` (unknown email, wrong password, inactive account, or locked account alike — no user enumeration). `429 TOO_MANY_REQUESTS` (auth tier).

### GET `/api/auth/me`
```bash
curl http://localhost:3000/api/auth/me -H "Authorization: Bearer $ACCESS_TOKEN"
```

`200 OK`
```json
{ "user": { "id": "…", "email": "ana@kernel.test", "name": null, "handle": "ana", "role": "AUTHOR", "isActive": true, "createdAt": "…" }, "permissions": ["post:read", "..."] }
```
Errors: `401` for missing header, malformed header, invalid/expired token, inactive account, or locked account. `429 TOO_MANY_REQUESTS` (route limit).

### POST `/api/auth/refresh`
Auth: HttpOnly `refreshToken` cookie only (no request body).

```bash
curl -X POST http://localhost:3000/api/auth/refresh -b cookies.txt -c cookies.txt
```

`200 OK` — new access token **and** a new refresh token (rotation; the old refresh token is revoked in the same transaction). The refresh token is set as the HttpOnly cookie.
Errors: `401` missing/unknown/revoked/expired refresh cookie. Revoked or expired tokens additionally revoke **all** active sessions of that user. `429 TOO_MANY_REQUESTS` (route limit).

### POST `/api/auth/logout`
Auth: HttpOnly `refreshToken` cookie (no request body).

```bash
curl -X POST http://localhost:3000/api/auth/logout -b cookies.txt -c cookies.txt
```

`204 No Content` (idempotent — missing/invalid tokens still clear the cookie).

### POST `/api/auth/logout-all` (auth)
```bash
curl -X POST http://localhost:3000/api/auth/logout-all \
  -H "Authorization: Bearer $ACCESS_TOKEN"
```

Revokes all active sessions for the user, increments `token_version`, clears the cookie. Returns `{ status: "OK", tokenVersion }`.

### POST `/api/auth/forgot-password`
Body: `email`

Returns `202 { status: "ACCEPTED" }`. In non-production includes `resetUrl`. Never leaks whether an account exists.

### POST `/api/auth/reset-password`
Body: `token`, `password`

Resets the password. Returns `200 { status: "OK" }`. Invalid/expired/used token → `400`.

---

## 5. Errors

All auth errors use `{ error: { code, message, details? } }`.

| HTTP | `code` | Cause |
|---|---|---|
| 400 | `VALIDATION_ERROR` | bad email/password field |
| 401 | `UNAUTHORIZED` | missing/expired bearer token; invalid email or password; inactive account; locked account; revoked/expired refresh token |
| 403 | `REGISTRATION_DISABLED` | self-registration disabled |
| 403 | `PERMISSION_DENIED` | missing permission (enforce mode) |
| 409 | `CONFLICT` | email already registered |
| 429 | `TOO_MANY_REQUESTS` | rate tier exceeded |

---

## 6. Rate limiting (auth)

| Window | Max | Used by |
|---|---|---|
| 60 min | 5 | `POST /auth/register`, `POST /auth/forgot-password` |
| 15 min | 10 | `POST /auth/login` (successful logins skipped) |
| 60 min | 10 | `POST /auth/reset-password` |
| 15 min | 60 | `POST /auth/refresh`, `POST /auth/logout` |
| 15 min | 10 | `POST /auth/logout-all` |
| 1 min | 120 | `GET /auth/me` |

Keys are NAT-safe: authenticated users are keyed by `user:<sub>`; anonymous brute-force surfaces by `ip:<ip>:<email>`. In `NODE_ENV=test` tiers are bypassed unless `RATE_LIMIT_TESTING=1`.

---

## 7. Deployment

- `master` is the production branch. Create feature/test/bug-fix branches from `master` and merge back only after careful testing.
- Production domain: `https://dev-blog-backend-topaz.vercel.app/`
- `server.js` (Vercel/prod entry) calls `assertAuthConfig()` + `assertR2Config()` before listening; `index.js` (app entry) listens without config assertion.
- `assertAuthConfig()` requires `DATABASE_URL` and `JWT_SECRET` (≥16 chars), valid `AUTHZ_MODE`, `RATE_LIMIT_STORE`, and `COOKIE_SAME_SITE` before the server starts.
- `assertR2Config()` (dev entry only) requires R2 credentials.
- Refresh-token cookie `COOKIE_SAME_SITE=none` requires `NODE_ENV=production` + HTTPS.
