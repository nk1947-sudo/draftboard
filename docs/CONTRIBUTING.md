# Contributing

## Setup

Requirements: Node.js 22 or newer (`.nvmrc` pins 22, `package.json` requires `>=22`) and npm.

```bash
nvm use            # optional, reads .nvmrc
npm ci
npm start          # http://localhost:3000
```

- `npm run dev` does the same with `node --watch`, restarting on file changes.
- No configuration is needed. With `NODE_ENV` unset the app runs in development mode: it creates `data/draftboard.db` (git-ignored), applies migrations, and seeds three demo accounts that can be used from the sign-in page.
- In development, emails are not sent. Each one is written to the log as a `mail_dev_preview` line, including its link.
- For the end-to-end tests, install the browser once: `npx playwright install chromium`.
- The app does not read a `.env` file. `.env.example` documents the variables; all of them are described in [DEPLOYMENT.md](DEPLOYMENT.md).

There is no build step. The server is plain Node.js and the front end is served as written from `web/`.

## Scripts

| Command | Purpose |
| --- | --- |
| `npm start` | Run the server (`node server.js`) |
| `npm run dev` | Run with `node --watch` |
| `npm test` | Unit and integration tests |
| `npm run test:unit`, `npm run test:integration` | One layer only |
| `npm run test:coverage` | Tests with coverage of `src/`, failing below 80% lines or functions |
| `npm run test:e2e` | Playwright end-to-end tests |
| `npm run lint` | ESLint |
| `npm run format` | Prettier, writing changes |
| `npm run format:check` | Prettier, check only |
| `npm run audit` | `npm audit` for runtime dependencies, failing on high or critical |
| `npm run vendor` | Copy the editor build into `web/vendor` |
| `npm run check` | `lint`, then `format:check`, then `test` |

## Branches

- Work happens on `dev`.
- `main` is kept in sync with `dev` and must always be deployable.
- CI (`.github/workflows/ci.yml`) runs on every push to `main` and `dev` and on every pull request. CodeQL runs on `main`.

## Before pushing

```bash
npm run check
npm run test:e2e
```

`npm run check` is the gate: lint, format check, unit and integration tests. `npm run test:e2e` is separate because it needs a browser and port 3100. CI runs both, plus the coverage threshold, the dependency audit and the Docker build. See [TESTING.md](TESTING.md).

## Project layout

```
server.js                 long-running entry point (listen, housekeeping timer, graceful shutdown)
api/index.js              Vercel serverless entry point
src/app.js                createApp: middleware order, health and readiness, route mounting
src/config.js             environment parsing and validation, all limits
src/logger.js             JSON line logger
src/db/index.js           openDb, purgeExpired, delete helpers
src/db/migrations.js      the migrations array and migrate()
src/db/seed.js            demo users and the welcome document
src/http/middleware.js    request id and access log, session cookie, loadSession, requireAuth, CSRF
src/http/schemas.js       zod request schemas and the validate() middleware
src/http/errors.js        HttpError, fail(), the error handler
src/http/routes/          auth.js (session, auth, account) and documents.js
src/services/             auth.js, documents.js, mailer.js, rateLimiter.js
src/security/             passwords.js (scrypt), tokens.js (random tokens, hashing, constant-time compare)
src/content/              sanitize.js, importer.js, exporter.js
web/                      index.html, style.css, js/ (api.js, ui.js, main.js, views/), vendor/
test/                     helpers.js, unit/, integration/
e2e/                      Playwright spec and helpers
scripts/                  e2e-server.js, screenshots.js, vendor.js
```

## Code conventions

These describe how the existing code is written. New code should match.

### Language and formatting

- ES modules everywhere (`"type": "module"`). Plain JavaScript, no TypeScript, no transpiler.
- Exported functions and non-obvious logic have JSDoc or line comments that say why, not what.
- Prettier (`.prettierrc.json`): 120 character lines, single quotes, trailing commas. `web/vendor`, `samples` and Markdown files are not formatted by Prettier.
- EditorConfig: UTF-8, LF line endings, two-space indentation, final newline, trailing whitespace trimmed (except in Markdown).
- ESLint (`eslint.config.js`), on top of the recommended set: no unused variables (arguments starting with `_` are exempt), `===` always, no `var`, `const` where possible, no `eval`, no `console`. `console.error` is allowed in `web/js`, and `console` is allowed in `scripts/`. Server code logs through the logger.

