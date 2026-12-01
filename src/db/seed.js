import { htmlToText } from '../content/sanitize.js';
import { hashPassword } from '../security/passwords.js';

// Demo accounts for reviewers. The password is public on purpose and is shown on the sign-in page
// when demo mode is on. Demo mode is off by default in production (SEED_DEMO_DATA=true enables it).
export const DEMO_PASSWORD = 'docs-demo-2026';
export const DEMO_USERS = [
  { email: 'alice@example.com', name: 'Alice Chen' },
  { email: 'bob@example.com', name: 'Bob Okafor' },
  { email: 'carol@example.com', name: 'Carol Diaz' },
];

const WELCOME = `<h1>Welcome to Draftboard</h1>
<p>This document is owned by <strong>Alice</strong> and shared with <strong>Bob</strong> as an <em>editor</em>.</p>
<h2>Things to try</h2>
<ul><li>Format text with the toolbar: <strong>bold</strong>, <em>italic</em>, <u>underline</u>, headings, lists and code blocks.</li>
<li>Import a .txt, .md or .docx file from the dashboard, then export it in another format.</li>
<li>Open Share and give Carol view-only access, then sign in as Carol.</li>
<li>Open History to see earlier versions and restore one.</li></ul>`;

export async function seedDemoData(db, config) {
  const { rows } = await db.execute({
    sql: `SELECT COUNT(*) AS n FROM users WHERE email IN (${DEMO_USERS.map(() => '?').join(',')})`,
    args: DEMO_USERS.map((u) => u.email),
  });
  if (rows[0].n === DEMO_USERS.length) return;

  const now = new Date().toISOString();
  const hash = await hashPassword(DEMO_PASSWORD, config.password);
  // Users are matched by email, never by a fixed id, so seeding a database that already has
  // accounts cannot attach demo data to a real user. INSERT OR IGNORE keeps it safe when two
  // serverless instances cold-start together.
  const idOf = (email) => `(SELECT id FROM users WHERE email = '${email}')`;
  const [alice, bob] = DEMO_USERS.map((u) => idOf(u.email));
  await db.batch(
    [
      ...DEMO_USERS.map((u) => ({
        sql: `INSERT OR IGNORE INTO users (email, name, pw_hash, created_at, email_verified_at, password_changed_at)
              VALUES (?, ?, ?, ?, ?, ?)`,
        args: [u.email, u.name, hash, now, now, now],
      })),
      {
        sql: `INSERT OR IGNORE INTO documents
                (id, owner_id, title, content, content_text, version, created_at, updated_at, updated_by)
              VALUES ('welcome', ${alice}, 'Welcome to Draftboard', ?, ?, 1, ?, ?, ${alice})`,
        args: [WELCOME, htmlToText(WELCOME), now, now],
      },
      `INSERT OR IGNORE INTO shares (doc_id, user_id, role)
       SELECT 'welcome', ${bob}, 'editor' WHERE (SELECT owner_id FROM documents WHERE id = 'welcome') = ${alice}`,
      {
        sql: `INSERT INTO document_versions (doc_id, version, title, content, created_by, created_at, saved_at, label)
              SELECT 'welcome', 1, 'Welcome to Draftboard', ?, ${alice}, ?, ?, 'Created'
              WHERE NOT EXISTS (SELECT 1 FROM document_versions WHERE doc_id = 'welcome')`,
        args: [WELCOME, now, now],
      },
    ],
    'write',
  );
}
