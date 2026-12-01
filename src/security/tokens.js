import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';

/** 256 bits of randomness, URL-safe. Used for session ids, CSRF tokens and emailed links. */
export const randomToken = () => randomBytes(32).toString('base64url');

/** Tokens are stored hashed, so a database leak does not hand out working sessions or reset links. */
export const hashToken = (token) => createHash('sha256').update(token).digest('hex');

export function safeEqual(a, b) {
  const x = Buffer.from(String(a ?? ''));
  const y = Buffer.from(String(b ?? ''));
  return x.length === y.length && timingSafeEqual(x, y);
}
