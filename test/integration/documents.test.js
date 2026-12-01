import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { after, before, test } from 'node:test';
import { fileForm, startApp } from '../helpers.js';

let app, alice, bob;
before(async () => {
  app = await startApp();
  alice = await app.as('alice');
  bob = await app.as('bob');
});
after(() => app.close());

const create = async (client, body = {}) => (await client.post('/documents', body)).body.id;

test('create, read, rename, save and reopen a document', async () => {
  const created = await alice.post('/documents', { title: 'Roadmap' });
  assert.equal(created.status, 201);
  const path = `/documents/${created.body.id}`;

  let doc = (await alice.get(path)).body;
  assert.deepEqual(
    { title: doc.title, content: doc.content, version: doc.version, role: doc.role, owner: doc.owner.name },
    { title: 'Roadmap', content: '', version: 1, role: 'owner', owner: 'Alice Chen' },
  );

  const saved = await alice.patch(path, { content: '<h1>Q3</h1><p><strong>Ship</strong> it</p>', version: 1 });
  assert.equal(saved.status, 200);
  assert.equal(saved.body.version, 2);
  assert.equal(saved.body.updatedByName, 'Alice Chen');

  const renamed = await alice.patch(path, { title: '  Roadmap 2027  ' });
  assert.deepEqual(
    [renamed.body.title, renamed.body.version],
    ['Roadmap 2027', 2],
    'rename trims and does not bump the version',
  );

  doc = (await alice.get(path)).body;
  assert.equal(doc.title, 'Roadmap 2027');
  assert.equal(doc.content, '<h1>Q3</h1><p><strong>Ship</strong> it</p>');
});

test('document input is validated', async () => {
  const id = await create(alice);
  const path = `/documents/${id}`;
  const check = async (res, status, code) => {
    assert.equal(res.status, status, JSON.stringify(res.body));
    assert.equal(res.body.error.code, code);
    assert.ok(res.body.error.requestId, 'errors carry a request id for support');
  };
  await check(await alice.patch(path, {}), 400, 'validation_error');
  await check(await alice.patch(path, { title: '   ' }), 400, 'validation_error');
  await check(await alice.patch(path, { title: 'x'.repeat(201) }), 400, 'validation_error');
  await check(await alice.patch(path, { content: '<p>x</p>' }), 400, 'validation_error');
  await check(await alice.patch(path, { content: '<p>x</p>', version: 'one' }), 400, 'validation_error');
  await check(await alice.patch(path, { content: 'x'.repeat(500_001), version: 1 }), 413, 'document_too_large');
  // Markup the sanitiser removes does not count, up to a hard bound on the raw input.
  const padded = `<p>ok</p>${'<span style="color:red"></span>'.repeat(20_000)}`;
  assert.ok(padded.length > 500_000);
  assert.equal((await alice.patch(path, { content: padded, version: 1 })).status, 200);
  assert.equal((await alice.get(path)).body.content, '<p>ok</p>');
  await check(await alice.patch(path, { title: 'ok', owner_id: 2 }), 400, 'validation_error');
  await check(await alice.get('/documents/does-not-exist'), 404, 'not_found');
  await check(await alice.get('/documents/..%2F..%2Fetc'), 400, 'validation_error');
  const malformed = await fetch(`${app.origin}/api/documents`, {
    method: 'POST',
    headers: { cookie: alice.cookie, 'x-csrf-token': alice.csrf, 'content-type': 'application/json' },
    body: '{not json',
  });
  assert.equal(malformed.status, 400);
  assert.equal((await malformed.json()).error.code, 'invalid_json');
});

