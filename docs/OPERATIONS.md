# Operations

How to read the logs, monitor the app, and handle the common problems. Deployment is covered in [DEPLOYMENT.md](DEPLOYMENT.md), the schema and retention rules in [DATABASE.md](DATABASE.md).

## Logs

### Format

`src/logger.js` writes one JSON object per line.

- `warn` and `error` go to stderr. `debug` and `info` go to stdout.
- Every line has `time` (ISO 8601 UTC), `level` and `event`. The remaining fields depend on the event.
- `LOG_LEVEL` sets the minimum level: `debug`, `info` (default), `warn`, `error` or `silent`. With `NODE_ENV=test` the default is `silent`. At `warn`, the `request` lines and all `info` events are dropped.
- A logger created with `child({ requestId })` adds `requestId` to every line it writes. Only code that logs through `req.log` gets it: the `request` line, `unhandled_error` and `readiness_failed`. The services log through the application logger, so their events carry a user id but no request id.

The only output that is not JSON is a crash: `server.js` installs no handler for uncaught exceptions, so a failure during startup (invalid configuration, database unreachable) is printed by Node as a plain stack trace and the process exits with a non-zero code.

### Events

Every event name in `src/`, `server.js` and `api/index.js`:

| Event | Level | Written by | Fields | Meaning |
| --- | --- | --- | --- | --- |
| `server_started` | info | `server.js` | `port`, `env`, `url` | The long-running server is listening. |
| `shutdown_started` | info | `server.js` | `signal` | `SIGTERM` or `SIGINT` received. |
| `shutdown_complete` | info | `server.js` | none | Connections drained, database closed, exiting with code 0. |
| `shutdown_forced` | error | `server.js` | none | Shutdown did not finish in 10 seconds, exiting with code 1. |
| `housekeeping_failed` | error | `server.js` | `errorMessage` | A six-hourly retention run failed. It is tried again at the next interval. |
| `ephemeral_storage` | warn | `api/index.js` | `hint` | Running on Vercel without `TURSO_DATABASE_URL`. Data is lost on cold start. |
| `migration_applied` | info | `src/db/migrations.js` | `id`, `name` | A pending migration was applied at startup (or found applied by a concurrent instance). |
| `database_ready` | info | `src/db/index.js` | `schemaVersion`, `driver` (`sqlite-file` or `libsql-remote`) | Connection open, migrations done, seed and retention run finished. |
| `database_unavailable` | error | `src/app.js` | `errorMessage` | Opening the database failed. Seen on the serverless entry point, where the app is exported before the connection is ready. |
| `readiness_failed` | error | `src/app.js` | `requestId`, `errorMessage` | `/api/ready` could not query the database. The response was 503. |
| `request` | info | `src/http/middleware.js` | `requestId`, `method`, `route`, `status`, `durationMs`, `userId` | Access log line. See the limits below. |
| `unhandled_error` | error | `src/http/errors.js` | `requestId`, `errorName`, `errorMessage`, `stack` | An error the app did not expect. The client received a generic 500. |
| `user_registered` | info | `src/services/auth.js` | `userId` | New account. |
| `login_succeeded` | info | `src/services/auth.js` | `userId` | Sign-in. |
| `login_failed` | warn | `src/services/auth.js` | `userId` (`null` when the email has no account) | Wrong email or password. |
| `password_changed` | info | `src/services/auth.js` | `userId` | Password changed from settings. Other sessions were ended. |
| `password_reset_requested` | info | `src/services/auth.js` | `userId` | A reset email was issued. Not logged for unknown addresses or when the per-email limit suppressed the email. |
| `password_reset_completed` | info | `src/services/auth.js` | `userId` | Reset link used. All sessions of the user were ended. |
| `account_deleted` | info | `src/services/auth.js` | `userId` | Account and owned documents removed. |
| `document_deleted` | info | `src/services/documents.js` | `userId` | A document was permanently deleted from the trash by its owner. |
| `mail_sent` | info | `src/services/mailer.js` | `kind` | Resend accepted the message. |
| `mail_send_failed` | error | `src/services/mailer.js` | `kind`, and `status` or `errorMessage` | Resend rejected the message, or the call failed or timed out (8 seconds). The triggering request still succeeds. |
| `mail_not_configured` | warn | `src/services/mailer.js` | `kind`, `hint` | Production without `RESEND_API_KEY`: the message was dropped. |
| `mail_dev_preview` | info | `src/services/mailer.js` | `kind`, `to`, `subject`, `text` | Development only: the full message, so links can be followed locally. |

