import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { loadConfig } from '../../src/config.js';
import { startApp } from '../helpers.js';

// Liveblocks is replaced by a fake: these tests check what this server asks it for, not the service.
const fake = { requests: [], status: 200 };
async function collabFetch(url, options) {
  fake.requests.push({ url, auth: options.headers.Authorization, body: JSON.parse(options.body) });
  const body = fake.status === 200 ? { token: 'room-token-123' } : { error: 'nope' };
  return new Response(JSON.stringify(body), { status: fake.status, headers: { 'content-type': 'application/json' } });
}

let app, alice, bob, carol;
before(async () => {
  app = await startApp({ collab: { secret: 'sk_test_secret' } }, { collabFetch });
  [alice, bob, carol] = [await app.as('alice'), await app.as('bob'), await app.as('carol')];
});
after(() => app.close());

test('live editing is advertised only when configured', async () => {
  assert.equal((await app.client().get('/session')).body.collabEnabled, true);
  const plain = await startApp();
  try {
    assert.equal((await plain.client().get('/session')).body.collabEnabled, false);
    const c = await plain.as('alice');
    assert.equal((await c.post('/documents/welcome/collab-token')).status, 404);
  } finally {
    await plain.close();
  }
});

test('room tokens follow document roles: editors write, viewers only watch, others get nothing', async () => {
  const id = (await alice.post('/documents', { title: 'Live doc' })).body.id;
  await alice.put(`/documents/${id}/shares`, { email: 'bob@example.com', role: 'editor' });
  await alice.put(`/documents/${id}/shares`, { email: 'carol@example.com', role: 'viewer' });
  const room = `draftboard:doc:${id}`;

  const forAlice = await alice.post(`/documents/${id}/collab-token`);
  assert.deepEqual(forAlice.body, { token: 'room-token-123', role: 'owner' });
  const sent = fake.requests.at(-1);
  assert.equal(sent.url, 'https://api.liveblocks.io/v2/authorize-user');
  assert.equal(sent.auth, 'Bearer sk_test_secret');
  assert.deepEqual(sent.body, {
    userId: '1',
    userInfo: { name: 'Alice Chen' },
    permissions: { [room]: ['room:write'] },
  });

  await bob.post(`/documents/${id}/collab-token`);
  assert.deepEqual(fake.requests.at(-1).body.permissions, { [room]: ['room:write'] });
  await carol.post(`/documents/${id}/collab-token`);
  assert.deepEqual(fake.requests.at(-1).body.permissions, { [room]: ['room:read', 'room:presence:write'] });

  // Only ever the one room asked for.
  assert.ok(fake.requests.every((r) => Object.keys(r.body.permissions).length === 1));

  const before = fake.requests.length;
  const stranger = await app
    .client()
    .post('/auth/register', { name: 'Eve', email: 'eve-live@example.com', password: 'a-long-passphrase' });
  assert.equal(stranger.status, 201);
  const eve = app.client();
  await eve.login('eve-live@example.com', 'a-long-passphrase');
  assert.equal((await eve.post(`/documents/${id}/collab-token`)).status, 404);
  assert.equal((await app.client().post(`/documents/${id}/collab-token`)).status, 401);
  assert.equal(fake.requests.length, before, 'no token is requested for someone without access');
});

test('a Liveblocks failure is reported as unavailable, without details', async () => {
  fake.status = 500;
  const res = await alice.post('/documents/welcome/collab-token');
  fake.status = 200;
  assert.equal(res.status, 502);
  assert.equal(res.body.error.code, 'collab_unavailable');
  assert.doesNotMatch(JSON.stringify(res.body), /sk_|nope/);
});

test('config: the Liveblocks key must look like a secret key', () => {
  assert.throws(() => loadConfig({ LIVEBLOCKS_SECRET_KEY: 'pk_public_key' }), /LIVEBLOCKS_SECRET_KEY/);
  assert.deepEqual(loadConfig({ LIVEBLOCKS_SECRET_KEY: 'sk_abc' }).collab, { secret: 'sk_abc' });
  assert.equal(loadConfig({}).collab, null);
});
