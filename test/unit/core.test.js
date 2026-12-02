import assert from 'node:assert/strict';
import { test } from 'node:test';
import { loadConfig } from '../../src/config.js';
import { migrate, migrations } from '../../src/db/migrations.js';
import { openDb } from '../../src/db/index.js';
import * as s from '../../src/http/schemas.js';
import { hashPassword, needsRehash, verifyPassword } from '../../src/security/passwords.js';
import { hashToken, randomToken, safeEqual } from '../../src/security/tokens.js';
import { createRateLimiter } from '../../src/services/rateLimiter.js';
import { testConfig } from '../helpers.js';

const FAST = { N: 1024, r: 8, p: 1 };

test('passwords: hash verifies, wrong password fails, hashes are salted', async () => {
  const a = await hashPassword('correct horse battery', FAST);
  const b = await hashPassword('correct horse battery', FAST);
  assert.notEqual(a, b);
  assert.match(a, /^scrypt\$1024\$8\$1\$/);
  assert.equal(await verifyPassword('correct horse battery', a), true);
  assert.equal(await verifyPassword('correct horse batterx', a), false);
  assert.equal(await verifyPassword('anything', 'garbage'), false);
  assert.equal(await verifyPassword('anything', ''), false);
});

test('passwords: legacy hashes still verify and are flagged for upgrade', async () => {
  const { scryptSync } = await import('node:crypto');
  const legacy = `abcd:${scryptSync('old-password', 'abcd', 32).toString('hex')}`;
  assert.equal(await verifyPassword('old-password', legacy), true);
  assert.equal(await verifyPassword('wrong', legacy), false);
  assert.equal(needsRehash(legacy, FAST), true);
  assert.equal(needsRehash(await hashPassword('x', FAST), FAST), false);
  assert.equal(needsRehash(await hashPassword('x', FAST), { N: 2048, r: 8, p: 1 }), true);
});

test('tokens: random, hashed deterministically, compared in constant time', () => {
  assert.notEqual(randomToken(), randomToken());
  assert.ok(randomToken().length >= 43);
  assert.equal(hashToken('a'), hashToken('a'));
  assert.notEqual(hashToken('a'), hashToken('b'));
  assert.equal(safeEqual('abc', 'abc'), true);
  assert.equal(safeEqual('abc', 'abd'), false);
  assert.equal(safeEqual('abc', 'abcd'), false);
  assert.equal(safeEqual(undefined, 'abc'), false);
});

test('config: sensible defaults in development', () => {
  const c = loadConfig({});
  assert.equal(c.env, 'development');
  assert.equal(c.port, 3000);
  assert.equal(c.isProd, false);
  assert.equal(c.seedDemo, true);
  assert.equal(c.db.url, 'file:data/draftboard.db');
});

test('config: production is locked down by default', () => {
  const c = loadConfig({ NODE_ENV: 'production' });
  assert.equal(c.isProd, true);
  assert.equal(c.seedDemo, false, 'demo accounts must be opt-in in production');
  const vercel = loadConfig({ VERCEL: '1', VERCEL_PROJECT_PRODUCTION_URL: 'draftboard.example.app' });
  assert.equal(vercel.isProd, true);
  assert.equal(vercel.trustProxy, 1);
  assert.equal(vercel.ephemeralStorage, true);
  assert.equal(vercel.appUrl, 'https://draftboard.example.app');
  assert.equal(vercel.db.url, 'file:/tmp/draftboard.db');
});

test('config: invalid or incomplete settings fail at startup with a clear message', () => {
  assert.throws(() => loadConfig({ PORT: 'abc' }), /Invalid environment configuration: PORT/);
  assert.throws(() => loadConfig({ NODE_ENV: 'staging' }), /NODE_ENV/);
  assert.throws(() => loadConfig({ TURSO_DATABASE_URL: 'libsql://db.example.io' }), /TURSO_AUTH_TOKEN is required/);
  assert.throws(() => loadConfig({ RESEND_API_KEY: 'k' }), /MAIL_FROM is required/);
  assert.throws(() => loadConfig({ SEED_DEMO_DATA: 'yes' }), /SEED_DEMO_DATA/);
  assert.equal(loadConfig({ PORT: '' }).port, 3000, 'empty values count as unset');
});

test('schemas: reject unknown fields, weak passwords and malformed input', () => {
  assert.throws(() => s.register.parse({ name: 'A', email: 'a@example.com', password: 'short' }), /at least 10/);
  assert.throws(() => s.register.parse({ name: 'A', email: 'nope', password: 'long-enough-pw' }), /valid email/);
  assert.throws(() =>
    s.register.parse({ name: 'A', email: 'a@example.com', password: 'long-enough-pw', role: 'admin' }),
  );
  assert.equal(
    s.register.parse({ name: ' A ', email: ' A@Example.COM ', password: 'long-enough-pw' }).email,
    'a@example.com',
  );
  assert.throws(() => s.updateDocument.parse({}), /Nothing to update/);
  assert.throws(() => s.updateDocument.parse({ content: '<p>x</p>' }), /version number is required/);
  assert.throws(() => s.updateDocument.parse({ title: '   ' }), /cannot be empty/);
  assert.throws(() => s.share.parse({ email: 'a@example.com', role: 'owner' }), /viewer or editor/);
  assert.throws(() => s.listDocuments.parse({ sort: 'owner_id; DROP TABLE users' }));
  assert.throws(() => s.listDocuments.parse({ limit: '1000' }));
  assert.throws(() => s.docParams.parse({ id: '../etc/passwd' }), /Invalid document id/);
  assert.deepEqual(s.listDocuments.parse({}), { view: 'all', sort: 'updated', limit: 50, offset: 0 });
});

