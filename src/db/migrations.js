import { htmlToText } from '../content/sanitize.js';

// Versioned, forward-only migrations. Each one runs once, atomically, and is recorded in
// schema_migrations. Never edit a migration that has shipped: add a new one.
export const migrations = [
  {
    id: 1,
    name: 'initial_schema',
    // IF NOT EXISTS so databases created by the first release (before migrations existed) are adopted.
    statements: [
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
    ],
  },
  {
    id: 2,
    name: 'auth_sessions_tokens_rate_limits',
    statements: [
      `ALTER TABLE users ADD COLUMN created_at TEXT`,
      `ALTER TABLE users ADD COLUMN email_verified_at TEXT`,
      `ALTER TABLE users ADD COLUMN password_changed_at TEXT`,
      // id is the SHA-256 of the cookie value; public_id is what the account page shows and revokes by.
      `CREATE TABLE sessions (
         id TEXT PRIMARY KEY,
         public_id TEXT NOT NULL UNIQUE,
         user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
         csrf_token TEXT NOT NULL,
         created_at TEXT NOT NULL,
         last_seen_at TEXT NOT NULL,
         expires_at TEXT NOT NULL,
         user_agent TEXT,
         ip TEXT)`,
      `CREATE INDEX sessions_user ON sessions(user_id)`,
      `CREATE INDEX sessions_expires ON sessions(expires_at)`,
      `CREATE TABLE auth_tokens (
         token_hash TEXT PRIMARY KEY,
         user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
         purpose TEXT NOT NULL CHECK (purpose IN ('password_reset', 'email_verify')),
         created_at TEXT NOT NULL,
         expires_at TEXT NOT NULL,
         used_at TEXT)`,
      `CREATE INDEX auth_tokens_user ON auth_tokens(user_id, purpose)`,
      `CREATE TABLE rate_limits (
         key TEXT PRIMARY KEY,
         count INTEGER NOT NULL,
         window_start INTEGER NOT NULL)`,
    ],
  },
  {
    id: 3,
    name: 'document_management',
    statements: [
      `ALTER TABLE documents ADD COLUMN deleted_at TEXT`,
      `ALTER TABLE documents ADD COLUMN updated_by INTEGER REFERENCES users(id)`,
      // Plain-text copy of the content, maintained on every write. Used for search and list snippets.
      `ALTER TABLE documents ADD COLUMN content_text TEXT NOT NULL DEFAULT ''`,
      `UPDATE documents SET updated_by = owner_id`,
      `CREATE TABLE document_user_state (
         user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
         doc_id TEXT NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
         starred INTEGER NOT NULL DEFAULT 0 CHECK (starred IN (0, 1)),
         last_opened_at TEXT,
         PRIMARY KEY (user_id, doc_id))`,
      `CREATE INDEX documents_owner ON documents(owner_id, deleted_at, updated_at)`,
      `CREATE INDEX documents_deleted ON documents(deleted_at)`,
    ],
    // Data backfill that needs application code (HTML to text) and so cannot be plain SQL.
    async after(db) {
      const { rows } = await db.execute(`SELECT id, content FROM documents WHERE content != '' AND content_text = ''`);
      for (const row of rows) {
        await db.execute({
          sql: 'UPDATE documents SET content_text = ? WHERE id = ?',
          args: [htmlToText(row.content), row.id],
        });
      }
    },
  },
  {
    id: 4,
    name: 'collaboration_versions_activity_invitations',
    statements: [
      // Checkpoints of a document. created_at is when the checkpoint was opened, saved_at is the
      // last save folded into it. label marks checkpoints that must never be folded into.
      `CREATE TABLE document_versions (
         id INTEGER PRIMARY KEY AUTOINCREMENT,
         doc_id TEXT NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
         version INTEGER NOT NULL,
         title TEXT NOT NULL,
         content TEXT NOT NULL,
         created_by INTEGER REFERENCES users(id),
         created_at TEXT NOT NULL,
         saved_at TEXT NOT NULL,
         label TEXT)`,
      `CREATE INDEX document_versions_doc ON document_versions(doc_id, id)`,
      `CREATE TABLE activity (
         id INTEGER PRIMARY KEY AUTOINCREMENT,
         doc_id TEXT NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
         actor_id INTEGER REFERENCES users(id),
         action TEXT NOT NULL,
         detail TEXT,
         created_at TEXT NOT NULL)`,
      `CREATE INDEX activity_doc ON activity(doc_id, id)`,
      // Access granted to an email address that has no account yet. Becomes a share on registration.
      `CREATE TABLE invitations (
         doc_id TEXT NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
         email TEXT NOT NULL,
         role TEXT NOT NULL CHECK (role IN ('viewer', 'editor')),
         invited_by INTEGER REFERENCES users(id),
         created_at TEXT NOT NULL,
         PRIMARY KEY (doc_id, email))`,
      `CREATE INDEX invitations_email ON invitations(email)`,
    ],
  },
  {
    id: 5,
    name: 'trash_index_partial',
    // The full index on deleted_at made the planner walk every live document (deleted_at IS NULL)
    // for the list query. As a partial index it only serves the trash and the retention purge,
    // and list queries go through the primary key from the caller's own document ids.
    statements: [
      `DROP INDEX IF EXISTS documents_deleted`,
      `CREATE INDEX documents_trashed ON documents(deleted_at) WHERE deleted_at IS NOT NULL`,
    ],
  },
  {
    id: 6,
    name: 'google_sign_in',
    statements: [
      // Google's stable account id. Emails can change at Google; the subject never does.
      `ALTER TABLE users ADD COLUMN google_sub TEXT`,
      `CREATE UNIQUE INDEX users_google_sub ON users(google_sub) WHERE google_sub IS NOT NULL`,
      // One row per sign-in attempt in flight. state is stored hashed and used once.
      `CREATE TABLE oauth_states (
         state_hash TEXT PRIMARY KEY,
         code_verifier TEXT NOT NULL,
         nonce TEXT NOT NULL,
         return_to TEXT,
         expires_at TEXT NOT NULL)`,
    ],
  },
];

/**
 * Applies pending migrations in order. Safe when two instances start at the same moment: the loser
 * of the race sees its batch fail, finds the migration already recorded, and carries on.
 */
export async function migrate(db, logger) {
  await db.execute(
    `CREATE TABLE IF NOT EXISTS schema_migrations (id INTEGER PRIMARY KEY, name TEXT NOT NULL, applied_at TEXT NOT NULL)`,
  );
  const applied = async () => new Set((await db.execute('SELECT id FROM schema_migrations')).rows.map((r) => r.id));
  const done = await applied();
  for (const migration of migrations) {
    if (done.has(migration.id)) continue;
    try {
      await db.batch(
        [
          ...migration.statements,
          {
            sql: 'INSERT INTO schema_migrations (id, name, applied_at) VALUES (?, ?, ?)',
            args: [migration.id, migration.name, new Date().toISOString()],
          },
        ],
        'write',
      );
    } catch (err) {
      // Lost a race with another instance that applied it first. Anything else is a real failure.
      if (!(await applied()).has(migration.id)) {
        throw new Error(`Migration ${migration.id} (${migration.name}) failed: ${err.message}`, { cause: err });
      }
    }
    // Data backfills run outside the schema transaction, so they are written to be idempotent
    // and are run by every instance that sees the migration land, winner or not.
    await migration.after?.(db);
    logger?.info('migration_applied', { id: migration.id, name: migration.name });
  }
  return migrations.at(-1).id;
}
