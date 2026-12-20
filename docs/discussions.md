# Discussions API

Community discussion threads — create threads, list/filter them, and post replies. Mounted at `/api/discussions` (`src/discussions/`, wired in `src/app.js`). Base URL: `http://localhost:3000` (start the server with `bun dev`).

- **Reads are public** (no auth required) for listing and viewing threads.
- **Writes require auth** (`Authorization: Bearer <accessToken>` via `requireAuth`).
- Threads can be tagged with up to 5 tag slugs (`tagSlugs`).
- Replies are ordered by createdAt ascending (up to 50 loaded per thread).
- Rate tiers: `readLimiter` (120/min) for GET, `writeLimiter` (60/min) for POST.
- Returns `{ data: [...], meta: { total, page, limit, pages } }` for listing.
- Also supports full-text search: `GET /api/discussions/search?q=...`

---

## Endpoints

### GET `/api/discussions`
List discussion threads.

Query params:
| Param | Type | Default | Description |
|---|---|---|---|
| `page` | int | 1 | Page number |
| `limit` | int | 20 | Page size (max 100) |
| `tag` | string | — | Filter threads containing this tag slug |
| `answered` | string | — | `"true"` or `"false"` to filter by answered status |
| `q` | string | — | Search title, tag slug, or author name/handle (insensitive contains) |

```bash
curl -s "$BASE/api/discussions?tag=opensource&answered=false&q=build&page=1"
```

Response: `{ data: [Discussion, …], meta: { total, page, limit, pages } }`
Threads ordered by `updatedAt` descending.

---

### GET `/api/discussions/:id`
Get a single discussion thread with its replies.

Path param: `id` (UUID of the discussion).

```bash
curl -s "$BASE/api/discussions/<discussion-id>"
```

Response: `Discussion` object with `replies` array (up to 50).
Errors: `404 NOT_FOUND` if discussion doesn't exist.

---

### GET `/api/discussions/search`
Search discussions by title or tag slug (minimum 2 characters), ordered by `updatedAt` descending.

Query params:
| Param | Type | Default | Description |
|---|---|---|---|
| `q` | string | — | Search query (min 2 chars) |
| `page` | int | 1 | Page number |
| `limit` | int | 20 | Page size (max 100) |

```bash
curl -s "$BASE/api/discussions/search?q=opensource&page=1"
```

Response: `{ data: [Discussion, …], meta: { total, page, limit, pages } }`
Returns `{ data: [], meta: { total: 0, page, limit, pages: 0 } }` when `q` is missing or shorter than 2 chars.

---

### POST `/api/discussions` (auth)
Create a new discussion thread.

Requires: `Authorization: Bearer <accessToken>`

Body:
| Field | Type | Required | Description |
|---|---|---|---|
| `title` | string | yes | Thread title (max 200 chars) |
| `tagSlugs` | string[] | no | Up to 5 tag slugs to associate |

```bash
curl -s -X POST "$BASE/api/discussions" -H "Authorization: Bearer $ACCESS_TOKEN" \
  -H 'Content-Type: application/json' \
  -d '{"title":"What are you building this week?","tagSlugs":["opensource","show-and-tell"]}'
```

`201 Created` — returns the created `Discussion` object.
Errors: `400 VALIDATION_ERROR`, `401 UNAUTHORIZED`.

---

### POST `/api/discussions/:id/replies` (auth)
Post a reply to a discussion thread.

Requires: `Authorization: Bearer <accessToken>`

Path param: `id` (UUID of the discussion).

Body:
| Field | Type | Required | Description |
|---|---|---|---|
| `body` | string | yes | Reply text (max 5,000 chars) |

```bash
curl -s -X POST "$BASE/api/discussions/<discussion-id>/replies" -H "Authorization: Bearer $ACCESS_TOKEN" \
  -H 'Content-Type: application/json' \
  -d '{"body":"I am building a blog engine!"}'
```

`201 Created` — returns the created `DiscussionReply` object.
Errors: `400 VALIDATION_ERROR`, `401 UNAUTHORIZED`, `404 NOT_FOUND`.

