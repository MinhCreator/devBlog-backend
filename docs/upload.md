# Image Uploads — Cloudflare R2 (presigned direct upload)

Image storage (`src/upload/`, mounted at `/api/uploads` in `src/app.js`). Two-phase **presigned direct upload**: the client asks Express for a presigned PUT URL, puts the image bytes **directly into Cloudflare R2** (S3-compatible API), then asks Express to confirm. The backend never proxies image bytes and records only metadata in the `FileUpload` table.

```
Client                         Express (src/upload/)            Cloudflare R2
  │  1. POST /uploads/images/presign  │                                  │
  │ ─────────────────────────────────▶ │ validate intent → PENDING row    │
  │  201 { uploadUrl, … }              │ + presigned PUT URL (5 min TTL)  │
  │ ◀───────────────────────────────── │                                  │
  │  2. PUT <uploadUrl>  (direct, raw bytes, exact Content-Type)         │
  │ ────────────────────────────────────────────────────────────────────▶ │
  │                                    │                                  │
  │  3. POST /uploads/images/:id/confirm                                 │
  │ ─────────────────────────────────▶ │ HEAD + GET first 4 KiB →         │
  │  200 { status: "COMPLETED" }       │ size + mime + magic-byte checks  │
```

Dependencies: `@aws-sdk/client-s3` + `@aws-sdk/s3-request-presigner` (runtime), `file-type` (magic-byte sniffing at confirm). There is **no multer** and **no multipart `POST /uploads/images`** — the bytes never pass through Express.

Prisma models: `FileUpload`, `FileUploadStatus`, `ImagePurpose` ([`prisma/schema.prisma`](./../prisma/schema.prisma)).

---

## 1. Setup

```bash
bun db:generate               # regenerate the Prisma client for FileUpload
bunx prisma migrate deploy    # apply committed migrations (creates file_uploads)
```

R2 credentials come from the Cloudflare dashboard: **R2 → Manage R2 API Tokens → create a token with "Object Read & Write"** for the bucket. R2's S3 API endpoint is `https://<R2_ACCOUNT_ID>.r2.cloudflarestorage.com`.

### Environment variables (.env, see `.env.example`)

| Variable | Default | Purpose |
|---|---|---|
| `R2_ACCOUNT_ID` | — | R2 account id; builds the S3 endpoint unless `R2_ENDPOINT` is set |
| `R2_ACCESS_KEY_ID` / `R2_SECRET_ACCESS_KEY` | — | S3-compatible credentials |
| `R2_BUCKET_NAME` | `devblog-images` | target bucket (must exist in R2) |
| `R2_ENDPOINT` | — | optional S3 endpoint override (local MinIO, tests); enables path-style addressing |
| `UPLOAD_URL_TTL_SECONDS` | `300` | presigned PUT lifetime |
| `UPLOAD_GET_URL_TTL_SECONDS` | `600` | presigned GET lifetime (`/content` redirect) |
| `UPLOAD_PENDING_TTL_MINUTES` | `30` | how long an unconfirmed PENDING row (and its URL) is valid; after that it is swept |
| `UPLOAD_IMAGE_MAX_MB` | `5` | declares `config.imageMaxBytes`; enforced at presign **and** confirm |
| `UPLOAD_ALLOWED_MIME` | `image/jpeg,image/png,image/webp,image/avif` | presign allowlist (comma-separated) |

The client (`getR2Client` in `src/upload/storage.js`) uses `region: "auto"`, disables the SDK's default request checksums (R2 browsers can't produce signed `x-amz-checksum-*` parameters) and uses path-style addressing only when a custom endpoint is set.

---

## 2. Endpoints

Mounted under `/api/uploads` — all require `Authorization: Bearer <accessToken>` (`requireAuth` on the whole router) plus `upload:read` or `upload:write` permission. Images count a random UUID storage key; objects live under `kernel/images/<purpose-slug>/<YYYY-MM>/<uuid>.<ext>`.