test('migrations: ids are sequential, run once, and re-running is a no-op', async () => {
  assert.deepEqual(
    migrations.map((m) => m.id),
    migrations.map((_, i) => i + 1),
  );
  const { config } = testConfig({ seedDemo: false });
  const db = await openDb(config);
  const applied = await db.execute('SELECT id FROM schema_migrations ORDER BY id');
  assert.deepEqual(
    applied.rows.map((r) => r.id),
    migrations.map((m) => m.id),
  );
  assert.equal(await migrate(db), migrations.at(-1).id);
  assert.equal((await db.execute('SELECT COUNT(*) AS n FROM schema_migrations')).rows[0].n, migrations.length);
  db.close();
});

test('migrations: a database from the first release is upgraded in place with its data intact', async () => {
  const { createClient } = await import('@libsql/client');
  const { config } = testConfig({ seedDemo: false });
  const old = createClient({ url: config.db.url });
  await old.batch(
    [
      ...migrations[0].statements,
      `INSERT INTO users (id, email, name, pw_hash) VALUES (1, 'old@example.com', 'Old User', 'abcd:00')`,
      `INSERT INTO documents (id, owner_id, title, content, version, created_at, updated_at)
       VALUES ('d1', 1, 'Legacy', '<p>Hello <strong>world</strong></p>', 3, '2026-01-01T00:00:00.000Z', '2026-01-02T00:00:00.000Z')`,
    ],
    'write',
  );
  old.close();

  const db = await openDb(config);
  const doc = (await db.execute(`SELECT * FROM documents WHERE id = 'd1'`)).rows[0];
  assert.equal(doc.title, 'Legacy');
  assert.equal(doc.version, 3);
  assert.equal(doc.content_text, 'Hello world', 'search text is backfilled');
  assert.equal(doc.updated_by, 1);
  assert.equal(doc.deleted_at, null);
  db.close();
});

test("the document list query is driven by the caller's own ids, not a scan of live documents", async () => {
  const { config } = testConfig();
  const db = await openDb(config);
  const plan = await db.execute({
    sql: `EXPLAIN QUERY PLAN SELECT d.id FROM documents d
          WHERE d.id IN (SELECT id FROM documents WHERE owner_id = :me UNION SELECT doc_id FROM shares WHERE user_id = :me)
            AND d.deleted_at IS NULL`,
    args: { me: 1 },
  });
  const steps = plan.rows.map((r) => r.detail).join(' | ');
  assert.match(steps, /SEARCH d USING (INDEX sqlite_autoindex_documents_1|PRIMARY KEY)/, steps);
  assert.doesNotMatch(steps, /SCAN d\b|documents_deleted|documents_trashed/, steps);
  db.close();
});

test('database: foreign keys are enforced', async () => {
  const { config } = testConfig({ seedDemo: false });
  const db = await openDb(config);
  await assert.rejects(
    db.execute(`INSERT INTO documents (id, owner_id, title, created_at, updated_at) VALUES ('x', 999, 't', 'n', 'n')`),
    /FOREIGN KEY/i,
  );
  db.close();
});

test('rate limiter: allows up to the limit, then blocks until the window passes', async () => {
  const { config } = testConfig({ seedDemo: false });
  const db = await openDb(config);
  const limiter = createRateLimiter(db);
  const rule = { limit: 3, windowSec: 60 };
  for (let i = 0; i < 3; i++) assert.equal((await limiter.hit('k', rule)).allowed, true);
  const blocked = await limiter.hit('k', rule);
  assert.equal(blocked.allowed, false);
  assert.ok(blocked.retryAfter > 0 && blocked.retryAfter <= 60);
  assert.equal((await limiter.hit('other', rule)).allowed, true, 'keys are independent');
  await assert.rejects(limiter.enforce('k', rule), { status: 429, code: 'rate_limited' });

  // Age the window instead of sleeping.
  await db.execute(`UPDATE rate_limits SET window_start = window_start - 61 WHERE key = 'k'`);
  assert.equal((await limiter.hit('k', rule)).allowed, true);
  await limiter.reset('k');
  assert.equal((await db.execute(`SELECT COUNT(*) AS n FROM rate_limits WHERE key = 'k'`)).rows[0].n, 0);
  db.close();
});

test('access-log route labels never carry ids, numbers or email addresses', async () => {
  const { routeLabel } = await import('../../src/http/middleware.js');
  const id = '1f3a864c-3dd0-476b-ab92-94c3448bb0f1';
  assert.equal(routeLabel(`/api/documents/${id}`), '/api/documents/:id');
  assert.equal(routeLabel(`/api/documents/${id}/versions/42/restore`), '/api/documents/:id/versions/:n/restore');
  assert.equal(
    routeLabel(`/api/documents/${id}/invitations/someone%40example.com`),
    '/api/documents/:id/invitations/:email',
  );
  assert.equal(routeLabel(`/api/account/sessions/${id}`), '/api/account/sessions/:id');
  assert.equal(routeLabel('/api/documents'), '/api/documents');
});

test('the serverless entry loads on runtimes without require() of ES modules (Vercel)', async () => {
  // Vercel's Node runtime cannot require() an ES-only package from CommonJS. Node 22 locally can,
  // which once hid a dependency that crashed every request in production.
  const { execFileSync } = await import('node:child_process');
  const out = execFileSync(
    process.execPath,
    [
      '--no-experimental-require-module',
      '--input-type=module',
      '-e',
      "await import('./api/index.js'); console.log('loaded')",
    ],
    {
      env: {
        ...process.env,
        VERCEL: '1',
        LOG_LEVEL: 'silent',
        TURSO_DATABASE_URL: 'libsql://example.turso.io',
        TURSO_AUTH_TOKEN: 'x',
      },
      encoding: 'utf8',
    },
  );
  assert.match(out, /loaded/);
});
