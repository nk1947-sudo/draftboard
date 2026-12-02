# Draftboard database

The schema is defined by the migrations in `src/db/migrations.js`. The connection, retention housekeeping and delete helpers are in `src/db/index.js`. Demo data is in `src/db/seed.js`.

The database is SQLite, reached through `@libsql/client`:

| Deployment | Database | Configured by |
| --- | --- | --- |
| Local, tests | SQLite file, default `data/draftboard.db` | `DATABASE_FILE` |
| Production | Hosted libSQL (Turso) | `TURSO_DATABASE_URL`, `TURSO_AUTH_TOKEN` |
| Vercel without Turso | SQLite file at `/tmp/draftboard.db`. It does not survive a cold start; `/api/ready` reports `persistentStorage: false`. | none |

Conventions used in every table:

- Timestamps are ISO 8601 UTC text (`new Date().toISOString()`), so string comparison is chronological. The one exception is `rate_limits.window_start`, which is Unix seconds.
- User ids are integers. Document ids are UUID text. Session and token primary keys are SHA-256 hex digests.

## Entity relationships

```mermaid
erDiagram
    users ||--o{ documents : "owns (owner_id)"
    users ||--o{ documents : "last edited (updated_by)"
    users ||--o{ shares : "has access"
    documents ||--o{ shares : "shared with"
    users ||--o{ sessions : "signed in as"
    users ||--o{ auth_tokens : "issued to"
    users ||--o{ document_user_state : "stars and opens"
    documents ||--o{ document_user_state : "per-user state"
    documents ||--o{ document_versions : "history"
    users ||--o{ document_versions : "created_by"
    documents ||--o{ activity : "log"
    users ||--o{ activity : "actor_id"
    documents ||--o{ invitations : "pending access"
    users ||--o{ invitations : "invited_by"

    users {
        INTEGER id PK
        TEXT email UK
        TEXT name
        TEXT pw_hash
        TEXT created_at
        TEXT email_verified_at
        TEXT password_changed_at
        TEXT google_sub UK
    }
    documents {
        TEXT id PK
        INTEGER owner_id FK
        TEXT title
        TEXT content
        TEXT content_text
        INTEGER version
        TEXT created_at
        TEXT updated_at
        INTEGER updated_by FK
        TEXT deleted_at
    }
    shares {
        TEXT doc_id PK, FK
        INTEGER user_id PK, FK
        TEXT role
    }
    sessions {
        TEXT id PK
        TEXT public_id UK
        INTEGER user_id FK
        TEXT csrf_token
        TEXT created_at
        TEXT last_seen_at
        TEXT expires_at
        TEXT user_agent
        TEXT ip
    }
    auth_tokens {
        TEXT token_hash PK
        INTEGER user_id FK
        TEXT purpose
        TEXT created_at
        TEXT expires_at
        TEXT used_at
    }
    rate_limits {
        TEXT key PK
        INTEGER count
        INTEGER window_start
    }
    document_user_state {
        INTEGER user_id PK, FK
        TEXT doc_id PK, FK
        INTEGER starred
        TEXT last_opened_at
    }
    document_versions {
        INTEGER id PK
        TEXT doc_id FK
        INTEGER version
        TEXT title
        TEXT content
        INTEGER created_by FK
        TEXT created_at
        TEXT saved_at
        TEXT label
    }
    activity {
        INTEGER id PK
        TEXT doc_id FK
        INTEGER actor_id FK
        TEXT action
        TEXT detail
        TEXT created_at
    }
    invitations {
        TEXT doc_id PK, FK
        TEXT email PK
        TEXT role
        INTEGER invited_by FK
        TEXT created_at
    }
    oauth_states {
        TEXT state_hash PK
        TEXT code_verifier
        TEXT nonce
        TEXT return_to
        TEXT expires_at
    }
    schema_migrations {
        INTEGER id PK
        TEXT name
        TEXT applied_at
    }
```

`rate_limits`, `oauth_states` and `schema_migrations` have no relationships.

## Tables

### users

