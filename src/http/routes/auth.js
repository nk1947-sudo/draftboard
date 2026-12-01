import { Router } from 'express';
import { DEMO_PASSWORD, DEMO_USERS } from '../../db/seed.js';
import { publicUser } from '../../services/auth.js';
import { clientInfo, requireAuth } from '../middleware.js';
import * as s from '../schemas.js';

export function authRoutes({ auth, config, cookie }) {
  const router = Router();
  const demo = config.seedDemo
    ? { password: DEMO_PASSWORD, users: DEMO_USERS.map(({ name, email }) => ({ name, email })) }
    : null;

  // What the client needs to boot: who is signed in, the CSRF token, and whether demo sign-in is on.
  router.get('/session', (req, res) => {
    res.json({
      user: req.user ? publicUser(req.user) : null,
      csrfToken: req.session?.csrfToken ?? null,
      demo,
    });
  });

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
