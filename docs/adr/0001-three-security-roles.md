# ADR-0001: Three security roles, profile fields are metadata, not authorization

**Date:** 2026-11-12
**Status:** Accepted

## Context

The blog API grew two overlapping taxonomies: a `User.role` enum used for
authorization (`ADMIN`, `OPERATOR`, `VIEWER`) and profile fields (`handle`,
`bio`, `location`, `website`, `github`, `twitter`, `avatarUrl`) that the
frontend displays but the backend never uses for access decisions. Permission
checks were coarse — most mutating post/comment routes only required
authentication, so a `VIEWER` could edit another author's post.

Blog operations need least privilege: a reader must not publish or moderate, an
author must not edit another's published post, and an administrator must be able
to manage any content. A per-post ad-hoc permission model would multiply the
matrix and make it hard to audit.

## Decision Drivers

- Least privilege must be testable as a finite role-permission matrix.
- Profile fields change per person; security boundaries must not.
- `OPERATOR` must be unable to administer users or moderate another author's
  content.
- Existing `ADMIN`/`OPERATOR`/`VIEWER` accounts must keep working after
  migration.
- A role must be expressible as a static permission bundle, not runtime logic.

## Considered Alternatives

### Option A: Inline ownership checks in every handler
- **Pros:** No new abstraction; minimal diff.
- **Cons:** Ownership logic drifts per handler (`post.authorId !== userId`,
  `comment.authorId !== userId`, `discussion.authorId !== userId`); easy to
  forget a check; the audit requirement cannot be enforced centrally.

### Option B: Attribute-based access control (ABAC) evaluated per request
- **Pros:** Maximum flexibility for ownership, time windows, and thresholds.
- **Cons:** No single place to read effective permissions; harder to test and
  reason about; policy engine is new infrastructure the team does not have.

### Option C: Three security roles plus `domain:action` permission bundles (chosen)
- **Pros:** `ADMIN`, `OPERATOR`, `VIEWER` cover every blog persona; `STAFF` is
  a separate legacy bundle; profile fields remain display metadata mapped to a
  default role at assignment time only; the matrix is a static test fixture.
- **Cons:** Some personas share a bundle; a future "moderator" variant needs a
  new permission rather than a new role.

## Decision

We authorize against three security roles. `ROLE_PERMISSIONS` in
`src/authz/roles.js` is the single source of truth; profile fields are never
used for authorization. `requirePermission(permission)` in
`src/middleware/require-auth.js` guards on `principal.permissions` and `ADMIN`
bypasses. `AUTHZ_MODE=enforce` denies; `log` shadows would-be denials. Post and
comment mutations require the caller to be the author or hold the relevant
`post:write`/`comment:write` permission (ADMIN excepted).

## Consequences

### Positive
- One route-permission matrix test proves the whole authorization surface.
- Changing a profile field is a metadata change; no permission review required.
- `VIEWER` access is an explicit least-privilege read list, excluding users,
  audit, settings, and integrations.

### Negative
- Roles cannot express per-post variations beyond author-or-admin; that is
  intentional but must be revisited if delegation grows.

### Neutral
- Users hold a single security role today; the permission helpers already union
  multiple bundles, leaving room for multi-role accounts later.

## References

- `src/authz/roles.js`, `src/authz/permissions.js`
- `src/middleware/require-auth.js`
- `tests/authz.test.js` — permission matrix and route introspection
