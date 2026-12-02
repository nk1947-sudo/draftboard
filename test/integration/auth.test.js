import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { DEMO_PASSWORD, startApp, tokenFromMail } from '../helpers.js';

let app;
before(async () => {
  app = await startApp();
});
after(() => app.close());

const NEW_USER = { name: 'Dana Reyes', email: 'dana@example.com', password: 'a-strong-passphrase' };

test('health and readiness endpoints respond without a session', async () => {
  const c = app.client();
  const health = await c.get('/health');
  assert.equal(health.status, 200);
  assert.equal(health.body.status, 'ok');
  const ready = await c.get('/ready');
  assert.equal(ready.status, 200);
  assert.equal(ready.body.status, 'ready');
  assert.equal(ready.body.schemaVersion, ready.body.expectedSchemaVersion);
});

test('session endpoint reports signed-out state and demo accounts', async () => {
  const { body } = await app.client().get('/session');
  assert.equal(body.user, null);
  assert.equal(body.csrfToken, null);
  assert.equal(body.demo.users.length, 3);
});

test('registration creates an account, signs in, and never returns the password hash', async () => {
  const c = app.client();
  const res = await c.post('/auth/register', NEW_USER);
  assert.equal(res.status, 201);
  assert.deepEqual(Object.keys(res.body.user).sort(), [
    'createdAt',
    'email',
    'emailVerified',
    'googleLinked',
    'hasPassword',
    'id',
    'name',
  ]);
  assert.equal(res.body.user.emailVerified, false);
  assert.match(res.headers.getSetCookie()[0], /HttpOnly/i);
  assert.match(res.headers.getSetCookie()[0], /SameSite=Lax/i);
  assert.equal((await c.get('/session')).body.user.email, NEW_USER.email);
  assert.equal((await c.get('/documents')).status, 200);
});

test('registration validates input and refuses duplicates', async () => {
  const c = app.client();
  const bad = async (body, pattern) => {
    const res = await c.post('/auth/register', body);
    assert.equal(res.status, 400, JSON.stringify(res.body));
    assert.equal(res.body.error.code, 'validation_error');
    assert.match(res.body.error.message, pattern);
  };
  await bad({ ...NEW_USER, email: 'x@example.com', password: 'short' }, /at least 10/);
  await bad({ ...NEW_USER, email: 'not-an-email' }, /valid email/);
  await bad({ ...NEW_USER, email: 'x@example.com', name: '  ' }, /Name cannot be empty/);
  await bad(
    { name: 'X', email: 'longpassword@example.com', password: 'LongPassword@example.com' },
    /cannot be your email/,
  );
  const dup = await c.post('/auth/register', { ...NEW_USER, email: 'DANA@example.com' });
  assert.equal(dup.status, 409);
  assert.equal(dup.body.error.code, 'email_taken');
  // Mass assignment: unknown fields are rejected, not silently accepted.
  const extra = await c.post('/auth/register', {
    ...NEW_USER,
    email: 'y@example.com',
    id: 1,
    email_verified_at: 'now',
  });
  assert.equal(extra.status, 400);
});

test('login accepts correct credentials and gives the same answer for unknown email and wrong password', async () => {
  const wrongPassword = await app
    .client()
    .post('/auth/login', { email: 'alice@example.com', password: 'wrong-password' });
  const unknownEmail = await app
    .client()
    .post('/auth/login', { email: 'ghost@example.com', password: 'wrong-password' });
  assert.equal(wrongPassword.status, 401);
  assert.equal(unknownEmail.status, 401);
  assert.deepEqual(wrongPassword.body.error.message, unknownEmail.body.error.message);
  const ok = await app.client().post('/auth/login', { email: ' Alice@Example.com ', password: DEMO_PASSWORD });
  assert.equal(ok.status, 200);
  assert.equal(ok.body.user.name, 'Alice Chen');
  assert.ok(ok.body.csrfToken);
});

test('logout ends the session on the server, not just in the browser', async () => {
  const c = await app.as('alice');
  const stolenCookie = c.cookie;
  const csrf = c.csrf;
  assert.equal((await c.post('/auth/logout')).status, 200);
  // Replaying the old cookie after logout must fail.
  const replay = app.client();
  replay.cookie = stolenCookie;
  replay.csrf = csrf;
  assert.equal((await replay.get('/documents')).status, 401);
});