| Column | Type | Purpose |
| --- | --- | --- |
| `id` | INTEGER PRIMARY KEY | User id |
| `email` | TEXT NOT NULL UNIQUE | Login identifier, stored trimmed and lowercased |
| `name` | TEXT NOT NULL | Display name |
| `pw_hash` | TEXT NOT NULL | Password hash, format `scrypt$N$r$p$salt$hash` (see `docs/SECURITY.md`). Accounts without a password (created through Google, or taken over by Google sign-in) hold the marker `!` (`NO_PASSWORD` in `src/services/auth.js`), which no password verifies against. |
| `created_at` | TEXT, nullable | Registration time. Null only for rows created before migration 2. |
| `email_verified_at` | TEXT, nullable | Set once when a verification link is used, when an account is created through Google, or when Google sign-in takes over an unverified account |
| `password_changed_at` | TEXT, nullable | Set on registration (including through Google), password change, password reset, and when Google sign-in takes over an unverified account |
| `google_sub` | TEXT, nullable | Google account id (the `sub` claim of the identity token). Null for accounts that have never signed in with Google. Unique among non-null values (index `users_google_sub`). Added by migration 6. |

### documents

| Column | Type | Purpose |
| --- | --- | --- |
| `id` | TEXT PRIMARY KEY | UUID (the demo document uses `welcome`) |
| `owner_id` | INTEGER NOT NULL, FK users | The owner. Changed only by ownership transfer. |
| `title` | TEXT NOT NULL | Plain-text title, 1 to 200 characters (enforced by request validation) |
| `content` | TEXT NOT NULL DEFAULT '' | Sanitised HTML |
| `content_text` | TEXT NOT NULL DEFAULT '' | Plain text of `content`, rewritten on every content write. Used for search and list snippets. |
| `version` | INTEGER NOT NULL DEFAULT 1 | Optimistic concurrency counter. Incremented by every content save and version restore. |
| `created_at` | TEXT NOT NULL | Creation time |
| `updated_at` | TEXT NOT NULL | Time of the last rename, content save or version restore |
| `updated_by` | INTEGER, FK users, nullable | Who made that change. Set to NULL when that account is deleted. |
| `deleted_at` | TEXT, nullable | Non-null means the document is in the trash since that time |

### shares

Access granted to a user who is not the owner. The owner never has a row here.

| Column | Type | Purpose |
| --- | --- | --- |
| `doc_id` | TEXT NOT NULL, FK documents | Document |
| `user_id` | INTEGER NOT NULL, FK users | Collaborator |
| `role` | TEXT NOT NULL, CHECK in (`viewer`, `editor`) | Role |

Primary key: (`doc_id`, `user_id`).

### invitations

Access granted to an email address that has no account. When `invitesRequireVerifiedEmail` is on (`RESEND_API_KEY` set), a grant to an existing account whose email is not verified is also stored here. `acceptInvitations` in `src/services/auth.js` converts the rows for an address into `shares` rows and deletes them. It runs in `verifyEmail` always, and in `register` only when `invitesRequireVerifiedEmail` is off.

| Column | Type | Purpose |
| --- | --- | --- |
| `doc_id` | TEXT NOT NULL, FK documents ON DELETE CASCADE | Document |
| `email` | TEXT NOT NULL | Invited address, lowercased |
| `role` | TEXT NOT NULL, CHECK in (`viewer`, `editor`) | Role to grant |
| `invited_by` | INTEGER, FK users, nullable | The owner who invited. Set to NULL when that account is deleted. |
| `created_at` | TEXT NOT NULL | First invitation time |

Primary key: (`doc_id`, `email`).

### document_user_state

Per-user state on a document.

| Column | Type | Purpose |
| --- | --- | --- |
| `user_id` | INTEGER NOT NULL, FK users ON DELETE CASCADE | User |
| `doc_id` | TEXT NOT NULL, FK documents ON DELETE CASCADE | Document |
| `starred` | INTEGER NOT NULL DEFAULT 0, CHECK in (0, 1) | The user's star |
| `last_opened_at` | TEXT, nullable | Last time the user fetched the document. Drives the `recent` view. |

Primary key: (`user_id`, `doc_id`).

### document_versions

History checkpoints. Each row is a full copy of the document content at one point.

| Column | Type | Purpose |
| --- | --- | --- |
| `id` | INTEGER PRIMARY KEY AUTOINCREMENT | Checkpoint id, also the ordering key |
| `doc_id` | TEXT NOT NULL, FK documents ON DELETE CASCADE | Document |
| `version` | INTEGER NOT NULL | The document's `version` when the checkpoint was last written |
| `title` | TEXT NOT NULL | Title at that time |
| `content` | TEXT NOT NULL | Sanitised HTML at that time |
| `created_by` | INTEGER, FK users, nullable | Author. Set to NULL when that account is deleted. |
| `created_at` | TEXT NOT NULL | When the checkpoint was opened |
| `saved_at` | TEXT NOT NULL | Time of the last save folded into it |
| `label` | TEXT, nullable | `Created`, `Before overwrite by <name>`, `Restored version from <time> UTC`, or NULL for ordinary saves. Labelled checkpoints are never folded into. |

