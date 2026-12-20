# Posts API

Blog posts — create, read, update, delete, and react to articles in the Kernel community. Mounted at `/api/posts` (`src/posts/`, wired in `src/app.js`). Base URL: `http://localhost:3000` (start the server with `bun dev`).

- **Reads are public** (no auth required) for listing and viewing published posts.
- **Writes require auth** (`Authorization: Bearer <accessToken>` via `requireAuth`) and the `post:write` permission.
- Post authors can edit/delete their own posts; `ADMIN` can edit/delete any post.
- Drafts are only visible to their author (via `GET /api/posts/me`) and through `GET /api/posts/admin/all` (`post:read` permission; `ADMIN`/`MANAGER` in practice).
- Rate tiers: `readLimiter` (120/min) for GET, `writeLimiter` (60/min) for POST/PATCH/DELETE.
- List routes (`GET /api/posts`, `GET /api/posts/search`, `GET /api/posts/me`, `GET /api/posts/admin/all`, `GET /api/posts/:postId/comments`) return `{ data: [...], meta: { total, page, limit, pages } }`. The trending routes return `{ data: [...] }`.

---

## Endpoints

### GET `/api/posts`
List published posts.

Query params:
| Param | Type | Default | Description |
|---|---|---|---|
| `page` | int | 1 | Page number |
| `limit` | int | 20 | Page size (max 100) |
| `tag` | string | — | Filter by tag slug |
| `author` | string | — | Filter by author id or handle |
| `status` | string | — | `DRAFT` or `PUBLISHED` (ignored unless `onlyPublished` is false) |
| `sort` | string | `latest` | `latest` \| `trending` \| `for-you` |

```bash
curl -s "$BASE/api/posts?tag=typescript&sort=trending&page=1&limit=10"
# Base URL: http://localhost:3000 (start with `bun dev`)
```

Response: `{ data: [Post, …], meta: { total, page, limit, pages } }`

---

### GET `/api/posts/admin/all` (auth)
Admin listing across all posts including drafts. Requires `post:read` permission (ADMIN only in practice; MANAGER has it too).

Requires: `Authorization: Bearer <accessToken>`

Query params:
| Param | Type | Default | Description |
|---|---|---|---|
| `status` | string | — | `DRAFT` or `PUBLISHED` (omit for all) |
| `author` | string | — | Filter by author UUID |
| `tag` | string | — | Filter by tag slug |
| `q` | string | — | Search title, slug, dek, or author name/handle (insensitive contains) |
| `page` | int | 1 | Page number |
| `limit` | int | 20 | Page size (max 100) |

```bash
curl -s "$BASE/api/posts/admin/all?status=DRAFT&q=kernel&page=1&limit=10" -H "Authorization: Bearer $ACCESS_TOKEN"
```

Response: `{ data: [Post, …], meta: { total, page, limit, pages } }`
Errors: `401 UNAUTHORIZED`, `403 PERMISSION_DENIED`.

**Route ordering:** must be declared before `GET /api/posts/:slug` in `src/posts/router.js` (Express matches in declaration order).

---

### GET `/api/posts/search`
Search posts by full-text query, with optional tag filter and sort.

Query params:
| Param | Type | Default | Description |
|---|---|---|---|
| `q` | string | — | Full-text search query |
| `tag` | string | — | Filter by tag slug |
| `sort` | string | `latest` | `latest` \| `trending` \| `for-you` |
| `page` | int | 1 | Page number |
| `limit` | int | 20 | Page size (max 100) |

```bash
curl -s "$BASE/api/posts/search?q=typescript&tag=frontend&sort=trending&page=1&limit=10"
```

Response: `{ data: [Post, …], meta: { total, page, limit, pages } }`

---

### GET `/api/posts/:slug`
Get a single published post by slug.

```bash
curl -s "$BASE/api/posts/getting-started-with-typescript"
```

Response: `Post` object (see schema below).
Errors: `404 NOT_FOUND` if post doesn't exist or is not published.

---

### GET `/api/posts/me` (auth)
List the authenticated user's own posts, including drafts.

Requires: `Authorization: Bearer <accessToken>`

Query params: `page`, `limit` (same as list).

```bash
curl -s "$BASE/api/posts/me" -H "Authorization: Bearer $ACCESS_TOKEN"
```

Response: `{ data: [Post, …], meta: { total, page, limit, pages } }`

---

### POST `/api/posts` (auth)
Create a new post.

Requires: `Authorization: Bearer <accessToken>`

Body:
| Field | Type | Required | Description |
|---|---|---|---|
| `title` | string | yes | Post title (max 200 chars) |
| `body` | string | yes | Post body/markdown (max 200,000 chars) |
| `dek` | string | no | Short summary (max 500 chars) |
| `coverSeed` | string | no | Cover image seed (max 100 chars) |
| `coverAlt` | string | no | Cover image alt text (max 200 chars) |
| `readMinutes` | int | no | Estimated read time (default 0) |
| `isFeatured` | bool | no | Staff-pick featured flag (default false) |
| `isStaffPick` | bool | no | Staff pick flag (default false) |
| `status` | string | no | `DRAFT` \| `PUBLISHED` (default `DRAFT`) |
| `tags` | string[] | no | Tag slugs to attach (auto-created if missing) |

```bash
curl -s -X POST "$BASE/api/posts" -H "Authorization: Bearer $ACCESS_TOKEN" \
  -H 'Content-Type: application/json' \
  -d '{"title":"Getting Started with TypeScript","body":"# Intro…","dek":"A practical intro","status":"PUBLISHED","tags":["typescript","frontend"]}'
```