`kind` is one of `email_verify`, `password_reset`, `invitation`, `share_notice`.

### Example lines

Startup of `server.js` on an empty database (one `migration_applied` per migration):

```json
{"time":"2026-12-01T23:36:13.376Z","level":"info","event":"migration_applied","id":1,"name":"initial_schema"}
{"time":"2026-12-01T23:36:13.469Z","level":"info","event":"database_ready","schemaVersion":5,"driver":"sqlite-file"}
{"time":"2026-12-01T23:36:13.512Z","level":"info","event":"server_started","port":3000,"env":"development","url":"http://localhost:3000"}
```

Sign-in:

```json
{"time":"2026-12-01T23:35:25.899Z","level":"warn","event":"login_failed","userId":1}
{"time":"2026-12-01T23:35:25.943Z","level":"info","event":"login_succeeded","userId":1}
```

A request rejected before it reached a route (no session), and one rejected inside a route (document not found):

```json
{"time":"2026-12-01T23:32:59.402Z","level":"info","event":"request","requestId":"8832b120-360e-4512-a1d8-59b6b5df5f50","method":"GET","route":"/api/documents","status":401,"durationMs":1,"userId":null}
{"time":"2026-12-01T23:36:13.799Z","level":"info","event":"request","requestId":"d984187c-b4bd-471f-b348-a3ef1de6a12c","method":"GET","route":"/:id","status":404,"durationMs":5,"userId":1}
```

An unexpected error and its access line, sharing one `requestId` (stack shortened here):

```json
{"time":"2026-12-01T23:36:13.880Z","level":"error","event":"unhandled_error","requestId":"2e826f45-ab22-4f9d-8db8-5157669da244","errorName":"LibsqlError","errorMessage":"SQLITE_ERROR: no such table: document_user_state","stack":"LibsqlError: SQLITE_ERROR: no such table: document_user_state\n    at mapSqliteError (...)\n    at async getAccess (file:///app/src/services/documents.js:28:22)"}
{"time":"2026-12-01T23:36:13.881Z","level":"info","event":"request","requestId":"2e826f45-ab22-4f9d-8db8-5157669da244","method":"GET","route":"/:id","status":500,"durationMs":3,"userId":1}
```

Readiness failure:

```json
{"time":"2026-12-01T23:36:13.945Z","level":"error","event":"readiness_failed","requestId":"99cb58e2-5a16-4324-b844-4cf0e10ee813","errorMessage":"SQLITE_ERROR: no such table: schema_migrations"}
```

Mail and storage warnings in production:

```json
{"time":"2026-12-01T23:40:00.004Z","level":"warn","event":"ephemeral_storage","hint":"TURSO_DATABASE_URL is not set. Data will not survive a cold start."}
{"time":"2026-12-01T23:40:02.118Z","level":"warn","event":"mail_not_configured","kind":"password_reset","hint":"Set RESEND_API_KEY and MAIL_FROM to deliver email"}
```

Shutdown:

```json
{"time":"2026-12-01T23:50:10.300Z","level":"info","event":"shutdown_started","signal":"SIGTERM"}
{"time":"2026-12-01T23:50:10.341Z","level":"info","event":"shutdown_complete"}
```

### Limits of the access log

- **Every `/api` request is logged once**, successful or not, when the response finishes. The
  path is captured from `req.originalUrl` when the request arrives, before routers rewrite it.
- **The `route` field is the full path with identifiers replaced** (`routeLabel` in
  `src/http/middleware.js`): UUIDs become `:id`, numeric segments become `:n`, and the segment
  after `/invitations/` becomes `:email`. For example
  `/api/documents/:id/versions/:n/restore`. Query strings are never included. A unit test in
  `test/unit/core.test.js` checks that no id, number or email address survives.
- Document ids that are not UUIDs (the seeded `welcome` document) appear as sent.
- Requests for static files are never logged.

