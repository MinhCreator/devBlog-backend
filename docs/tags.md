# Tags API

Blog tags — list, view, and manage tags used to categorize posts and discussions. Mounted at `/api/tags` (`src/tags/`, wired in `src/app.js`). Base URL: `http://localhost:3000` (start the server with `bun dev`).

- **Reads are public** (no auth required).
- **Writes require auth** (`Authorization: Bearer <accessToken>`) and the `post:write` permission.
- Rate tiers: `readLimiter` (120/min) for GET, `writeLimiter` (60/min) for POST/PATCH/DELETE.
- Returns `{ data: [...], meta: { total, page, limit, pages } }` for listing.
- Also supports full-text search: `GET /api/tags/search?q=...`

---

## Endpoints

### GET `/api/tags`
List all tags, ordered by label ascending.

Query params:
| Param | Type | Default | Description |
|---|---|---|---|
| `q` | string | — | Filter by slug, label, or description (insensitive contains) |
| `page` | int | 1 | Page number |
| `limit` | int | 20 | Page size (max 100) |

```bash
curl -s "$BASE/api/tags?q=rust&page=1&limit=20"
```

Response: `{ data: [Tag, …], meta: { total, page, limit, pages } }`

---

### GET `/api/tags/:slug`
Get a single tag by slug.

```bash
curl -s "$BASE/api/tags/typescript"
```

Response: `Tag` object.
Errors: `404 NOT_FOUND` if tag doesn't exist.

---

### GET `/api/tags/search`
Search tags by slug, label, or description (minimum 2 characters), ordered by post count descending.

Query params:
| Param | Type | Default | Description |
|---|---|---|---|
| `q` | string | — | Search query (min 2 chars) |
| `page` | int | 1 | Page number |
| `limit` | int | 20 | Page size (max 100) |

```bash
curl -s "$BASE/api/tags/search?q=typescript&page=1&limit=20"
```

Response: `{ data: [Tag, …], meta: { total, page, limit, pages } }`
Returns `{ data: [], meta: { total: 0, page, limit, pages: 0 } }` when `q` is missing or shorter than 2 chars.

---

### POST `/api/tags` (auth)
Create a new tag.

Requires: `Authorization: Bearer <accessToken>`

Body:
| Field | Type | Required | Description |
|---|---|---|---|
| `slug` | string | yes | Tag slug (normalized to lowercase) |
| `label` | string | yes | Display label (max 100 chars) |
| `description` | string | no | Tag description |
| `tone` | string | no | Badge color token (default `blue`) |

```bash
curl -s -X POST "$BASE/api/tags" -H "Authorization: Bearer $ACCESS_TOKEN" \
  -H 'Content-Type: application/json' \
  -d '{"slug":"rust","label":"Rust","description":"Systems programming","tone":"orange"}'
```

`201 Created` — returns the created `Tag` object.
Errors: `400 VALIDATION_ERROR`, `401 UNAUTHORIZED`, `403 PERMISSION_DENIED`, `409 CONFLICT` (slug exists).

---

### PATCH `/api/tags/:slug` (auth)
Update a tag.

Requires: `Authorization: Bearer <accessToken>`

Path param: `slug` (unique tag slug).

Body (at least one field):
| Field | Type | Required | Description |
|---|---|---|---|
| `label` | string | no | New display label (max 100 chars) |
| `description` | string\|null | no | New description (null clears) |
| `tone` | string | no | New badge color token (max 20 chars) |

```bash
curl -s -X PATCH "$BASE/api/tags/typescript" -H "Authorization: Bearer $ACCESS_TOKEN" \
  -H 'Content-Type: application/json' \
  -d '{"label":"TypeScript","tone":"blue"}'
```

Returns the updated `Tag` object.
Errors: `400 VALIDATION_ERROR`, `401 UNAUTHORIZED`, `403 PERMISSION_DENIED`, `404 NOT_FOUND`.

---

### DELETE `/api/tags/:slug` (auth)
Delete a tag. Detaches it from all posts (PostTag cascade).

Requires: `Authorization: Bearer <accessToken>`

Path param: `slug` (unique tag slug).

```bash
curl -s -X DELETE "$BASE/api/tags/obsolete-tag" -H "Authorization: Bearer $ACCESS_TOKEN"
```

`204 No Content` on success.
Errors: `401 UNAUTHORIZED`, `403 PERMISSION_DENIED`, `404 NOT_FOUND`.

---

### DELETE `/api/tags/bulk` (auth, ADMIN only)
Bulk delete tags. Only `ADMIN` may use this route. Detaches deleted tags from all posts (PostTag cascade).

Requires: `Authorization: Bearer <accessToken>`

Body:
| Field | Type | Required | Description |
|---|---|---|---|
| `slugs` | string[] | yes | Tag slugs (invalid entries ignored; at least one valid slug required) |

```bash
curl -s -X DELETE "$BASE/api/tags/bulk" -H "Authorization: Bearer $ACCESS_TOKEN" \
  -H 'Content-Type: application/json' \
  -d '{"slugs":["rust","go"]}'
```

`200 OK` — returns `{ deleted: <count> }`.
Errors: `400 VALIDATION_ERROR` (no valid slugs), `401 UNAUTHORIZED`, `403 FORBIDDEN` (not ADMIN).

**Route ordering:** must be declared before `DELETE /api/tags/:slug` in `src/tags/router.js` (Express matches in declaration order; otherwise `bulk` is treated as a slug and the handler throws "Invalid id").

---

## Tag object (serialized)

| Field | Type | Notes |
|---|---|---|
| `slug` | string | Tag slug (unique) |
| `label` | string | Display label (max 100 chars) |
| `description` | string\|null | Tag description |
| `tone` | string | `blue` \| `orange` \| `teal` \| `purple` \| `green` \| `pink` \| `yellow` |
| `postCount` | int | Number of posts with this tag |