test('a stale save is rejected with 409 and the newer content is kept', async () => {
  const id = await create(alice);
  const path = `/documents/${id}`;
  await alice.put(`${path}/shares`, { email: 'bob@example.com', role: 'editor' });

  assert.equal((await bob.patch(path, { content: '<p>Bob first</p>', version: 1 })).status, 200);
  const stale = await alice.patch(path, { content: '<p>Alice, unaware</p>', version: 1 });
  assert.equal(stale.status, 409);
  assert.equal(stale.body.error.code, 'version_conflict');
  assert.deepEqual(
    { version: stale.body.error.details.version, by: stale.body.error.details.updatedByName },
    { version: 2, by: 'Bob Okafor' },
  );
  assert.equal((await alice.get(path)).body.content, '<p>Bob first</p>');
});

test('conflict resolved as "keep mine" overwrites but preserves the other version in history', async () => {
  const id = await create(alice);
  const path = `/documents/${id}`;
  await alice.put(`${path}/shares`, { email: 'bob@example.com', role: 'editor' });
  await bob.patch(path, { content: '<p>Bob wrote this</p>', version: 1 });

  const conflict = await alice.patch(path, { content: '<p>Alice wrote this</p>', version: 1 });
  const resolved = await alice.patch(path, {
    content: '<p>Alice wrote this</p>',
    version: conflict.body.error.details.version,
    keepCurrentAsVersion: true,
  });
  assert.equal(resolved.status, 200);
  assert.equal((await alice.get(path)).body.content, '<p>Alice wrote this</p>');

  const { versions } = (await alice.get(`${path}/versions`)).body;
  const kept = versions.find((v) => v.label?.startsWith('Before overwrite'));
  assert.ok(kept, 'the overwritten state is checkpointed');
  assert.equal((await alice.get(`${path}/versions/${kept.id}`)).body.content, '<p>Bob wrote this</p>');
});

test('concurrent saves from the same version: exactly one wins', async () => {
  const id = await create(alice);
  const path = `/documents/${id}`;
  const results = await Promise.all(
    Array.from({ length: 8 }, (_, i) => alice.patch(path, { content: `<p>writer ${i}</p>`, version: 1 })),
  );
  const statuses = results.map((r) => r.status).sort();
  assert.deepEqual(statuses, [200, 409, 409, 409, 409, 409, 409, 409]);
  assert.equal((await alice.get(path)).body.version, 2);
});

test('listing: views, search, sorting and pagination', async () => {
  const carol = await app.as('carol');
  const ids = {};
  for (const title of ['Zebra notes', 'apple pie recipe', 'Mango budget']) ids[title] = await create(carol, { title });
  await carol.patch(`/documents/${ids['Mango budget']}`, {
    content: '<p>Quarterly <em>forecast</em> 100%_done</p>',
    version: 1,
  });
  const fromAlice = await create(alice, { title: 'From Alice' });
  await alice.put(`/documents/${fromAlice}/shares`, { email: 'carol@example.com', role: 'viewer' });

  const titles = async (query) => (await carol.get(`/documents?${query}`)).body.items.map((d) => d.title);

  assert.deepEqual(await titles('view=owned&sort=title'), ['apple pie recipe', 'Mango budget', 'Zebra notes']);
  assert.deepEqual(await titles('view=owned&sort=title&order=desc'), [
    'Zebra notes',
    'Mango budget',
    'apple pie recipe',
  ]);
  assert.deepEqual(await titles('view=shared'), ['From Alice']);
  assert.equal((await titles('view=all')).length, 4);
  assert.equal((await titles('view=owned&sort=updated'))[0], 'Mango budget', 'most recently edited first');

  // Search matches titles and body text, case-insensitively, and treats % and _ literally.
  assert.deepEqual(await titles('q=APPLE'), ['apple pie recipe']);
  assert.deepEqual(await titles('q=forecast'), ['Mango budget']);
  assert.deepEqual(await titles('q=100%25_done'), ['Mango budget']);
  assert.deepEqual(await titles('q=%25'), ['Mango budget'], 'a bare % is not a wildcard');
  assert.deepEqual(await titles('q=em'), [], 'markup is not searchable, only text');
  assert.deepEqual(await titles(`q=${encodeURIComponent("' OR 1=1 --")}`), []);

  const page1 = (await carol.get('/documents?view=owned&sort=title&limit=2')).body;
  const page2 = (await carol.get('/documents?view=owned&sort=title&limit=2&offset=2')).body;
  assert.deepEqual([page1.total, page1.items.length, page2.items.length], [3, 2, 1]);
  assert.equal(page2.items[0].title, 'Zebra notes');

  const item = (await carol.get('/documents?q=forecast')).body.items[0];
  assert.equal(item.snippet, 'Quarterly forecast 100%_done');
  assert.deepEqual([item.role, item.ownerName, item.starred], ['owner', 'Carol Diaz', false]);

  assert.equal((await carol.get('/documents?sort=password')).status, 400);
  assert.equal((await carol.get('/documents?limit=5000')).status, 400);
});