### Server

- **Dependencies are passed in.** `createApp({ config, db, logger, mailer })`, `createAuthService({ db, config, mailer, limiter, logger })`, `createDocumentService(...)`, `createRateLimiter(db)`, `createMailer(config, logger)`. Modules under `src/` do not open their own database connection, and only `src/config.js` reads `process.env`. This is what lets the tests run the app against a temporary database with an in-memory mailer.
- **Routes validate and delegate.** A route handler parses input with `s.validate({ body, query, params })`, calls one service method with `req.valid`, and writes the response. Business rules, access checks and SQL live in the services.
- **Every input has a zod schema** in `src/http/schemas.js`. Body schemas are `.strict()`, so unknown fields are rejected. Routes that take no input (sign-out, listing sessions) have no schema. The file upload is checked by multer's limits and by `fileToHtml`.
- **Errors are thrown, not written.** Use `fail(status, code, message, details)` from `src/http/errors.js`. The single error handler turns it into `{ error: { code, message, details, requestId } }`. Handlers are `async` and do not catch; Express 5 forwards rejections to the error handler. Any error that is not an `HttpError`, a zod error, or an upload or body parser error becomes a generic 500, so do not rely on a thrown `Error` message reaching the client.
- **SQL is always parameterised.** Values go in `args`, positional (`?`) or named (`:name`). The only strings interpolated into SQL are constants defined in the code: table names in `deleteDocumentStatements`, sort columns and direction from fixed allowlists, and `WHERE` fragments assembled from fixed strings.
- **Multi-statement writes use `db.batch([...], 'write')`**, which is one atomic transaction. `db.transaction()` is not used; the comment at the top of `src/db/index.js` explains why. Conditions that depend on an earlier statement are written into the SQL of the later one.
- **Every document operation goes through `getAccess`** in `src/services/documents.js`, with the minimum role it needs (`viewer` by default, `editor`, `owner`). A document the caller cannot reach is reported as 404, the same as one that does not exist.
- **Every write of document HTML goes through `prepareContent`**, which sanitises with `cleanHtml` and enforces the size limit.
- **Logging.** `logger.info('event_name', { fields })`. Event names are snake_case. Fields are ids, statuses and error messages: never document content, passwords, tokens or email addresses. The one exception is `mail_dev_preview`, which exists only in development.
- **Limits and tunables** live in `src/config.js`, not in the modules that use them.
- **Timestamps** are ISO 8601 UTC strings from `nowIso()`.

### Client

- No framework and no build step. Browser ES modules in `web/js`.
- DOM is built with the `el(tag, props, ...children)` helper in `web/js/ui.js`. Text is set through the `text` prop, which assigns `textContent`. User data is never assigned to `innerHTML`. The one `innerHTML` assignment in the client is in `icon()`, with static SVG strings from the same file.
- Document HTML is handed to the editor through `quill.clipboard.convert`, not inserted into the page directly.
- All API calls go through `api()` in `web/js/api.js`, which adds the CSRF token and turns error bodies into `ApiError` with `status`, `code` and `details`.
- The editor library is served from `web/vendor`, so the Content-Security-Policy can stay at `script-src 'self'`. Do not add scripts from a CDN or inline scripts.

### Tests

- Integration tests start the real app with `startApp()` from `test/helpers.js` and call it over HTTP. Do not mock the database or the services.
- A test that needs different settings starts its own app with overrides, for example `startApp({ limits: { loginPerEmail: { limit: 3, windowSec: 900 } } })`, and closes it in a `finally`.
- Test names state the behaviour, for example `'a stale save is rejected with 409 and the newer content is kept'`.

## Adding an API endpoint

