import { Router } from 'express';
import { DEMO_PASSWORD, DEMO_USERS } from '../../db/seed.js';
import { publicUser } from '../../services/auth.js';
import { clientInfo, requireAuth } from '../middleware.js';
import * as s from '../schemas.js';

export function authRoutes({ auth, google, config, cookie }) {
  const router = Router();
  const demo = config.seedDemo
    ? { password: DEMO_PASSWORD, users: DEMO_USERS.map(({ name, email }) => ({ name, email })) }
    : null;

  // What the client needs to boot: who is signed in, the CSRF token, and which sign-in options exist.
  router.get('/session', (req, res) => {
    res.json({
      user: req.user ? publicUser(req.user) : null,
      csrfToken: req.session?.csrfToken ?? null,
      demo,
      googleEnabled: Boolean(config.google),
      collabEnabled: Boolean(config.collab),
    });
  });

  // ---- Continue with Google ----
  if (config.google) {
    // Ties a Google sign-in to the browser that started it. Lax so it is sent on Google's redirect back.
    const stateCookie = config.isProd ? '__Host-draftboard_oauth' : 'draftboard_oauth';
    const stateCookieOptions = { httpOnly: true, sameSite: 'lax', secure: config.isProd, path: '/' };
    const originOf = (req) => `${req.protocol}://${req.get('host')}`;

    router.get('/auth/google/start', s.validate({ query: s.googleStart }), async (req, res) => {
      const { url, state } = await google.start({
        returnTo: req.valid.query.returnTo,
        origin: originOf(req),
        ip: clientInfo(req).ip,
      });
      res.cookie(stateCookie, state, { ...stateCookieOptions, maxAge: 10 * 60 * 1000 });
      res.redirect(302, url);
    });

    router.get('/auth/google/callback', s.validate({ query: s.googleCallback }), async (req, res) => {
      const { code, state, error } = req.valid.query;
      res.clearCookie(stateCookie, stateCookieOptions);
      // The person pressed Cancel at Google: back to sign-in, no error message.
      if (error === 'access_denied') return res.redirect(302, '/#/login');
      try {
        const result = await google.finish({
          code,
          state,
          stateCookie: req.cookies?.[stateCookie],
          origin: originOf(req),
          client: clientInfo(req),
        });
        // A fresh session for this sign-in, so a pre-set cookie can never be promoted.
        if (req.session) await auth.logout(req.session.id);
        cookie.set(res, result.token);
        res.redirect(302, `/${result.returnTo}`);
      } catch (err) {
        req.log.warn('google_sign_in_failed', { code: err.code, errorMessage: err.message });
        res.redirect(302, '/#/login?error=google');
      }
    });
  }

  router.post('/auth/register', s.validate({ body: s.register }), async (req, res) => {
    const { user, token, csrfToken } = await auth.register(req.valid.body, clientInfo(req));
    cookie.set(res, token);
    res.status(201).json({ user: publicUser(user), csrfToken });
  });

  router.post('/auth/login', s.validate({ body: s.login }), async (req, res) => {
    const { user, token, csrfToken } = await auth.login(req.valid.body, clientInfo(req));
    // A fresh session id on every sign-in, so a pre-set cookie can never be promoted (session fixation).
    // The old session is only ended once the new credentials have been accepted.
    if (req.session) await auth.logout(req.session.id);
    cookie.set(res, token);
    res.json({ user: publicUser(user), csrfToken });
  });

  router.post('/auth/logout', async (req, res) => {
    if (req.session) await auth.logout(req.session.id);
    cookie.clear(res);
    res.json({ ok: true });
  });

  router.post('/auth/password-reset/request', s.validate({ body: s.resetRequest }), async (req, res) => {
    await auth.requestPasswordReset(req.valid.body, clientInfo(req));
    res.status(202).json({ ok: true });
  });

  router.post('/auth/password-reset/confirm', s.validate({ body: s.resetConfirm }), async (req, res) => {
    await auth.confirmPasswordReset(req.valid.body);
    cookie.clear(res);
    res.json({ ok: true });
  });

  router.post('/auth/verify-email', s.validate({ body: s.verifyEmail }), async (req, res) => {
    await auth.verifyEmail(req.valid.body);
    res.json({ ok: true });
  });

  // ---- account (signed-in user) ----
  const account = Router();
  account.use(requireAuth);

  account.get('/', (req, res) => res.json({ user: publicUser(req.user) }));

  account.patch('/', s.validate({ body: s.updateProfile }), async (req, res) => {
    res.json({ user: publicUser(await auth.updateProfile(req.user.id, req.valid.body)) });
  });

  account.post('/password', s.validate({ body: s.changePassword }), async (req, res) => {
    await auth.changePassword(req.user, req.session.id, req.valid.body);
    res.json({ ok: true });
  });

  account.post('/verification', async (req, res) => {
    await auth.resendVerification(req.user);
    res.status(202).json({ ok: true });
  });

  account.get('/sessions', async (req, res) => {
    res.json({ sessions: await auth.listSessions(req.user.id, req.session.id) });
  });

  account.post('/sessions/revoke-others', async (req, res) => {
    await auth.revokeOtherSessions(req.user.id, req.session.id);
    res.json({ ok: true });
  });

  account.delete('/sessions/:sessionId', s.validate({ params: s.sessionParam }), async (req, res) => {
    await auth.revokeSession(req.user.id, req.valid.params.sessionId);
    res.json({ ok: true });
  });

  account.delete('/', s.validate({ body: s.deleteAccount }), async (req, res) => {
    await auth.deleteAccount(req.user, req.valid.body);
    cookie.clear(res);
    res.json({ ok: true });
  });

  router.use('/account', account);
  return router;
}