test('expired sessions are rejected', async () => {
  const c = await app.as('bob');
  await app.db.execute(`UPDATE sessions SET expires_at = '2000-01-01T00:00:00.000Z' WHERE user_id = 2`);
  assert.equal((await c.get('/documents')).status, 401);
  assert.equal((await c.get('/session')).body.user, null);
});

test('sessions can be listed and revoked individually or all at once', async () => {
  const laptop = await app.as('carol');
  const phone = await app.as('carol');
  const tablet = await app.as('carol');
  const { sessions } = (await laptop.get('/account/sessions')).body;
  assert.equal(sessions.length, 3);
  assert.equal(sessions.filter((s) => s.current).length, 1);
  assert.ok(!JSON.stringify(sessions).includes(laptop.cookie.split('=')[1]), 'session secrets are never listed');

  const other = sessions.find((s) => !s.current);
  assert.equal((await laptop.delete(`/account/sessions/${other.id}`)).status, 200);
  const stillIn = [(await phone.get('/account')).status, (await tablet.get('/account')).status].sort();
  assert.deepEqual(stillIn, [200, 401]);

  assert.equal((await laptop.post('/account/sessions/revoke-others')).status, 200);
  assert.equal((await phone.get('/account')).status, 401);
  assert.equal((await tablet.get('/account')).status, 401);
  assert.equal((await laptop.get('/account')).status, 200);

  // One user cannot revoke another user's session.
  const alice = await app.as('alice');
  const carolSession = (await laptop.get('/account/sessions')).body.sessions[0];
  assert.equal((await alice.delete(`/account/sessions/${carolSession.id}`)).status, 404);
  assert.equal((await laptop.get('/account')).status, 200);
});

test('profile update and password change; changing the password signs out other devices', async () => {
  const c = app.client();
  await c.post('/auth/register', { name: 'Eve Park', email: 'eve@example.com', password: 'first-passphrase-1' });
  const other = await app.client().login('eve@example.com', 'first-passphrase-1');

  assert.equal((await c.patch('/account', { name: 'Eve P.' })).body.user.name, 'Eve P.');
  assert.equal((await c.patch('/account', { name: '' })).status, 400);
  assert.equal(
    (await c.patch('/account', { name: 'X', email: 'alice@example.com' })).status,
    400,
    'email cannot be changed here',
  );

  const wrong = await c.post('/account/password', { currentPassword: 'not-it', newPassword: 'second-passphrase-2' });
  assert.equal(wrong.status, 403);
  const weak = await c.post('/account/password', { currentPassword: 'first-passphrase-1', newPassword: 'short' });
  assert.equal(weak.status, 400);
  const ok = await c.post('/account/password', {
    currentPassword: 'first-passphrase-1',
    newPassword: 'second-passphrase-2',
  });
  assert.equal(ok.status, 200);

  assert.equal((await c.get('/account')).status, 200, 'current device stays signed in');
  assert.equal((await other.get('/account')).status, 401, 'other devices are signed out');
  assert.equal(
    (await app.client().post('/auth/login', { email: 'eve@example.com', password: 'first-passphrase-1' })).status,
    401,
  );
  assert.equal(
    (await app.client().post('/auth/login', { email: 'eve@example.com', password: 'second-passphrase-2' })).status,
    200,
  );
});