---

### PATCH `/api/discussions/:id` (auth)
Update a discussion thread: title and/or answered status. Only the author or `ADMIN` may update.

Requires: `Authorization: Bearer <accessToken>`

Path param: `id` (UUID of the discussion).

Body (at least one field):
| Field | Type | Required | Description |
|---|---|---|---|
| `title` | string | no | New title (max 200 chars) |
| `isAnswered` | boolean | no | New answered status |
| `tagSlugs` | string[] | no | New tag slugs (max 5; entries trimmed, empties dropped) |

```bash
curl -s -X PATCH "$BASE/api/discussions/<discussion-id>" -H "Authorization: Bearer $ACCESS_TOKEN" \
  -H 'Content-Type: application/json' \
  -d '{"title":"Updated title","isAnswered":true,"tagSlugs":["opensource"]}'
```

Returns the updated `Discussion` object.
Errors: `400 VALIDATION_ERROR` (empty body, bad title, isAnswered not boolean, or tagSlugs not an array), `401 UNAUTHORIZED`, `403 FORBIDDEN` (not author/admin), `404 NOT_FOUND`.

---

### DELETE `/api/discussions/:id` (auth)
Delete a discussion thread and all its replies. Only the author or `ADMIN` may delete.

Requires: `Authorization: Bearer <accessToken>`

Path param: `id` (UUID of the discussion).

```bash
curl -s -X DELETE "$BASE/api/discussions/<discussion-id>" -H "Authorization: Bearer $ACCESS_TOKEN"
```

`204 No Content` on success.
Errors: `401 UNAUTHORIZED`, `403 FORBIDDEN`, `404 NOT_FOUND`.

---

### DELETE `/api/discussions/bulk` (auth, ADMIN only)
Bulk delete discussion threads and all their replies (cascade). Only `ADMIN` may use this route.

Requires: `Authorization: Bearer <accessToken>`

Body:
| Field | Type | Required | Description |
|---|---|---|---|
| `ids` | string[] | yes | Discussion UUIDs (invalid entries ignored; at least one valid id required) |

```bash
curl -s -X DELETE "$BASE/api/discussions/bulk" -H "Authorization: Bearer $ACCESS_TOKEN" \
  -H 'Content-Type: application/json' \
  -d '{"ids":["<discussion-id-1>","<discussion-id-2>"]}'
```

`200 OK` — returns `{ deleted: <count> }`.
Errors: `400 VALIDATION_ERROR` (no valid ids), `401 UNAUTHORIZED`, `403 FORBIDDEN` (not ADMIN).

**Route ordering:** must be declared before `DELETE /api/discussions/:id` in `src/discussions/router.js` (Express matches in declaration order; otherwise `bulk` is treated as an id and the handler throws "Invalid id").

---

## Discussion object (serialized)

| Field | Type | Notes |
|---|---|---|
| `id` | string | UUID |
| `title` | string | Thread title |
| `authorId` | string | UUID of the author |
| `author` | object | See Author brief below |
| `tagSlugs` | string[] | Associated tag slugs |
| `replies` | int | Cached reply count |
| `isAnswered` | boolean | Whether the thread is marked answered |
| `activity` | string|null | Last activity timestamp |
| `createdAt` | string | ISO timestamp |
| `updatedAt` | string | ISO timestamp |
| `isAuthor` | boolean | Whether the viewing user authored this thread |

## DiscussionReply object (serialized)

| Field | Type | Notes |
|---|---|---|
| `id` | string | UUID |
| `discussionId` | string | UUID of the parent discussion |
| `authorId` | string | UUID of the author |
| `author` | object | See Author brief below |
| `body` | string | Reply text |
| `createdAt` | string | ISO timestamp |
| `isAuthor` | boolean | Whether the viewing user authored this reply |

## Author brief object

| Field | Type | Notes |
|---|---|---|
| `id` | string | UUID |
| `name` | string\|null | Display name |
| `handle` | string\|null | Blog handle |
| `avatarUrl` | string\|null | Profile picture URL |