`201 Created` — returns the created `Post` object.
Errors: `400 VALIDATION_ERROR`, `401 UNAUTHORIZED`.

---

### PATCH `/api/posts/:id` (auth)
Update a post. Only the author or `ADMIN` may edit.

Requires: `Authorization: Bearer <accessToken>`

Path param: `id` (UUID of the post).

Body: any subset of the POST body fields.

```bash
curl -s -X PATCH "$BASE/api/posts/<post-id>" -H "Authorization: Bearer $ACCESS_TOKEN" \
  -H 'Content-Type: application/json' \
  -d '{"title":"Updated Title","status":"PUBLISHED"}'
```

Returns the updated `Post` object.
Errors: `400 VALIDATION_ERROR`, `401 UNAUTHORIZED`, `403 FORBIDDEN` (not author/admin), `404 NOT_FOUND`.

---

### DELETE `/api/posts/:id` (auth)
Delete a post. Only the author or `ADMIN` may delete.

Requires: `Authorization: Bearer <accessToken>`

Path param: `id` (UUID of the post).

```bash
curl -s -X DELETE "$BASE/api/posts/<post-id>" -H "Authorization: Bearer $ACCESS_TOKEN"
```

`204 No Content` on success.
Errors: `401 UNAUTHORIZED`, `403 FORBIDDEN`, `404 NOT_FOUND`.

---

### DELETE `/api/posts/bulk` (auth, ADMIN only)
Bulk delete posts. Only `ADMIN` may use this route.

Requires: `Authorization: Bearer <accessToken>`

Body:
| Field | Type | Required | Description |
|---|---|---|---|
| `ids` | string[] | yes | Post UUIDs (invalid entries ignored; at least one valid id required) |

```bash
curl -s -X DELETE "$BASE/api/posts/bulk" -H "Authorization: Bearer $ACCESS_TOKEN" \
  -H 'Content-Type: application/json' \
  -d '{"ids":["<post-id-1>","<post-id-2>"]}'
```

`200 OK` — returns `{ deleted: <count> }`.
Errors: `400 VALIDATION_ERROR` (no valid ids), `401 UNAUTHORIZED`, `403 FORBIDDEN` (not ADMIN).

**Route ordering:** must be declared before `DELETE /api/posts/:id` in `src/posts/router.js` (Express matches in declaration order; otherwise `bulk` is treated as an id and the handler throws "Invalid id").

---

### POST `/api/posts/:id/reactions` (auth)
Add, update, or remove a reaction (like/love) on a post.

Requires: `Authorization: Bearer <accessToken>`

Path param: `id` (UUID of the post).

Body:
| Field | Type | Required | Description |
|---|---|---|---|
| `type` | string | no | `LIKE` \| `LOVE` (default `LIKE`) |

Behavior:
- If no reaction exists → creates one, returns `{ action: "added", type }`
- If same type exists → removes it, returns `{ action: "removed", type }`
- If different type exists → updates it, returns `{ action: "updated", type }`

```bash
curl -s -X POST "$BASE/api/posts/<post-id>/reactions" -H "Authorization: Bearer $ACCESS_TOKEN" \
  -H 'Content-Type: application/json' \
  -d '{"type":"LOVE"}'
```

Errors: `401 UNAUTHORIZED`, `404 NOT_FOUND`.

**Side effects:** when a reaction is added or updated, the post author is notified (`"Reaction on your post"` / `"New reaction on your post"`). Self-reactions do not notify; if the author has `notificationsEnabled=false` no notification is created.

---

### GET `/api/posts/trending/tags`
Get trending tags.

Query params: `limit` (int, max 20, default 10).

```bash
curl -s "$BASE/api/posts/trending/tags?limit=10"
```

Response: `{ data: [Tag, …] }`

---

### GET `/api/posts/trending/topics`
Get trending topics.

Query params: `limit` (int, max 20, default 10).

Response: `{ data: [Topic, …] }`

---

### GET `/api/posts/trending/developers`
Get popular developers.

Query params: `limit` (int, max 20, default 10).

Response: `{ data: [Developer, …] }`

---

### GET `/api/posts/trending/weekly`
Get weekly highlights.

Query params: `limit` (int, max 10, default 3).

Response: `{ data: [Highlight, …] }`

---

## Post object (serialized)

| Field | Type | Notes |
|---|---|---|
| `id` | string | UUID |
| `slug` | string | URL slug (unique) |
| `title` | string | |
| `dek` | string\|null | Short summary |
| `body` | string | Markdown/article body |
| `cover` | object\|null | `{ seed, alt }` if cover set |
| `authorId` | string | UUID |
| `author` | object | See Author object below |
| `publishedAt` | string\|null | ISO timestamp |
| `readMinutes` | int | |
| `reactions` | int | Cached reaction count |
| `comments` | int | Cached comment count |
| `isFeatured` | boolean | |
| `isStaffPick` | boolean | |
| `tags` | string[] | Tag slugs |
| `createdAt` | string | ISO timestamp |
| `updatedAt` | string | ISO timestamp |

## Author object

| Field | Type | Notes |
|---|---|---|
| `id` | string | UUID |
| `name` | string\|null | Display name |
| `handle` | string\|null | Blog handle |
| `role` | string | `ADMIN`\|`MANAGER`\|`VIEWER`\|`AUTHOR` |
| `bio` | string\|null | |
| `location` | string\|null | |
| `links` | object | `{ github, website, twitter }` |
| `followers` | int | Follower count |
| `following` | int | Following count |
| `joined` | string\|null | ISO timestamp |
| `avatarUrl` | string\|null | |
| `notificationsEnabled` | boolean | Whether the user receives notifications (default true) |