### activity

Per-document log shown in the activity panel.

| Column | Type | Purpose |
| --- | --- | --- |
| `id` | INTEGER PRIMARY KEY AUTOINCREMENT | Entry id, also the ordering key |
| `doc_id` | TEXT NOT NULL, FK documents ON DELETE CASCADE | Document |
| `actor_id` | INTEGER, FK users, nullable | Who did it. Set to NULL when that account is deleted. |
| `action` | TEXT NOT NULL | For example `created`, `renamed`, `shared`, `trashed` (full list in `docs/API.md`) |
| `detail` | TEXT, nullable | JSON object with action-specific fields |
| `created_at` | TEXT NOT NULL | Time |

### sessions

| Column | Type | Purpose |
| --- | --- | --- |
| `id` | TEXT PRIMARY KEY | SHA-256 hex of the cookie value. The cookie value itself is never stored. |
| `public_id` | TEXT NOT NULL UNIQUE | UUID shown on the account page and used to revoke one session |
| `user_id` | INTEGER NOT NULL, FK users ON DELETE CASCADE | Owner of the session |
| `csrf_token` | TEXT NOT NULL | CSRF synchroniser token for this session (stored as is) |
| `created_at` | TEXT NOT NULL | Sign-in time |
| `last_seen_at` | TEXT NOT NULL | Refreshed at most every five minutes |
| `expires_at` | TEXT NOT NULL | Fixed at sign-in: `created_at` plus the session TTL |
| `user_agent` | TEXT, nullable | First 300 characters of the User-Agent header at sign-in |
| `ip` | TEXT, nullable | Client IP at sign-in |

### auth_tokens

Single-use tokens sent by email.

| Column | Type | Purpose |
| --- | --- | --- |
| `token_hash` | TEXT PRIMARY KEY | SHA-256 hex of the token |
| `user_id` | INTEGER NOT NULL, FK users ON DELETE CASCADE | Who it was issued to |
| `purpose` | TEXT NOT NULL, CHECK in (`password_reset`, `email_verify`) | What it can be used for |
| `created_at` | TEXT NOT NULL | Issue time |
| `expires_at` | TEXT NOT NULL | 1 hour after issue for resets, 24 hours for verification |
| `used_at` | TEXT, nullable | Set when consumed |

At most one live token exists per user and purpose: issuing a new one deletes the previous one in the same batch.

### oauth_states

One row per "Continue with Google" sign-in that has been started and not yet completed. Written by `start` and consumed by `finish` in `src/services/google.js`.

| Column | Type | Purpose |
| --- | --- | --- |
| `state_hash` | TEXT PRIMARY KEY | SHA-256 hex of the `state` value sent to Google. The state itself is never stored. |
| `code_verifier` | TEXT NOT NULL | PKCE code verifier, stored as is because it is sent to Google's token endpoint |
| `nonce` | TEXT NOT NULL | Expected `nonce` claim of the identity token, stored as is |
| `return_to` | TEXT, nullable | In-app route to open after sign-in, already passed through `safeReturnTo` |
| `expires_at` | TEXT NOT NULL | 10 minutes after the sign-in was started |

A row is used once: `finish` removes it with `DELETE ... WHERE state_hash = ? AND expires_at > ? RETURNING ...`, so of two callbacks with the same state only one gets the row back. Rows of sign-ins that were never completed are removed by `purgeExpired` once expired.

### rate_limits

| Column | Type | Purpose |
| --- | --- | --- |
| `key` | TEXT PRIMARY KEY | One of `login:ip:<ip>`, `login:email:<email>`, `register:ip:<ip>`, `reset:ip:<ip>`, `reset:email:<email>`, `share:user:<id>`, `verify:user:<id>`, `pwcheck:user:<id>`, `google:ip:<ip>` |
| `count` | INTEGER NOT NULL | Hits in the current window |
| `window_start` | INTEGER NOT NULL | Start of the current window, Unix seconds |

### schema_migrations

| Column | Type | Purpose |
| --- | --- | --- |
| `id` | INTEGER PRIMARY KEY | Migration number |
| `name` | TEXT NOT NULL | Migration name |
| `applied_at` | TEXT NOT NULL | When it was applied |

