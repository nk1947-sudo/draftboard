import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { fileForm, startApp } from '../helpers.js';

let app, alice, bob, carol;
before(async () => {
  app = await startApp();
  alice = await app.as('alice');
  bob = await app.as('bob');
  carol = await app.as('carol');
});
after(() => app.close());

const create = async (client, body = {}) => (await client.post('/documents', body)).body.id;

// ---------- sharing ----------

test('sharing lifecycle: private, viewer, editor, revoke', async () => {
  const id = await create(alice, { title: 'Roadmap' });
  const path = `/documents/${id}`;

  // Private by default. 404 rather than 403 so document ids do not leak.
  assert.equal((await bob.get(path)).status, 404);
  assert.equal((await bob.patch(path, { title: 'Hijacked' })).status, 404);

  const shared = await alice.put(`${path}/shares`, { email: 'Bob@Example.com', role: 'viewer' });
  assert.deepEqual([shared.status, shared.body.type, shared.body.role], [200, 'collaborator', 'viewer']);
  const asViewer = (await bob.get(path)).body;
  assert.equal(asViewer.role, 'viewer');
  assert.deepEqual(asViewer.collaborators, [
    { id: 1, name: 'Alice Chen', role: 'owner' },
    { id: 2, name: 'Bob Okafor', role: 'viewer' },
  ]);
  assert.equal(asViewer.invitations, undefined);
  assert.ok(!JSON.stringify(asViewer).includes('@example.com'), 'collaborator emails are only shown to the owner');
  const bobList = (await bob.get('/documents?view=shared')).body.items;
  assert.ok(bobList.some((d) => d.id === id && d.ownerName === 'Alice Chen' && d.role === 'viewer'));
  assert.equal((await bob.patch(path, { content: '<p>nope</p>', version: 1 })).status, 403);
  assert.equal((await bob.patch(path, { title: 'nope' })).status, 403);

  await alice.put(`${path}/shares`, { email: 'bob@example.com', role: 'editor' });
  assert.equal((await bob.patch(path, { content: '<p>Edited by Bob</p>', version: 1 })).status, 200);

  const asOwner = (await alice.get(path)).body;
  assert.equal(asOwner.content, '<p>Edited by Bob</p>');
  assert.deepEqual(asOwner.collaborators[1], { id: 2, name: 'Bob Okafor', role: 'editor', email: 'bob@example.com' });

  assert.equal((await alice.delete(`${path}/shares/2`)).status, 200);
  assert.equal((await bob.get(path)).status, 404);
  assert.equal((await alice.delete(`${path}/shares/2`)).status, 404);
});

test('only the owner can share, revoke, transfer, trash or delete', async () => {
  const id = await create(alice, { title: 'Owner powers' });
  const path = `/documents/${id}`;
  await alice.put(`${path}/shares`, { email: 'bob@example.com', role: 'editor' });
  await alice.put(`${path}/shares`, { email: 'carol@example.com', role: 'viewer' });

  for (const client of [bob, carol]) {
    assert.equal((await client.put(`${path}/shares`, { email: 'carol@example.com', role: 'editor' })).status, 403);
    assert.equal((await client.delete(`${path}/shares/3`)).status, 403);
    assert.equal((await client.post(`${path}/transfer`, { userId: 2 })).status, 403);
    assert.equal((await client.delete(path)).status, 403);
    assert.equal((await client.delete(`${path}/permanent`)).status, 403);
    assert.equal((await client.post(`${path}/restore`)).status, 403);
  }
  // Viewers cannot see or restore version history.
  assert.equal((await carol.get(`${path}/versions`)).status, 403);
  assert.equal((await carol.post(`${path}/versions/1/restore`)).status, 403);
  assert.equal((await alice.get(path)).body.collaborators.length, 3, 'nothing changed');
});

test('share input is validated', async () => {
  const id = await create(alice);
  const shares = `/documents/${id}/shares`;
  assert.equal((await alice.put(shares, { email: 'alice@example.com' })).body.error.code, 'cannot_share_with_self');
  assert.equal((await alice.put(shares, { email: 'bob@example.com', role: 'owner' })).status, 400);
  assert.equal((await alice.put(shares, { email: 'not-an-email' })).status, 400);
  assert.equal((await alice.put(shares, {})).status, 400);
  assert.equal((await alice.delete(`${shares}/abc`)).status, 400);
});

