import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import request from "supertest";
import { createUser, tokenFor, uniqueEmail } from "./helpers/auth.js";

let app;
let prisma;
let stub;
let stopDatabase;

// 16-byte PNG prefix (signature + IHDR) — enough for magic-byte sniffing.
const PNG = Buffer.from("89504e470d0a1a0a0000000d49484452", "hex");
const VALID_BODY = {
  purpose: "POST_COVER",
  contentType: "image/png",
  sizeBytes: PNG.length,
};

let owner; // user that uploads
let other; // user that must not touch owner's uploads
let admin; // ADMIN
let viewer; // VIEWER

async function registerUser(label, role = "VIEWER") {
  const user = await createUser(prisma, {
    email: uniqueEmail(label),
    password: "upload-pass-1",
    role,
  });
  user.token = await tokenFor(app, user);
  return user;
}

async function loginAs(user) {
  const res = await request(app)
    .post("/api/auth/login")
    .send({ email: user.email, password: user.password });
  assert.equal(res.status, 200, `login failed for ${user.email}`);
  return res.body.accessToken;
}

const presign = (body = VALID_BODY, token = owner?.token) =>
  request(app)
    .post("/api/uploads/images/presign")
    .set("Authorization", `Bearer ${token}`)
    .send(body);

const confirm = (id, token = owner?.token) =>
  request(app)
    .post(`/api/uploads/images/${id}/confirm`)
    .set("Authorization", `Bearer ${token}`);

const upload = (uploadUrl, body = PNG, contentType = "image/png") =>
  fetch(uploadUrl, { method: "PUT", headers: { "Content-Type": contentType }, body });

before(async () => {
  const { startR2Stub } = await import("./helpers/r2-stub.js");
  stub = await startR2Stub();

  // Must be set before the app modules (and config) are imported.
  process.env.R2_ENDPOINT = stub.endpoint;
  process.env.R2_ACCESS_KEY_ID = "test-access-key";
  process.env.R2_SECRET_ACCESS_KEY = "test-secret-key";
  process.env.R2_BUCKET_NAME = "devblog-test";

  const { startTestDatabase } = await import("./helpers/db.js");
  const database = await startTestDatabase();
  stopDatabase = database.stop;

  const appModule = await import("../src/app.js");
  const prismaModule = await import("../src/prisma.js");
  prisma = prismaModule.prisma;
  app = appModule.default();

  owner = await registerUser("upload-owner");
  other = await registerUser("upload-other");
  admin = await registerUser("upload-admin", "ADMIN");
  viewer = await registerUser("upload-viewer", "VIEWER");
});

after(async () => {
  await prisma?.$disconnect();
  await stopDatabase?.();
  await stub?.stop();
});

test("presign requires a bearer token and a write role", async () => {
  const anonymous = await request(app)
    .post("/api/uploads/images/presign")
    .send(VALID_BODY);
  assert.equal(anonymous.status, 401);

  const viewerRes = await presign(VALID_BODY, viewer.token);
  assert.equal(viewerRes.status, 403);
});

test("presign validates purpose, content type and declared size", async () => {
  const badPurpose = await presign({ ...VALID_BODY, purpose: "NOT_A_PURPOSE" });
  assert.equal(badPurpose.status, 400);
  assert.equal(badPurpose.body.error.code, "VALIDATION_ERROR");
  assert.equal(badPurpose.body.error.details[0].field, "purpose");

  const badType = await presign({ ...VALID_BODY, contentType: "text/plain" });
  assert.equal(badType.status, 400);
  assert.equal(badType.body.error.details[0].field, "contentType");

  const zeroSize = await presign({ ...VALID_BODY, sizeBytes: 0 });
  assert.equal(zeroSize.status, 400);
  assert.equal(zeroSize.body.error.details[0].field, "sizeBytes");

  const tooBig = await presign({ ...VALID_BODY, sizeBytes: 50 * 1024 * 1024 });
  assert.equal(tooBig.status, 413);
  assert.equal(tooBig.body.error.code, "PAYLOAD_TOO_LARGE");
});

test("presign → direct PUT → confirm completes the upload", async () => {
  const created = await presign();
  assert.equal(created.status, 201);
  assert.equal(created.body.status, "PENDING");
  assert.match(
    created.body.storagePath,
    /^devblog\/images\/post-cover\/\d{4}-\d{2}\/.+\.png$/,
  );
  assert.equal(created.body.headers["Content-Type"], "image/png");
  assert.match(created.body.uploadUrl, /X-Amz-Signature=/);
  assert.ok(created.body.expiresIn > 0);

  const row = await prisma.fileUpload.findUnique({ where: { id: created.body.id } });
  assert.equal(row.status, "PENDING");
  assert.equal(row.confirmedAt, null);

  const put = await upload(created.body.uploadUrl);
  assert.equal(put.status, 200);

  const confirmed = await confirm(created.body.id);
  assert.equal(confirmed.status, 200);
  assert.equal(confirmed.body.status, "COMPLETED");
  assert.equal(confirmed.body.sizeBytes, PNG.length);
  assert.ok(confirmed.body.confirmedAt);

  // Confirm is idempotent for retries.
  const again = await confirm(created.body.id);
  assert.equal(again.status, 200);
  assert.equal(again.body.status, "COMPLETED");

  // Reads redirect (302) to a short-lived signed URL.
  const content = await request(app)
    .get(`/api/uploads/images/${created.body.id}/content`)
    .set("Authorization", `Bearer ${owner.token}`);
  assert.equal(content.status, 302);
  assert.ok(content.headers.location.includes(created.body.storagePath));
  assert.match(content.headers.location, /X-Amz-Signature=/);
  assert.equal(content.headers["cache-control"], "no-store");

  // The list endpoint exposes the completed row.
  const list = await request(app)
    .get("/api/uploads/images?purpose=POST_COVER&status=COMPLETED")
    .set("Authorization", `Bearer ${owner.token}`);
  assert.equal(list.status, 200);
  assert.ok(list.body.data.some((item) => item.id === created.body.id));
});