1. **Schema.** Add the request schema to `src/http/schemas.js`. Reuse the shared field definitions (`email`, `title`, `role`, `docParams`). Make body schemas `.strict()`.
2. **Service method.** Add it to the service in `src/services/`. For anything that touches a document, the first line is `await getAccess(user.id, docId, { need: ... })`. Reject with `fail(...)`. Use `db.batch` if more than one statement must succeed together. Record an activity entry if users should see the action in the document's activity.
3. **Route.** Add it to `src/http/routes/auth.js` or `documents.js` with `s.validate(...)`. The documents router and the account router already apply `requireAuth` to everything in them. A route with a fixed path segment must be declared before a parameterised one that would match it (`/:id/shares/me` comes before `/:id/shares/:userId`).
4. **Integration test.** Add tests in `test/integration/` for the success case, validation failures and each role. If the route needs a session, add it to the list in `'every protected endpoint refuses unauthenticated requests'`. If it acts on a document, add it to the list in the IDOR test. Both are in `test/integration/sharing-security.test.js`.
5. **Documentation.** Describe it in `docs/API.md`, including new error codes.

A state-changing endpoint is covered by the CSRF middleware automatically. The web client needs no change for that as long as it calls the endpoint through `api()`.

## Adding a migration

Migrations are the `migrations` array in `src/db/migrations.js`. They run automatically at startup.

1. Append a new object with the next id, a descriptive `name`, and `statements`.
2. Never edit a migration that has shipped. Databases that already applied it will not run it again. Fix mistakes with another migration.
3. Keep the previous release working against the new schema: add tables, columns and indexes; give new columns a default or allow `NULL`; do not drop or rename a table or column that the previous code reads. Rollback depends on this (see [DEPLOYMENT.md](DEPLOYMENT.md)).
4. The statements of one migration run in one transaction together with its `schema_migrations` row.
5. If rows need a backfill that SQL cannot express, add an `after(db)` hook. It runs outside the transaction and can run more than once (on every instance that sees the migration land), so it must be idempotent. Migration 3 is the example: it only touches rows that are still empty.
6. Run `npm test`. `test/unit/core.test.js` checks that ids are sequential, that a second run is a no-op, and that a first-release database upgrades with its data intact.
7. Update [DATABASE.md](DATABASE.md).

`/api/ready` reports the new id as `expectedSchemaVersion` once the code is deployed.

## Updating the vendored editor

The editor is Quill. It is a `devDependency`, and its browser build is committed in `web/vendor/`.

1. Change the `quill` version in `package.json` and install.
2. Run `npm run vendor`. It copies `quill.js` and `quill.snow.css` from `node_modules/quill/dist/` to `web/vendor/`.
3. Run `npm run test:e2e`. The editor is only exercised by the end-to-end tests.
4. Check that the sanitiser allowlist in `src/content/sanitize.js` still matches the markup the editor produces. `test/unit/content.test.js` covers the current markup.
5. Commit the changed files in `web/vendor/` together with `package.json` and `package-lock.json`.

`web/vendor/` is excluded from ESLint and Prettier. Do not edit the files by hand.

## Regenerating screenshots

```bash
node scripts/screenshots.js
```

The script starts `scripts/e2e-server.js` on port 3190, drives Chromium through Playwright, and writes eight PNG files to `docs/screenshots/` (landing, dashboard, editor, editor-history, share, settings, mobile-dashboard, mobile-editor). It needs the Playwright Chromium browser installed. It uses the same throwaway database as the end-to-end tests (`.e2e/e2e.db`, deleted at start), so do not run it at the same time as `npm run test:e2e`.

## Commit messages

- Subject line in the imperative mood, as if completing "This commit will ...": `Add ownership transfer`, `Reject uploads with a mismatched content type`.
- Keep the subject short and without a trailing period.
- Leave a blank line, then a body that explains why the change was needed and anything a reader could not see from the diff. Do not restate the diff.
- One logical change per commit. Include the tests and documentation for a change in the same commit.

## Pull request checklist

- [ ] `npm run check` and `npm run test:e2e` pass.
- [ ] New behaviour has tests. New protected routes are in the authentication and IDOR lists.
- [ ] `docs/API.md` and `docs/DATABASE.md` are updated if the API or schema changed.
- [ ] No shipped migration was edited.
- [ ] No secrets, `.env` files or database files are committed.

## Reporting a security problem

Do not open a public issue for a vulnerability. Contact the maintainer privately with a description, the affected version or commit, and steps to reproduce. Leave public discussion until a fix has been released.

The implemented controls and known gaps are described in [SECURITY.md](SECURITY.md) and [THREAT_MODEL.md](THREAT_MODEL.md).
