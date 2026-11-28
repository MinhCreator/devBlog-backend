import assert from "node:assert/strict";
import { test } from "node:test";
import express from "express";
import request from "supertest";

// Opt back into real limiting (shared tiers bypass NODE_ENV=test otherwise).
process.env.RATE_LIMIT_TESTING = "1";
const { rate_limit } = await import("../src/middleware/rate-limiting.js");

function buildApp(mountPath, limiter, fakeSub) {
  const app = express();
  app.use(express.json());
  const chain =
    fakeSub !== undefined
      ? [
          (req, _res, next) => {
            req.auth = { sub: fakeSub(req) };
            next();
          },
          limiter,
        ]
      : [limiter];
  app.get(mountPath, ...chain, (_req, res) => res.json({ ok: true }));
  return app;
}

test("burst over max returns 429 JSON with TOO_MANY_REQUESTS", async () => {
  const app = buildApp("/ping", rate_limit(1, 3, undefined));
  for (let i = 0; i < 3; i++) {
    const ok = await request(app).get("/ping");
    assert.equal(ok.status, 200);
  }
  const limited = await request(app).get("/ping");
  assert.equal(limited.status, 429);
  assert.equal(limited.body.error.code, "TOO_MANY_REQUESTS");
  assert.ok(limited.body.error.message);
  assert.ok(
    limited.headers["ratelimit"] ||
      limited.headers["ratelimit-limit"] ||
      limited.headers["x-ratelimit-limit"],
    "expected standard rate-limit headers",
  );
});

test("health path is never limited", async () => {
  const app = buildApp("/health", rate_limit(1, 1, undefined));
  for (let i = 0; i < 5; i++) {
    const res = await request(app).get("/health");
    assert.equal(res.status, 200);
  }
});

test("authenticated users get independent buckets", async () => {
  const byHeader = (req) => req.headers["x-test-user"] || "anon";
  const app = buildApp("/who", rate_limit(1, 2, undefined), byHeader);
  for (let i = 0; i < 2; i++) {
    assert.equal((await request(app).get("/who").set("x-test-user", "u1")).status, 200);
  }
  assert.equal((await request(app).get("/who").set("x-test-user", "u1")).status, 429);
  // A different user on the same IP is unaffected.
  assert.equal((await request(app).get("/who").set("x-test-user", "u2")).status, 200);
});

test("invalid window/max fall back to safe defaults instead of NaN", async () => {
  const app = buildApp("/ping", rate_limit(undefined, undefined));
  const res = await request(app).get("/ping");
  assert.equal(res.status, 200);
  const header =
    res.headers["ratelimit"] ||
    res.headers["ratelimit-limit"] ||
    res.headers["x-ratelimit-limit"] ||
    "";
  const limit = Number(/"?(\d+)-in-/i.exec(header)?.[1] ?? header);
  assert.equal(limit, 100);
});
