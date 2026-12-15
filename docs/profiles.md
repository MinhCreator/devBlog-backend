# Profiles & Follow API

User profiles and follow relationships. Mounted at `/api/profiles` (`src/profiles/`, wired in `src/app.js`). Base URL: `http://localhost:3000` (start the server with `bun dev`).

- **Reads are public** (no auth required) for viewing a profile.
- **Follow/unfollow requires auth** (`Authorization: Bearer <accessToken>` via `requireAuth`).
- Users cannot follow themselves.
- Rate tier: `readLimiter` (120/min) for GET, `writeLimiter` (60/min) for follow/unfollow.
- Also supports profile search: `GET /api/profiles/search?q=...`

---

## Endpoints

### GET `/api/profiles/:handle`
Get a user's public profile by handle, including follow status and recent posts.

Path param: `handle` (the user's blog handle/slug).

Query params: none.

```bash
curl -s "$BASE/api/profiles/anasilva"
```

Response: profile object (see schema below).
Errors: `404 NOT_FOUND` if no user with that handle.

---

### GET `/api/profiles/search`
Search active users by handle, name, first name, last name, or bio (minimum 2 characters), ordered by follower count descending.

Query params:
| Param | Type | Default | Description |
|---|---|---|---|
| `q` | string | — | Search query (min 2 chars) |
| `page` | int | 1 | Page number |
| `limit` | int | 20 | Page size (max 100) |

```bash
curl -s "$BASE/api/profiles/search?q=alice&page=1&limit=20"
```

Response: `{ data: [Profile, …], meta: { total, page, limit, pages } }`
Returns `{ data: [], meta: { total: 0, page, limit, pages: 0 } }` when `q` is missing or shorter than 2 chars.

---

### POST `/api/profiles/:handle/follow` (auth)
Follow a user.

Requires: `Authorization: Bearer <accessToken>`

Path param: `handle` (the target user's blog handle).

Body: none.

```bash
curl -s -X POST "$BASE/api/profiles/anasilva/follow" -H "Authorization: Bearer $ACCESS_TOKEN"
```

`201 Created` — returns `{ following: <target-user-id>, createdAt: <ISO timestamp> }`.
Errors:
- `400 VALIDATION_ERROR` — "You cannot follow yourself"
- `401 UNAUTHORIZED` — missing/invalid token
- `404 NOT_FOUND` — no user with that handle

**Side effects:** the followed user is notified (`"New follower"`). Self-follows do not notify; if the followed user has `notificationsEnabled=false` no notification is created.

---

### DELETE `/api/profiles/:handle/follow` (auth)
Unfollow a user.

Requires: `Authorization: Bearer <accessToken>`

Path param: `handle` (the target user's blog handle).

Body: none.

```bash
curl -s -X DELETE "$BASE/api/profiles/anasilva/follow" -H "Authorization: Bearer $ACCESS_TOKEN"
```

`204 No Content` on success.
Errors: `401 UNAUTHORIZED`, `404 NOT_FOUND`.

---

## Profile object (serialized)

| Field | Type | Notes |
|---|---|---|
| `id` | string | UUID |
| `name` | string\|null | Display name |
| `handle` | string\|null | Blog handle |
| `role` | string | `ADMIN`\|`MANAGER`\|`VIEWER` \|`AUTHOR` |
| `bio` | string\|null | Short bio |
| `location` | string\|null | |
| `links` | object | `{ github, website, twitter }` |
| `followers` | int | Follower count |
| `following` | int | Following count |
| `joined` | string\|null | ISO timestamp |
| `avatarUrl` | string\|null | Profile picture URL |
| `notificationsEnabled` | boolean | Whether the user receives notifications (default true) |
| `isFollowing` | boolean | Whether the viewing user follows this profile |
| `recentPosts` | Post[] | Up to 6 recent published posts (see Posts API for Post shape) |
