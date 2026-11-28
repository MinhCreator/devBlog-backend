import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import request from "supertest";
import {
  PASSWORD,
  createUser,
  loginAs,
  tokenFor,
  uniqueEmail,
} from "./helpers/auth.js";

let app;
let prisma;
let stopDatabase;
let admin;

before(async () => {
  const { startTestDatabase } = await import("./helpers/db.js");
  const database = await startTestDatabase();
  stopDatabase = database.stop;

  const appModule = await import("../src/app.js");
  const prismaModule = await import("../src/prisma.js");
  app = appModule.default();
  prisma = prismaModule.prisma;

  admin = await createUser(prisma, {
    email: uniqueEmail("admin"),
    role: "ADMIN",
  });
  admin.token = await tokenFor(app, admin);
});

after(async () => {
  await prisma?.$disconnect();
  await stopDatabase?.();
});

const setCookies = (res) => res.headers["set-cookie"] || [];
const refreshCookie = (res) => setCookies(res).find((c) => c.startsWith("refreshToken="));
const cookiePair = (res) => refreshCookie(res).split(";")[0];

test("GET /health returns ok", async () => {
  const res = await request(app).get("/health");
  assert.equal(res.status, 200);
  assert.equal(res.body.status, "ok");
});

test("self-registration is disabled by default", async () => {
  const res = await request(app)
    .post("/api/auth/register")
    .send({ email: uniqueEmail("open"), password: PASSWORD });
  assert.equal(res.status, 403);
  assert.equal(res.body.error.code, "REGISTRATION_DISABLED");

  // Validation still runs before the disabled check.
  const weak = await request(app)
    .post("/api/auth/register")
    .send({ email: uniqueEmail("weak"), password: "short" });
  assert.equal(weak.status, 400);
  assert.equal(weak.body.error.code, "VALIDATION_ERROR");
  assert.equal(weak.body.error.details[0].field, "password");
});

test("an admin invites a user and the invite can be accepted exactly once", async () => {
  const email = uniqueEmail("invite");
  const created = await request(app)
    .post("/api/auth/invites")
    .set("Authorization", `Bearer ${admin.token}`)
    .send({ email, role: "VIEWER" });

  assert.equal(created.status, 201);
  assert.equal(created.body.invite.email, email);
  assert.equal(created.body.invite.role, "VIEWER");
  assert.ok(created.body.token);
  assert.equal(created.body.invite.tokenHash, undefined);

  const accepted = await request(app)
    .post("/api/auth/accept-invite")
    .send({ token: created.body.token, password: PASSWORD, firstName: "Ines", lastName: "Costa" });

  assert.equal(accepted.status, 201);
  assert.equal(accepted.body.user.email, email);
  assert.equal(accepted.body.user.role, "VIEWER");
  assert.equal(accepted.body.user.passwordHash, undefined);
  assert.ok(accepted.body.accessToken);
  assert.equal(accepted.body.refreshToken, undefined);
  assert.ok(refreshCookie(accepted), "expected a refreshToken cookie");

  // The invite token is single-use.
  const reused = await request(app)
    .post("/api/auth/accept-invite")
    .send({ token: created.body.token, password: PASSWORD });
  assert.equal(reused.status, 401);

  // And an existing account cannot be invited again.
  const duplicate = await request(app)
    .post("/api/auth/invites")
    .set("Authorization", `Bearer ${admin.token}`)
    .send({ email, role: "VIEWER" });
  assert.equal(duplicate.status, 409);
});

test("invites validate role and reject non-managers", async () => {
  const invalidRole = await request(app)
    .post("/api/auth/invites")
    .set("Authorization", `Bearer ${admin.token}`)
    .send({ email: uniqueEmail("bad-role"), role: "SUPERUSER" });
  assert.equal(invalidRole.status, 400);
  assert.equal(invalidRole.body.error.details[0].field, "role");

  const viewer = await createUser(prisma, {
    email: uniqueEmail("viewer"),
    role: "VIEWER",
  });
  viewer.token = await tokenFor(app, viewer);

  const denied = await request(app)
    .post("/api/auth/invites")
    .set("Authorization", `Bearer ${viewer.token}`)
    .send({ email: uniqueEmail("denied"), role: "VIEWER" });
  assert.equal(denied.status, 403);
  assert.equal(denied.body.error.code, "PERMISSION_DENIED");
});

