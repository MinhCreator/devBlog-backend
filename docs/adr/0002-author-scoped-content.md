# ADR-0002: Author-scoped content with handle-based addressing

**Date:** 2026-11-12
**Status:** Accepted

## Context

Every blog resource was effectively public-by-slug: any authenticated caller
could read and mutate any post, comment, or discussion. Posts carry an `authorId`
but no request-level ownership check existed, and profiles were addressed by
internal UUID while the frontend displays `handle`. A caller with no author
relationship had implicit access to everything they could guess.

Blog operations are naturally author-bounded — a reader at the Kernel site never
needs to edit another author's draft — while administrators need cross-author
moderation. Transfers (reassigning a post) and reporting must remain possible
for those principals.

## Decision Drivers

- Cross-author access must fail closed, not silently return another author's
  draft or private content.
- The active author scope must be derivable from the JWT principal per request.
- The policy must be enforceable in middleware and uniform across all routers.
- Backfilling existing accounts must be deterministic.

## Considered Alternatives

### Option A: UUID-only addressing for all resources
- **Pros:** Opaque identifiers; no guessable enumeration surface.
- **Cons:** Handles are the public identity (profile URL, byline); dropping them
  breaks the frontend contract and SEO.

### Option B: `handle` as the primary key for posts and profiles
- **Pros:** Human-readable URLs; no extra join.
- **Cons:** Renaming a handle breaks every link and foreign key; no separation
  between public identity and storage identity.

### Option C: `slug` + `handle` with `authorId` ownership (chosen)
- **Pros:** `Post.slug` (@unique) and `User.handle` (@unique) are public
  identifiers; ownership lives on immutable `authorId`; `ADMIN` implicitly gets
  all-author access; explicit fields are auditable; the token carries
  `tokenVersion`, so role changes revoke sessions immediately.
- **Cons:** A moderator over exactly two authors needs `ADMIN` (broader than
  the minimum) until a future ADR introduces assignments.

## Decision

Every post has a unique `slug` and an immutable `authorId → User`; every user
has a unique `handle`. Clients address posts by slug and profiles by handle.
Each router performs its own inline ownership check against the resource's
`authorId` (e.g. `post.authorId !== principal.userId` rejects non-authors on
mutating routes) and allows `ADMIN` bypass. Reads filter by `authorId` where
author-scoped; nested resources assert access through their parent (comment →
post → author). Principals with no author scope and no admin flag are rejected
with `FORBIDDEN` on mutating routes. Changing role or `authorId` increments
`tokenVersion` and revokes refresh tokens.

## Consequences

### Positive
- Cross-author reads return `403 FORBIDDEN` or an empty page, never another
  author's draft.
- Handle switching is a profile update; the frontend handle switcher lists only
  owned resources.
- The scope decision is testable: `tests/authz.test.js` covers owner versus
  non-owner mutation.

### Negative
- Moderating another author's content requires `ADMIN`.
- Reassigning a post to another author requires access to both; that is enforced
  per endpoint rather than by the generic scope helper.

### Neutral
- `ADMIN` never carries `authorId`; `selectedAuthor` is a client preference
  persisted in local storage, not a server record.

## References

- `src/posts/router.js`, `src/profiles/router.js`, `src/comments/router.js`
- `src/authz/scope.js`, `src/middleware/require-auth.js`
- `prisma/schema.prisma`
- `tests/authz.test.js`
