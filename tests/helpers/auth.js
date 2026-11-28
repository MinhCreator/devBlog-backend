import bcrypt from "bcryptjs";
import request from "supertest";

export const PASSWORD = "secret-pass-1";

let sequence = 0;

export function uniqueEmail(label = "user") {
  sequence += 1;
  return `${label}-${Date.now()}-${process.pid}-${sequence}@devblog.test`;
}

/**
 * Insert an account directly. Registration is invite-only, so tests bootstrap
 * their own fixtures instead of going through /auth/register.
 */
export async function createUser(
  prisma,
  {
    email = uniqueEmail("user"),
    password = PASSWORD,
    role = "VIEWER",
    firstName = null,
    lastName = null,
    isActive = true,
  } = {},
) {
  const user = await prisma.user.create({
    data: {
      email,
      passwordHash: await bcrypt.hash(password, 4),
      firstName,
      lastName,
      role,
      isActive,
    },
  });
  return { ...user, email, password };
}

export async function loginAs(app, user, { expectStatus = 200 } = {}) {
  const res = await request(app)
    .post("/api/auth/login")
    .send({ email: user.email, password: user.password });
  if (res.status !== expectStatus) {
    throw new Error(
      `login failed for ${user.email}: expected ${expectStatus}, got ${res.status} ${JSON.stringify(res.body)}`,
    );
  }
  return res;
}

export async function tokenFor(app, user) {
  const res = await loginAs(app, user);
  return res.body.accessToken;
}

/**
 * Create a user and return it with a ready-to-use access token.
 */
export async function userWithToken(app, prisma, options = {}) {
  const user = await createUser(prisma, options);
  user.token = await tokenFor(app, user);
  return user;
}

export function bearer(token) {
  return { Authorization: `Bearer ${token}` };
}
