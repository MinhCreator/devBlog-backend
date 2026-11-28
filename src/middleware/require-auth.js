import { ApiError } from "../errors.js";
import { prisma } from "../prisma.js";
import { verifyAccessToken } from "../auth/token.js";
import { principalFromStaff, principalFromUser } from "../authz/policy.js";

/**
 * Verify the access token AND re-check the current database state.
 *
 * Access tokens are intentionally short-lived, but disabling a user, changing
 * a role change, or locking an account must take effect immediately. Every
 * request therefore verifies `isActive` and `tokenVersion`.
 */
export async function requireAuth(req, res, next) {
  const [scheme, token] = (req.headers.authorization || "").split(" ");

  if (scheme !== "Bearer" || !token) {
    return next(ApiError.unauthorized("Missing bearer access token"));
  }

  let payload;
  try {
    payload = verifyAccessToken(token);
  } catch {
    return next(ApiError.unauthorized("Invalid or expired access token"));
  }

  try {
    const user = await prisma.user.findUnique({
      where: { id: payload.sub },
    });
    if (!user || !user.isActive) {
      return next(ApiError.unauthorized("Account is no longer active"));
    }
    if (user.lockedUntil && user.lockedUntil.getTime() > Date.now()) {
      return next(ApiError.unauthorized("Account is temporarily locked"));
    }
    const tokenVersion = payload.tokenVersion ?? 0;
    if (tokenVersion !== user.tokenVersion) {
      return next(ApiError.unauthorized("Session has been revoked; sign in again"));
    }

    req.auth = payload;
    req.principal = principalFromUser(user);
    return next();
  } catch (err) {
    return next(err);
  }
}