test('with email delivery on, an invitation only becomes access after the address is confirmed', async () => {
  const strict = await startApp({ invitesRequireVerifiedEmail: true });
  try {
    const owner = await strict.as('alice');
    const id = (await owner.post('/documents', { title: 'Sensitive' })).body.id;
    await owner.put(`/documents/${id}/shares`, { email: 'invitee@example.com', role: 'editor' });

    // Someone registers the invited address. Until they prove they control it, they get nothing.
    const invitee = strict.client();
    await invitee.post('/auth/register', {
      name: 'Invitee',
      email: 'invitee@example.com',
      password: 'not-yet-verified-1',
    });
    assert.equal((await invitee.get(`/documents/${id}`)).status, 404);
    assert.equal((await owner.get(`/documents/${id}`)).body.invitations.length, 1);

    // Sharing a second document with that still-unconfirmed account also waits.
    const second = (await owner.post('/documents', { title: 'Also sensitive' })).body.id;
    const pending = await owner.put(`/documents/${second}/shares`, { email: 'invitee@example.com', role: 'viewer' });
    assert.equal(pending.body.type, 'invitation');
    assert.equal((await invitee.get(`/documents/${second}`)).status, 404);
    // Simulate an older share (for example one granted before verification was required). The
    // invitation is the newest grant, so on confirmation it replaces that share's role.
    const inviteeId = (await strict.db.execute(`SELECT id FROM users WHERE email = 'invitee@example.com'`)).rows[0].id;
    await strict.db.execute({
      sql: `INSERT INTO shares (doc_id, user_id, role) VALUES (?, ?, 'editor')`,
      args: [second, inviteeId],
    });

    const token = /token=([\w-]+)/.exec(strict.mailer.outbox.findLast((m) => m.kind === 'email_verify').text)[1];
    assert.equal((await strict.client().post('/auth/verify-email', { token })).status, 200);
    assert.equal((await invitee.get(`/documents/${id}`)).body.role, 'editor');
    assert.equal((await invitee.get(`/documents/${second}`)).body.role, 'viewer');
    assert.deepEqual((await owner.get(`/documents/${id}`)).body.invitations, []);
    assert.match(strict.mailer.outbox.findLast((m) => m.kind === 'invitation').text, /Confirm your email address/);
    // Once confirmed, later shares apply at once.
    const third = (await owner.post('/documents', {})).body.id;
    assert.equal(
      (await owner.put(`/documents/${third}/shares`, { email: 'invitee@example.com' })).body.type,
      'collaborator',
    );
  } finally {
    await strict.close();
  }
});

test('viewers and editors do not see invited email addresses in the activity log', async () => {
  const id = await create(alice, { title: 'Private invites' });
  const path = `/documents/${id}`;
  await alice.put(`${path}/shares`, { email: 'bob@example.com', role: 'editor' });
  await alice.put(`${path}/shares`, { email: 'secret-invitee@example.com', role: 'viewer' });
  const forOwner = JSON.stringify((await alice.get(`${path}/activity`)).body);
  const forEditor = JSON.stringify((await bob.get(`${path}/activity`)).body);
  assert.ok(forOwner.includes('secret-invitee@example.com'));
  assert.ok(!forEditor.includes('secret-invitee@example.com'));
  assert.ok(forEditor.includes('shared'), 'other activity is still visible');
});

test('sharing is rate limited per user, because every share can send an email', async () => {
  const limited = await startApp({ limits: { sharePerUser: { limit: 2, windowSec: 3600 } } });
  try {
    const owner = await limited.as('alice');
    const id = (await owner.post('/documents', {})).body.id;
    assert.equal((await owner.put(`/documents/${id}/shares`, { email: 'a@example.com' })).status, 200);
    assert.equal((await owner.put(`/documents/${id}/shares`, { email: 'b@example.com' })).status, 200);
    const third = await owner.put(`/documents/${id}/shares`, { email: 'c@example.com' });
    assert.equal(third.status, 429);
    assert.equal(limited.mailer.outbox.filter((m) => m.kind === 'invitation').length, 2);
  } finally {
    await limited.close();
  }
});

