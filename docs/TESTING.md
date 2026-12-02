# Testing

Draftboard has three test layers. All of them run the real application code. None of them needs a network connection, an account with an outside service, or any configuration.

| Layer | Location | Runner | What it runs against |
| --- | --- | --- | --- |
| Unit | `test/unit/*.test.js` | `node --test` | Individual modules. Database-backed modules (migrations, rate limiter, foreign keys) use a temporary SQLite file. |
| Integration | `test/integration/*.test.js` | `node --test` | The whole Express app on a random port, called over real HTTP, with a temporary SQLite database and an in-memory mailer. Google's token endpoint is replaced by a fake (see below). |
| End to end | `e2e/app.spec.js` | Playwright | A browser driving an isolated server on port 3100 with a throwaway database. |

## Running the tests

Node.js 22 or newer is required (`.nvmrc`, `engines` in `package.json`).

| Command | What it does |
| --- | --- |
| `npm test` | Unit and integration tests (`node --test "test/**/*.test.js"`) |
| `npm run test:unit` | Unit tests only |
| `npm run test:integration` | Integration tests only |
| `npm run test:coverage` | Unit and integration tests with Node's built-in coverage for `src/**`. Fails below 80% lines or 80% functions. |
| `npm run test:e2e` | Playwright end-to-end tests (`playwright test`) |
| `npm run lint` | ESLint |
| `npm run format:check` | Prettier check |
| `npm run check` | `npm run lint`, then `npm run format:check`, then `npm test` |

The first end-to-end run needs a browser binary:

```bash
npx playwright install chromium
```

Notes for `npm run test:e2e`:

- Playwright starts the server itself (`webServer` in `playwright.config.js`, command `node scripts/e2e-server.js`) and waits for `http://127.0.0.1:3100/api/ready`.
- `reuseExistingServer` is `false`, so port 3100 must be free.
- The run deletes and recreates the `.e2e/` directory. It never touches `data/draftboard.db`.
- There is one worker and no parallelism, because the tests share one server and one database and several assert on the shared demo data.
- Timeouts: 30 seconds per test, 7 seconds per `expect`. A trace and a screenshot are kept for failed tests in `test-results/`.
- With `CI` set, `test.only` is forbidden, each test gets one retry, and an HTML report is written to `playwright-report/`.

## Verified results

Latest results, after Google sign-in and SMTP mail were added:

| Check | Result |
| --- | --- |
| Unit and integration (`npm test`) | 94 tests, 94 passed, 0 failed. Also run with `--no-experimental-require-module`, with the same result. |
| Playwright (`npm run test:e2e`) | 21 tests (20 desktop Chrome, 1 mobile), 21 passed |
| Coverage | Not measured again after this change |

From the previous run (2026-12-01, 81 unit and integration tests, before Google sign-in and SMTP mail):

| Check | Result |
| --- | --- |
| Coverage of `src/` (Node built-in coverage) | 98.14% lines, 94.09% branches, 96.48% functions |
| Coverage threshold | Enforced at 80% lines and 80% functions |
| ESLint | 0 errors |
| Prettier check | Clean |

The coverage figures above do not include `src/services/google.js` or the SMTP branch of `src/services/mailer.js`, and must not be read as current.

## What each file covers