test('favorites and recent are per user', async () => {
  const id = await create(alice, { title: 'Starred by Alice only' });
  await alice.put(`/documents/${id}/shares`, { email: 'bob@example.com', role: 'viewer' });

  assert.equal((await alice.put(`/documents/${id}/star`, { starred: true })).body.starred, true);
  const starredIds = async (client) => (await client.get('/documents?view=starred')).body.items.map((d) => d.id);
  assert.ok((await starredIds(alice)).includes(id));
  assert.ok(!(await starredIds(bob)).includes(id), "Alice's star is not Bob's");
  assert.equal((await alice.get(`/documents/${id}`)).body.starred, true);

  // "Recent" lists what this user has opened, most recent first.
  const recentBefore = (await bob.get('/documents?view=recent')).body.items.map((d) => d.id);
  assert.ok(!recentBefore.includes(id));
  await bob.get(`/documents/${id}`);
  const recentAfter = (await bob.get('/documents?view=recent')).body.items.map((d) => d.id);
  assert.equal(recentAfter[0], id);

  await alice.put(`/documents/${id}/star`, { starred: false });
  assert.ok(!(await starredIds(alice)).includes(id));
  assert.equal((await alice.put(`/documents/${id}/star`, { starred: 'yes' })).status, 400);
});

test('trash, restore and permanent delete', async () => {
  const id = await create(alice, { title: 'Disposable' });
  const path = `/documents/${id}`;
  await alice.put(`${path}/shares`, { email: 'bob@example.com', role: 'editor' });

  assert.equal((await alice.delete(`${path}/permanent`)).status, 409, 'must be in the trash first');
  assert.equal((await alice.delete(path)).status, 200);

  // In the trash: gone from normal views for everyone, visible only in the owner's trash.
  assert.equal((await alice.get(path)).status, 404);
  assert.equal((await bob.get(path)).status, 404);
  assert.equal((await alice.patch(path, { title: 'Still editing?' })).status, 404);
  const inList = async (client, view) =>
    (await client.get(`/documents?view=${view}`)).body.items.some((d) => d.id === id);
  assert.equal(await inList(alice, 'all'), false);
  assert.equal(await inList(alice, 'trash'), true);
  assert.equal(await inList(bob, 'trash'), false);

  assert.equal((await alice.post(`${path}/restore`)).status, 200);
  assert.equal((await bob.get(path)).status, 200, 'sharing survives a restore');
  assert.equal((await alice.post(`${path}/restore`)).status, 409);

  await alice.delete(path);
  assert.equal((await alice.delete(`${path}/permanent`)).status, 200);
  assert.equal((await alice.post(`${path}/restore`)).status, 404);
  for (const table of ['shares', 'document_versions', 'activity', 'document_user_state']) {
    const { rows } = await app.db.execute({ sql: `SELECT COUNT(*) AS n FROM ${table} WHERE doc_id = ?`, args: [id] });
    assert.equal(rows[0].n, 0, `${table} rows are removed with the document`);
  }
});