### What is never logged

- Request and response bodies.
- Query strings. `route` is built from the path only.
- Cookies and other headers.
- Document titles and content.
- Passwords, session tokens, CSRF tokens, reset and verification tokens.
- Email addresses of users in service events. Those log `userId` only.
- Email subjects, recipients and bodies. The mailer logs `kind` only.

Exceptions:

- In development with no `RESEND_API_KEY`, `mail_dev_preview` logs the recipient, subject and full text, including the single-use link. This branch cannot run when `isProd` is true.
- `unhandled_error` logs the error message and stack. Driver messages can appear there.
- The path-shaped `route` described above can contain an email address or a non-UUID document id.

The `sessions` table stores the client IP and user agent of each session. That is database content, not log output.

## Request correlation

- Every response carries `X-Request-Id`.
- If the request has an `X-Request-Id` header of 8 to 64 characters from `A-Z a-z 0-9 _ -`, that value is reused. Otherwise a UUID is generated. A proxy or load balancer can therefore supply its own id and the app will log under it.
- Every error body has the id:

  ```json
  { "error": { "code": "internal_error", "message": "Something went wrong on our side. Please try again.", "requestId": "2e826f45-ab22-4f9d-8db8-5157669da244" } }
  ```

### Tracing a user-reported error

1. Get the request id. The web client does not display it. It is in the JSON error body and in the `X-Request-Id` response header, both visible in the browser's network panel. If the user cannot provide it, use the time, their user id and the status code instead.
2. Search the logs for `"requestId":"<id>"`. An errored request has a `request` line with `status`, `route`, `durationMs` and `userId`. A 500 also has an `unhandled_error` line with the stack.
3. Service events (`login_failed`, `password_changed` and the others) do not carry the request id. Match them by `userId` and `time`.
4. To find the user, look up `userId` in the `users` table. Logs do not contain email addresses.

A successful request leaves no access line (see the limits above), so it cannot be traced this way.

## Health and readiness

Both endpoints need no session, are registered before body parsing and session loading, and send `Cache-Control: no-store`.

### `GET /api/health`

Liveness. Does not touch the database.

```json
{ "status": "ok", "uptimeSeconds": 5120 }
```

`uptimeSeconds` counts from when the module was loaded. On Vercel that is per function instance.

### `GET /api/ready`

Readiness. Runs `SELECT MAX(id) FROM schema_migrations` and compares the result with the last migration id in the code.

| Status | Body | Meaning |
| --- | --- | --- |
| 200 | `{ "status": "ready", "schemaVersion": 5, "expectedSchemaVersion": 5, "persistentStorage": true }` | Database reachable, schema matches the code. |
| 503 | `{ "status": "schema_out_of_date", "schemaVersion": 5, "expectedSchemaVersion": 4, "persistentStorage": true }` | Database reachable, but its schema version is not the one this code expects. |
| 503 | `{ "status": "database_unavailable" }` | The database could not be opened or queried. `readiness_failed` is logged. |

`persistentStorage` is `false` only on Vercel without `TURSO_DATABASE_URL`. The status is still 200 in that case, so a monitor must read the field to notice.

### Suggested monitors

None is configured in this repository. A reasonable setup:

| Monitor | Check | Alert when |
| --- | --- | --- |
| Readiness | `GET /api/ready` every 60 seconds | Not 200, or `status` is not `ready`, on 2 or 3 consecutive checks |
| Storage | Same response | `persistentStorage` is `false` in production |
| Liveness | `GET /api/health` every 60 seconds | No 200 response. Use this one, not readiness, to decide on a restart. |
| Errors | Log filter `"event":"unhandled_error"` | Any occurrence, or a rate above the normal level |
| Database | Log filter `database_unavailable`, `readiness_failed`, `housekeeping_failed` | Any occurrence |
| Mail | Log filter `mail_send_failed`, `mail_not_configured` | Any occurrence in production |
| Sign-in abuse | Log filter `login_failed` | A spike |

Each readiness check costs one database query. The Docker image already runs the readiness check every 30 seconds as its `HEALTHCHECK`.

## Error tracking

No error tracker is wired in.