## Indexes

Primary keys and UNIQUE constraints create implicit indexes. They are listed with the explicit ones because several queries depend on them.

| Index | Columns | Queries it serves |
| --- | --- | --- |
| users (unique) | `email` | `findUserByEmail` in both services: login, registration, reset request, sharing, and Google sign-in when the Google account id is not linked yet |
| `users_google_sub` | `google_sub`, unique, partial: `WHERE google_sub IS NOT NULL` | `signInWithGoogle`: lookup by Google account id. The uniqueness stops one Google account from being linked to two users. Rows without a Google account are not in the index. Added by migration 6. |
| documents (pk) | `id` | `getAccess`, every single-document read and write |
| `documents_owner` | `owner_id, deleted_at, updated_at` | In `list`: the owned half of the reachable-id subquery (`SELECT id FROM documents WHERE owner_id = :me`), and the outer scan of the `owned` and `trash` views. Also `SELECT id FROM documents WHERE owner_id = ?` in account deletion. |
| `documents_trashed` | `deleted_at`, partial: `WHERE deleted_at IS NOT NULL` | `purgeExpired`: finding trashed documents older than the retention cutoff. It holds entries for trashed documents only, so it cannot be chosen for the `deleted_at IS NULL` filter of the list query. It replaced the full index `documents_deleted` in migration 5. |
| shares (pk) | `doc_id, user_id` | The `LEFT JOIN shares` in `getAccess` and `list`, the collaborator list, share upsert and revoke |
| `shares_user` | `user_id` | In `list`: the shared half of the reachable-id subquery (`SELECT doc_id FROM shares WHERE user_id = :me`). Also `DELETE FROM shares WHERE user_id = ?` in account deletion. |
| sessions (pk) | `id` | `resolveSession` on every authenticated request, logout |
| sessions (unique) | `public_id` | `revokeSession` |
| `sessions_user` | `user_id` | Session list, "revoke others", and the session deletes on password change, reset and account deletion |
| `sessions_expires` | `expires_at` | `purgeExpired` |
| auth_tokens (pk) | `token_hash` | `consumeToken` |
| `auth_tokens_user` | `user_id, purpose` | `issueToken` (delete the previous token of the same purpose), token deletes on password change and account deletion |
| oauth_states (pk) | `state_hash` | The single-use `DELETE ... RETURNING` in `finish` (`src/services/google.js`) |
| rate_limits (pk) | `key` | The limiter upsert and reset |
| document_user_state (pk) | `user_id, doc_id` | Star and last-opened upserts, the `LEFT JOIN` in `getAccess` and `list` |
| `document_versions_doc` | `doc_id, id` | Latest checkpoint lookup in `checkpoint` (`ORDER BY id DESC LIMIT 1`), `listVersions`, and the retention delete that keeps the newest N |
| `activity_doc` | `doc_id, id` | `listActivity` (`ORDER BY id DESC LIMIT 100`) |
| invitations (pk) | `doc_id, email` | Invitation upsert, revoke, and the owner's invitation list |
| `invitations_email` | `email` | Converting invitations to shares on registration, deleting invitations on account deletion |

### The list query

`list` in `src/services/documents.js` restricts documents to the ones the caller can reach with

```sql
d.id IN (SELECT id FROM documents WHERE owner_id = :me
         UNION
         SELECT doc_id FROM shares WHERE user_id = :me)
```

and then adds `d.deleted_at IS NULL` (or the trash condition) and the view filter. The subquery is always evaluated with two index lookups: `documents_owner` and `shares_user`.

The outer `documents d` table is then reached through its primary key, one lookup per reachable id. `EXPLAIN QUERY PLAN` for the `all` view, measured at schema version 5 (local SQLite driver, no `ANALYZE`). It has not been measured again at version 6; migration 6 adds no index on `documents`, `shares` or `document_user_state`, only the partial `users_google_sub` index on `users`:

```
SEARCH d USING INDEX sqlite_autoindex_documents_1 (id=?)
  SEARCH documents USING INDEX documents_owner (owner_id=?)
  SEARCH shares USING INDEX shares_user (user_id=?)
SEARCH o USING INTEGER PRIMARY KEY (rowid=?)
SEARCH s USING INDEX sqlite_autoindex_shares_1 (doc_id=? AND user_id=?) LEFT-JOIN
SEARCH st USING INDEX sqlite_autoindex_document_user_state_1 (user_id=? AND doc_id=?) LEFT-JOIN
USE TEMP B-TREE FOR ORDER BY
```

