import { randomUUID } from 'node:crypto';
import { safeEqual } from '../security/tokens.js';
import { fail } from './errors.js';

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

/**
 * Gives every request an id (reusing a well-formed inbound X-Request-Id), a logger bound to it,
 * and one structured access-log line when the response finishes. Bodies and query strings are
 * never logged: they can hold document content and tokens.
 */
export function requestContext(logger) {
  return (req, res, next) => {
    const inbound = req.get('x-request-id');
    req.id = inbound && /^[\w-]{8,64}$/.test(inbound) ? inbound : randomUUID();
    req.log = logger.child({ requestId: req.id });
    res.set('X-Request-Id', req.id);
    const started = process.hrtime.bigint();
    // Captured now: routers rewrite req.path while the request moves through them.
    const path = req.originalUrl.split('?')[0];
    res.on('finish', () => {
      if (!path.startsWith('/api/')) return;
      req.log.info('request', {
        method: req.method,
        route: routeLabel(path),
        status: res.statusCode,
        durationMs: Number((process.hrtime.bigint() - started) / 1_000_000n),
        userId: req.user?.id ?? null,
      });
    });
    next();
  };
}

/**
 * The request path with identifiers replaced, so logs group by endpoint and never carry ids,
 * numeric keys or email addresses: /api/documents/<uuid>/invitations/a@b.c -> .../:id/invitations/:email
 */
export const routeLabel = (path) =>
  path
    .replace(/\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}(?=\/|$)/gi, '/:id')
    .replace(/\/\d+(?=\/|$)/g, '/:n')
    .replace(/(\/invitations\/)[^/]+/, '$1:email');

export const clientInfo = (req) => ({ ip: req.ip || 'unknown', userAgent: req.get('user-agent') });

export function sessionCookie(config) {
  // The __Host- prefix makes browsers refuse the cookie unless it is Secure, host-only and Path=/.
  const name = config.isProd ? '__Host-draftboard_sid' : 'draftboard_sid';
  const options = { httpOnly: true, sameSite: 'lax', secure: config.isProd, path: '/' };
  return {
    name,
    set: (res, token) => res.cookie(name, token, { ...options, maxAge: config.sessionTtlMs }),
    clear: (res) => res.clearCookie(name, options),
  };
}

/** Attaches req.user and req.session when the request carries a valid session cookie. */
export function loadSession(auth, cookie) {
  return async (req, res, next) => {
    const resolved = await auth.resolveSession(req.cookies?.[cookie.name]);
    if (resolved) {
      req.user = resolved.user;
      req.session = resolved.session;
    }
    next();
  };
}

export function requireAuth(req, res, next) {
  if (!req.user) fail(401, 'unauthenticated', 'Please sign in');
  next();
}

/**
 * CSRF defence for every state-changing request, in two layers on top of SameSite=Lax cookies:
 * 1. Origin check: a browser request from another site is rejected outright.
 * 2. Synchroniser token: an authenticated request must echo the session's CSRF token in a header,
 *    which a cross-site page can neither read nor set.
 */
export function csrfProtection(req, res, next) {
  if (SAFE_METHODS.has(req.method)) return next();
  const origin = req.get('origin');
  if (origin) {
    let originHost = null;
    try {
      originHost = new URL(origin).host;
    } catch {
      // "null" or malformed: treated as cross-site below
    }
    if (originHost !== req.get('host')) fail(403, 'csrf_origin_mismatch', 'Cross-site request blocked');
  }
  if (req.get('sec-fetch-site') === 'cross-site') fail(403, 'csrf_origin_mismatch', 'Cross-site request blocked');
  if (req.session && !safeEqual(req.get('x-csrf-token'), req.session.csrfToken)) {
    fail(403, 'csrf_token_invalid', 'Your session token is missing or out of date. Reload the page and try again.');
  }
  next();
}
