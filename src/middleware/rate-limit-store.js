import { prisma } from "../prisma.js";

/**
 * Shared rate-limit counter store.
 *
 * The default express-rate-limit MemoryStore only works inside one process,
 * so limits are defeated as soon as the API runs on more than one replica.
 * This store keeps counters in Postgres so every instance sees the same count.
 *
 * The table is intentionally tiny: one row per active key, reset lazily on
 * increment and swept opportunistically.
 */
export class PostgresRateLimitStore {
  localKeys = false;

  init(options) {
    this.windowMs = options.windowMs;
  }

  async increment(key) {
    const windowMs = this.windowMs ?? 60_000;
    const rows = await prisma.$queryRaw`
      INSERT INTO rate_limit_counters (key, total_hits, reset_at)
      VALUES (${key}, 1, now() + (${windowMs} * interval '1 millisecond'))
      ON CONFLICT (key) DO UPDATE SET
        total_hits = CASE
          WHEN rate_limit_counters.reset_at <= now() THEN 1
          ELSE rate_limit_counters.total_hits + 1
        END,
        reset_at = CASE
          WHEN rate_limit_counters.reset_at <= now()
          THEN now() + (${windowMs} * interval '1 millisecond')
          ELSE rate_limit_counters.reset_at
        END
      RETURNING total_hits, reset_at
    `;
    // Opportunistic cleanup; keeps the table bounded without a cron job.
    if (Math.random() < 0.01) {
      prisma
        .$executeRaw`DELETE FROM rate_limit_counters WHERE reset_at < now() - interval '1 hour'`
        .catch(() => {});
    }
    const row = rows[0];
    return { totalHits: Number(row.total_hits), resetTime: row.reset_at };
  }

  async decrement(key) {
    await prisma.$executeRaw`
      UPDATE rate_limit_counters
      SET total_hits = GREATEST(total_hits - 1, 0)
      WHERE key = ${key} AND reset_at > now()
    `;
  }

  async resetKey(key) {
    await prisma.$executeRaw`DELETE FROM rate_limit_counters WHERE key = ${key}`;
  }
}