All errors become responses in one place: `errorHandler` in `src/http/errors.js`. Known errors (`HttpError`, zod validation errors, upload errors, body parser errors) are mapped to their status and code. Everything else takes the `if (!known)` branch, which logs `unhandled_error` and returns 500 `internal_error`. That branch is where a tracker such as Sentry would be called, with `err`, `req.id` and `req.user?.id`.

Error-level events that do not pass through the handler and would need their own hook or a log-based alert: `database_unavailable`, `readiness_failed`, `housekeeping_failed`, `mail_send_failed`, `shutdown_forced`.

## Housekeeping and retention

`purgeExpired` in `src/db/index.js` runs as one write batch and deletes:

| Data | Rule |
| --- | --- |
| `sessions` | `expires_at` in the past |
| `auth_tokens` | `expires_at` in the past (reset tokens live 1 hour, verification tokens 24 hours) |
| `rate_limits` | `window_start` older than 24 hours |
| Trashed documents | `deleted_at` older than 30 days, together with their shares, invitations, per-user state, versions and activity |

When it runs:

- At every start of either entry point, inside `openDb`.
- Every six hours in a `server.js` process. A failure is logged as `housekeeping_failed` and the next interval tries again.
- On Vercel there is no timer. It runs at cold start only.

Expired sessions and tokens are refused by their own queries whether or not they have been purged. Trash can outlive the 30 days by the time until the next run.

Version history is trimmed at write time, not by housekeeping: at most 50 checkpoints per document. The full retention table is in [DATABASE.md](DATABASE.md).

## Graceful shutdown

Applies to `server.js` (local and Docker). On `SIGTERM` or `SIGINT`:

1. `shutdown_started` is logged with the signal.
2. The HTTP server stops accepting connections and waits for in-flight requests.
3. The database client is closed, `shutdown_complete` is logged, and the process exits with code 0.
4. If that takes more than 10 seconds, `shutdown_forced` is logged and the process exits with code 1.

The Vercel function has no shutdown handling. The platform freezes or discards instances.

## Performance notes

Statements about the code, not measurements under load. Load and performance have not been tested.

- **Pagination.** `GET /api/documents` takes `limit` (default 50, maximum 100) and `offset`. The page and the total count are fetched in one read batch.
- **List query.** It starts from the ids the caller can reach, found through the `documents_owner` and `shares_user` indexes. Search is a `LIKE '%q%'` scan over the title and plain-text content of those documents; there is no full-text index. See [DATABASE.md](DATABASE.md).
- **Bounded lists.** The activity endpoint returns the newest 100 entries. A document has at most 50 versions.
- **No caching layer.** Static files are served with `Cache-Control: no-cache`, so browsers revalidate with the ETag and get a 304 when nothing changed. Every API response is `Cache-Control: no-store`. Nothing is cached in the process or in an external store.
- **Sessions.** Every API request after the health endpoints runs one session lookup. `last_seen_at` is written at most once every five minutes per session.
- **Rate limits are rows in the database.** Each limited action is one upsert. Sign-in does two (per IP, per email) before the password check.
- **Request size.** JSON bodies are limited to 2 MB (`express.json({ limit: '2mb' })`). Uploads are limited to one file of 2 MB, held in memory. A `.docx` whose archive declares more than 50 MB of expanded data is refused before unpacking. Document HTML is limited to 500,000 characters after sanitising, and to four times that before.
- **Password hashing.** scrypt with `N=32768, r=8, p=3`, which needs about 32 MB of memory per hash (128 x N x r bytes) and is deliberately slow. One hash runs for each sign-in attempt (also for unknown emails, against a dummy hash), registration, password reset, password change (two) and account deletion. Node runs scrypt on its worker thread pool, which has four threads by default, so a burst of sign-ins queues behind those threads and competes for CPU. The sign-in limits (30 per IP and 8 per email per 15 minutes) bound how much of this one client can cause.
- **Autosave.** The editor saves one second after the last keystroke. A save is one conditional `UPDATE` plus the access check, the version checkpoint and a re-read.
- **Cold start on Vercel.** Each cold start connects, checks migrations, optionally seeds, and runs `purgeExpired` before the first API request is answered.

## Troubleshooting