test('trash older than the retention period is purged at startup', async () => {
  const { purgeExpired } = await import('../../src/db/index.js');
  const oldId = await create(alice, { title: 'Old trash' });
  const freshId = await create(alice, { title: 'Fresh trash' });
  await alice.delete(`/documents/${oldId}`);
  await alice.delete(`/documents/${freshId}`);
  await app.db.execute({
    sql: `UPDATE documents SET deleted_at = '2020-01-01T00:00:00.000Z' WHERE id = ?`,
    args: [oldId],
  });
  await purgeExpired(app.db, app.config);
  const trash = (await alice.get('/documents?view=trash')).body.items.map((d) => d.id);
  assert.ok(!trash.includes(oldId));
  assert.ok(trash.includes(freshId));
});

test('duplicate makes an independent copy owned by the person duplicating', async () => {
  const id = await create(alice, { title: 'Template', content: '<p>Original</p>' });
  await alice.put(`/documents/${id}/shares`, { email: 'bob@example.com', role: 'viewer' });

  const copy = await bob.post(`/documents/${id}/duplicate`);
  assert.equal(copy.status, 201);
  const copied = (await bob.get(`/documents/${copy.body.id}`)).body;
  assert.deepEqual([copied.title, copied.content, copied.role], ['Copy of Template', '<p>Original</p>', 'owner']);
  assert.equal((await alice.get(`/documents/${copy.body.id}`)).status, 404, 'the copy is private to Bob');

  await bob.patch(`/documents/${copy.body.id}`, { content: '<p>Changed</p>', version: 1 });
  assert.equal((await alice.get(`/documents/${id}`)).body.content, '<p>Original</p>');
});

test('version history: checkpoints, folding, preview and restore', async () => {
  const id = await create(alice, { title: 'Versioned' });
  const path = `/documents/${id}`;
  await alice.put(`${path}/shares`, { email: 'bob@example.com', role: 'editor' });

  await alice.patch(path, { content: '<p>Alice draft 1</p>', version: 1 });
  await alice.patch(path, { content: '<p>Alice draft 2</p>', version: 2 });
  await bob.patch(path, { content: '<p>Bob rewrite</p>', version: 3 });

  let { versions } = (await alice.get(`${path}/versions`)).body;
  // Newest first: Bob's checkpoint, Alice's two saves folded into one, and the creation checkpoint.
  assert.deepEqual(
    versions.map((v) => [v.authorName, v.label]),
    [
      ['Bob Okafor', null],
      ['Alice Chen', null],
      ['Alice Chen', 'Created'],
    ],
  );
  const aliceVersion = versions[1];
  assert.equal((await alice.get(`${path}/versions/${aliceVersion.id}`)).body.content, '<p>Alice draft 2</p>');

  const restored = await alice.post(`${path}/versions/${aliceVersion.id}/restore`);
  assert.equal(restored.status, 200);
  assert.equal(restored.body.content, '<p>Alice draft 2</p>');
  assert.equal(restored.body.version, 5);
  ({ versions } = (await alice.get(`${path}/versions`)).body);
  assert.match(versions[0].label, /^Restored version from/);
  assert.ok(
    versions.some((v) => v.authorName === 'Bob Okafor'),
    "Bob's version is still there, so a restore can be undone",
  );

  // A stale client that loaded before the restore cannot overwrite it.
  assert.equal((await bob.patch(path, { content: '<p>stale</p>', version: 4 })).status, 409);

  // Version ids cannot be used across documents.
  const other = await create(bob, { title: "Bob's own" });
  assert.equal((await bob.get(`/documents/${other}/versions/${aliceVersion.id}`)).status, 404);
  assert.equal((await bob.post(`/documents/${other}/versions/${aliceVersion.id}/restore`)).status, 404);
});