test("login validates credentials and locks out after repeated failures", async () => {
  const user = await createUser(prisma, { email: uniqueEmail("lock") });

  const ok = await request(app)
    .post("/api/auth/login")
    .send({ email: user.email, password: PASSWORD });
  assert.equal(ok.status, 200);
  assert.ok(ok.body.accessToken);
  assert.equal(ok.body.refreshToken, undefined);
  assert.ok(refreshCookie(ok), "expected a refreshToken cookie");

  const wrongPassword = await request(app)
    .post("/api/auth/login")
    .send({ email: user.email, password: "wrong-password" });
  assert.equal(wrongPassword.status, 401);

  const unknownUser = await request(app)
    .post("/api/auth/login")
    .send({ email: uniqueEmail("nobody"), password: PASSWORD });
  assert.equal(unknownUser.status, 401);
  assert.equal(unknownUser.body.error.message, "Invalid email or password");

  for (let i = 0; i < 4; i += 1) {
    await request(app).post("/api/auth/login").send({ email: user.email, password: "wrong-password" });
  }
  const locked = await request(app)
    .post("/api/auth/login")
    .send({ email: user.email, password: PASSWORD });
  assert.equal(locked.status, 401);
  assert.match(locked.body.error.message, /locked/i);

  await prisma.user.update({
    where: { id: user.id },
    data: { lockedUntil: null, failedLoginCount: 0 },
  });
  const unlocked = await request(app)
    .post("/api/auth/login")
    .send({ email: user.email, password: PASSWORD });
  assert.equal(unlocked.status, 200);
});

test("GET /api/auth/me requires a live session and reports permissions", async () => {
  const user = await createUser(prisma, {
    email: uniqueEmail("me"),
    role: "VIEWER",
  });
  const token = await tokenFor(app, user);

  const anonymous = await request(app).get("/api/auth/me");
  assert.equal(anonymous.status, 401);

  const forged = await request(app).get("/api/auth/me").set("Authorization", "Bearer not-a-token");
  assert.equal(forged.status, 401);

  const authorized = await request(app)
    .get("/api/auth/me")
    .set("Authorization", `Bearer ${token}`);
  assert.equal(authorized.status, 200);
  assert.equal(authorized.body.user.email, user.email);
  assert.equal(authorized.body.user.role, "VIEWER");
  assert.ok(Array.isArray(authorized.body.permissions));

  // The versioned alias serves the same surface.
  const aliased = await request(app)
    .get("/api/v1/auth/me")
    .set("Authorization", `Bearer ${token}`);
  assert.equal(aliased.status, 200);
});

test("deactivating a user invalidates their access token immediately", async () => {
  const user = await createUser(prisma, { email: uniqueEmail("inactive") });
  const token = await tokenFor(app, user);

  await prisma.user.update({ where: { id: user.id }, data: { isActive: false } });
  const res = await request(app).get("/api/auth/me").set("Authorization", `Bearer ${token}`);
  assert.equal(res.status, 401);
});

test("refresh rotates the refresh token in the cookie and detects reuse", async () => {
  const user = await createUser(prisma, { email: uniqueEmail("rotate") });
  const loggedIn = await loginAs(app, user);
  const oldPair = cookiePair(loggedIn);

  const rotated = await request(app).post("/api/auth/refresh").set("Cookie", oldPair);
  assert.equal(rotated.status, 200);
  assert.ok(rotated.body.accessToken);
  assert.equal(rotated.body.refreshToken, undefined);

  const newPair = cookiePair(rotated);
  assert.ok(newPair);
  assert.notEqual(newPair, oldPair);

  const reuse = await request(app).post("/api/auth/refresh").set("Cookie", oldPair);
  assert.equal(reuse.status, 401);
  assert.match(reuse.body.error.message, /reuse/i);

  const revoked = await request(app).post("/api/auth/refresh").set("Cookie", newPair);
  assert.equal(revoked.status, 401);

  const missing = await request(app).post("/api/auth/refresh").send({});
  assert.equal(missing.status, 400);
});

test("refresh also accepts a refresh token from the request body", async () => {
  const user = await createUser(prisma, { email: uniqueEmail("fallback") });
  const loggedIn = await loginAs(app, user);
  const value = cookieValue(cookiePair(loggedIn));

  const rotated = await request(app).post("/api/auth/refresh").send({ refreshToken: value });
  assert.equal(rotated.status, 200);
  assert.ok(rotated.body.accessToken);
  assert.notEqual(cookieValue(cookiePair(rotated)), value);
});

test("logout revokes the refresh token and clears the cookie", async () => {
  const user = await createUser(prisma, { email: uniqueEmail("logout") });
  const loggedIn = await loginAs(app, user);
  const pair = cookiePair(loggedIn);

  const loggedOut = await request(app).post("/api/auth/logout").set("Cookie", pair);
  assert.equal(loggedOut.status, 204);
  const cleared = refreshCookie(loggedOut);
  assert.ok(cleared, "expected a clearing Set-Cookie");
  assert.match(cleared, /refreshToken=;/);
  assert.match(cleared, /Expires=/);

  const afterLogout = await request(app).post("/api/auth/refresh").set("Cookie", pair);
  assert.equal(afterLogout.status, 401);

  const again = await request(app).post("/api/auth/logout").set("Cookie", pair);
  assert.equal(again.status, 204);
});

