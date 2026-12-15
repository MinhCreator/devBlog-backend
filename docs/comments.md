# Comments API

Blog comments on posts — nested replies and reactions. Mounted at `/api/comments` (`src/comments/`, wired in `src/app.js`). Base URL: `http://localhost:3000` (start the server with `bun dev`).

- **Reads are public** (no auth required) for viewing a post's comments.
- **Writes require auth** (`Authorization: Bearer <accessToken>` via `requireAuth`).
- Comments support nesting via `parentId` (replies to replies, up to 25 replies loaded per parent).
- Rate tiers: `readLimiter` (120/min) for GET, `writeLimiter` (60/min) for POST.
- Comment reactions use `POST /api/comments/:id/reactions` (`LIKE` or `LOVE`).

---

## Endpoints

### GET `/api/posts/:postId/comments`
List top-level comments for a post, with nested replies.

Path param: `postId` (UUID of the post).

Query params:
| Param | Type | Default | Description |
|---|---|---|---|
| `page` | int | 1 | Page number |
| `limit` | int | 20 | Page size (max 100) |

```bash
curl -s "$BASE/api/posts/<post-id>/comments?page=1&limit=20"
```

Response: `{ data: [Comment, …], meta: { total, page, limit, pages } }`
Each comment includes its `replies` array (up to 25, ordered by createdAt asc).

Errors: `400 VALIDATION_ERROR` if `postId` is not a UUID.

---

### POST `/api/comments` (auth)
Create a comment on a post.

Requires: `Authorization: Bearer <accessToken>`

Body:
| Field | Type | Required | Description |
|---|---|---|---|
| `postId` | string | yes | UUID of the post to comment on |
| `body` | string | yes | Comment text (max 5,000 chars) |
| `parentId` | string | no | UUID of parent comment (for replies; must belong to same post) |

```bash
curl -s -X POST "$BASE/api/comments" -H "Authorization: Bearer $ACCESS_TOKEN" \
  -H 'Content-Type: application/json' \
  -d '{"postId":"<post-id>","body":"Great article!","parentId":"<parent-comment-id>"}'
```

`201 Created` — returns the created `Comment` object.
Errors: `400 VALIDATION_ERROR` (invalid postId/parentId, empty body), `401 UNAUTHORIZED`, `404 NOT_FOUND` (post or parent comment not found, or parent belongs to a different post).

**Side effects:** the post author is notified (`"New comment on your post"`). Self-comments do not notify; if the author has `notificationsEnabled=false` no notification is created.
----

### POST `/api/comments/:id/reactions` (auth)
Add or remove a LIKE reaction on a comment.

Requires: `Authorization: Bearer <accessToken>`

Path param: `id` (UUID of the comment).

Body: none required, or `{ "type": "LIKE" | "LOVE" }` (default `LIKE`).

Behavior:
- If no reaction exists → creates one, returns `{ action: "added", type }`
- If same type exists → removes it, returns `{ action: "removed", type }`
- If different type exists → updates it, returns `{ action: "updated", type }`

```bash
curl -s -X POST "$BASE/api/comments/<comment-id>/reactions" -H "Authorization: Bearer $ACCESS_TOKEN" \
  -H 'Content-Type: application/json' \
  -d '{"type":"LOVE"}'
```

Response: `{ action: "added" | "removed" | "updated", type: "LIKE" | "LOVE" }`
Errors: `401 UNAUTHORIZED`, `404 NOT_FOUND`.

---

## Comment object (serialized)

| Field | Type | Notes |
|---|---|---|
| `id` | string | UUID |
| `postId` | string | UUID of the parent post |
| `authorId` | string | UUID of the author |
| `author` | object | See Author brief below |
| `parentId` | string\|null | UUID of parent comment (null for top-level) |
| `body` | string | Comment text |
| `reactions` | int | Cached reaction count |
| `isAuthor` | boolean | Whether the viewing user authored this comment |
| `createdAt` | string | ISO timestamp |
| `updatedAt` | string | ISO timestamp |
| `replies` | Comment[] | Nested replies (up to 25) |

## Author brief object

| Field | Type | Notes |
|---|---|---|
| `id` | string | UUID |
| `name` | string\|null | Display name |
| `handle` | string\|null | Blog handle |
| `avatarUrl` | string\|null | Profile picture URL |
