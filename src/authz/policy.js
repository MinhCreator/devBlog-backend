import { ApiError } from "../errors.js";
import { config } from "../config.js";
import { logger } from "../logger.js";
import { permissionsForRole, permissionsForRoles } from "./roles.js";

/**
 * Build the request principal. Everything authorization-related is derived
 * here, not from client-supplied headers or body fields.
 */
export function principalFromUser(user) {
  return {
    kind: "user",
    userId: user.id,
    email: user.email,
    role: user.role,
    tokenVersion: user.tokenVersion ?? 0,
    permissions: permissionsForRole(user.role),
  };
}

/**
 * Build a staff principal (legacy staff badge/PIN login path).
 */
export function principalFromStaff(staff, { linkedUser = null } = {}) {
  return {
    kind: "staff",
    userId: linkedUser?.id ?? null,
    staffId: staff.id,
    email: linkedUser?.email ?? null,
    role: "STAFF",
    tokenVersion: 0,
    permissions: permissionsForRoles(["STAFF"]),
  };
}

export function can(principal, permission) {
  if (!principal || !permission) return false;
  if (principal.role === "ADMIN") return true;
  return Array.isArray(principal.permissions) && principal.permissions.includes(permission);
}

export function canAny(principal, permissions) {
  return permissions.some((permission) => can(principal, permission));
}

export function canAll(principal, permissions) {
  return permissions.every((permission) => can(principal, permission));
}

function deny(req, permission) {
  const message = "You do not have permission to perform this action";
  if (config.authzMode === "log") {
    logger.warn(
      {
        reqId: req.requestId,
        method: req.method,
        url: req.originalUrl,
        permission,
        role: req.principal?.role ?? "anonymous",
      },
      "authz:shadow would deny permission",
    );
    return null;
  }
  return new ApiError(403, "PERMISSION_DENIED", message, [
    { field: "permission", message: `required: ${permission}` },
  ]);
}

/** Require one specific permission. Must run after requireAuth. */
export function requirePermission(permission) {
  const guard = (req, res, next) => {
    if (!req.principal) return next(ApiError.unauthorized("Authentication required"));
    if (can(req.principal, permission)) return next();
    const error = deny(req, permission);
    return error ? next(error) : next();
  };
  guard.permission = permission;
  return guard;
}

/** Require at least one of the listed permissions. */
export function requireAnyPermission(...permissions) {
  const required = permissions.flat();
  const guard = (req, res, next) => {
    if (!req.principal) return next(ApiError.unauthorized("Authentication required"));
    if (canAny(req.principal, required)) return next();
    const error = deny(req, required.join(" or "));
    return error ? next(error) : next();
  };
  guard.permission = required.join("|");
  guard.anyOf = required;
  return guard;
}