| Method | Path | Permission | Rate tier | Notes |
|---|---|---|---|---|
| `POST` | `/api/uploads/images/presign` | `upload:write` | write (60/min) | declares intent → `201` with `{ id, uploadUrl, headers, expiresAt, … }`; opportunistically sweeps expired PENDING rows |
| `PUT` | `<uploadUrl>` (R2) | presign signature | — | direct upload; header must equal the presigned `headers["Content-Type"]`; no `Authorization` |
| `POST` | `/api/uploads/images/:id/confirm` | `upload:write` | write (60/min) | HEAD + magic-byte check → `200 COMPLETED`; idempotent on retry |
| `GET` | `/api/uploads/images` | `upload:read` | read (120/min) | filters `?purpose=&status=&entityType=&entityId=&q=` (`q` matches storagePath/mime/uploader), paged `{ data, meta }` |
| `GET` | `/api/uploads/images/:id/content` | `upload:read` | read (120/min) | `302` redirect to a fresh 10-minute presigned GET URL, `Cache-Control: no-store` |
| `DELETE` | `/api/uploads/images/:id` | `upload:write` | write (60/min) | best-effort object delete, row kept as `FAILED`, `204` |
| `DELETE` | `/api/uploads/images/bulk` | `upload:write` + ADMIN | write (60/min) | body `{ ids }`; deletes R2 objects and rows; `{ deleted: <count> }` |

### `POST /uploads/images/presign`

Body:

| Field | Required | Notes |
|---|---|---|
| `purpose` | yes | `POST_COVER` \| `POST_IMAGE` \| `AVATAR` |
| `contentType` | yes | must be in `UPLOAD_ALLOWED_MIME` |
| `sizeBytes` | yes | positive integer, declared size; `assertUploadedObject` later enforces the object matches it |
| `entityType?` | no | `POST` \| `PROFILE` (uppercased) |
| `entityId?` | no | UUID of the entity it belongs to |
| `width?` / `height?` | no | integers 1..10000 (client-declared dimensions) |

```bash
curl -s -X POST $BASE/api/uploads/images/presign -H "Authorization: Bearer $ACCESS" \
  -H 'Content-Type: application/json' \
  -d '{"purpose":"POST_COVER","contentType":"image/png","sizeBytes":70,"entityType":"POST","entityId":"<uuid>"}'
# 201 {
#   "id": "…", "status": "PENDING", "purpose": "POST_COVER",
#   "mime": "image/png", "sizeBytes": 70,
#   "storagePath": "kernel/images/post-cover/2026-10/<uuid>.png",
#   "expiresAt": "…", "expiresIn": 300,
#   "uploadUrl": "https://<acct>.r2.cloudflarestorage.com/devblog-images/…?X-Amz-Algorithm=…&X-Amz-Signature=…",
#   "headers": { "Content-Type": "image/png" }
# }
```

### `PUT <uploadUrl>` (direct to R2)

Send the **raw bytes** with exactly the presigned headers — `Content-Type` is part of the signature, so R2 rejects any upload that omits or changes it:

```bash
curl -X PUT "$UPLOAD_URL" -H 'Content-Type: image/png' --data-binary @photo.png
# 200 with an ETag
```

Notes:
- The browser client is `fetch(uploadUrl, { method: "PUT", headers, body: file })` — no auth header, no multipart.
- R2 does **not** enforce `Content-Length` on presigned PUTs; size is verified server-side at confirm time.
- `storagePath` is unique — on the (unlikely) collision the router retries once with a fresh key.

### `POST /uploads/images/:id/confirm`

Only the uploader or a principal with `upload:write` may confirm (`403` otherwise — 403s intentionally happen **before** rate-limit accounting). If still `PENDING`, the router:

1. marks the row `EXPIRED` and deletes the object → `410 UPLOAD_EXPIRED` if `expiresAt` passed;
2. `HEAD`s the object → `409 UPLOAD_MISSING` if it was never uploaded;
3. verifies the object (`assertUploadedObject` in `service.js`):
   - size > `UPLOAD_IMAGE_MAX_MB` → `413 PAYLOAD_TOO_LARGE`
   - size ≠ declared `sizeBytes` → `400` (`field: "file"`)
   - object `Content-Type` ≠ declared → `400` (`field: "file"`)
   - `fileTypeFromBuffer` magic bytes on the first 4 KiB must match the declared mime (SVG, text files, etc. rejected) → `400` (`field: "file"`)
4. updates the row to `COMPLETED` with `confirmedAt` and the object's actual size.

Confirm is **idempotent**: re-confirming a `COMPLETED` row returns `200` with the row.

### `GET /uploads/images`

Paged list of upload records. Filters: `purpose` (`POST_COVER`/`POST_IMAGE`/`AVATAR`), `status` (`PENDING`/`COMPLETED`/`FAILED`/`EXPIRED`), `entityType` + `entityId`, `q` (insensitive contains over storagePath, mime, uploader name/handle). Ordered by `createdAt` descending. Used by the admin dashboard's image management tab.

