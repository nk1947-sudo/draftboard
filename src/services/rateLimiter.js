import { fail } from '../http/errors.js';

/**
 * Fixed-window rate limiter backed by the database, so limits hold across serverless instances
 * (an in-memory counter would reset on every cold start and differ per instance).
 */
export function createRateLimiter(db) {
  async function hit(key, { limit, windowSec }) {
    const now = Math.floor(Date.now() / 1000);
    // One atomic upsert: start a new window if the old one has expired, otherwise count this hit.
    const { rows } = await db.execute({
      sql: `INSERT INTO rate_limits (key, count, window_start) VALUES (:key, 1, :now)
            ON CONFLICT (key) DO UPDATE SET
              count = CASE WHEN :now - window_start >= :window THEN 1 ELSE count + 1 END,
              window_start = CASE WHEN :now - window_start >= :window THEN :now ELSE window_start END
            RETURNING count, window_start`,
      args: { key, now, window: windowSec },
    });
    const { count, window_start: windowStart } = rows[0];
    return { allowed: count <= limit, retryAfter: Math.max(1, windowStart + windowSec - now) };
  }

  return {
    hit,
    /** Counts a hit and throws 429 when the limit is exceeded. */
    async enforce(key, rule, message = 'Too many attempts. Please wait and try again.') {
      const result = await hit(key, rule);
      if (!result.allowed) fail(429, 'rate_limited', message, { retryAfter: result.retryAfter });
    },
    reset: (key) => db.execute({ sql: 'DELETE FROM rate_limits WHERE key = ?', args: [key] }),
  };
}