The `shared`, `starred` and `recent` views have the same shape. The `owned` and `trash` views add `d.owner_id = :me` and walk `documents_owner` for the outer table. The cost of a list request therefore depends on the number of documents the caller can reach, not on the number of documents in the database.

This plan does not depend on planner statistics; the application never runs `ANALYZE`. Before migration 5 a full index on `deleted_at` existed, and the planner preferred it for `deleted_at IS NULL`, walking every live document. `test/unit/core.test.js` asserts that the filter is driven by the primary key and not by a `deleted_at` index. The plan on hosted libSQL was not measured.

### Queries with no supporting index

- Search (`title LIKE '%q%' OR content_text LIKE '%q%'`) is a text scan of each document that passes the list filter.
- Sorting the list (by update time, title, creation time or last-opened time) sorts the caller's result set in memory.
- `DELETE FROM document_user_state WHERE doc_id IN (...)` (document deletion) cannot use the primary key, which leads with `user_id`.
- `purgeExpired` deletes from `auth_tokens` and `oauth_states` by `expires_at` and from `rate_limits` by `window_start` with a table scan. These tables stay small.

## Demo data

When `SEED_DEMO_DATA` is on (the default outside production), `seedDemoData` in `src/db/seed.js` runs after migrations. It does nothing if all three demo emails already have accounts. Otherwise one write batch inserts, each with `INSERT OR IGNORE`:

- Three users (`alice@example.com`, `bob@example.com`, `carol@example.com`) with the demo password and `email_verified_at` set. Ids are assigned by the database.
- The document `welcome`, owned by the user whose email is `alice@example.com`.
- An editor share on `welcome` for the user whose email is `bob@example.com`, only if `welcome` is owned by the Alice account.
- A `Created` checkpoint for `welcome`, if it has none.

Users are referenced by email in subqueries, never by a fixed id, so seeding a database that already contains accounts does not attach demo rows to an unrelated user.

## Migrations

`migrate()` in `src/db/migrations.js` runs every time the database is opened (`openDb`).

- **Versioned.** `migrations` is an ordered array of `{ id, name, statements, after? }`. Ids are sequential integers starting at 1. The current schema version is 6.
- **Forward-only.** There are no down migrations. A shipped migration is never edited; a change is a new migration.
- **Atomic.** Each pending migration runs as one `db.batch(..., 'write')` containing its statements plus the `INSERT INTO schema_migrations` row. Either all of it is applied and recorded, or none of it.
- **`schema_migrations`.** Created with `CREATE TABLE IF NOT EXISTS` before anything else. A migration whose id is in the table is skipped.
- **`after` hook.** An optional async function that runs after the batch has committed. It exists for backfills that need application code. Migration 3 uses it to fill `content_text` from `content` with `htmlToText`. Hooks must be idempotent, because more than one instance can run the same hook (see the next point). Migration 3's hook only touches rows whose `content_text` is still empty.
- **Concurrent cold starts.** Two instances can start at the same time and both see a migration as pending. One batch commits. The other fails (for example because a table already exists); the loser then re-reads `schema_migrations`, finds the migration recorded, and carries on. Both the winner and the loser then run the `after` hook. Any failure where the migration is not recorded afterwards is thrown as `Migration <id> (<name>) failed: ...` and stops startup.
- **Limitation: the hook is not atomic with the migration.** The hook runs outside the batch. If every instance that saw the migration as pending stops between the commit and the end of the hook, the migration is recorded as applied and later starts skip it, hook included. The backfill then has to be completed by hand or by a follow-up migration.
- **Adoption of older databases.** Migration 1 uses `CREATE TABLE IF NOT EXISTS`, so a database created before migrations existed is adopted and then upgraded by migrations 2 to 6. Later migrations add columns with `ALTER TABLE ... ADD COLUMN`.

| Id | Name | What it does |
| --- | --- | --- |
| 1 | `initial_schema` | `users`, `documents`, `shares`, index `shares_user` |
| 2 | `auth_sessions_tokens_rate_limits` | Adds `created_at`, `email_verified_at`, `password_changed_at` to `users`; creates `sessions`, `auth_tokens`, `rate_limits` and their indexes |
| 3 | `document_management` | Adds `deleted_at`, `updated_by`, `content_text` to `documents`; creates `document_user_state`, `documents_owner`, `documents_deleted`; `after` hook backfills `content_text` |
| 4 | `collaboration_versions_activity_invitations` | Creates `document_versions`, `activity`, `invitations` and their indexes |
| 5 | `trash_index_partial` | Drops `documents_deleted`, creates the partial index `documents_trashed` on `deleted_at` for trashed rows only |
| 6 | `google_sign_in` | Adds `google_sub` to `users`; creates the partial unique index `users_google_sub` on `google_sub` (`WHERE google_sub IS NOT NULL`); creates `oauth_states` |

