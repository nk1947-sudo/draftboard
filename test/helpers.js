import { once } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApp } from '../src/app.js';
import { loadConfig } from '../src/config.js';
import { openDb } from '../src/db/index.js';
import { DEMO_PASSWORD } from '../src/db/seed.js';
import { createLogger } from '../src/logger.js';
import { createMemoryMailer } from '../src/services/mailer.js';

export { DEMO_PASSWORD };

/** Config for tests: an isolated temporary database and a cheap password hash so the suite stays fast. */
export function testConfig(overrides = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'draftboard-test-'));
  const config = loadConfig(
    { NODE_ENV: 'test', DATABASE_FILE: join(dir, 'test.db').replaceAll('\\', '/'), SEED_DEMO_DATA: 'true' },
    { password: { N: 1024, r: 8, p: 1 }, ...overrides },
  );
  return { config, dir };
}

/**
 * Starts the real app on a random port against a fresh database. Tests talk to it over HTTP,
 * exactly as a browser would, so routing, validation, sessions and SQL are all exercised.
 */
export async function startApp(overrides = {}, { googleFetch, collabFetch } = {}) {
  const { config, dir } = testConfig(overrides);
  const logger = createLogger('silent');
  const db = await openDb(config, logger);
  const mailer = createMemoryMailer();
  const server = createApp({ config, db, logger, mailer, googleFetch, collabFetch }).listen(0);
  await once(server, 'listening');
  const origin = `http://127.0.0.1:${server.address().port}`;

  /** An HTTP client with its own cookie jar and CSRF token, like one browser profile. */
  function client() {
    let cookie = '';
    let csrf = '';
    const request = async (method, path, body, extraHeaders = {}) => {
      const isForm = body instanceof FormData;
      const res = await fetch(`${origin}/api${path}`, {
        method,
        headers: {
          ...(cookie ? { cookie } : {}),
          ...(csrf ? { 'x-csrf-token': csrf } : {}),
          ...(body && !isForm ? { 'content-type': 'application/json' } : {}),
          ...extraHeaders,
        },
        body: isForm ? body : body && JSON.stringify(body),
      });
      const setCookie = res.headers.getSetCookie()[0];
      if (setCookie) cookie = setCookie.split(';')[0].endsWith('=') ? '' : setCookie.split(';')[0];
      const type = res.headers.get('content-type') || '';
      const parsed = type.includes('json') ? await res.json() : Buffer.from(await res.arrayBuffer());
      if (parsed?.csrfToken) csrf = parsed.csrfToken;
      return { status: res.status, body: parsed, headers: res.headers };
    };
    const api = {
      get: (path) => request('GET', path),
      post: (path, body, headers) => request('POST', path, body, headers),
      put: (path, body) => request('PUT', path, body),
      patch: (path, body) => request('PATCH', path, body),
      delete: (path, body) => request('DELETE', path, body),
      request,
      get cookie() {
        return cookie;
      },
      set cookie(value) {
        cookie = value;
      },
      set csrf(value) {
        csrf = value;
      },
      get csrf() {
        return csrf;
      },
      login: async (email, password = DEMO_PASSWORD) => {
        const res = await request('POST', '/auth/login', { email, password });
        if (res.status !== 200) throw new Error(`login failed: ${res.status} ${JSON.stringify(res.body)}`);
        return api;
      },
    };
    return api;
  }

  return {
    origin,
    db,
    mailer,
    config,
    client,
    /** Convenience: a signed-in client for a seeded demo user ("alice", "bob", "carol"). */
    as: (name) => client().login(`${name}@example.com`),
    async close() {
      server.close();
      db.close();
      try {
        rmSync(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
      } catch {
        // Windows can keep the SQLite file locked briefly after close. It is in the OS temp dir.
      }
    },
  };
}

export function fileForm(name, content, type = '') {
  const form = new FormData();
  form.append('file', new Blob([content], { type }), name);
  return form;
}

/** Pulls the single-use token out of the most recent email sent to an address. */
export function tokenFromMail(mailer, to) {
  const mail = mailer.outbox.findLast((m) => m.to === to);
  return mail && /token=([\w-]+)/.exec(mail.text)?.[1];
}