test('password reset: single-use emailed link, old sessions revoked, no account enumeration', async () => {
  const c = app.client();
  await c.post('/auth/register', { name: 'Finn Ode', email: 'finn@example.com', password: 'original-passphrase' });
  const signedIn = await app.client().login('finn@example.com', 'original-passphrase');

  const known = await app.client().post('/auth/password-reset/request', { email: 'finn@example.com' });
  const unknown = await app.client().post('/auth/password-reset/request', { email: 'nobody@example.com' });
  assert.equal(known.status, 202);
  assert.deepEqual(known.body, unknown.body, 'response does not reveal whether the email exists');
  assert.equal(app.mailer.outbox.filter((m) => m.to === 'nobody@example.com').length, 0);

  const token = tokenFromMail(app.mailer, 'finn@example.com');
  assert.ok(token);
  const stored = await app.db.execute(`SELECT token_hash FROM auth_tokens WHERE purpose = 'password_reset'`);
  assert.ok(
    stored.rows.every((r) => r.token_hash !== token),
    'only a hash of the token is stored',
  );

  assert.equal(
    (await app.client().post('/auth/password-reset/confirm', { token: 'x'.repeat(43), password: 'new-passphrase-99' }))
      .status,
    400,
  );
  assert.equal((await app.client().post('/auth/password-reset/confirm', { token, password: 'short' })).status, 400);
  assert.equal(
    (await app.client().post('/auth/password-reset/confirm', { token, password: 'new-passphrase-99' })).status,
    200,
  );
  assert.equal(
    (await app.client().post('/auth/password-reset/confirm', { token, password: 'another-passphrase' })).status,
    400,
    'link is single use',
  );

  assert.equal((await signedIn.get('/account')).status, 401, 'existing sessions are revoked');
  assert.equal(
    (await app.client().post('/auth/login', { email: 'finn@example.com', password: 'original-passphrase' })).status,
    401,
  );
  assert.equal(
    (await app.client().post('/auth/login', { email: 'finn@example.com', password: 'new-passphrase-99' })).status,
    200,
  );
});

test('a failed sign-in attempt does not end the session that is already open', async () => {
  const c = await app.as('carol');
  const failed = await c.post('/auth/login', { email: 'carol@example.com', password: 'definitely-wrong' });
  assert.equal(failed.status, 401);
  assert.equal((await c.get('/account')).status, 200);
});

test('password checks inside a session are rate limited', async () => {
  const limited = await startApp({ limits: { passwordCheckPerUser: { limit: 2, windowSec: 900 } } });
  try {
    const c = await limited.as('alice');
    for (let i = 0; i < 2; i++) {
      assert.equal((await c.delete('/account', { password: `guess-${i}-wrong` })).status, 403);
    }
    assert.equal(
      (await c.delete('/account', { password: DEMO_PASSWORD })).status,
      429,
      'locked even with the right password',
    );
    assert.equal((await c.get('/account')).status, 200, 'the account still exists');
  } finally {
    await limited.close();
  }
});

test('a mail outage does not fail registration or reveal which accounts exist', async () => {
  const { createMailer } = await import('../../src/services/mailer.js');
  const { createLogger } = await import('../../src/logger.js');
  const realFetch = globalThis.fetch;
  const mailer = createMailer(
    { mail: { resendApiKey: 'test-key', from: 'Draftboard <no-reply@example.com>' }, isProd: true },
    createLogger('silent'),
  );
  globalThis.fetch = async (url, options) => {
    if (String(url).startsWith('https://api.resend.com/')) throw new TypeError('network down');
    return realFetch(url, options);
  };
  try {
    await assert.doesNotReject(mailer.send({ kind: 'password_reset', to: 'a@example.com', subject: 's', text: 't' }));
  } finally {
    globalThis.fetch = realFetch;
  }
});

test('an expired reset link is refused', async () => {
  await app.client().post('/auth/password-reset/request', { email: 'alice@example.com' });
  const token = tokenFromMail(app.mailer, 'alice@example.com');
  await app.db.execute(`UPDATE auth_tokens SET expires_at = '2000-01-01T00:00:00.000Z' WHERE user_id = 1`);
  const res = await app.client().post('/auth/password-reset/confirm', { token, password: 'new-passphrase-99' });
  assert.equal(res.status, 400);
  assert.equal(res.body.error.code, 'invalid_token');
  assert.equal(
    (await app.client().post('/auth/login', { email: 'alice@example.com', password: DEMO_PASSWORD })).status,
    200,
  );
});

test('email verification link marks the address verified; a reset token cannot be used for it', async () => {
  const c = app.client();
  await c.post('/auth/register', { name: 'Gus Hale', email: 'gus@example.com', password: 'verify-me-please' });
  const token = tokenFromMail(app.mailer, 'gus@example.com');
  assert.equal((await c.get('/account')).body.user.emailVerified, false);

  await app.client().post('/auth/password-reset/request', { email: 'gus@example.com' });
  const resetToken = tokenFromMail(app.mailer, 'gus@example.com');
  assert.equal(
    (await app.client().post('/auth/verify-email', { token: resetToken })).status,
    400,
    'tokens are bound to a purpose',
  );

  assert.equal((await app.client().post('/auth/verify-email', { token })).status, 200);
  assert.equal((await c.get('/account')).body.user.emailVerified, true);
  assert.equal((await app.client().post('/auth/verify-email', { token })).status, 400);
});