test('inviting an email with no account: pending invitation becomes access on registration', async () => {
  const id = await create(alice, { title: 'For the new hire' });
  const path = `/documents/${id}`;
  const invited = await alice.put(`${path}/shares`, { email: 'newhire@example.com', role: 'editor' });
  assert.deepEqual(invited.body, { type: 'invitation', email: 'newhire@example.com', role: 'editor' });
  assert.deepEqual(
    (await alice.get(path)).body.invitations.map((i) => [i.email, i.role]),
    [['newhire@example.com', 'editor']],
  );
  assert.ok(app.mailer.outbox.some((m) => m.to === 'newhire@example.com' && m.subject.includes('invited you')));

  // A second invitation that is revoked must not turn into access.
  const other = await create(alice, { title: 'Invite withdrawn' });
  await alice.put(`/documents/${other}/shares`, { email: 'newhire@example.com', role: 'viewer' });
  assert.equal((await alice.delete(`/documents/${other}/invitations/newhire@example.com`)).status, 200);
  assert.equal((await alice.delete(`/documents/${other}/invitations/newhire@example.com`)).status, 404);

  const hire = app.client();
  await hire.post('/auth/register', { name: 'New Hire', email: 'newhire@example.com', password: 'welcome-aboard-1' });
  assert.equal((await hire.get(path)).body.role, 'editor');
  assert.equal((await hire.get(`/documents/${other}`)).status, 404);
  assert.deepEqual((await alice.get(path)).body.invitations, []);
});

test('a collaborator can leave; the owner cannot', async () => {
  const id = await create(alice);
  const path = `/documents/${id}`;
  await alice.put(`${path}/shares`, { email: 'bob@example.com', role: 'viewer' });
  assert.equal((await alice.delete(`${path}/shares/me`)).body.error.code, 'owner_cannot_leave');
  assert.equal((await bob.delete(`${path}/shares/me`)).status, 200);
  assert.equal((await bob.get(path)).status, 404);
  assert.equal((await carol.delete(`${path}/shares/me`)).status, 404, 'no access means not found');
});

test('ownership transfer: only to a collaborator, and the old owner keeps edit access', async () => {
  const id = await create(alice, { title: 'Handover' });
  const path = `/documents/${id}`;
  assert.equal((await alice.post(`${path}/transfer`, { userId: 2 })).body.error.code, 'not_a_collaborator');
  await alice.put(`${path}/shares`, { email: 'bob@example.com', role: 'viewer' });
  assert.equal((await alice.post(`${path}/transfer`, { userId: 2 })).status, 200);

  const forBob = (await bob.get(path)).body;
  assert.deepEqual([forBob.role, forBob.owner.name], ['owner', 'Bob Okafor']);
  const forAlice = (await alice.get(path)).body;
  assert.equal(forAlice.role, 'editor');
  // Former owner has lost owner powers.
  assert.equal((await alice.delete(path)).status, 403);
  assert.equal((await alice.put(`${path}/shares`, { email: 'carol@example.com' })).status, 403);
  assert.equal((await bob.put(`${path}/shares`, { email: 'carol@example.com' })).status, 200);
});

// ---------- authentication bypass ----------

test('every protected endpoint refuses unauthenticated requests', async () => {
  const id = await create(alice);
  const anon = app.client();
  const routes = [
    ['GET', '/documents'],
    ['POST', '/documents'],
    ['POST', '/documents/import'],
    ['GET', `/documents/${id}`],
    ['PATCH', `/documents/${id}`],
    ['DELETE', `/documents/${id}`],
    ['POST', `/documents/${id}/restore`],
    ['DELETE', `/documents/${id}/permanent`],
    ['POST', `/documents/${id}/duplicate`],
    ['PUT', `/documents/${id}/star`],
    ['GET', `/documents/${id}/export?format=txt`],
    ['GET', `/documents/${id}/versions`],
    ['GET', `/documents/${id}/versions/1`],
    ['POST', `/documents/${id}/versions/1/restore`],
    ['GET', `/documents/${id}/activity`],
    ['PUT', `/documents/${id}/shares`],
    ['DELETE', `/documents/${id}/shares/2`],
    ['DELETE', `/documents/${id}/shares/me`],
    ['DELETE', `/documents/${id}/invitations/a@example.com`],
    ['POST', `/documents/${id}/transfer`],
    ['GET', '/account'],
    ['PATCH', '/account'],
    ['POST', '/account/password'],
    ['GET', '/account/sessions'],
    ['POST', '/account/sessions/revoke-others'],
    ['DELETE', '/account'],
  ];
  for (const [method, path] of routes) {
    const res = await anon.request(method, path, method === 'GET' ? undefined : {});
    assert.equal(res.status, 401, `${method} ${path}`);
    assert.equal(res.body.error.code, 'unauthenticated');
  }
});

