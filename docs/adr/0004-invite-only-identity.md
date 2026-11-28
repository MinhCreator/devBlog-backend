# ADR-0004: Invite-only accounts, approval queue for unknown users

**Date:** 2026-11-12
**Status:** Accepted

## Context

Registration was open and granted `MANAGER`, so anyone who found the endpoint
could create an account with write permissions. The UI claimed administrator
review, but no approval mechanism existed.

## Decision Drivers

- No self-service path may create a privileged account.
- Disabling a user must take effect on the next request.
- Existing demo flows must still be runnable locally without email delivery.
- Unknown users need a path to request access that is always acknowledged.

## Considered Alternatives

### Option A: Keep open registration with an approval queue
- **Pros:** Simple onboarding; no invite delivery needed.
- **Cons:** Still creates accounts (and enables email enumeration) for anyone;
  the queue must be reviewed forever; write permissions are granted before
  review.

### Option B: User accounts only
- **Pros:** One identity system.
- **Cons:** Removing write-permission concepts is a larger change than warranted.

### Option C: Invite-only accounts plus request-access queue (chosen)
- **Pros:** `POST /auth/invites` requires `user:invite`; accepting an invite via
  `POST /auth/accept-invite` mints a normal session; unknown users can submit
  `POST /auth/request-access`, which is always acknowledged and reviewed by an
  admin with `user:write`; refresh rotation with reuse detection revokes the
  whole family.
- **Cons:** More flows to test and two queues (invites, access requests) to
  operate; demo seeding must bypass email delivery.

### Option D: SSO/SCIM only
- **Pros:** Enterprise-grade lifecycle.
- **Cons:** No identity provider exists in this project yet; blocks local use.

## Decision

Registration is invite-only. `POST /api/auth/register` returns 403 unless
`ALLOW_SELF_REGISTRATION=true` (demo environments only). Invites are created
with `user:invite` and consumed by `POST /api/auth/accept-invite`, which mints
a session. Unknown users can request access; admins approve or reject. Refresh
rotation with reuse detection revokes the whole family. `requireAuth` re-checks
`isActive`, `tokenVersion`, and lockout state on every request. Password reset
uses single-use tokens with a 60-minute TTL, and responses never reveal whether
an email exists.

## Consequences

### Positive
- No public endpoint can create `ADMIN`/`MANAGER`; managers cannot invite
  administrators.
- Disabling an account or changing role revokes sessions immediately.
- Responses never distinguish "unknown email" from "wrong password" (no user
  enumeration).

### Negative
- Onboarding depends on an admin issuing invites; a lost invite requires a new
  one. Local demos must set `ALLOW_SELF_REGISTRATION=true` or run the seed.

### Neutral
- Staff sessions are not part of the current identity model; only `User`-based
  bearer authentication is used for blog API calls.

## References

- `src/auth/router.js`, `src/auth/service.js`, `src/authz/roles.js`
- `src/middleware/require-auth.js`
- `tests/auth.test.js`
