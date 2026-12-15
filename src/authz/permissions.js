/**
 * The single source of truth for authorization permissions.
 *
 * Permissions are explicit `domain:action` strings. Routes must never
 * authorize on job titles or on `requireAuth` alone.
 */
export const PERMISSIONS = Object.freeze({
  USER_READ: "user:read",
  USER_INVITE: "user:invite",
  USER_WRITE: "user:write",

  POST_READ: "post:read",
  POST_WRITE: "post:write",

  COMMENT_READ: "comment:read",
  COMMENT_WRITE: "comment:write",

  DISCUSSION_READ: "discussion:read",
  DISCUSSION_WRITE: "discussion:write",

  PROFILE_WRITE: "profile:write",

  UPLOAD_READ: "upload:read",
  UPLOAD_WRITE: "upload:write",

  AUDIT_READ: "audit:read",

  NOTIFICATION_READ: "notification:read",
  NOTIFICATION_WRITE: "notification:write",

  ADMIN_READ: "admin:read",
});

export const ALL_PERMISSIONS = Object.freeze(Object.values(PERMISSIONS));

export const READ_PERMISSIONS = Object.freeze(
  ALL_PERMISSIONS.filter((permission) => permission.endsWith(":read")),
);