test("logout-all bumps tokenVersion and revokes every session", async () => {
  const user = await createUser(prisma, { email: uniqueEmail("logout-all") });
  const loggedIn = await loginAs(app, user);
  const first = await request(app).post("/api/auth/logout-all").set("Authorization", `Bearer ${loggedIn.body.accessToken}`);
  assert.equal(first.status, 200);
  assert.equal(first.body.tokenVersion, 1);

  const stale = await request(app).get("/api/auth/me").set("Authorization", `Bearer ${loggedIn.body.accessToken}`);
  assert.equal(stale.status, 401);

  const refresh = await request(app).post("/api/auth/refresh").set("Cookie", cookiePair(loggedIn));
  assert.equal(refresh.status, 401);
});

test("passwords are stored hashed, never in plain text", async () => {
  const user = await createUser(prisma, { email: uniqueEmail("hash") });
  const stored = await prisma.user.findUnique({ where: { id: user.id } });
  assert.ok(stored);
  assert.notEqual(stored.passwordHash, PASSWORD);
  assert.match(stored.passwordHash, /^\$2[aby]\$/);
});

test("password reset rotates the hash and revokes all sessions", async () => {
  const user = await createUser(prisma, { email: uniqueEmail("reset") });
  const loggedIn = await loginAs(app, user);

  const unknown = await request(app)
    .post("/api/auth/forgot-password")
    .send({ email: uniqueEmail("missing") });
  assert.equal(unknown.status, 202);

  // The API never leaks the token, so issue one through the service.
  const { forgotPassword } = await import("../src/auth/service.js");
  const issued = await forgotPassword(user.email);
  assert.ok(issued?.token);

  const reset = await request(app)
    .post("/api/auth/reset-password")
    .send({ token: issued.token, password: "brand-new-pass-1" });
  assert.equal(reset.status, 200);

  const stale = await request(app)
    .get("/api/auth/me")
    .set("Authorization", `Bearer ${loggedIn.body.accessToken}`);
  assert.equal(stale.status, 401);

  const oldLogin = await request(app)
    .post("/api/auth/login")
    .send({ email: user.email, password: PASSWORD });
  assert.equal(oldLogin.status, 401);

  const newLogin = await request(app)
    .post("/api/auth/login")
    .send({ email: user.email, password: "brand-new-pass-1" });
  assert.equal(newLogin.status, 200);

  const replay = await request(app)
    .post("/api/auth/reset-password")
    .send({ token: issued.token, password: "another-pass-1" });
  assert.equal(replay.status, 400);
});

test("access requests are reviewed by an admin and turned into invites", async () => {
  const email = uniqueEmail("request");
  const requestRes = await request(app)
    .post("/api/auth/request-access")
    .send({ email, firstName: "Rui", lastName: "Lopes", reason: "New author" });
  assert.equal(requestRes.status, 202);
  assert.equal(requestRes.body.status, "PENDING");

  const list = await request(app)
    .get("/api/auth/access-requests")
    .set("Authorization", `Bearer ${admin.token}`);
  assert.equal(list.status, 200);
  const pending = list.body.data.find((item) => item.email === email);
  assert.ok(pending, "expected the access request to be listed");

  const approved = await request(app)
    .post(`/api/auth/access-requests/${pending.id}/approve`)
    .set("Authorization", `Bearer ${admin.token}`)
    .send({ role: "VIEWER" });
  assert.equal(approved.status, 201);
  assert.equal(approved.body.invite.email, email);
  assert.equal(approved.body.invite.role, "VIEWER");

  const accepted = await request(app)
    .post("/api/auth/accept-invite")
    .send({ token: approved.body.token, password: PASSWORD });
  assert.equal(accepted.status, 201);
  assert.equal(accepted.body.user.email, email);
  assert.equal(accepted.body.user.role, "VIEWER");

  const reviewed = await prisma.accessRequest.findUnique({ where: { id: pending.id } });
  assert.equal(reviewed.status, "APPROVED");
});

test("a viewer cannot access admin surfaces", async () => {
  const viewer = await createUser(prisma, {
    email: uniqueEmail("viewer"),
    role: "VIEWER",
  });
  viewer.token = await tokenFor(app, viewer);

  const adminSurface = await request(app)
    .get("/api/users")
    .set("Authorization", `Bearer ${viewer.token}`);
  assert.equal(adminSurface.status, 403);
});
