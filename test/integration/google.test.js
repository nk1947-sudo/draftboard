import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { after, before, test } from 'node:test';
import { loadConfig } from '../../src/config.js';
import { createLogger } from '../../src/logger.js';
import { createMailer } from '../../src/services/mailer.js';
import { DEMO_PASSWORD, startApp } from '../helpers.js';

// Google is replaced by a fake token endpoint: nothing in this file talks to the network.
const CLIENT_ID = 'test-client.apps.googleusercontent.com';
const fakeGoogle = { claims: {}, status: 200, requests: [] };
async function googleFetch(url, options) {
  fakeGoogle.requests.push({ url, body: Object.fromEntries(new URLSearchParams(options.body)) });
  const payload = Buffer.from(JSON.stringify(fakeGoogle.claims)).toString('base64url');
  const body = fakeGoogle.status === 200 ? { id_token: `header.${payload}.signature` } : { error: 'invalid_grant' };
  return new Response(JSON.stringify(body), {
    status: fakeGoogle.status,
    headers: { 'content-type': 'application/json' },
  });
}

let app;
before(async () => {
  app = await startApp(
    {
      google: { clientId: CLIENT_ID, clientSecret: 'test-secret' },
      limits: { googlePerIp: { limit: 1000, windowSec: 60 } },
    },
    { googleFetch },
  );
});
after(() => app.close());

const cookieFrom = (res, name) =>
  res.headers
    .getSetCookie()
    .find((c) => c.startsWith(`${name}=`))
    ?.split(';')[0];

/** Starts a sign-in the way the browser does and returns what Google would be sent. */
async function begin(returnTo) {
  const query = returnTo ? `?returnTo=${encodeURIComponent(returnTo)}` : '';
  const res = await fetch(`${app.origin}/api/auth/google/start${query}`, { redirect: 'manual' });
  const location = new URL(res.headers.get('location'));
  return {
    res,
    location,
    state: location.searchParams.get('state'),
    nonce: location.searchParams.get('nonce'),
    stateCookie: cookieFrom(res, 'draftboard_oauth'),
  };
}

const claims = (nonce, extra = {}) => ({
  iss: 'https://accounts.google.com',
  aud: CLIENT_ID,
  exp: Math.floor(Date.now() / 1000) + 3600,
  nonce,
  sub: 'google-sub-gina',
  email: 'Gina@Example.com',
  email_verified: true,
  name: 'Gina Ray',
  ...extra,
});

/** Google redirects back to the callback. Returns the redirect target and the new session cookie. */
async function callback({ state, stateCookie, code = 'auth-code', error }) {
  const params = new URLSearchParams(error ? { error } : { code, state });
  const res = await fetch(`${app.origin}/api/auth/google/callback?${params}`, {
    redirect: 'manual',
    headers: stateCookie ? { cookie: stateCookie } : {},
  });
  return { status: res.status, location: res.headers.get('location'), session: cookieFrom(res, 'draftboard_sid') };
}

/** Full round trip with the given ID-token claims. */
async function signIn(extraClaims = {}, returnTo) {
  const started = await begin(returnTo);
  fakeGoogle.status = 200;
  fakeGoogle.claims = claims(started.nonce, extraClaims);
  return { started, ...(await callback(started)) };
}

/** A test client using a session cookie obtained through Google. */
async function clientWith(session) {
  const c = app.client();
  c.cookie = session;
  await c.get('/session'); // picks up the CSRF token
  return c;
}

test('Google sign-in is off unless configured', async () => {
  const plain = await startApp();
  try {
    assert.equal((await plain.client().get('/session')).body.googleEnabled, false);
    assert.equal((await fetch(`${plain.origin}/api/auth/google/start`, { redirect: 'manual' })).status, 404);
  } finally {
    await plain.close();
  }
  assert.equal((await app.client().get('/session')).body.googleEnabled, true);
});

test('start redirects to Google with PKCE, state and nonce, and binds the state to this browser', async () => {
  const { res, location, state, nonce, stateCookie } = await begin('#/docs');
  assert.equal(res.status, 302);
  assert.equal(location.origin + location.pathname, 'https://accounts.google.com/o/oauth2/v2/auth');
  const p = location.searchParams;
  assert.equal(p.get('client_id'), CLIENT_ID);
  assert.equal(p.get('redirect_uri'), `${app.origin}/api/auth/google/callback`);
  assert.equal(p.get('response_type'), 'code');
  assert.equal(p.get('scope'), 'openid email profile');
  assert.equal(p.get('code_challenge_method'), 'S256');
  assert.ok(state.length >= 43 && nonce.length >= 43);
  assert.equal(stateCookie, `draftboard_oauth=${state}`);
  const raw = res.headers.getSetCookie().find((c) => c.startsWith('draftboard_oauth='));
  assert.match(raw, /HttpOnly/i);
  assert.match(raw, /SameSite=Lax/i);

  // The code exchange sends the verifier that matches the challenge, plus the client secret.
  fakeGoogle.claims = claims(nonce, { sub: 'google-sub-pkce', email: 'pkce@example.com' });
  await callback({ state, stateCookie });
  const exchange = fakeGoogle.requests.at(-1);
  assert.equal(exchange.url, 'https://oauth2.googleapis.com/token');
  assert.equal(exchange.body.grant_type, 'authorization_code');
  assert.equal(exchange.body.client_secret, 'test-secret');
  assert.equal(exchange.body.redirect_uri, `${app.origin}/api/auth/google/callback`);
  assert.equal(createHash('sha256').update(exchange.body.code_verifier).digest('base64url'), p.get('code_challenge'));
  // The state is stored hashed, never as sent.
  const stored = await app.db.execute('SELECT state_hash FROM oauth_states');
  assert.ok(stored.rows.every((r) => r.state_hash !== state));
});

