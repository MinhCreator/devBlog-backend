# Profiles & Follow API

User profiles and follow relationships. Mounted at `/api/profiles` (`src/profiles/`, wired in `src/app.js`). Base URL: `http://localhost:3000` (start the server with `bun dev`).

- **Reads are public** (no auth required) for viewing a profile.
- **Follow/unfollow requires auth** (`Authorization: Bearer <accessToken>` via `requireAuth`).
- Users cannot follow themselves.
- Rate tier: `readLimiter` (120/min) for GET, `writeLimiter` (60/min) for follow/unfollow.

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
| `role` | string | `ADMIN`\|`MANAGER`\|`VIEWER` |
| `bio` | string\|null | Short bio |
| `location` | string\|null | |
| `links` | object | `{ github, website, twitter }` |
| `followers` | int | Follower count |
| `following` | int | Following count |
| `joined` | string\|null | ISO timestamp |
| `avatarUrl` | string\|null | Profile picture URL |
| `isFollowing` | boolean | Whether the viewing user follows this profile |
| `recentPosts` | Post[] | Up to 6 recent published posts (see Posts API for Post shape) |
