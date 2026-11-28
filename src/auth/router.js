import { Router } from "express";
import { ApiError } from "../errors.js";
import * as service from "./service.js";
import {
  validateAcceptInvite,
  validateAccessDecision,
  validateCredentials,
  validateInvite,
  validateRefresh,
  validateRegister,
  validateRequestAccess,
  validateResetPassword,
  validateResetRequest,
} from "./validate.js";
import { requireAuth } from "../middleware/require-auth.js";
import { requirePermission } from "../authz/policy.js";
import { recordAudit, safeAudit } from "../authz/audit.js";
import { clearRefreshTokenCookie, setRefreshTokenCookie } from "./token.js";
import { rate_limit } from "../middleware/rate-limiting.js";
import { config } from "../config.js";
import { prisma } from "../prisma.js";
export const authRouter = Router();

function sessionMeta(req) {
  return { userAgent: req.headers["user-agent"] || null };
}

function refreshTokenFrom(req) {
  const cookie = req.cookies?.refreshToken;
  if (typeof cookie === "string" && cookie) return cookie;
  throw ApiError.unauthorized("Missing refresh token cookie");
}

function respondWithSession(res, result, status = 200) {
  setRefreshTokenCookie(res, result.refreshToken);
  const { refreshToken, ...payload } = result;
  res.status(status).json(payload);
}

function actorReq(req, userId = null) {
  return { ...req, principal: { ...(req.principal ?? {}), userId } };
}
/**
 * Build a copyable link for local/demo environments where no mail adapter is
 * configured. Production responses never contain tokens or links.
 */
function devLink(path, token) {
  if (config.isProduction || !token) return undefined;
  const base = config.publicAppUrl.replace(/\/+$/, "");
  return `${base}${path}?token=${encodeURIComponent(token)}`;
}

authRouter.post("/register", rate_limit(60, 5, undefined), async (req, res) => {
  const result = await service.register(validateRegister(req.body), sessionMeta(req));
  await safeAudit(prismaClient(), actorReq(req, result.user.id), {
    action: "auth.register",
    entityType: "User",
    entityId: result.user.id,
    after: result.user,
  });
  respondWithSession(res, result, 201);
});

authRouter.post("/login", rate_limit(15, 10, undefined, { skipSuccessfulRequests: true }), async (req, res) => {
  const credentials = validateCredentials(req.body);
  try {
    const result = await service.login(credentials, sessionMeta(req));
    await safeAudit(prismaClient(), actorReq(req, result.user.id), {
      action: "auth.login",
      entityType: "User",
      entityId: result.user.id,
    });
    respondWithSession(res, result);
  } catch (err) {
    await safeAudit(prismaClient(), actorReq(req), {
      action: "auth.login_failed",
      entityType: "User",
      entityId: null,
      after: { email: credentials.email },
    });
    throw err;
  }
});

authRouter.post("/refresh", rate_limit(15, 60, undefined), async (req, res) => {
  const result = await service.refresh(refreshTokenFrom(req));
  respondWithSession(res, result);
});

authRouter.post("/logout", rate_limit(15, 60, undefined), async (req, res) => {
  try {
    await service.logout(refreshTokenFrom(req));
  } catch {
    // Logout is idempotent: missing/invalid tokens still clear the cookie.
  }
  clearRefreshTokenCookie(res);
  res.status(204).end();
});

authRouter.get("/me", requireAuth, rate_limit(1, 120, undefined), async (req, res) => {
  if (req.principal.kind === "staff") {
    return res.json({
      user: {
        id: req.principal.staffId,
        kind: "staff",
        firstName: null,
        lastName: null,
        role: "STAFF",
      },
      permissions: req.principal.permissions,
    });
  }
  res.json(await service.currentSession(req.principal.userId));
});