test('version history keeps only the newest checkpoints', async () => {
  const small = await startApp({ documents: { maxVersions: 3, versionWindowMs: 0 } });
  try {
    const a = await small.as('alice');
    const id = (await a.post('/documents', {})).body.id;
    for (let v = 1; v <= 6; v++) await a.patch(`/documents/${id}`, { content: `<p>save ${v}</p>`, version: v });
    const { versions } = (await a.get(`/documents/${id}/versions`)).body;
    assert.equal(versions.length, 3);
    assert.equal((await a.get(`/documents/${id}/versions/${versions[0].id}`)).body.content, '<p>save 6</p>');
  } finally {
    await small.close();
  }
});

test('activity log records who did what', async () => {
  const id = await create(alice, { title: 'Audited' });
  const path = `/documents/${id}`;
  await alice.patch(path, { title: 'Audited v2' });
  await alice.put(`${path}/shares`, { email: 'bob@example.com', role: 'viewer' });
  await alice.put(`${path}/shares`, { email: 'bob@example.com', role: 'editor' });
  await alice.delete(`${path}/shares/2`);
  const { activity } = (await alice.get(`${path}/activity`)).body;
  assert.deepEqual(
    activity.map((a) => a.action),
    ['access_revoked', 'role_changed', 'shared', 'renamed', 'created'],
  );
  assert.deepEqual(activity[3].detail, { from: 'Audited', to: 'Audited v2' });
  assert.ok(activity.every((a) => a.actorName === 'Alice Chen'));
});

test('import: txt, markdown and docx become editable documents', async () => {
  const md = await alice.post(
    '/documents/import',
    fileForm('Meeting notes.md', '# Agenda\n\n- **Budget**\n- Hiring\n\n<script>alert(1)</script>', 'text/markdown'),
  );
  assert.equal(md.status, 201);
  const mdDoc = (await alice.get(`/documents/${md.body.id}`)).body;
  assert.deepEqual([mdDoc.title, mdDoc.role], ['Meeting notes', 'owner']);
  assert.match(mdDoc.content, /<h1>Agenda<\/h1>/);
  assert.match(mdDoc.content, /<li><strong>Budget<\/strong><\/li>/);
  assert.doesNotMatch(mdDoc.content, /script/);

  const txt = await alice.post('/documents/import', fileForm('plain.txt', 'line one\n<b>not html</b>', 'text/plain'));
  assert.equal(
    (await alice.get(`/documents/${txt.body.id}`)).body.content,
    '<p>line one</p><p>&lt;b&gt;not html&lt;/b&gt;</p>',
  );

  const docx = await alice.post(
    '/documents/import',
    fileForm('Kickoff.docx', readFileSync(new URL('../../samples/sample.docx', import.meta.url))),
  );
  assert.equal(docx.status, 201);
  const word = (await alice.get(`/documents/${docx.body.id}`)).body.content;
  assert.match(word, /<h1>Project kickoff notes<\/h1>/);
  assert.match(word, /<strong>bold<\/strong>, <em>italic<\/em> and <u>underlined<\/u>/);
  assert.match(word, /<ul><li>Confirm scope with the team<\/li>/);
});

test('import: unsafe or unsupported uploads are rejected', async () => {
  const upload = (name, content, type) => alice.post('/documents/import', fileForm(name, content, type));
  const expect = async (res, status, code) => {
    assert.equal(res.status, status, JSON.stringify(res.body));
    assert.equal(res.body.error.code, code);
  };
  await expect(await upload('malware.exe', 'MZ'), 400, 'unsupported_file_type');
  await expect(await upload('page.html', '<script>alert(1)</script>', 'text/html'), 400, 'unsupported_file_type');
  await expect(await upload('fake.docx', 'this is not a zip'), 400, 'invalid_file');
  await expect(await upload('image.txt', 'x', 'image/png'), 400, 'unsupported_file_type');
  await expect(await upload('binary.txt', new Uint8Array([65, 0, 66])), 400, 'invalid_file');
  await expect(await upload('big.txt', 'x'.repeat(2 * 1024 * 1024 + 1)), 413, 'file_too_large');
  await expect(await alice.post('/documents/import', new FormData()), 400, 'invalid_upload');
  // Path components in a filename never reach the title or the file system.
  const traversal = await upload('../../etc/passwd.txt', 'hello', 'text/plain');
  assert.equal((await alice.get(`/documents/${traversal.body.id}`)).body.title, 'passwd');
});