`GET /api/ready` compares `MAX(id)` in `schema_migrations` with the last id in the array and returns 503 `schema_out_of_date` if they differ.

### Adding a migration

1. Append an object to the `migrations` array with the next id, a descriptive `name`, and `statements` (SQL strings or `{ sql, args }` objects).
2. Use only statements that can run inside one transaction. Add columns as nullable or with a default, because existing rows are kept.
3. If rows need a backfill that SQL cannot express, add an idempotent `after(db)` hook.
4. Do not change earlier entries.
5. Run `npm test`. `test/unit/core.test.js` checks that ids are sequential, that migrating twice is a no-op, and that a first-release database upgrades with its data intact.

## Transactions

The application uses `db.batch(statements, 'write')` for every multi-statement change that must be atomic. A batch runs its statements in one transaction and rolls back if any of them fails.

The interactive `db.transaction()` API is not used. The comment in `src/db/index.js` gives the reason: with the local SQLite driver, the client opens a fresh connection after an interactive transaction, and that connection would not have the `PRAGMA foreign_keys = ON` that `openDb` sets, so foreign keys would silently stop being enforced.

Because a batch cannot branch on the result of an earlier statement, conditional logic is written into the SQL itself. The ownership transfer is the example: the second and third statements carry `EXISTS (SELECT 1 FROM documents WHERE id = ? AND owner_id = ?)` so they only take effect if the first statement actually changed the owner.

Batches in use:

| Operation | Statements in the batch |
| --- | --- |
| Migration | Schema statements plus the `schema_migrations` row |
| Issue token | Delete the previous token of that purpose, insert the new one |
| Accept invitations (in `verifyEmail`, in `signInWithGoogle` on every Google sign-in, and in `register` when verification is not required) | Convert invitations to shares, delete the invitations |
| Google sign-in takes over an unverified account | Set `google_sub`, `email_verified_at`, `pw_hash` (to the `NO_PASSWORD` marker) and `password_changed_at`; delete all of the user's sessions; delete all of the user's tokens |
| Change password | Update hash, delete other sessions, delete tokens |
| Reset password | Update hash, delete all sessions |
| Delete account | Delete owned documents and their dependents, the user's shares, state, invitations, tokens, sessions; null out attribution; delete the user |
| New checkpoint | Insert the version row, delete rows beyond the newest `maxVersions` |
| Permanent delete, trash purge | Delete dependents, then the documents |
| Transfer ownership | Change owner, remove the new owner's share, add an editor share for the previous owner |
| Document list | Page query and count query (a `read` batch, so both see the same snapshot) |

Operations that are several separate statements and are not atomic as a whole: creating a document (insert, checkpoint, activity row), saving (update, checkpoint, activity row), sharing (share or invitation row, activity row, email), trash and restore (update, activity row), registration (user insert, the invitation batch when it applies, verification token, session insert), email verification (token consumed, user updated, invitation batch), and Google sign-in (state row consumed, user inserted or linked, invitation batch, session insert). A failure between steps can leave a document without its checkpoint or activity entry. It cannot violate a constraint or grant access.

## Foreign keys

SQLite does not enforce foreign keys unless asked to, per connection. `openDb` runs `PRAGMA foreign_keys = ON` when the database is a local file. For hosted libSQL the code relies on the server enforcing them (stated in the comment in `src/db/index.js`). Enforcement is verified by `test/unit/core.test.js` for the local file driver only.

| Child column | Parent | ON DELETE |
| --- | --- | --- |
| `documents.owner_id` | users | none (restrict) |
| `documents.updated_by` | users | none (restrict) |
| `shares.doc_id` | documents | none (restrict) |
| `shares.user_id` | users | none (restrict) |
| `sessions.user_id` | users | CASCADE |
| `auth_tokens.user_id` | users | CASCADE |
| `document_user_state.user_id` | users | CASCADE |
| `document_user_state.doc_id` | documents | CASCADE |
| `document_versions.doc_id` | documents | CASCADE |
| `document_versions.created_by` | users | none (restrict) |
| `activity.doc_id` | documents | CASCADE |
| `activity.actor_id` | users | none (restrict) |
| `invitations.doc_id` | documents | CASCADE |
| `invitations.invited_by` | users | none (restrict) |

