import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import request from "supertest";
import {
  PASSWORD,
  createUser,
  loginAs,
  uniqueEmail,
} from "./helpers/auth.js";

let app;
let prisma;
let stopDatabase;
let users = {};
let tokens = {};

const MUTATING = new Set(["POST", "PUT", "PATCH", "DELETE"]);

before(async () => {
  const { startTestDatabase } = await import("./helpers/db.js");
  const database = await startTestDatabase();
  stopDatabase = database.stop;

  const appModule = await import("../src/app.js");
  const prismaModule = await import("../src/prisma.js");
  const authz = await import("../src/authz/roles.js");
  app = appModule.default();
  prisma = prismaModule.prisma;

  for (const role of ["ADMIN", "MANAGER", "VIEWER"]) {
    users[role] = await createUser(prisma, {
      email: uniqueEmail(role.toLowerCase()),
      role,
    });
    const login = await loginAs(app, users[role]);
    tokens[role] = login.body.accessToken;
  }
});

after(async () => {
  await prisma?.$disconnect();
  await stopDatabase?.();
});

const call = (method, path, role, body = {}) =>
  request(app)[method](path)
    .set("Authorization", `Bearer ${tokens[role]}`)
    .send(body);

test("the permission bundles match the documented role intent", async () => {
  const { permissionsForRole, SECURITY_ROLES } = await import("../src/authz/roles.js");
  const ALL_PERMISSIONS = new Set();
  for (const role of SECURITY_ROLES) {
    for (const p of permissionsForRole(role)) {
      ALL_PERMISSIONS.add(p);
    }
  }
  assert.deepEqual([...permissionsForRole("ADMIN")].sort(), [...ALL_PERMISSIONS].sort());
  for (const role of ["MANAGER", "VIEWER"]) {
    assert.ok(permissionsForRole(role).length > 0, `${role} needs permissions`);
    assert.equal(
      permissionsForRole(role).every((permission) => ALL_PERMISSIONS.has(permission)),
      true,
      `${role} has an unknown permission`,
    );
  }
  assert.equal(permissionsForRole("VIEWER").every((p) => p.endsWith(":read")), true);
});

test("mutating admin routes all declare an explicit permission", async () => {
  const [{ usersRouter }, { auditRouter }] = await Promise.all([
    import("../src/users/router.js"),
    import("../src/audit/router.js"),
  ]);

  function permissionsOf(router) {
    return (router.stack ?? [])
      .filter((layer) => layer.route)
      .flatMap((layer) =>
        layer.route.stack
          .map((entry) => entry.handle.permission)
          .filter(Boolean),
      );
  }

  const usersRoutes = (usersRouter.stack ?? []).filter((layer) => layer.route);
  for (const layer of usersRoutes) {
    const mutating = Object.keys(layer.route.methods).some((method) =>
      MUTATING.has(method.toUpperCase()),
    );
    if (!mutating) continue;
    const permissions = layer.route.stack
      .map((entry) => entry.handle.permission)
      .filter(Boolean);
    assert.ok(permissions.length > 0, `users route ${layer.route.path} lacks a permission`);
  }
  assert.ok(permissionsOf(auditRouter).length > 0);
});

test("user and audit administration is restricted to admin and managers", async () => {
  for (const role of ["ADMIN", "MANAGER"]) {
    assert.equal((await call("get", "/api/users", role)).status, 200);
    assert.equal((await call("get", "/api/audit", role)).status, 200);
  }
  assert.equal((await call("get", "/api/users", "VIEWER")).status, 403);
  assert.equal((await call("get", "/api/audit", "VIEWER")).status, 403);
});

test("administration stats are restricted to admins", async () => {
  const res = await call("get", "/api/admin/stats", "ADMIN");
  assert.equal(res.status, 200);
  assert.equal(res.body.users.total, 3);
  assert.equal(res.body.users.byRole.ADMIN, 1);
  assert.equal(res.body.posts.total, 0);

  assert.equal((await call("get", "/api/admin/stats", "MANAGER")).status, 403);
  assert.equal((await call("get", "/api/admin/stats", "VIEWER")).status, 403);
});

test("anonymous requests are rejected before permission checks", async () => {
  const res = await request(app).post("/api/users").send({});
  assert.equal(res.status, 401);

  const unknown = await request(app)
    .post("/api/does-not-exist")
    .set("Authorization", `Bearer ${tokens.ADMIN}`)
    .send({});
  assert.equal(unknown.status, 404);
});
