import { randomBytes, scrypt, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';

const scryptAsync = promisify(scrypt);
const KEY_BYTES = 32;
const MAX_MEM = 256 * 1024 * 1024;

// Stored format: scrypt$N$r$p$salt$hash (base64url). The parameters travel with the hash, so the
// cost can be raised later and old hashes are upgraded the next time the user signs in.
export async function hashPassword(password, params) {
  const salt = randomBytes(16);
  const key = await scryptAsync(password.normalize('NFKC'), salt, KEY_BYTES, { ...params, maxmem: MAX_MEM });
  return ['scrypt', params.N, params.r, params.p, salt.toString('base64url'), key.toString('base64url')].join('$');
}

export async function verifyPassword(password, stored) {
  try {
    if (stored.startsWith('scrypt$')) {
      const [, N, r, p, salt, hash] = stored.split('$');
      const expected = Buffer.from(hash, 'base64url');
      const actual = await scryptAsync(password.normalize('NFKC'), Buffer.from(salt, 'base64url'), expected.length, {
        N: Number(N),
        r: Number(r),
        p: Number(p),
        maxmem: MAX_MEM,
      });
      return timingSafeEqual(actual, expected);
    }
    // Legacy format from the first release: "<hex salt>:<hex hash>", scrypt with Node defaults.
    const [salt, hash] = stored.split(':');
    const expected = Buffer.from(hash, 'hex');
    const actual = await scryptAsync(password, salt, expected.length);
    return expected.length > 0 && timingSafeEqual(actual, expected);
  } catch {
    return false;
  }
}

export function needsRehash(stored, params) {
  return !stored.startsWith(`scrypt$${params.N}$${params.r}$${params.p}$`);
}