Because the tables from the first release have no cascade, deletes are done explicitly and in dependency order:

- `deleteDocumentStatements` (`src/db/index.js`) deletes from `shares`, `invitations`, `document_user_state`, `document_versions` and `activity` before `documents`. It is used by permanent delete, the trash purge and account deletion.
- `deleteAccount` (`src/services/auth.js`) deletes the user's owned documents, shares and state, sets `invited_by`, `created_by`, `actor_id` and `updated_by` to NULL where they point at the user, and deletes the user last.

## Concurrency control

| Risk | Mechanism | Where |
| --- | --- | --- |
| Two people save the same document | Optimistic locking. The save is one `UPDATE documents ... WHERE id = ? AND deleted_at IS NULL AND version = :expected` that also does `version = version + 1`. If no row is affected the client gets `409 version_conflict` with the current version. Of N simultaneous saves from the same version exactly one succeeds. | `update` in `src/services/documents.js` |
| A reset or verification token used twice at once | One statement: `UPDATE auth_tokens SET used_at = :now WHERE token_hash = ... AND purpose = ... AND used_at IS NULL AND expires_at > :now RETURNING user_id`. Only one caller gets a row back. | `consumeToken` in `src/services/auth.js` |
| Rate-limit counters under parallel requests | One upsert: `INSERT ... ON CONFLICT (key) DO UPDATE` that either starts a new window or increments, and returns the new count with `RETURNING`. There is no read-then-write. | `hit` in `src/services/rateLimiter.js` |
| Two registrations for one email | The `UNIQUE` constraint on `users.email`. The losing insert is caught and reported as `409 email_taken`. | `register` in `src/services/auth.js` |
| One Google sign-in completed twice (replayed or doubled callback) | One statement: `DELETE FROM oauth_states WHERE state_hash = ? AND expires_at > ? RETURNING ...`. Only one caller gets the row back; the other is refused. | `finish` in `src/services/google.js` |
| Two first-time Google sign-ins for the same Google account or email at once | The unique index `users_google_sub` and the `UNIQUE` constraint on `users.email`. The losing insert fails; `signInWithGoogle` does not catch it, so that callback redirects to `/#/login?error=google`. | `signInWithGoogle` in `src/services/auth.js` |
| Two ownership transfers at once | The first statement is `UPDATE documents SET owner_id = ? WHERE id = ? AND owner_id = <caller>`. The follow-up statements are conditional on it. If it changed no row the caller gets `409 conflict`. | `transferOwnership` in `src/services/documents.js` |
| Two instances migrating or seeding at once | Atomic batch plus re-check for migrations, `INSERT OR IGNORE` for seed rows | `src/db/migrations.js`, `src/db/seed.js` |

Not version-checked, by design of the current code:

- A title-only `PATCH` does not check or change `version`. Concurrent renames are last-writer-wins.
- Restoring a history version overwrites the content without a version check. It increments `version`, so any client holding the older version gets 409 on its next save, and the state that was replaced remains in `document_versions`.
- Folding a save into the latest checkpoint is a read followed by an update. Two interleaved saves by the same person can at worst fold into the same checkpoint row.

## Retention

Numbers are from `src/config.js` and the constants at the top of `src/services/auth.js`.

| Data | Rule | Enforced by |
| --- | --- | --- |
| Sessions | Expire `SESSION_TTL_HOURS` after sign-in (default 168 hours, allowed range 1 to 2160). Expired rows are ignored at once (`expires_at > now` in `resolveSession`) and deleted by `purgeExpired`. | `src/services/auth.js`, `src/db/index.js` |
| Password reset tokens | Valid 1 hour, single use | `RESET_TTL_MS` |
| Email verification tokens | Valid 24 hours, single use | `VERIFY_TTL_MS` |
| `auth_tokens` rows | Deleted by `purgeExpired` once `expires_at` has passed. A used token stays, marked with `used_at`, until its expiry passes. | `purgeExpired` |
| `oauth_states` rows | Valid 10 minutes. Deleted when the callback uses them, or by `purgeExpired` once `expires_at` has passed. | `STATE_TTL_MS` in `src/services/google.js`, `purgeExpired` |
| `rate_limits` rows | Deleted by `purgeExpired` when `window_start` is more than 24 hours old | `purgeExpired` |
| Trash | Documents with `deleted_at` older than `trashRetentionDays` = 30 days are deleted permanently with their shares, invitations, state, versions and activity | `purgeExpired` |
| Version history | At most `maxVersions` = 50 checkpoints per document. The oldest are deleted in the same batch that inserts a new one. Saves by the same user within `versionWindowMs` = 5 minutes update the latest unlabelled checkpoint instead of adding a row. | `checkpoint` in `src/services/documents.js` |
| Activity | Kept until the document is deleted. The API returns the newest 100. | none |

