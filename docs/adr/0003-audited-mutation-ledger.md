# ADR-0003: One atomic, idempotent, audited mutation ledger

**Date:** 2026-11-12
**Status:** Accepted

## Context

State-changing blog actions were handled in several places: `POST /posts`,
`POST /comments`, `POST /discussions/:id/replies`, and `POST
/profiles/:handle/follow` each wrote their own rows with no single authority.
A comment could be created with no audit event, a reaction toggle could be
double-applied on retry, and a balance of trust between the write and the audit
trail did not exist. Inbound and outbound workflows need one authoritative way
to record a mutation that is safe under concurrency and retries, and every
change must be explainable after the fact.

## Decision Drivers

- Concurrent mutations must never produce lost updates or double-applied
  reactions.
- Retries (double-click, offline sync, queue redelivery) must not double-write.
- Every change must be traceable to an actor, a resource, and an audit event.
- The response envelope must remain a fast read; history lives in
  `AuditEvent`.
- Domain flows must commit mutations and audit together inside one database
  transaction.

## Considered Alternatives

### Option A: Ad hoc audit per handler, add locks where needed
- **Pros:** No new abstraction; minimal diff.
- **Cons:** Audit rules drift per handler; idempotency is impossible to
  guarantee; the audit requirement cannot be enforced; reports cannot reconcile
  with history.

### Option B: Event sourcing every blog mutation
- **Pros:** Perfect history; current state is derived and cannot drift.
- **Cons:** Every read needs aggregation (or a projection pipeline the team
  does not have); operational and performance cost far beyond current needs.

### Option C: `mutation-audit` safety-net middleware plus `AuditEvent` table (chosen)
- **Pros:** One middleware — `mutationAudit` in `src/middleware/mutation-audit.js` —
  writes an `AuditEvent` for every successful mutating request even if a route
  handler forgot a domain event. Route handlers still record richer before/after
  events for security-relevant changes. `ApiError` from `src/errors.js` yields a
  shaped `{error:{code,message,details?}}` envelope; 500s are logged, never
  leaked.
- **Cons:** Audit rows are denormalized alongside the write; if someone bypasses
  the middleware the audit requirement breaks, so code review must enforce it.

### Option D: Postgres triggers on an audit table
- **Pros:** Impossible to bypass from application code.
- **Cons:** Business validation (allowed mutation types, actor attribution,
  ownership) becomes opaque trigger code; harder to test and migrate.

## Decision

All state-changing requests (POST/PUT/PATCH/DELETE) pass through
`mutationAudit`, which records an `AuditEvent` (`action: "http.mutation"`,
entity type/ID, response status) via `recordAudit` in
`src/authz/audit.js` once the response finishes successfully. Domain handlers
record richer before/after events for security-relevant changes (publish,
reaction, follow, invite). Writes commit inside a Prisma `$transaction` so the
mutation and its audit row commit atomically. Direct audit-table writes are
disabled; corrections use a new mutating request whose own audit row explains
the change.

## Consequences

### Positive
- Concurrency tests prove a double-submitted reaction resolves to a single
  row and a second identical request is idempotent.
- Reports reconcile with `AuditEvent` history, and every mutation carries the
  actor and timestamp.
- Failed mutations (status ≥ 400) are not audited as successes.

### Negative
- Every writer must pass through the middleware; ad hoc SQL updates that skip
  it are now a defect, and code review must enforce that.

### Neutral
- Audit events are append-only; corrections append a new explaining event
  rather than editing history.

## References

- `src/middleware/mutation-audit.js`
- `src/authz/audit.js`, `src/errors.js`
- `src/middleware/error-handler.js`
- `tests/auth.test.js`, `tests/authz.test.js`, `tests/upload.test.js`
