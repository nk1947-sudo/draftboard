import { createClient } from '@libsql/client';
import { randomBytes, scryptSync, timingSafeEqual } from 'node:crypto';
import { mkdirSync } from 'node:fs';

// Seeded demo accounts. The password is public on purpose: it is printed on the login page
// and in the README so reviewers can switch users and test sharing.
export const DEMO_PASSWORD = 'docs-demo-2026';
export const DEMO_USERS = [
  { id: 1, email: 'alice@example.com', name: 'Alice Chen' },
  { id: 2, email: 'bob@example.com', name: 'Bob Okafor' },
  { id: 3, email: 'carol@example.com', name: 'Carol Diaz' },
];

export function hashPassword(password, salt = randomBytes(16).toString('hex')) {
  return `${salt}:${scryptSync(password, salt, 32).toString('hex')}`;
}

export function verifyPassword(password, stored) {
  const [salt, hash] = stored.split(':');
  const expected = Buffer.from(hash, 'hex');
  const actual = scryptSync(password, salt, expected.length);
  return timingSafeEqual(actual, expected);
}

const SCHEMA = [
  `CREATE TABLE IF NOT EXISTS users (
     id INTEGER PRIMARY KEY,
     email TEXT NOT NULL UNIQUE,
     name TEXT NOT NULL,
     pw_hash TEXT NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS documents (
     id TEXT PRIMARY KEY,
     owner_id INTEGER NOT NULL REFERENCES users(id),
     title TEXT NOT NULL,
     content TEXT NOT NULL DEFAULT '',
     version INTEGER NOT NULL DEFAULT 1,
     created_at TEXT NOT NULL,
     updated_at TEXT NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS shares (
     doc_id TEXT NOT NULL REFERENCES documents(id),
     user_id INTEGER NOT NULL REFERENCES users(id),
     role TEXT NOT NULL CHECK (role IN ('viewer', 'editor')),
     PRIMARY KEY (doc_id, user_id))`,
  `CREATE INDEX IF NOT EXISTS shares_user ON shares(user_id)`,
];

const WELCOME = `<h1>Welcome to Draftboard</h1>
<p>This document is owned by <strong>Alice</strong> and shared with <strong>Bob</strong> as an <em>editor</em>.</p>
<h2>Things to try</h2>
<ul><li>Format text with the toolbar: <strong>bold</strong>, <em>italic</em>, <u>underline</u>, headings and lists.</li>
<li>Import a .txt, .md or .docx file from the document list.</li>
<li>Sign in as Alice, open Share, and give Carol view-only access.</li></ul>`;

// Local dev and tests use a SQLite file. Production points the same client at a hosted
// libSQL database (Turso) through TURSO_DATABASE_URL, so there is one code path for both.
function defaultUrl() {
  if (process.env.TURSO_DATABASE_URL) return process.env.TURSO_DATABASE_URL;
  // Serverless file systems are read-only except /tmp. Data there is lost on cold start.
  return process.env.VERCEL ? 'file:/tmp/draftboard.db' : 'file:data/draftboard.db';
}

export async function openDb(url = defaultUrl()) {
  if (url === 'file:data/draftboard.db') mkdirSync('data', { recursive: true });
  const db = createClient({ url, authToken: process.env.TURSO_AUTH_TOKEN });
  await db.batch(SCHEMA, 'write');

  const { rows } = await db.execute('SELECT COUNT(*) AS n FROM users');
  if (!rows[0].n) {
    const now = new Date().toISOString();
    // INSERT OR IGNORE keeps this safe if two serverless instances cold-start together.
    await db.batch(
      [
        ...DEMO_USERS.map((u) => ({
          sql: 'INSERT OR IGNORE INTO users (id, email, name, pw_hash) VALUES (?, ?, ?, ?)',
          args: [u.id, u.email, u.name, hashPassword(DEMO_PASSWORD)],
        })),
        {
          sql: `INSERT OR IGNORE INTO documents (id, owner_id, title, content, version, created_at, updated_at)
                VALUES ('welcome', 1, 'Welcome to Draftboard', ?, 1, ?, ?)`,
          args: [WELCOME, now, now],
        },
        `INSERT OR IGNORE INTO shares (doc_id, user_id, role) VALUES ('welcome', 2, 'editor')`,
      ],
      'write',
    );
  }
  return db;
}