test('forged, tampered and guessed session cookies are rejected', async () => {
  const forgeries = [
    'draftboard_sid=1',
    'draftboard_sid=alice',
    `draftboard_sid=${'A'.repeat(43)}`,
    'draftboard_sid=s%3A1.forgedsignature',
    'uid=1',
    `draftboard_sid=${alice.cookie.split('=')[1].slice(0, -2)}xx`,
  ];
  for (const cookie of forgeries) {
    const res = await fetch(`${app.origin}/api/documents`, { headers: { cookie } });
    assert.equal(res.status, 401, cookie);
  }
  // The database stores only a hash, so a leaked sessions table cannot be replayed as cookies.
  const { rows } = await app.db.execute('SELECT id FROM sessions');
  for (const row of rows.slice(0, 3)) {
    const res = await fetch(`${app.origin}/api/documents`, { headers: { cookie: `draftboard_sid=${row.id}` } });
    assert.equal(res.status, 401);
  }
});

// ---------- IDOR / privilege escalation ----------

test("a user with no access cannot reach any operation on someone else's document (IDOR)", async () => {
  const id = await create(alice, { title: 'Confidential', content: '<p>secret plan</p>' });
  await alice.patch(`/documents/${id}`, { content: '<p>secret plan v2</p>', version: 1 });
  const path = `/documents/${id}`;
  const attempts = [
    ['GET', path],
    ['PATCH', path, { title: 'pwned' }],
    ['PATCH', path, { content: '<p>pwned</p>', version: 2 }],
    ['DELETE', path],
    ['POST', `${path}/restore`],
    ['DELETE', `${path}/permanent`],
    ['POST', `${path}/duplicate`],
    ['PUT', `${path}/star`, { starred: true }],
    ['GET', `${path}/export?format=txt`],
    ['GET', `${path}/versions`],
    ['GET', `${path}/versions/1`],
    ['POST', `${path}/versions/1/restore`],
    ['GET', `${path}/activity`],
    ['PUT', `${path}/shares`, { email: 'carol@example.com', role: 'editor' }],
    ['DELETE', `${path}/shares/1`],
    ['POST', `${path}/transfer`, { userId: 3 }],
  ];
  for (const [method, url, body] of attempts) {
    const res = await carol.request(method, url, body);
    assert.equal(res.status, 404, `${method} ${url}`);
    assert.ok(!JSON.stringify(res.body).includes('secret'), 'no content leaks in errors');
  }
  const doc = (await alice.get(path)).body;
  assert.deepEqual([doc.title, doc.content, doc.collaborators.length], ['Confidential', '<p>secret plan v2</p>', 1]);
  // And it never shows up in the attacker's lists or search.
  for (const query of [
    'view=all',
    'view=shared',
    'view=recent',
    'view=starred',
    'view=trash',
    'q=secret',
    'q=Confidential',
  ]) {
    assert.ok(!(await carol.get(`/documents?${query}`)).body.items.some((d) => d.id === id), query);
  }
});

test('a viewer cannot escalate: no writes, no role change, no restore', async () => {
  const id = await create(alice, { content: '<p>read only</p>' });
  const path = `/documents/${id}`;
  await alice.put(`${path}/shares`, { email: 'carol@example.com', role: 'viewer' });
  assert.equal((await carol.patch(path, { content: '<p>x</p>', version: 1 })).status, 403);
  assert.equal((await carol.patch(path, { content: '<p>x</p>', version: 1, keepCurrentAsVersion: true })).status, 403);
  assert.equal((await carol.put(`${path}/shares`, { email: 'carol@example.com', role: 'editor' })).status, 403);
  assert.equal((await carol.patch(path, { role: 'owner' })).status, 400);
  assert.equal((await alice.get(path)).body.content, '<p>read only</p>');
  // A viewer may read, export, duplicate and star.
  assert.equal((await carol.get(`${path}/export?format=md`)).status, 200);
  assert.equal((await carol.post(`${path}/duplicate`)).status, 201);
  assert.equal((await carol.put(`${path}/star`, { starred: true })).status, 200);
});

