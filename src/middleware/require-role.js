import { ApiError } from "../errors.js";

/**
 * @deprecated Use requirePermission/requireAnyPermission. Kept temporarily
 * for compatibility while routes migrate to the permission catalog.
 */
export function requireRole(...allowed) {
  const set = new Set(allowed);
  return (req, res, next) => {
    const role = req.principal?.role ?? req.auth?.role;
    if (!role) return next(ApiError.unauthorized("Missing bearer access token"));
    if (!set.has(role)) {
      return next(ApiError.forbidden("Insufficient role for this operation"));
    }
    return next();
  };
}