test('a new Google user is created verified, signed in, and lands on the shared document with its role', async () => {
  const alice = await app.as('alice');
  const docId = (await alice.post('/documents', { title: 'For Gina' })).body.id;
  const invite = await alice.put(`/documents/${docId}/shares`, { email: 'gina@example.com', role: 'editor' });
  assert.equal(invite.body.type, 'invitation');

  const result = await signIn({}, `#/d/${docId}`);
  assert.equal(result.status, 302);
  assert.equal(result.location, `/#/d/${docId}`);
  assert.ok(result.session);

  const gina = await clientWith(result.session);
  const { user } = (await gina.get('/session')).body;
  assert.deepEqual(
    {
      email: user.email,
      name: user.name,
      verified: user.emailVerified,
      hasPassword: user.hasPassword,
      google: user.googleLinked,
    },
    { email: 'gina@example.com', name: 'Gina Ray', verified: true, hasPassword: false, google: true },
  );
  assert.equal((await gina.get(`/documents/${docId}`)).body.role, 'editor');
  assert.deepEqual((await alice.get(`/documents/${docId}`)).body.invitations, []);

  // Signing in again finds the same account by its Google id.
  const again = await signIn({ email: 'gina@example.com' });
  assert.equal((await (await clientWith(again.session)).get('/session')).body.user.id, user.id);
  // A Google-only account has no password that could be guessed.
  assert.equal(
    (await app.client().post('/auth/login', { email: 'gina@example.com', password: 'anything-at-all' })).status,
    401,
  );
});

test('an existing verified account is linked and keeps its password', async () => {
  const result = await signIn({ sub: 'google-sub-bob', email: 'bob@example.com', name: 'Bob G' });
  assert.equal(result.location, '/#/docs');
  const bob = await clientWith(result.session);
  const { user } = (await bob.get('/session')).body;
  assert.deepEqual([user.name, user.googleLinked, user.hasPassword], ['Bob Okafor', true, true]);
  assert.equal(
    (await app.client().post('/auth/login', { email: 'bob@example.com', password: DEMO_PASSWORD })).status,
    200,
  );
});

test('an unverified account registered by someone else is taken over by the Google owner of the address', async () => {
  const squatter = app.client();
  await squatter.post('/auth/register', {
    name: 'Squatter',
    email: 'victim@example.com',
    password: 'squatter-password-1',
  });
  assert.equal((await squatter.get('/account')).status, 200);

  const result = await signIn({ sub: 'google-sub-victim', email: 'victim@example.com', name: 'Real Owner' });
  const owner = await clientWith(result.session);
  const { user } = (await owner.get('/session')).body;
  assert.deepEqual([user.emailVerified, user.hasPassword], [true, false]);
  assert.equal((await squatter.get('/account')).status, 401, "the squatter's session is revoked");
  const login = await app
    .client()
    .post('/auth/login', { email: 'victim@example.com', password: 'squatter-password-1' });
  assert.equal(login.status, 401, "the squatter's password no longer works");
});

test('an address already linked to another Google account is refused', async () => {
  const result = await signIn({ sub: 'some-other-google-account', email: 'bob@example.com' });
  assert.equal(result.location, '/#/login?error=google');
  assert.equal(result.session, undefined);
});

