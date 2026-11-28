import { ApiError } from "../errors.js";
import { SECURITY_ROLES } from "../authz/roles.js";
import { isUuid } from "../authz/scope.js";

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const MIN_PASSWORD_LENGTH = 8;
const MAX_PASSWORD_LENGTH = 128;

function push(details, field, message) {
  details.push({ field, message });
}

function passwordField(body, details, field = "password") {
  const password = typeof body[field] === "string" ? body[field] : "";
  if (!password) push(details, field, `${field} is required`);
  else if (password.length < MIN_PASSWORD_LENGTH)
    push(details, field, `${field} must be at least ${MIN_PASSWORD_LENGTH} characters`);
  else if (password.length > MAX_PASSWORD_LENGTH)
    push(details, field, `${field} must be at most ${MAX_PASSWORD_LENGTH} characters`);
  return password;
}

export function validateRegister(body = {}) {
  const details = [];
  const email = typeof body.email === "string" ? body.email.trim().toLowerCase() : "";
  const password = passwordField(body, details);

  if (!email) push(details, "email", "email is required");
  else if (email.length > 254 || !EMAIL_PATTERN.test(email)) push(details, "email", "email must be a valid email address");

  const firstName = typeof body.firstName === "string" ? body.firstName.trim().slice(0, 100) : "";
  const lastName = typeof body.lastName === "string" ? body.lastName.trim().slice(0, 100) : "";

  if (details.length) throw ApiError.badRequest("Invalid registration payload", details);
  return { email, password, firstName: firstName || null, lastName: lastName || null };
}

export function validateCredentials(body = {}) {
  const details = [];
  const email = typeof body.email === "string" ? body.email.trim().toLowerCase() : "";
  const password = typeof body.password === "string" ? body.password : "";

  if (!email) push(details, "email", "email is required");
  if (!password) push(details, "password", "password is required");

  if (details.length) throw ApiError.badRequest("Invalid login payload", details);
  return { email, password };
}

export function validateRefresh(body = {}) {
  const token = typeof body.refreshToken === "string" ? body.refreshToken.trim() : "";
  if (!token) throw ApiError.badRequest("Invalid refresh payload", [{ field: "refreshToken", message: "refreshToken is required" }]);
  return token;
}

export function validateInvite(body = {}) {
  const details = [];
  const email = typeof body.email === "string" ? body.email.trim().toLowerCase() : "";
  if (!email) push(details, "email", "email is required");
  else if (email.length > 254 || !EMAIL_PATTERN.test(email)) push(details, "email", "email must be a valid email address");

  const role = body.role ?? "VIEWER";
  if (!SECURITY_ROLES.includes(role)) {
    push(details, "role", `role must be one of: ${SECURITY_ROLES.join(", ")}`);
  }

  if (details.length) throw ApiError.badRequest("Invalid invite payload", details);
  return { email, role };
}

export function validateAcceptInvite(body = {}) {
  const details = [];
  const token = typeof body.token === "string" ? body.token.trim() : "";
  if (!token) push(details, "token", "token is required");
  const password = passwordField(body, details);
  const firstName = typeof body.firstName === "string" ? body.firstName.trim().slice(0, 100) : "";
  const lastName = typeof body.lastName === "string" ? body.lastName.trim().slice(0, 100) : "";
  if (details.length) throw ApiError.badRequest("Invalid invite acceptance payload", details);
  return { token, password, firstName: firstName || null, lastName: lastName || null };
}

export function validateRequestAccess(body = {}) {
  const details = [];
  const email = typeof body.email === "string" ? body.email.trim().toLowerCase() : "";
  if (!email) push(details, "email", "email is required");
  else if (email.length > 254 || !EMAIL_PATTERN.test(email)) push(details, "email", "email must be a valid email address");
  const firstName = typeof body.firstName === "string" ? body.firstName.trim().slice(0, 100) : "";
  const lastName = typeof body.lastName === "string" ? body.lastName.trim().slice(0, 100) : "";
  const reason = typeof body.reason === "string" ? body.reason.trim().slice(0, 2000) : "";
  if (details.length) throw ApiError.badRequest("Invalid access request payload", details);
  return { email, firstName: firstName || null, lastName: lastName || null, reason: reason || null };
}

export function validateResetRequest(body = {}) {
  const details = [];
  const email = typeof body.email === "string" ? body.email.trim().toLowerCase() : "";
  if (!email) push(details, "email", "email is required");
  else if (email.length > 254 || !EMAIL_PATTERN.test(email)) push(details, "email", "email must be a valid email address");
  if (details.length) throw ApiError.badRequest("Invalid password reset payload", details);
  return { email };
}

export function validateResetPassword(body = {}) {
  const details = [];
  const token = typeof body.token === "string" ? body.token.trim() : "";
  if (!token) push(details, "token", "token is required");
  const password = passwordField(body, details);
  if (details.length) throw ApiError.badRequest("Invalid password reset payload", details);
  return { token, password };
}

export function validateStaffLogin(body = {}) {
  const details = [];
  let staffId = null;
  let badgeNumber = null;
  if (body.staffId !== undefined && body.staffId !== null && body.staffId !== "") {
    if (!isUuid(body.staffId)) push(details, "staffId", "staffId must be a UUID");
    else staffId = body.staffId;
  } else if (typeof body.badgeNumber === "string" && body.badgeNumber.trim()) {
    badgeNumber = body.badgeNumber.trim().slice(0, 50);
  } else {
    push(details, "badgeNumber", "badgeNumber or staffId is required");
  }
  const pin = typeof body.pin === "string" ? body.pin : "";
  if (!pin) push(details, "pin", "pin is required");
  const equipmentId = typeof body.equipmentId === "string" ? body.equipmentId.trim().slice(0, 50) : undefined;
  if (details.length) throw ApiError.badRequest("Invalid staff login payload", details);
  return { staffId, badgeNumber, pin, equipmentId };
}

export function validateAccessDecision(body = {}) {
  const details = [];
  const role = body.role ?? "VIEWER";
  if (!SECURITY_ROLES.includes(role)) push(details, "role", `role must be one of: ${SECURITY_ROLES.join(", ")}`);

  if (details.length) throw ApiError.badRequest("Invalid access decision payload", details);
  return { role };
}