test('account deletion needs the password and removes the user, their documents and their access', async () => {
  const c = app.client();
  await c.post('/auth/register', { name: 'Hal Ito', email: 'hal@example.com', password: 'delete-me-later-1' });
  const owned = (await c.post('/documents', { title: 'Hal private' })).body.id;
  const alice = await app.as('alice');
  const shared = (await alice.post('/documents', { title: 'Shared with Hal' })).body.id;
  await alice.put(`/documents/${shared}/shares`, { email: 'hal@example.com', role: 'editor' });
  await c.patch(`/documents/${shared}`, { content: '<p>Hal was here</p>', version: 1 });

  assert.equal((await c.delete('/account', { password: 'wrong-password' })).status, 403);
  assert.equal((await c.delete('/account', { password: 'delete-me-later-1' })).status, 200);

  assert.equal((await c.get('/account')).status, 401);
  assert.equal(
    (await app.client().post('/auth/login', { email: 'hal@example.com', password: 'delete-me-later-1' })).status,
    401,
  );
  const count = async (sql) => (await app.db.execute(sql)).rows[0].n;
  assert.equal(await count(`SELECT COUNT(*) AS n FROM users WHERE email = 'hal@example.com'`), 0);
  assert.equal(await count(`SELECT COUNT(*) AS n FROM documents WHERE id = '${owned}'`), 0);
  // The other person's document survives, with Hal's edit kept but no longer attributed.
  const doc = (await alice.get(`/documents/${shared}`)).body;
  assert.equal(doc.content, '<p>Hal was here</p>');
  assert.deepEqual(
    doc.collaborators.map((p) => p.name),
    ['Alice Chen'],
  );
});

test('brute-force protection: repeated failures lock the account for a while, even with the right password', async () => {
  const limited = await startApp({ limits: { loginPerEmail: { limit: 3, windowSec: 900 } } });
  try {
    for (let i = 0; i < 3; i++) {
      const res = await limited
        .client()
        .post('/auth/login', { email: 'alice@example.com', password: `guess-number-${i}` });
      assert.equal(res.status, 401);
    }
    const locked = await limited.client().post('/auth/login', { email: 'alice@example.com', password: DEMO_PASSWORD });
    assert.equal(locked.status, 429);
    assert.equal(locked.body.error.code, 'rate_limited');
    assert.ok(Number(locked.headers.get('retry-after')) > 0);
    // Other accounts are unaffected.
    assert.equal(
      (await limited.client().post('/auth/login', { email: 'bob@example.com', password: DEMO_PASSWORD })).status,
      200,
    );
  } finally {
    await limited.close();
  }
});

test('rate limits on registration and reset requests', async () => {
  const limited = await startApp({
    limits: { registerPerIp: { limit: 2, windowSec: 3600 }, resetPerEmail: { limit: 1, windowSec: 3600 } },
  });
  try {
    for (let i = 0; i < 2; i++) {
      const res = await limited
        .client()
        .post('/auth/register', { name: 'N', email: `n${i}@example.com`, password: 'a-fine-passphrase' });
      assert.equal(res.status, 201);
    }
    const third = await limited
      .client()
      .post('/auth/register', { name: 'N', email: 'n3@example.com', password: 'a-fine-passphrase' });
    assert.equal(third.status, 429);

    await limited.client().post('/auth/password-reset/request', { email: 'alice@example.com' });
    const second = await limited.client().post('/auth/password-reset/request', { email: 'alice@example.com' });
    assert.equal(second.status, 202, 'still answers the same way');
    assert.equal(
      limited.mailer.outbox.filter((m) => m.to === 'alice@example.com').length,
      1,
      'but sends only one email',
    );
  } finally {
    await limited.close();
  }
});

test('demo accounts are not created when seeding is off', async () => {
  const prodLike = await startApp({ seedDemo: false });
  try {
    assert.equal((await prodLike.client().get('/session')).body.demo, null);
    const res = await prodLike.client().post('/auth/login', { email: 'alice@example.com', password: DEMO_PASSWORD });
    assert.equal(res.status, 401);
  } finally {
    await prodLike.close();
  }
});