`purgeExpired` is a single write batch. When it runs:

- Inside `openDb`, so at every start of either entry point.
- In a long-running `node server.js` process, again every six hours (`setInterval` in `server.js`). A failed run is logged as `housekeeping_failed` and retried at the next interval.
- On the serverless deployment (`api/index.js`) there is no timer. It runs at each cold start only, so how often depends on traffic and the platform.

Expired sessions, tokens and OAuth states are rejected by their queries whether or not they have been purged yet. Trash can outlive the 30 days by up to the time until the next run.

Other size limits that bound row size: stored document HTML is at most 500,000 characters (`maxContentChars`, applied after sanitising; raw input over four times that is rejected before sanitising), titles 200 characters, `sessions.user_agent` 300 characters.

## Backup and recovery

### Local SQLite file

The whole database is one file (default `data/draftboard.db`; the `data/` directory is git-ignored).

- Cold backup: stop the application and copy the file.
- Online backup: `sqlite3 data/draftboard.db ".backup backup.db"` takes a consistent copy while the application is running.
- Restore: stop the application, replace the file with the backup, start the application. Migrations run on start, so a backup taken at an older schema version is upgraded.

On Vercel without Turso the file lives in `/tmp` and is lost on every cold start. That mode is for demos only and there is nothing to back up.

### Turso (production)

The application has no backup code of its own. Recovery relies on features of the Turso platform:

- Point-in-time restore of a database to an earlier timestamp.
- A logical dump with `turso db shell <db> .dump`, which can be loaded into a new database.

These are the platform's features. This project has not exercised them: no restore from Turso has been performed or tested, and no dump schedule exists. Before relying on them, run one restore into a scratch database and check that `/api/ready` reports `ready`.

### What a restore loses

Restoring to time T discards everything after T: documents, edits, shares and accounts. Sessions created after T stop working. Reset and verification links issued after T stop working. Rate-limit counters go back to their state at T.

## Scale assessment

The design is one SQLite or libSQL database with a single writer, and one Express process or a set of serverless instances in front of it. This is adequate for a small team or a demo. The specific limits:

| Area | Current behaviour | What would have to change |
| --- | --- | --- |
| Writes | SQLite allows one writer at a time. Every save, every rate-limit hit and (at most every five minutes per session) a `last_seen_at` update are writes to the same database. | A server database (for example Postgres), or moving rate limits and session touch out of the primary database |
| Search | `LIKE '%q%'` over `title` and `content_text`, no index, no ranking. Cost grows linearly with the amount of text scanned. | An FTS5 virtual table over title and `content_text`, kept in step on write |
| Document size | `content` (up to 500,000 characters) is read whole on every open and written whole on every save. `content_text` roughly doubles the stored text. | Acceptable at this cap. A larger cap would need deltas or chunked storage. |
| Version history | Up to 50 full copies of the content per document in `document_versions`, in the same database file as everything else. Worst case about 50 times the document size. | Move version bodies to object storage or a separate table/database, or store diffs |
| List query | Cost follows the number of documents the caller can reach (see "The list query" under Indexes). For a user with many documents it still reads all of them for every page: it runs a second count query for `total`, sorts the matches in memory, uses `OFFSET` pagination, and runs a correlated `COUNT(*)` for `shareCount` per returned row. | Keyset pagination, a denormalised share count |
| Activity | Grows without bound per document | A cap or time-based purge |
| Reads | All reads go to the primary | Read replicas (Turso embedded replicas or equivalent) for list, open and export |
| Housekeeping | `purgeExpired` runs at startup and every six hours in a long-running process; on serverless only at cold start | A scheduled job for the serverless deployment |
| Connections on serverless | Each instance opens its own client and runs the migration check, seed check and purge at cold start | Run migrations as a deploy step instead of at request time |

No load test has been run against this code, so there are no measured limits to quote.