| File | Areas covered |
| --- | --- |
| `test/unit/core.test.js` | Password hashing: hash and verify, wrong password, salting, legacy hashes verified and flagged for upgrade. Tokens: randomness, deterministic hashing, constant-time comparison. Configuration: development defaults, production and Vercel defaults, invalid or incomplete settings rejected with a clear message. Request schemas: unknown fields, weak passwords and malformed input rejected. Migrations: sequential ids, run once, re-run is a no-op, a first-release database is upgraded in place with its data intact. Query plan of the document list. Foreign keys enforced. Rate limiter: allow up to the limit, block, new window, reset. |
| `test/unit/content.test.js` | HTML sanitiser: editor formatting kept, every script vector removed, unknown classes and attributes dropped. `htmlToText`. `toSemanticHtml`: nested lists, list type changes, skipped levels, code blocks. `fileToHtml`: plain text escaped, Markdown rendered, wrong types, mismatched content types, binary data and bad encodings rejected. `inspectZip`. Zip bomb rejection. |
| `test/integration/auth.test.js` | Health and readiness endpoints. Session endpoint. Registration, its validation and duplicate handling. Sign-in, including the identical answer for an unknown email and a wrong password. Sign-out on the server. Expired sessions. Listing and revoking sessions. Profile update and password change. Password reset (single use, expiry, old sessions revoked, no account enumeration). Email verification. Account deletion. Brute-force lockout and the other auth rate limits. Mail outage handling. Demo accounts absent when seeding is off. |
| `test/integration/documents.test.js` | Create, read, rename, save, reopen. Input validation. Version conflicts: stale save rejected with 409, "keep mine" resolution, concurrent saves where exactly one wins. Listing: views, search, sorting, pagination. Stars and recents per user. Trash, restore, permanent delete, retention purge. Duplicate. Version history: checkpoints, folding, preview, restore, retention cap. Activity log. Import of `.txt`, `.md` and `.docx`, and rejection of unsafe or unsupported uploads. Export to txt, Markdown, HTML and docx with safe download headers. Export then import round trip. |
| `test/integration/google.test.js` | 12 tests. Google sign-in off unless configured (`googleEnabled: false`, `404` on the start route). The start redirect: endpoint, client id, redirect URI, scope, S256 challenge, state and nonce, and an `HttpOnly`, `SameSite=Lax` state cookie; the code exchange sends the matching verifier and the client secret; the state is stored hashed. A new Google user is created verified, signed in, lands on the shared document from `returnTo`, and receives its invited role. An existing verified account is linked and keeps its password. An unverified account registered by someone else is taken over. An email linked to another Google account is refused. Rejected sign-ins: missing state cookie, state from another browser, replayed state, expired state, wrong audience, wrong issuer, expired token, unverified email, missing subject, wrong nonce, token endpoint error; none creates a session or an account. Cancel at Google. The `returnTo` allowlist (no open redirect). Deletion of a Google-only account confirmed by email. Configuration: Google and SMTP settings must be complete, SMTP defaults, `MAIL_FROM` default, `invitesRequireVerifiedEmail` with SMTP. The SMTP mailer does not throw when the server cannot be reached. |
| `test/integration/sharing-security.test.js` | Sharing lifecycle (private, viewer, editor, revoke). Owner-only actions. Share input validation. Invitations, with and without required email confirmation. Invited addresses hidden from non-owners in the activity log. Share rate limit. Leaving a document. Ownership transfer. Then the security tests listed below. |
| `e2e/app.spec.js` | Accounts: register, sign out, sign in, deep link through the sign-in redirect, settings, and "Continue with Google is offered and keeps the shared-document link" (the button is shown on sign-in and registration, its link carries `returnTo` for the document being opened, and `/#/login?error=google` shows the error message; the test does not follow the link to Google). Documents: create, format, autosave, refresh, undo and redo, session expiry mid-edit with draft recovery, failed save with automatic retry, import and export, unsupported import, search, star, trash with undo, permanent delete, version preview and restore. Collaboration: viewer, editor, revoke, revoke mid-session, two people editing at once, conflict resolved as a separate copy, ownership transfer. Accessibility scans and a keyboard test. One phone-sized test. |

Shared helpers:

- `test/helpers.js`: `testConfig`, `startApp` (the app plus an HTTP client with its own cookie jar and CSRF token), `fileForm`, `tokenFromMail`.
- `e2e/helpers.js`: `signIn`, `signInAs` (a second independent browser context), `createDocument`, `typeInEditor`, `expectSaved`, `shareWith`.

## Why real integration instead of mocks

`createApp({ config, db, logger, mailer })` in `src/app.js` takes everything it depends on as arguments. `startApp` in `test/helpers.js` uses that to start the real app on a random port against a fresh database, and the tests call it with `fetch`, as a browser would.

Reasons this was chosen over mocking the database or calling services directly:

- The properties that matter most here live between layers: a route's zod schema, the session and CSRF middleware, the `getAccess` check, and the SQL that runs after it. A test that mocks any of those cannot show that a request without access gets a 404, or that a forged cookie gets a 401.
- SQL behaviour is part of the logic: the conditional `UPDATE` that implements version conflicts, upserts with `RETURNING` in the rate limiter, atomic batches, unique constraints and foreign keys. Only a real database exercises it.
- SQLite runs in-process, so a real database per test file costs little.
- The import and export tests run the real converters (`mammoth`, `marked`, `turndown`, `html-to-docx`) and the real sanitiser.

