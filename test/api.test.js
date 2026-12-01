import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { createApp } from '../src/app.js';
import { DEMO_PASSWORD, openDb } from '../src/db.js';

let db, server, base, dir;
const JSON_HEADERS = { 'Content-Type': 'application/json' };

before(async () => {
  dir = mkdtempSync(join(tmpdir(), 'draftboard-test-'));
  db = await openDb(`file:${join(dir, 'test.db').replaceAll('\\', '/')}`);
  server = createApp(db).listen(0);
  await once(server, 'listening');
  base = `http://127.0.0.1:${server.address().port}/api`;
});

after(() => {
  server.close();
  db.close();
  try {
    rmSync(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
  } catch {
    // Windows can keep the SQLite file locked briefly after close. It lives in the OS temp dir, so leave it.
  }
});

// Returns a small client bound to one user's session cookie.
async function login(name) {
  const res = await fetch(`${base}/login`, {
    method: 'POST',
    headers: JSON_HEADERS,
    body: JSON.stringify({ email: `${name}@example.com`, password: DEMO_PASSWORD }),
  });
  assert.equal(res.status, 200);
  const cookie = res.headers.getSetCookie()[0].split(';')[0];
  return async (method, path, body) => {
    const isForm = body instanceof FormData;
    const r = await fetch(base + path, {
      method,
      headers: { cookie, ...(body && !isForm ? JSON_HEADERS : {}) },
      body: isForm ? body : body && JSON.stringify(body),
    });
    return { status: r.status, body: await r.json() };
  };
}

test('requests without a valid session are rejected', async () => {
  assert.equal((await fetch(`${base}/documents`)).status, 401);
  const forged = await fetch(`${base}/documents`, { headers: { cookie: 'uid=s%3A1.forgedsignature' } });
  assert.equal(forged.status, 401);
  const badLogin = await fetch(`${base}/login`, {
    method: 'POST',
    headers: JSON_HEADERS,
    body: JSON.stringify({ email: 'alice@example.com', password: 'wrong' }),
  });
  assert.equal(badLogin.status, 401);
});

test('sharing: private by default, viewer reads, editor writes, only owner manages, revoke removes access', async () => {
  const alice = await login('alice');
  const bob = await login('bob');

  const { body: created } = await alice('POST', '/documents', { title: 'Roadmap' });
  const path = `/documents/${created.id}`;

  // Private by default. 404 rather than 403 so document ids do not leak.
  assert.equal((await bob('GET', path)).status, 404);
  assert.equal((await bob('PATCH', path, { title: 'Hijacked' })).status, 404);

  // Viewer: can read, appears under "shared", cannot write.
  assert.equal((await alice('PUT', `${path}/shares`, { email: 'bob@example.com', role: 'viewer' })).status, 200);
  const asViewer = await bob('GET', path);
  assert.equal(asViewer.status, 200);
  assert.equal(asViewer.body.role, 'viewer');
  assert.equal(asViewer.body.shares, undefined, 'only the owner sees the share list');
  const bobList = (await bob('GET', '/documents')).body;
  assert.ok(bobList.shared.some((d) => d.id === created.id && d.owner_name === 'Alice Chen'));
  assert.ok(!bobList.owned.some((d) => d.id === created.id));
  assert.equal((await bob('PATCH', path, { content: '<p>nope</p>', version: 1 })).status, 403);

  // Editor: can write, but still cannot share or delete.
  await alice('PUT', `${path}/shares`, { email: 'bob@example.com', role: 'editor' });
  const saved = await bob('PATCH', path, { content: '<p>Edited by Bob</p>', version: 1 });
  assert.equal(saved.status, 200);
  assert.equal(saved.body.version, 2);
  assert.equal((await bob('PUT', `${path}/shares`, { email: 'carol@example.com' })).status, 403);
  assert.equal((await bob('DELETE', path)).status, 403);

  // Owner sees the edit and the share list, then revokes.
  const asOwner = (await alice('GET', path)).body;
  assert.equal(asOwner.content, '<p>Edited by Bob</p>');
  assert.deepEqual(asOwner.shares.map((s) => [s.email, s.role]), [['bob@example.com', 'editor']]);
  await alice('DELETE', `${path}/shares/2`);
  assert.equal((await bob('GET', path)).status, 404);
});

test('sharing validates its input', async () => {
  const alice = await login('alice');
  const { body } = await alice('POST', '/documents', {});
  const shares = `/documents/${body.id}/shares`;
  assert.equal((await alice('PUT', shares, { email: 'nobody@example.com' })).status, 404);
  assert.equal((await alice('PUT', shares, { email: 'alice@example.com' })).status, 400);
  assert.equal((await alice('PUT', shares, { email: 'bob@example.com', role: 'admin' })).status, 400);
});

test('saved content keeps formatting and strips anything executable', async () => {
  const alice = await login('alice');
  const { body } = await alice('POST', '/documents', { title: 'XSS check' });
  const dirty =
    '<h1>Title</h1><p><strong>bold</strong> <em>it</em> <u>under</u></p>' +
    '<ol><li data-list="bullet">item</li></ol>' +
    '<script>alert(1)</script><img src=x onerror="alert(1)">' +
    '<p onclick="alert(1)" style="position:fixed">x</p><a href="javascript:alert(1)">link</a>';
  assert.equal((await alice('PATCH', `/documents/${body.id}`, { content: dirty, version: 1 })).status, 200);
  const { content } = (await alice('GET', `/documents/${body.id}`)).body;
  assert.match(content, /<h1>Title<\/h1>/);
  assert.match(content, /<strong>bold<\/strong> <em>it<\/em> <u>under<\/u>/);
  assert.match(content, /<li data-list="bullet">item<\/li>/);
  assert.doesNotMatch(content, /script|onerror|onclick|javascript:|<img|style=/i);
});

test('a stale save is rejected with 409 instead of overwriting newer content', async () => {
  const alice = await login('alice');
  const { body } = await alice('POST', '/documents', {});
  const path = `/documents/${body.id}`;
  assert.equal((await alice('PATCH', path, { content: '<p>first</p>', version: 1 })).status, 200);
  const stale = await alice('PATCH', path, { content: '<p>stale tab</p>', version: 1 });
  assert.equal(stale.status, 409);
  assert.equal(stale.body.version, 2);
  assert.equal((await alice('GET', path)).body.content, '<p>first</p>');
  // Renaming does not need a version and does not bump it.
  const renamed = await alice('PATCH', path, { title: 'Renamed' });
  assert.deepEqual([renamed.status, renamed.body.title, renamed.body.version], [200, 'Renamed', 2]);
  assert.equal((await alice('PATCH', path, { title: '   ' })).status, 400);
});

test('file import creates an editable document and rejects unsupported types', async () => {
  const alice = await login('alice');
  const upload = (name, text) => {
    const form = new FormData();
    form.append('file', new Blob([text]), name);
    return alice('POST', '/documents/import', form);
  };

  const md = await upload('Meeting notes.md', '# Agenda\n\n- **Budget**\n- Hiring\n\n<script>alert(1)</script>');
  assert.equal(md.status, 201);
  const doc = (await alice('GET', `/documents/${md.body.id}`)).body;
  assert.equal(doc.title, 'Meeting notes');
  assert.equal(doc.role, 'owner');
  assert.match(doc.content, /<h1>Agenda<\/h1>/);
  assert.match(doc.content, /<li><strong>Budget<\/strong><\/li>/);
  assert.doesNotMatch(doc.content, /script/);

  const txt = await upload('plain.txt', 'line one\n<b>not html</b>');
  assert.equal((await alice('GET', `/documents/${txt.body.id}`)).body.content, '<p>line one</p><p>&lt;b&gt;not html&lt;/b&gt;</p>');

  const docx = await upload('Kickoff.docx', readFileSync(new URL('../samples/sample.docx', import.meta.url)));
  assert.equal(docx.status, 201);
  const word = (await alice('GET', `/documents/${docx.body.id}`)).body.content;
  assert.match(word, /<h1>Project kickoff notes<\/h1>/);
  assert.match(word, /<strong>bold<\/strong>, <em>italic<\/em> and <u>underlined<\/u>/);
  assert.match(word, /<ul><li>Confirm scope with the team<\/li>/);

  assert.equal((await upload('malware.exe', 'MZ')).status, 400);
  assert.equal((await upload('fake.docx', 'this is not a zip')).status, 400);
  assert.equal((await upload('big.txt', 'x'.repeat(2 * 1024 * 1024 + 1))).status, 413);
});
