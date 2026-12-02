import { createHash } from 'node:crypto';
import { nowIso } from '../db/index.js';
import { fail } from '../http/errors.js';
import { hashToken, randomToken, safeEqual } from '../security/tokens.js';

const AUTHORIZE_URL = 'https://accounts.google.com/o/oauth2/v2/auth';
const TOKEN_URL = 'https://oauth2.googleapis.com/token';
const ISSUERS = new Set(['https://accounts.google.com', 'accounts.google.com']);
const STATE_TTL_MS = 10 * 60 * 1000;
// Only in-app routes may be returned to after sign-in, so the flow cannot be used as an open redirect.
const SAFE_RETURN = /^#\/(d\/[\w-]{1,64}|docs(\/[a-z]+)?|settings)$/;

export const safeReturnTo = (value) => (value && SAFE_RETURN.test(value) ? value : '#/docs');

const base64url = (buffer) => buffer.toString('base64url');

function decodeJwtPayload(jwt) {
  const part = typeof jwt === 'string' ? jwt.split('.')[1] : undefined;
  if (!part) fail(400, 'google_failed', 'Google did not return an identity token');
  try {
    return JSON.parse(Buffer.from(part, 'base64url').toString('utf8'));
  } catch {
    fail(400, 'google_failed', 'Google returned an unreadable identity token');
  }
}

/**
 * "Continue with Google": OpenID Connect authorization code flow with PKCE, done on the server.
 *
 * - state: random, stored hashed for 10 minutes, single use, and bound to the browser through a
 *   cookie, so a sign-in started by someone else cannot be completed in this browser (login CSRF).
 * - PKCE: the code is useless without the verifier, which never leaves the server.
 * - nonce: ties the identity token to this sign-in attempt.
 * - The identity token comes straight from Google's token endpoint over TLS, so its claims are
 *   checked but its signature is not (OpenID Connect Core 1.0, section 3.1.3.7). Google's access
 *   token is not used or stored: only the verified email, name and account id are kept.
 */
export function createGoogleAuth({ db, config, auth, limiter, logger, fetchImpl = fetch }) {
  const { clientId, clientSecret } = config.google;

  return {
    redirectUri: (origin) => `${config.appUrl || origin}/api/auth/google/callback`,

    async start({ returnTo, origin, ip }) {
      await limiter.enforce(`google:ip:${ip}`, config.limits.googlePerIp);
      const state = randomToken();
      const nonce = randomToken();
      const verifier = randomToken();
      await db.execute({
        sql: 'INSERT INTO oauth_states (state_hash, code_verifier, nonce, return_to, expires_at) VALUES (?, ?, ?, ?, ?)',
        args: [
          hashToken(state),
          verifier,
          nonce,
          safeReturnTo(returnTo),
          new Date(Date.now() + STATE_TTL_MS).toISOString(),
        ],
      });
      const params = new URLSearchParams({
        client_id: clientId,
        redirect_uri: this.redirectUri(origin),
        response_type: 'code',
        scope: 'openid email profile',
        state,
        nonce,
        code_challenge: base64url(createHash('sha256').update(verifier).digest()),
        code_challenge_method: 'S256',
        prompt: 'select_account',
      });
      return { url: `${AUTHORIZE_URL}?${params}`, state };
    },

    async finish({ code, state, stateCookie, origin, client }) {
      if (!code || !state) fail(400, 'google_failed', 'Google sign-in was not completed');
      if (!safeEqual(state, stateCookie)) fail(400, 'google_failed', 'This sign-in was started in a different browser');

      const { rows } = await db.execute({
        sql: 'DELETE FROM oauth_states WHERE state_hash = ? AND expires_at > ? RETURNING code_verifier, nonce, return_to',
        args: [hashToken(state), nowIso()],
      });
      const pending = rows[0];
      if (!pending) fail(400, 'google_failed', 'This sign-in link has expired or was already used');

      let response;
      try {
        response = await fetchImpl(TOKEN_URL, {
          method: 'POST',
          headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
          body: new URLSearchParams({
            code,
            client_id: clientId,
            client_secret: clientSecret,
            redirect_uri: this.redirectUri(origin),
            grant_type: 'authorization_code',
            code_verifier: pending.code_verifier,
          }),
          signal: AbortSignal.timeout(8000),
        });
      } catch (err) {
        logger.error('google_token_request_failed', { errorMessage: err.message });
        fail(502, 'google_failed', 'Could not reach Google');
      }
      const body = await response.json().catch(() => ({}));
      if (!response.ok) {
        logger.warn('google_token_rejected', { status: response.status, error: body.error });
        fail(400, 'google_failed', 'Google did not accept the sign-in');
      }

      const claims = decodeJwtPayload(body.id_token);
      const problem =
        (!ISSUERS.has(claims.iss) && 'issuer') ||
        (claims.aud !== clientId && 'audience') ||
        (!(claims.exp * 1000 > Date.now()) && 'expired') ||
        (!safeEqual(claims.nonce, pending.nonce) && 'nonce') ||
        (claims.email_verified !== true && 'email_not_verified') ||
        ((!claims.sub || !claims.email) && 'missing_claims');
      if (problem) {
        logger.warn('google_token_invalid', { reason: problem });
        fail(400, 'google_failed', 'Google sign-in could not be verified');
      }

      const result = await auth.signInWithGoogle(
        { sub: String(claims.sub), email: String(claims.email).trim().toLowerCase(), name: claims.name },
        client,
      );
      return { ...result, returnTo: pending.return_to };
    },
  };
}