test('export: txt, markdown, html and docx, with safe download headers', async () => {
  const content =
    '<h1>Report</h1><p><strong>Bold</strong> and <em>italic</em></p>' +
    '<ol><li data-list="bullet">One</li><li data-list="bullet" class="ql-indent-1">Nested</li><li data-list="ordered">First</li></ol>' +
    '<div class="ql-code-block-container"><div class="ql-code-block">const x = 1;</div></div>';
  const id = await create(alice, { title: 'Q3: "Results" / Summary', content });
  const get = (format) => alice.get(`/documents/${id}/export?format=${format}`);

  const txt = await get('txt');
  assert.equal(txt.status, 200);
  assert.match(txt.headers.get('content-type'), /text\/plain/);
  assert.match(txt.headers.get('content-disposition'), /attachment; filename="Q3 Results Summary\.txt"/);
  assert.equal(txt.body.toString(), 'Report\nBold and italic\nOne\nNested\nFirst\nconst x = 1;\n');

  const md = (await get('md')).body.toString();
  assert.match(md, /^# Report/);
  assert.match(md, /\*\*Bold\*\* and _italic_/);
  assert.match(md, /^-\s+One$/m);
  assert.match(md, /^\s+-\s+Nested$/m);
  assert.match(md, /^1\.\s+First$/m);
  assert.match(md, /```\nconst x = 1;\n```/);

  const html = (await get('html')).body.toString();
  assert.match(html, /<title>Q3: &quot;Results&quot; \/ Summary<\/title>/);
  assert.match(html, /<ul><li>One<ul><li>Nested<\/li><\/ul><\/li><\/ul><ol><li>First<\/li><\/ol>/);
  assert.match(html, /<pre><code>const x = 1;<\/code><\/pre>/);

  const docx = await get('docx');
  assert.match(docx.headers.get('content-type'), /wordprocessingml/);
  assert.equal(docx.body.subarray(0, 2).toString(), 'PK');

  assert.equal((await get('pdf')).status, 400);
  assert.equal((await bob.get(`/documents/${id}/export?format=txt`)).status, 404, 'export obeys access control');
});

test('export then import round trip keeps structure (docx and markdown)', async () => {
  const content =
    '<h1>Round trip</h1><p><strong>Bold</strong> text</p><ol><li data-list="bullet">Alpha</li><li data-list="ordered">Beta</li></ol>';
  const id = await create(alice, { title: 'Round trip', content });

  const docx = (await alice.get(`/documents/${id}/export?format=docx`)).body;
  const viaWord = await alice.post('/documents/import', fileForm('Round trip.docx', docx));
  assert.equal(viaWord.status, 201);
  const word = (await alice.get(`/documents/${viaWord.body.id}`)).body.content;
  assert.match(word, /<h1>Round trip<\/h1>/);
  assert.match(word, /<strong>Bold<\/strong> text/);
  assert.match(word, /<ul><li>Alpha<\/li><\/ul>/);
  assert.match(word, /<ol><li>Beta<\/li><\/ol>/);

  const md = (await alice.get(`/documents/${id}/export?format=md`)).body;
  const viaMd = await alice.post('/documents/import', fileForm('Round trip.md', md, 'text/markdown'));
  const markdown = (await alice.get(`/documents/${viaMd.body.id}`)).body.content;
  assert.match(markdown, /<h1>Round trip<\/h1>/);
  assert.match(markdown, /<ul>\s*<li>Alpha<\/li>\s*<\/ul>/);
});