Test doubles that do exist:

- `createMemoryMailer()` from `src/services/mailer.js` replaces email delivery. Tests read reset and verification links from its `outbox`.
- One test in `auth.test.js` replaces `globalThis.fetch` for calls to `https://api.resend.com/` to simulate a mail outage.
- `google.test.js` passes a fake token endpoint to `createApp({ googleFetch })`. It records each token request and answers with an identity token built from claims the test sets, or with an error status. No request leaves the machine. The test that builds an SMTP mailer points it at `127.0.0.1` port 1, where nothing listens.
- In the end-to-end suite, one test aborts `PATCH` requests with `page.route` to simulate a network failure, and one clears cookies to simulate an expired session.

## Test configuration

`testConfig()` in `test/helpers.js` builds the configuration through the same `loadConfig` the app uses, with these differences:

| Setting | Test value | Why |
| --- | --- | --- |
| Password hashing cost | scrypt `N=1024, r=8, p=1` | The production cost is `N=32768, r=8, p=3` (`src/config.js`). Every sign-in hashes a password, so the low cost keeps the suite fast. The algorithm and code path are the same. |
| Database | `test.db` in a new directory from `mkdtempSync` under the OS temp directory (`draftboard-test-*`) | Every `startApp()` call gets its own database. Nothing is shared between test files, and `data/draftboard.db` is never opened. |
| `NODE_ENV` | `test` | Makes the default log level `silent`. |
| `SEED_DEMO_DATA` | `true` | Tests sign in as the demo users (`alice`, `bob`, `carol`). |
| Mailer | In-memory | See above. |
| Port | `0` (chosen by the OS) | Test files can run at the same time. |

Individual tests pass overrides to `startApp()` to get a second isolated app, for example low rate limits (`limits.loginPerEmail`), `seedDemo: false`, or `invitesRequireVerifiedEmail: true`.

`close()` stops the server, closes the database and removes the temporary directory. On Windows the SQLite file can stay locked briefly, so a failed removal is ignored; the file is in the OS temp directory.

The end-to-end server (`scripts/e2e-server.js`) is configured separately:

- `NODE_ENV=test`, database `.e2e/e2e.db`, removed and recreated at the start of every run.
- Demo users seeded.
- Bound to `127.0.0.1`, port from `PORT` (3100 from `playwright.config.js`).
- `loginPerIp`, `loginPerEmail` and `registerPerIp` raised to 10,000 per minute, because the whole suite signs in from one address.
- Dummy Google credentials (`google: { clientId: 'e2e-client.apps.googleusercontent.com', clientSecret: 'e2e-secret' }`), so the "Continue with Google" button is shown. The browser tests never follow it to Google.
- Log level `warn`.
- It does not lower the password hashing cost, so the browser tests use the production scrypt parameters.

## Security tests

All of these are in `test/integration/sharing-security.test.js` unless another file is named.