| Symptom | Likely cause | Fix |
| --- | --- | --- |
| The app refuses to start with `Invalid environment configuration: ...` | A variable failed validation in `src/config.js`. The message names each one. Common cases: `PORT` not an integer from 1 to 65535, `NODE_ENV` not `development`, `test` or `production`, `SEED_DEMO_DATA` not exactly `true` or `false`, `APP_URL` not a URL, a remote `TURSO_DATABASE_URL` without `TURSO_AUTH_TOKEN`, `RESEND_API_KEY` without `MAIL_FROM`. | Correct or remove the variable. An empty value counts as unset. |
| `/api/ready` returns 503 `database_unavailable` | The database cannot be opened or queried: wrong Turso URL or token, Turso unreachable, or the SQLite path is not writable. | Read the `errorMessage` of `readiness_failed` or `database_unavailable`. Fix the URL, token, volume mount or permissions and restart. |
| `/api/ready` returns 503 `schema_out_of_date` | The schema version in the database differs from the last migration id in the running code. Migrations run at every start, so this means the database is newer than the code: a rollback, or an older instance still running after a newer one migrated the shared database. | Compare `schemaVersion` and `expectedSchemaVersion` in the response. Deploy the code version that matches the schema. The older code usually still serves requests in the meantime (see [DEPLOYMENT.md](DEPLOYMENT.md), rollback). |
| Data disappears on Vercel | `TURSO_DATABASE_URL` is not set. The database is a file in `/tmp`, lost on each cold start. `ephemeral_storage` is logged and `/api/ready` reports `persistentStorage: false`. | Set `TURSO_DATABASE_URL` and `TURSO_AUTH_TOKEN`, then redeploy. |
| Demo accounts are missing in production | Demo seeding is off by default when `NODE_ENV=production` or on Vercel. | Set `SEED_DEMO_DATA=true` and restart or redeploy. Do this only for a demo: the password is public. |
| 403 `csrf_token_invalid` | A state-changing request with a session did not send the session's token in `X-CSRF-Token`. Typical causes: a script or API client that omits the header, or a tab holding the token of a session that has since been replaced by a new sign-in. | In the browser, reload the page; the client fetches the token from `GET /api/session`. In a script, send the `csrfToken` returned by the sign-in or session response. |
| 403 `csrf_origin_mismatch` behind a reverse proxy | The proxy rewrites the `Host` header. The check compares the host (and port) of the browser's `Origin` header with the `Host` header the app receives. `TRUST_PROXY` does not change this; `X-Forwarded-Host` is not used. | Configure the proxy to pass the original `Host` header (in nginx: `proxy_set_header Host $host;`). The same code is returned for genuine cross-site requests and for `Sec-Fetch-Site: cross-site`. |
| 429 `rate_limited` on sign-in | Per account: 8 attempts in 15 minutes, counted until a successful sign-in resets it. Per IP: 30 attempts in 15 minutes, counting successful sign-ins too. Many users behind one address, or a wrong `TRUST_PROXY`, hit the IP limit. | Wait for the `Retry-After` seconds, or clear the counter (runbook below). If all users share one logged IP, fix `TRUST_PROXY`. |
| Password reset emails do not arrive | No `RESEND_API_KEY` (`mail_not_configured` in production; in development the link is in the `mail_dev_preview` log line). Resend refused the message (`mail_send_failed` with a status, for example a sender in `MAIL_FROM` that Resend does not accept). The address has no account (the endpoint answers 202 regardless). More than 3 requests for that address in an hour (silently dropped, still 202). The link points to the wrong host because `APP_URL` is unset. | Check the log for the `mail_*` event with `kind` `password_reset`. Set `RESEND_API_KEY`, `MAIL_FROM` and `APP_URL`. A link is valid for 1 hour, works once, and is replaced by any newer request. |
| Client IPs are all identical in the session list, and the sign-in IP limit trips for everyone | The app is behind a proxy and `TRUST_PROXY` is `0`, so the proxy's address is taken as the client's. | Set `TRUST_PROXY` to the number of proxies in front of the app (Vercel sets 1 automatically). Do not set it higher than the real number: that lets clients forge their address. |
| Sign-in appears to work but the next request is 401, on a Docker deployment | Production mode sets a `Secure` cookie with the `__Host-` prefix. A browser on plain HTTP does not keep it. | Serve the app over HTTPS through a TLS-terminating proxy. |
| "Not saved. Retrying..." in the editor | A save failed for a temporary reason: network failure, a 5xx, or a 429 rate limit. The text in parentheses is the message. The editor retries every 5 seconds and keeps the text in a local draft in the browser. | Check `/api/ready` and search the log for `unhandled_error` around that time. |
| "Not saved: ..." in the editor (no "Retrying") | The server rejected the content itself, for example "Document is too large to save". Retrying would fail the same way, so the editor does not. The text stays on screen and in the local draft. | The user shortens or changes the document; the next edit saves again. |
| The "This document was changed elsewhere" dialog appears | The save returned 409 `version_conflict`: someone else, or the same user in another tab or device, saved after this copy was loaded. This is the intended behaviour. | The user picks one: keep their version (the other is kept in History as "Before overwrite by ..."), use the newer version, or save theirs as a new document. If one user sees it often, they have the document open twice. |
| Every API request returns 500 `internal_error` on Vercel while `/api/health` returns 200 | The database connection failed at cold start. `database_unavailable` is logged once and each request logs `unhandled_error`. | Fix the Turso variables and redeploy. |