test('access is removed immediately when revoked, including for an open session', async () => {
  const id = await create(alice);
  const path = `/documents/${id}`;
  await alice.put(`${path}/shares`, { email: 'bob@example.com', role: 'editor' });
  assert.equal((await bob.patch(path, { content: '<p>one</p>', version: 1 })).status, 200);
  await alice.delete(`${path}/shares/2`);
  assert.equal((await bob.patch(path, { content: '<p>two</p>', version: 2 })).status, 404);
  assert.equal((await alice.get(path)).body.content, '<p>one</p>');
});

// ---------- CSRF ----------

test('CSRF: state-changing requests need the session token', async () => {
  const id = await create(alice, { title: 'CSRF target' });
  const send = (headers, method = 'PATCH') =>
    fetch(`${app.origin}/api/documents/${id}`, {
      method,
      headers: { cookie: alice.cookie, 'content-type': 'application/json', ...headers },
      body: JSON.stringify({ title: 'Changed by attacker' }),
    });

  const noToken = await send({});
  assert.equal(noToken.status, 403);
  assert.equal((await noToken.json()).error.code, 'csrf_token_invalid');
  assert.equal((await send({ 'x-csrf-token': 'guess' })).status, 403);
  assert.equal((await send({ 'x-csrf-token': bob.csrf })).status, 403, "another user's token does not work");
  assert.equal((await send({}, 'DELETE')).status, 403);
  assert.equal((await alice.get(`/documents/${id}`)).body.title, 'CSRF target');
  assert.equal((await send({ 'x-csrf-token': alice.csrf })).status, 200);
});

test('CSRF: cross-site origins are refused even with a valid token', async () => {
  const id = await create(alice, { title: 'Origin target' });
  const send = (headers) =>
    fetch(`${app.origin}/api/documents/${id}`, {
      method: 'PATCH',
      headers: { cookie: alice.cookie, 'x-csrf-token': alice.csrf, 'content-type': 'application/json', ...headers },
      body: JSON.stringify({ title: 'Changed cross-site' }),
    });
  for (const headers of [{ origin: 'https://evil.example' }, { origin: 'null' }, { 'sec-fetch-site': 'cross-site' }]) {
    const res = await send(headers);
    assert.equal(res.status, 403, JSON.stringify(headers));
    assert.equal((await res.json()).error.code, 'csrf_origin_mismatch');
  }
  // Login CSRF: a cross-site page cannot sign the victim into the attacker's account.
  const loginCsrf = await fetch(`${app.origin}/api/auth/login`, {
    method: 'POST',
    headers: { origin: 'https://evil.example', 'content-type': 'application/json' },
    body: JSON.stringify({ email: 'bob@example.com', password: 'docs-demo-2026' }),
  });
  assert.equal(loginCsrf.status, 403);
  assert.equal((await send({ origin: app.origin })).status, 200, 'same-origin requests pass');
  // Uploads are multipart "simple requests", the classic CSRF vector. They need the token too.
  const upload = await fetch(`${app.origin}/api/documents/import`, {
    method: 'POST',
    headers: { cookie: alice.cookie },
    body: fileForm('x.txt', 'hi', 'text/plain'),
  });
  assert.equal(upload.status, 403);
});

// ---------- XSS and injection ----------

test('stored XSS: hostile HTML is neutralised on every write path', async () => {
  const payload =
    '<h1>Title</h1><p><strong>bold</strong></p><script>alert(1)</script><img src=x onerror="alert(1)">' +
    '<p onclick="alert(1)" style="position:fixed">x</p><a href="javascript:alert(1)">link</a><iframe src="//evil.example"></iframe>';
  const dangerous = /<script|onerror|onclick|javascript:|<img|<iframe|style=/i;

  const viaCreate = await create(alice, { title: 'via create', content: payload });
  const viaSave = await create(alice, { title: 'via save' });
  await alice.patch(`/documents/${viaSave}`, { content: payload, version: 1 });
  const viaImport = (await alice.post('/documents/import', fileForm('x.md', payload, 'text/markdown'))).body.id;
  const viaDuplicate = (await alice.post(`/documents/${viaSave}/duplicate`)).body.id;

  for (const id of [viaCreate, viaSave, viaImport, viaDuplicate]) {
    const doc = (await alice.get(`/documents/${id}`)).body;
    assert.doesNotMatch(doc.content, dangerous);
    assert.match(doc.content, /<strong>bold<\/strong>/);
    for (const format of ['html', 'md', 'txt']) {
      const exported = (await alice.get(`/documents/${id}/export?format=${format}`)).body.toString();
      assert.doesNotMatch(exported, /<script|onerror|javascript:/i, `${format} export`);
    }
  }
  // Versions hold sanitised content too.
  const { versions } = (await alice.get(`/documents/${viaSave}/versions`)).body;
  for (const v of versions) {
    assert.doesNotMatch((await alice.get(`/documents/${viaSave}/versions/${v.id}`)).body.content, dangerous);
  }
});

