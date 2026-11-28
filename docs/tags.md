# Tags API

Blog tags — list and view tags used to categorize posts and discussions. Mounted at `/api/tags` (`src/tags/`, wired in `src/app.js`). Base URL: `http://localhost:3000` (start the server with `bun dev`).

- **Reads are public** (no auth required).
- Rate tier: `readLimiter` (120/min).
- Returns `{ data: [...], meta: { total, page, limit, pages } }` for listing.

---

## Endpoints

### GET `/api/tags`
List all tags, ordered by label ascending.

Query params:
| Param | Type | Default | Description |
|---|---|---|---|
| `page` | int | 1 | Page number |
| `limit` | int | 20 | Page size (max 100) |

```bash
curl -s "$BASE/api/tags?page=1&limit=20"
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

## Tag object (serialized)

| Field | Type | Notes |
|---|---|---|
| `slug` | string | Tag slug (unique) |
| `label` | string | Display label (max 100 chars) |
| `description` | string\|null | Tag description |
| `tone` | string | `blue` \| `orange` \| `teal` \| `purple` \| `green` \| `pink` \| `yellow` |
| `postCount` | int | Number of posts with this tag |