authRouter.post(
  "/request-access",
  rate_limit(60, 5, undefined),
  async (req, res) => {
    await service.requestAccess(validateRequestAccess(req.body));
    // Always the same response, whether or not the email is already known.
    res.status(202).json({ status: "PENDING" });
  },
);

authRouter.post(
  "/invites",
  requireAuth,
  requirePermission("user:invite"),
  rate_limit(1, 30, undefined),
  async (req, res) => {
    const result = await service.createInvite(validateInvite(req.body), req.principal);
    await recordAudit(prismaClient(), req, {
      action: "user.invite",
      entityType: "Invite",
      entityId: result.invite.id,
      after: result.invite,
    });
    const inviteUrl = devLink("/invite", result.token);
    res.status(201).json(inviteUrl ? { ...result, inviteUrl } : result);
  },
);

authRouter.post(
  "/accept-invite",
  rate_limit(60, 10, undefined),
  async (req, res) => {
    const result = await service.acceptInvite(validateAcceptInvite(req.body), sessionMeta(req));
    await safeAudit(prismaClient(), actorReq(req, result.user.id), {
      action: "user.invite_accepted",
      entityType: "User",
      entityId: result.user.id,
      after: result.user,
    });
    respondWithSession(res, result, 201);
  },
);

authRouter.get(
  "/access-requests",
  requireAuth,
  requirePermission("user:read"),
  rate_limit(1, 60, undefined),
  async (req, res) => {
    res.json({ data: await service.listAccessRequests(req.principal) });
  },
);

authRouter.post(
  "/access-requests/:id/approve",
  requireAuth,
  requirePermission("user:invite"),
  rate_limit(1, 30, undefined),
  async (req, res) => {
    const result = await service.approveAccessRequest(
      req.params.id,
      validateAccessDecision(req.body),
      req.principal,
    );
    await recordAudit(prismaClient(), req, {
      action: "user.access_request_approved",
      entityType: "AccessRequest",
      entityId: req.params.id,
      after: result.invite,
    });
    const inviteUrl = devLink("/invite", result.token);
    res.status(201).json(inviteUrl ? { ...result, inviteUrl } : result);
  },
);

authRouter.post(
  "/access-requests/:id/reject",
  requireAuth,
  requirePermission("user:invite"),
  rate_limit(1, 30, undefined),
  async (req, res) => {
    const result = await service.rejectAccessRequest(req.params.id, req.principal);
    await recordAudit(prismaClient(), req, {
      action: "user.access_request_rejected",
      entityType: "AccessRequest",
      entityId: req.params.id,
      after: result,
    });
    res.json(result);
  },
);

authRouter.post(
  "/forgot-password",
  rate_limit(60, 5, undefined),
  async (req, res) => {
    const result = await service.forgotPassword(validateResetRequest(req.body).email);
    const resetUrl = devLink("/reset-password", result?.token);
    res.status(202).json({
      status: "ACCEPTED",
      message: "If an account exists for this email, a reset link has been sent.",
      ...(resetUrl ? { resetUrl } : {}),
    });
  },
);

authRouter.post(
  "/reset-password",
  rate_limit(60, 10, undefined),
  async (req, res) => {
    await service.resetPassword(validateResetPassword(req.body));
    res.json({ status: "OK" });
  },
);

authRouter.post(
  "/logout-all",
  requireAuth,
  rate_limit(15, 10, undefined),
  async (req, res) => {
    if (req.principal.kind !== "user") {
      return res.status(204).end();
    }
    const result = await service.logoutAll(req.principal.userId);
    clearRefreshTokenCookie(res);
    await recordAudit(prismaClient(), req, {
      action: "auth.logout_all",
      entityType: "User",
      entityId: req.principal.userId,
      after: result,
    });
    res.json({ status: "OK", tokenVersion: result.tokenVersion });
  },
);

// Small indirection so tests can replace the client if needed without
// changing every call site in this router.
function prismaClient() {
  return globalThis.__devblogPrismaForTests ?? undefined;
}
