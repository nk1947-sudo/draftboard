import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { migrate } from './migrations.js';
import { seedDemoData } from './seed.js';

/**
 * Opens the database, applies migrations and (when enabled) seeds demo data.
 *
 * Note on transactions: this app only uses `db.batch()`, which runs its statements in one atomic
 * transaction. The interactive `db.transaction()` API is avoided because the local SQLite driver
 * opens a fresh connection after it, which would drop the foreign-key pragma set below.
 */
export async function openDb(config, logger) {
  const { url, authToken } = config.db;
  const isFile = url.startsWith('file:');
  if (isFile) mkdirSync(dirname(url.slice('file:'.length)), { recursive: true });

  // A remote database uses the HTTP/WebSocket client, which has no native module. The native
  // SQLite driver is loaded only for a local file, so a serverless host never has to load it.
  const { createClient } = await import(isFile ? '@libsql/client' : '@libsql/client/web');
  const db = createClient({ url, authToken });
  // SQLite leaves foreign keys off per connection. Hosted libSQL already enforces them.
  if (isFile) await db.execute('PRAGMA foreign_keys = ON');

  const schemaVersion = await migrate(db, logger);
  if (config.seedDemo) await seedDemoData(db, config);
  await purgeExpired(db, config);
  logger?.info('database_ready', { schemaVersion, driver: isFile ? 'sqlite-file' : 'libsql-remote' });
  return db;
}

/** Retention housekeeping, run at startup: expired sessions, spent tokens, stale rate-limit rows, old trash. */
export async function purgeExpired(db, config) {
  const now = new Date();
  const trashCutoff = new Date(now - config.documents.trashRetentionDays * 86400_000).toISOString();
  const expiredDocs = `SELECT id FROM documents WHERE deleted_at IS NOT NULL AND deleted_at < ?`;
  await db.batch(
    [
      { sql: 'DELETE FROM sessions WHERE expires_at < ?', args: [now.toISOString()] },
      { sql: 'DELETE FROM auth_tokens WHERE expires_at < ?', args: [now.toISOString()] },
      { sql: 'DELETE FROM oauth_states WHERE expires_at < ?', args: [now.toISOString()] },
      { sql: 'DELETE FROM rate_limits WHERE window_start < ?', args: [Math.floor(now / 1000) - 86400] },
      ...deleteDocumentStatements(expiredDocs, [trashCutoff]),
    ],
    'write',
  );
}

/** Statements that permanently remove the documents selected by `selectIds` and everything attached to them. */
export function deleteDocumentStatements(selectIds, args) {
  return ['shares', 'invitations', 'document_user_state', 'document_versions', 'activity']
    .map((table) => ({ sql: `DELETE FROM ${table} WHERE doc_id IN (${selectIds})`, args }))
    .concat({ sql: `DELETE FROM documents WHERE id IN (${selectIds})`, args });
}

export const nowIso = () => new Date().toISOString();