Response: `{ data: [FileUpload, …], meta: { total, page, limit, pages } }`

### `GET /uploads/images/:id/content`

- `PENDING` → `409 UPLOAD_NOT_READY` ("upload has not been confirmed yet")
- not `COMPLETED` → `404`
- otherwise `302` → short-lived presigned GET URL (`Cache-Control: no-store`). The frontend just follows the redirect; nothing about the bucket or credentials is exposed.

### Delete

Removes the object (best-effort, failures logged) and marks the row `FAILED`. There is no undelete.

### Bulk delete — `DELETE /uploads/images/bulk` (ADMIN only)

Body `{ ids: string[] }` (invalid entries ignored; at least one valid id required). Deletes each R2 object (best-effort, failures logged) and then removes the rows. Returns `{ deleted: <count> }`. Unlike single delete, rows are removed entirely, not marked `FAILED`.

**Route ordering:** must be declared before `DELETE /uploads/images/:id` in `src/upload/router.js` (Express matches in declaration order; otherwise `bulk` is treated as an id and the handler throws "Invalid id").

---

## 3. Lifecycle

```
PENDING ──confirm──────▶ COMPLETED
   │  └─ expires (sweep on next presign, batch 20) ──▶ EXPIRED (object deleted)
   └─ delete ────────────────────────────────────────▶ FAILED   (object deleted)
COMPLETED ── delete ────────────────────────────────▶ FAILED
```

- PENDING rows carry `expiresAt = now + UPLOAD_PENDING_TTL_MINUTES`; `sweepExpiredUploads()` runs opportunistically on every presign (R2 delete failures are logged and retried on the next sweep; the DB row is still marked `EXPIRED`).
- All object writes/deletes are awaited; metadata lives only in Postgres (`file_uploads`).

---

## 4. Error reference (uploads)

All errors use `{ error: { code, message, details? } }`.

| HTTP | `code` | Cause |
|---|---|---|
| 400 | `VALIDATION_ERROR` | bad `purpose`/`contentType`/`sizeBytes`/`entityType`/`entityId`/`width`/`height`; spoofed content or size mismatch (**field `file`**) |
| 401 | `UNAUTHORIZED` | missing/expired bearer token |
| 403 | `FORBIDDEN` | not the uploader / missing `upload:read` or `upload:write` |
| 404 | `NOT_FOUND` | unknown upload id (or reading a row that is not `COMPLETED`) |
| 409 | `UPLOAD_NOT_READY` | fetching content before confirm |
| 409 | `UPLOAD_MISSING` | confirming with no object in storage |
| 409 | `CONFLICT` | confirming a row in `FAILED`/`EXPIRED` |
| 410 | `UPLOAD_EXPIRED` | presign window elapsed; request a new URL |
| 413 | `PAYLOAD_TOO_LARGE` | declared or object size > `UPLOAD_IMAGE_MAX_MB` |
| 429 | `TOO_MANY_REQUESTS` | read/write tier exceeded |

---

## 5. Testing

`tests/upload.test.js` (`node:test` + `supertest`) exercises the whole lifecycle against an in-memory R2 stub (`tests/helpers/r2-stub.js` — path-style PUT/HEAD/GET-with-Range/DELETE, no signature verification) and an embedded PostgreSQL (`tests/helpers/db.js`). The stub must be started **before** importing app code so `R2_ENDPOINT` points at it:

```js
before(async () => {
  const { startR2Stub } = await import("./helpers/r2-stub.js");
  stub = await startR2Stub();
  process.env.R2_ENDPOINT = stub.endpoint;      // must precede src imports
  process.env.R2_ACCESS_KEY_ID = "test-access-key";
  process.env.R2_SECRET_ACCESS_KEY = "test-secret-key";
  process.env.R2_BUCKET_NAME = "devblog-test";
  // then startTestDatabase() (runs prisma migrate deploy) + dynamic import of src/app.js
});
```

Covered: presign auth/validation, presign → PUT → confirm happy path (+ idempotent confirm + `302` content redirect), confirm with nothing uploaded, magic-byte spoof rejection, size mismatch, uploader/admin-only confirm, expired PENDING rows (confirm `410` + object deleted; sweep on next presign), delete (`403` other operator / `204` owner, row `FAILED`).
Run: `node --test tests/upload.test.js` (or `bun test`).