test('a hostile title is stored as text and escaped in HTML export', async () => {
  const title = '<img src=x onerror=alert(1)>"\'--';
  const id = await create(alice, { title });
  assert.equal(
    (await alice.get(`/documents/${id}`)).body.title,
    title,
    'titles are data; the client renders them as text',
  );
  const html = (await alice.get(`/documents/${id}/export?format=html`)).body.toString();
  assert.match(html, /<title>&lt;img src=x onerror=alert\(1\)&gt;&quot;'--<\/title>/);
  const disposition = (await alice.get(`/documents/${id}/export?format=txt`)).headers.get('content-disposition');
  assert.doesNotMatch(disposition, /[<>]/);
});

test('SQL injection attempts are treated as plain data', async () => {
  const evil = "x'; DROP TABLE documents; --";
  const id = await create(alice, { title: evil, content: `<p>${evil}</p>` });
  assert.equal((await alice.get(`/documents/${id}`)).body.title, evil);
  assert.equal((await alice.get(`/documents?q=${encodeURIComponent(evil)}`)).body.items[0].id, id);
  assert.equal((await alice.get(`/documents/${encodeURIComponent("1' OR '1'='1")}`)).status, 400);
  assert.equal((await alice.put(`/documents/${id}/shares`, { email: "a'--@example.com", role: 'viewer' })).status, 200);
  const login = await app.client().post('/auth/login', { email: "' OR 1=1 --@example.com", password: "' OR '1'='1" });
  assert.ok([400, 401].includes(login.status));
  assert.equal((await app.db.execute('SELECT COUNT(*) AS n FROM documents')).rows[0].n > 0, true);
});

// ---------- headers and error hygiene ----------

test('security headers are set and nothing internal leaks', async () => {
  const page = await fetch(`${app.origin}/`);
  const csp = page.headers.get('content-security-policy');
  assert.match(csp, /default-src 'self'/);
  assert.match(csp, /script-src 'self'(;|$)/, 'scripts only from this origin, no inline, no CDN');
  assert.match(csp, /object-src 'none'/);
  assert.match(csp, /frame-ancestors 'none'/);
  assert.equal(page.headers.get('x-content-type-options'), 'nosniff');
  assert.equal(page.headers.get('x-powered-by'), null);
  assert.equal(page.headers.get('access-control-allow-origin'), null, 'no CORS: the API is same-origin only');
  assert.ok(page.headers.get('x-request-id'));

  const api = await fetch(`${app.origin}/api/session`);
  assert.equal(api.headers.get('cache-control'), 'no-store');

  const preflight = await fetch(`${app.origin}/api/documents`, {
    method: 'OPTIONS',
    headers: { origin: 'https://evil.example', 'access-control-request-method': 'POST' },
  });
  assert.equal(preflight.headers.get('access-control-allow-origin'), null);

  const missing = await alice.get('/nope');
  assert.equal(missing.status, 404);
  assert.equal(missing.body.error.code, 'not_found');
});

test('unexpected errors return a generic message with a request id, never a stack trace', async () => {
  const broken = await startApp();
  try {
    const c = await broken.as('alice');
    await broken.db.execute('DROP TABLE activity');
    const res = await c.post('/documents', { title: 'will fail' });
    assert.equal(res.status, 500);
    assert.equal(res.body.error.code, 'internal_error');
    assert.ok(res.body.error.requestId);
    assert.doesNotMatch(JSON.stringify(res.body), /SQLITE|no such table|at .*\.js|stack/i);
  } finally {
    await broken.close();
  }
});