| Area | What is tested |
| --- | --- |
| Authentication bypass | 26 routes are called without a session and each must return 401 `unauthenticated`: all 20 document routes and 6 account routes. `POST /api/account/verification` and `DELETE /api/account/sessions/:sessionId` are not in the list; they sit behind the same router-level `requireAuth`. |
| Forged cookies | Guessed values, a tampered copy of a real cookie, a cookie in another framework's signed format, and the stored session id (a hash) replayed as a cookie are all rejected with 401. |
| IDOR | A signed-in user with no access tries 16 requests against another user's document: read, rename, save, trash, restore, permanent delete, duplicate, star, export, versions, version read, version restore, activity, share, unshare and transfer. Each returns 404, no error body contains the content, the document is unchanged, and it does not appear in any list view or search of the attacker. `DELETE .../shares/me` and `DELETE .../invitations/:email` are not in this list. |
| Privilege escalation | A viewer cannot save, cannot use the "keep mine" overwrite, cannot change their own role, and cannot send a `role` field in a document update. Only the owner can share, revoke, transfer, trash or delete. A former owner loses owner powers after a transfer. |
| CSRF token | A state-changing request with a valid cookie but no token, a guessed token, or another user's token returns 403 `csrf_token_invalid`. |
| CSRF origin | A foreign `Origin`, `Origin: null`, and `Sec-Fetch-Site: cross-site` return 403 `csrf_origin_mismatch` even with a valid token. Cross-site sign-in is refused (login CSRF). A multipart upload without the token is refused. |
| Google sign-in | `google.test.js`: login CSRF (callback without the state cookie, or with another browser's state cookie), replayed and expired state, identity tokens with the wrong audience, issuer, expiry or nonce, an unverified email or no subject, a token endpoint error, the `returnTo` allowlist against open redirects, and the takeover of an unverified account. |
| Stored XSS | One hostile payload (script tag, event handlers, `javascript:` link, image, iframe, inline style) is written through create, save, Markdown import and duplicate. The stored content, every stored version, and the html, md and txt exports must contain none of it. A hostile title is stored as text, escaped in the HTML export, and kept out of the `Content-Disposition` header. The sanitiser itself is tested in `test/unit/content.test.js`. |
| SQL injection | Injection strings in a title, content, search query, document id, share email and sign-in form are stored or rejected as plain data, and the tables are intact afterwards. |
| Zip bomb | `test/unit/content.test.js`: a `.docx` whose central directory declares more than the expansion limit is rejected before it is unpacked. `test/integration/documents.test.js`: executables, HTML files, fake `.docx` files, mismatched content types, binary data and files over 2 MB are rejected. |
| Rate limiting | `test/unit/core.test.js` tests the limiter. `auth.test.js` tests the per-account sign-in lockout (429 with `Retry-After`, even with the right password, other accounts unaffected), the registration limit, the silent per-email reset limit, and the limit on password checks inside a session. `sharing-security.test.js` tests the per-user share limit. |
| Session revocation | `auth.test.js`: sign-out ends the session on the server (a replayed cookie gets 401), expired sessions are rejected, sessions can be revoked one at a time or all at once, a password change signs out other devices, a password reset signs out every device. `sharing-security.test.js`: an editor whose share is removed gets 404 on the next save. |
| Headers and error hygiene | The Content-Security-Policy, `X-Content-Type-Options`, absence of `X-Powered-By` and of CORS headers, `Cache-Control: no-store` on the API, and a generic 500 body with a request id and no stack trace after a table is dropped. |

## Accessibility testing

The `accessibility` group in `e2e/app.spec.js` uses `@axe-core/playwright`.

- Scans use the tags `wcag2a`, `wcag2aa`, `wcag21a` and `wcag21aa` (WCAG 2.0 and 2.1, levels A and AA). A scan passes only with zero violations.
- Pages and states scanned: landing page, sign-in, registration, forgotten password, dashboard, editor, history panel, share dialog, settings.
- Keyboard test: a row menu is opened with Enter and focus lands on its first item; ArrowDown moves focus; Escape closes the menu and returns focus to the trigger; choosing Rename from the keyboard opens a dialog with focus in its field; Escape closes the dialog.

axe-core detects a subset of WCAG failures. A clean scan is a regression check, not a conformance statement.

## Mobile project

`playwright.config.js` defines two projects:

| Project | Device profile | Tests |
| --- | --- | --- |
| `desktop` | `Desktop Chrome` | Everything not tagged `@mobile` (20 tests) |
| `mobile` | `Pixel 7` | Only tests tagged `@mobile` (1 test) |

The mobile test checks that the dashboard and editor do not scroll sideways, that the navigation is a drawer that opens and closes, that typing in the editor saves, and that the Share button is visible.

## What is not tested

- Real email delivery. Tests use the in-memory mailer, and the SMTP transport is only run against a closed local port. Gmail SMTP delivery was checked by hand on the live deployment; Resend has not been exercised.
- The real round trip with Google. Tests use a fake token endpoint and never contact Google. Checked on the live deployment on 2026-12-01: an invitation sent by the demo user Alice was delivered through Gmail SMTP to the invited Gmail address, and opening its link and choosing Continue with Google signed that person in and opened the document with the shared role.
- The hosted Turso database. Tests run on the local SQLite driver.
- The Vercel runtime (`api/index.js` as a serverless function).
- Firefox and WebKit. Only Chromium is in the Playwright configuration.
- Load and performance.
- The Docker image locally. It is built and health-checked by the CI job only.
- Log output. Test loggers are `silent` (or `warn` for the end-to-end server) and no test asserts on a log line.