test("confirm fails cleanly when nothing was uploaded", async () => {
  const created = await presign();
  assert.equal(created.status, 201);

  const notReady = await request(app)
    .get(`/api/uploads/images/${created.body.id}/content`)
    .set("Authorization", `Bearer ${owner.token}`);
  assert.equal(notReady.status, 409);
  assert.equal(notReady.body.error.code, "UPLOAD_NOT_READY");

  const confirmed = await confirm(created.body.id);
  assert.equal(confirmed.status, 409);
  assert.equal(confirmed.body.error.code, "UPLOAD_MISSING");

  const row = await prisma.fileUpload.findUnique({ where: { id: created.body.id } });
  assert.equal(row.status, "PENDING");
});

test("confirm rejects spoofed content (magic bytes must match)", async () => {
  const fake = Buffer.from("definitely not a png");
  const created = await presign({ ...VALID_BODY, sizeBytes: fake.length });
  assert.equal(created.status, 201);

  const put = await upload(created.body.uploadUrl, fake);
  assert.equal(put.status, 200);

  const confirmed = await confirm(created.body.id);
  assert.equal(confirmed.status, 400);
  assert.equal(confirmed.body.error.code, "VALIDATION_ERROR");
  assert.equal(confirmed.body.error.details[0].field, "file");

  const row = await prisma.fileUpload.findUnique({ where: { id: created.body.id } });
  assert.equal(row.status, "PENDING");
});

test("confirm rejects an upload whose size does not match the declared size", async () => {
  const created = await presign({ ...VALID_BODY, sizeBytes: PNG.length + 10 });
  const put = await upload(created.body.uploadUrl);
  assert.equal(put.status, 200);

  const confirmed = await confirm(created.body.id);
  assert.equal(confirmed.status, 400);
  assert.equal(confirmed.body.error.details[0].field, "file");
});

test("confirm is restricted to the uploader or an admin", async () => {
  const created = await presign();
  assert.equal(created.status, 201);

  const foreign = await confirm(created.body.id, other.token);
  assert.equal(foreign.status, 403);

  // The admin passes the ownership check (and fails later for a different
  // reason: the object was never uploaded).
  const asAdmin = await confirm(created.body.id, admin.token);
  assert.equal(asAdmin.status, 409);

  const anonymous = await request(app).post(
    `/api/uploads/images/${created.body.id}/confirm`,
  );
  assert.equal(anonymous.status, 401);
});

test("expired pending uploads are rejected and their objects deleted", async () => {
  const created = await presign();
  const put = await upload(created.body.uploadUrl);
  assert.equal(put.status, 200);

  await prisma.fileUpload.update({
    where: { id: created.body.id },
    data: { expiresAt: new Date(Date.now() - 60_000) },
  });

  const confirmed = await confirm(created.body.id);
  assert.equal(confirmed.status, 410);
  assert.equal(confirmed.body.error.code, "UPLOAD_EXPIRED");

  const row = await prisma.fileUpload.findUnique({ where: { id: created.body.id } });
  assert.equal(row.status, "EXPIRED");
  assert.equal(stub.objects.has(created.body.storagePath), false);
});

test("presign sweeps expired PENDING rows and their objects", async () => {
  const storagePath = "devblog/images/post-cover/2020-01/sweep-me.png";
  stub.objects.set(storagePath, { body: PNG, contentType: "image/png" });
  const stale = await prisma.fileUpload.create({
    data: {
      uploadedById: owner.id,
      purpose: "POST_COVER",
      mime: "image/png",
      sizeBytes: PNG.length,
      storagePath,
      status: "PENDING",
      expiresAt: new Date(Date.now() - 60_000),
    },
  });

  const created = await presign();
  assert.equal(created.status, 201);

  const swept = await prisma.fileUpload.findUnique({ where: { id: stale.id } });
  assert.equal(swept.status, "EXPIRED");
  assert.equal(stub.objects.has(storagePath), false);
});

test("delete removes the object (uploader or admin only) and marks the row FAILED", async () => {
  const created = await presign();
  await upload(created.body.uploadUrl);
  const confirmed = await confirm(created.body.id);
  assert.equal(confirmed.status, 200);

  const foreign = await request(app)
    .delete(`/api/uploads/images/${created.body.id}`)
    .set("Authorization", `Bearer ${other.token}`);
  assert.equal(foreign.status, 403);

  const deleted = await request(app)
    .delete(`/api/uploads/images/${created.body.id}`)
    .set("Authorization", `Bearer ${owner.token}`);
  assert.equal(deleted.status, 204);

  const row = await prisma.fileUpload.findUnique({ where: { id: created.body.id } });
  assert.equal(row.status, "FAILED");
  assert.equal(stub.objects.has(created.body.storagePath), false);
});