## Runbook

Run SQL against the local file with the `sqlite3` command line tool (`sqlite3 data/draftboard.db`), or against Turso with `turso db shell <database>`. Emails are stored in lower case. There is no admin interface.

### Revoke all sessions of a user

```sql
DELETE FROM sessions
WHERE user_id = (SELECT id FROM users WHERE email = 'user@example.com');
```

It takes effect on the user's next request, because every request looks its session up in this table. The user can do the same from Settings ("Sign out all other devices"), and a completed password reset ends all of the user's sessions.

### Unlock a rate-limited sign-in

```sql
DELETE FROM rate_limits WHERE key = 'login:email:user@example.com';
```

For an address blocked by the IP limit:

```sql
DELETE FROM rate_limits WHERE key = 'login:ip:203.0.113.7';
```

All keys, from `src/services/auth.js` and `src/services/documents.js`:

| Key | Limit |
| --- | --- |
| `login:ip:<ip>` | 30 per 15 minutes |
| `login:email:<email>` | 8 per 15 minutes |
| `register:ip:<ip>` | 10 per hour |
| `reset:ip:<ip>` | 10 per hour |
| `reset:email:<email>` | 3 per hour |
| `share:user:<user id>` | 60 per hour |
| `verify:user:<user id>` | 5 per hour |
| `pwcheck:user:<user id>` | 10 per 15 minutes |

To see current counters: `SELECT key, count, window_start FROM rate_limits;` (`window_start` is Unix seconds).

### Restore a trashed document

The owner can do it: Trash in the dashboard, then Restore in the document's menu (`POST /api/documents/:id/restore`). Only the owner sees a trashed document.

As an operator, within the 30 day retention:

```sql
SELECT id, title, deleted_at FROM documents
WHERE deleted_at IS NOT NULL
  AND owner_id = (SELECT id FROM users WHERE email = 'owner@example.com');

UPDATE documents SET deleted_at = NULL WHERE id = '<document id>';
```

Trashing only sets `deleted_at`, so shares, versions and activity come back with the document. The SQL route does not add a "restored" entry to the activity log. After the retention purge, or after "Delete forever", the document exists only in a backup.

### Back up the SQLite file

The whole database is one file: `data/draftboard.db` locally, `/data/draftboard.db` on the Docker volume.

- Online, while the app runs:

  ```bash
  sqlite3 data/draftboard.db ".backup backup.db"
  ```

- Cold: stop the app, then copy the file. For Docker:

  ```bash
  docker stop draftboard
  docker cp draftboard:/data/draftboard.db ./draftboard-backup.db
  docker start draftboard
  ```

  The image does not contain the `sqlite3` tool, so the online method has to run from a host or container that has it and can read the volume.

- Restore: stop the app, put the backup in place of the file, start the app. Migrations run at start, so an older backup is upgraded.

For Turso and for what a restore loses, see [DATABASE.md](DATABASE.md), backup and recovery.
