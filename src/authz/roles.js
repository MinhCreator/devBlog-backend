import {
  ALL_PERMISSIONS,
  PERMISSIONS,
  READ_PERMISSIONS,
} from "./permissions.js";

/**
 * Three security roles for the Kernel community blog.
 */
export const SECURITY_ROLES = Object.freeze([
  "ADMIN",
  "MANAGER",
  "VIEWER",
  "AUTHOR",
]);

const P = PERMISSIONS;

const MANAGER_PERMISSIONS = [
  P.USER_READ,
  P.USER_INVITE,
  P.USER_WRITE,
  P.POST_READ,
  P.POST_WRITE,
  P.COMMENT_READ,
  P.COMMENT_WRITE,
  P.DISCUSSION_READ,
  P.DISCUSSION_WRITE,
  P.PROFILE_WRITE,
  P.UPLOAD_READ,
  P.UPLOAD_WRITE,
  P.AUDIT_READ,
  P.NOTIFICATION_READ,
  P.NOTIFICATION_WRITE,
];

const AUTHOR_PERMISSIONS = [
  P.POST_READ,
  P.POST_WRITE,
  P.COMMENT_READ,
  P.COMMENT_WRITE,
  P.DISCUSSION_READ,
  P.DISCUSSION_WRITE,
  P.PROFILE_WRITE,
  P.UPLOAD_READ,
  P.UPLOAD_WRITE,
  P.NOTIFICATION_READ,
  P.NOTIFICATION_WRITE,
];

/**
 * Read-only business visibility. A viewer is not an auditor: account lists,
 * audit logs, and settings stay out.
 */
const VIEWER_EXCLUDED_READS = new Set([
  P.USER_READ,
  P.AUDIT_READ,
  P.ADMIN_READ,
]);
const VIEWER_PERMISSIONS = [
  ...READ_PERMISSIONS.filter(
    (permission) => !VIEWER_EXCLUDED_READS.has(permission),
  ),
  // Self-service profile media (avatar/cover). Upload routes are ownership-
  // gated (uploaderId / assertEntityAccess), so a viewer can only upload and
  // confirm images attached to their own user record.
  P.UPLOAD_WRITE,
];

export const ROLE_PERMISSIONS = Object.freeze({
  ADMIN: ALL_PERMISSIONS,
  MANAGER: Object.freeze([...new Set(MANAGER_PERMISSIONS)]),
  VIEWER: Object.freeze([...new Set(VIEWER_PERMISSIONS)]),
  AUTHOR: Object.freeze([...new Set(AUTHOR_PERMISSIONS)]),
});

export function permissionsForRole(role) {
  return ROLE_PERMISSIONS[role] ?? [];
}

export function permissionsForRoles(roles) {
  const permissions = new Set();
  for (const role of roles) {
    for (const permission of permissionsForRole(role))
      permissions.add(permission);
  }
  return [...permissions];
}

export function isSecurityRole(role) {
  return SECURITY_ROLES.includes(role);
}