test('rejected: forged, replayed, expired or invalid sign-ins never create a session', async () => {
  const expectRejected = (r, label) => {
    assert.equal(r.location, '/#/login?error=google', label);
    assert.equal(r.session, undefined, label);
  };

  // Login CSRF: a callback URL from someone else's sign-in, opened in a browser without the state cookie.
  const foreign = await begin();
  fakeGoogle.claims = claims(foreign.nonce, { sub: 'attacker', email: 'attacker@example.com' });
  expectRejected(await callback({ state: foreign.state }), 'missing state cookie');
  const other = await begin();
  expectRejected(
    await callback({ state: foreign.state, stateCookie: other.stateCookie }),
    'state from another browser',
  );

  // Replay: a state works once.
  const once = await signIn({ sub: 'google-sub-once', email: 'once@example.com' });
  assert.ok(once.session);
  fakeGoogle.claims = claims(once.started.nonce, { sub: 'google-sub-once', email: 'once@example.com' });
  expectRejected(await callback(once.started), 'replayed state');

  // Expired state.
  const stale = await begin();
  await app.db.execute(`UPDATE oauth_states SET expires_at = '2000-01-01T00:00:00.000Z'`);
  fakeGoogle.claims = claims(stale.nonce, { sub: 'late', email: 'late@example.com' });
  expectRejected(await callback(stale), 'expired state');

  // Bad identity tokens.
  for (const [label, extra] of [
    ['wrong audience', { aud: 'someone-else.apps.googleusercontent.com' }],
    ['wrong issuer', { iss: 'https://evil.example' }],
    ['expired token', { exp: Math.floor(Date.now() / 1000) - 10 }],
    ['email not verified by Google', { email_verified: false }],
    ['missing subject', { sub: '' }],
  ]) {
    expectRejected(await signIn({ ...extra, email: `bad-${label.length}@example.com` }), label);
  }
  const wrongNonce = await begin();
  fakeGoogle.claims = claims('not-the-nonce', { sub: 'nonce-test', email: 'nonce@example.com' });
  expectRejected(await callback(wrongNonce), 'wrong nonce');

  // Google refuses the code.
  const refused = await begin();
  fakeGoogle.status = 400;
  expectRejected(await callback(refused), 'token endpoint error');
  fakeGoogle.status = 200;

  // None of the rejected attempts created an account.
  const { rows } = await app.db.execute(
    `SELECT COUNT(*) AS n FROM users WHERE email LIKE 'bad-%' OR email IN ('attacker@example.com', 'late@example.com', 'nonce@example.com')`,
  );
  assert.equal(rows[0].n, 0);
});

test('pressing Cancel at Google returns to sign-in without an error', async () => {
  const started = await begin();
  const res = await callback({ ...started, error: 'access_denied' });
  assert.deepEqual([res.status, res.location, res.session], [302, '/#/login', undefined]);
});

test('only in-app routes are accepted as the return target (no open redirect)', async () => {
  for (const target of ['https://evil.example', '//evil.example', '#/d/../../x', 'javascript:alert(1)', '#/docs/<x>']) {
    const result = await signIn(
      { sub: `google-sub-redirect-${target.length}`, email: `redirect${target.length}@example.com` },
      target,
    );
    assert.equal(result.location, '/#/docs', target);
  }
  for (const target of ['#/docs/shared', '#/settings']) {
    assert.equal((await signIn({ email: 'gina@example.com' }, target)).location, `/${target}`);
  }
});

test('a Google-only account confirms deletion with its email address', async () => {
  const result = await signIn({ sub: 'google-sub-leaver', email: 'leaver@example.com' });
  const c = await clientWith(result.session);
  assert.equal((await c.delete('/account', { confirmEmail: 'wrong@example.com' })).status, 403);
  assert.equal((await c.delete('/account', { password: 'guess-guess' })).status, 403);
  assert.equal((await c.delete('/account', {})).status, 400);
  assert.equal((await c.delete('/account', { confirmEmail: 'Leaver@Example.com' })).status, 200);
  assert.equal((await c.get('/account')).status, 401);
});

test('config: Google and SMTP settings must be complete', () => {
  assert.throws(
    () => loadConfig({ GOOGLE_CLIENT_ID: 'x' }),
    /GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET must be set together/,
  );
  assert.throws(() => loadConfig({ SMTP_USER: 'a@example.com' }), /SMTP_USER and SMTP_PASS must be set together/);
  const c = loadConfig({
    SMTP_USER: 'a@example.com',
    SMTP_PASS: 'p',
    GOOGLE_CLIENT_ID: 'id',
    GOOGLE_CLIENT_SECRET: 's',
  });
  assert.deepEqual(c.mail.smtp, { host: 'smtp.gmail.com', port: 465, user: 'a@example.com', pass: 'p' });
  assert.equal(c.mail.from, 'a@example.com');
  assert.equal(c.invitesRequireVerifiedEmail, true);
  assert.deepEqual(c.google, { clientId: 'id', clientSecret: 's' });
  assert.equal(loadConfig({}).google, null);
});

test('the SMTP mailer never throws when the mail server cannot be reached', async () => {
  const config = loadConfig({ SMTP_USER: 'a@example.com', SMTP_PASS: 'p', SMTP_HOST: '127.0.0.1', SMTP_PORT: '1' });
  const mailer = createMailer(config, createLogger('silent'));
  await assert.doesNotReject(mailer.send({ kind: 'share_notice', to: 'b@example.com', subject: 's', text: 't' }));
});
