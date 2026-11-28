# ADR-0004: Invite-only accounts, approval queue for unknown users

**Date:** 2026-11-12
**Status:** Accepted

## Context

Registration was open and granted `OPERATOR`, so anyone who found the endpoint
could create an account with write permissions. The UI claimed administrator
review, but no approval mechanism existed. Auth users and the optional staff
badge/PIN sessions were two disconnected identity systems: PIN login created a
session row but issued no usable token, so it could not authorize blog API
calls.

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

### Option B: User accounts only, staff login removed
- **Pros:** One identity system.
- **Cons:** The `STAFF` role and `POST /auth/staff-login` exist in the codebase
  and are used by some flows; removing them is a larger change than warranted.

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
a session. Unknown users can request access; admins approve or reject. `POST
/api/auth/staff-login` accepts `badgeNumber`+`pin` (or `staffId`) and returns a
short-lived token with the `STAFF` permission bundle; `requireAuth` re-checks
`isActive`, the linked user, `tokenVersion` for users, and lockout state on
every request. Password reset uses single-use tokens with a 60-minute TTL, and
responses never reveal whether an email exists.

## Consequences

### Positive
- No public endpoint can create `ADMIN`/`OPERATOR`; managers cannot invite
  administrators.
- Disabling an account or changing role revokes sessions immediately.
- Responses never distinguish "unknown email" from "wrong password" (no user
  enumeration).

### Negative
- Onboarding depends on an admin issuing invites; a lost invite requires a new
  one. Local demos must set `ALLOW_SELF_REGISTRATION=true` or run the seed.

### Neutral
- Staff may optionally link to a user (`Staff.userId`); staff-only records stay
  supported for non-user floor workers.

## References

- `src/auth/router.js`, `src/auth/service.js`, `src/authz/roles.js` (STAFF)
- `src/middleware/require-auth.js`
- `tests/auth.test.js`
