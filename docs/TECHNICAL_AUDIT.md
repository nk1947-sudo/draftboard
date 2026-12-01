# Technical audit

Audit of release 1.0.0 (commit `81bc2e6`), the state of the repository before the 2.0 work.
It was carried out by reading every source file, running the app and its tests, and checking
dependencies. Each finding lists what was done about it. "Fixed" means implemented and covered
by a test that is named in the last column.

## Baseline

| Check | Result on 1.0.0 |
|---|---|
| Source size | 3 server files (`src/app.js`, `src/db.js`, `src/content.js`), 3 front-end files, 1 test file |
| Tests | 6 integration tests, all passing |
| `npm audit` | 0 known vulnerabilities |
| Outdated dependencies | none |
| Lint, formatting, CI | none configured |
| App behaviour | create, edit, autosave, import, share by email with two roles, optimistic concurrency. All working |

The first release was a deliberately small slice. Nothing in it was broken, but it was not built
to be operated, extended or trusted with real accounts. Findings are grouped by area.

Severity: **Critical** (exploitable or data loss), **High** (serious weakness or missing control),
**Medium** (limits safe operation or growth), **Low** (quality or polish).

## Security

| # | Sev | Component | Finding | Remediation | Status and proof |
|---|---|---|---|---|---|
| S1 | Critical | Accounts | The only accounts were three seeded users sharing one published password, enabled in every environment including production. | Demo seeding is opt-in in production (`SEED_DEMO_DATA`). Real registration added. | Fixed. `auth.test.js`: "demo accounts are not created when seeding is off", "config: production is locked down by default" |
| S2 | High | Sessions | The session was a signed cookie holding the user id. It could not be revoked: logout only cleared the browser cookie, and a copied cookie stayed valid for 7 days. | Server-side sessions: random token in the cookie, SHA-256 of it in the database, expiry, per-device revocation, revocation on password change and reset. | Fixed. "logout ends the session on the server", "sessions can be listed and revoked", "expired sessions are rejected" |
| S3 | High | CSRF | State-changing requests relied on `SameSite=Lax` alone. The multipart import endpoint is a "simple request" that needs no preflight. | Origin check plus a per-session synchroniser token required on every unsafe method, including login and uploads. | Fixed. "CSRF: state-changing requests need the session token", "CSRF: cross-site origins are refused" |
| S4 | High | Login | No rate limiting or lockout. Passwords could be guessed without limit. | Database-backed rate limiter (works across serverless instances): per IP and per email on login, plus limits on registration, reset, sharing and in-session password checks. | Fixed. "brute-force protection", "rate limits on registration and reset requests", "password checks inside a session are rate limited" |
| S5 | High | User directory | `GET /api/users` returned every other user's name and email to any signed-in user. | Endpoint removed. Sharing takes an exact email address. Collaborator emails are shown to the owner only. | Fixed. "sharing lifecycle" asserts no email reaches a viewer |
| S6 | Medium | Passwords | scrypt with Node defaults (N=2^14), synchronous (blocks the event loop), no way to raise the cost later. | Async scrypt at N=2^15, r=8, p=3 (an OWASP parameter set), parameters stored with the hash, old hashes verified and upgraded on next sign-in. | Fixed. "passwords: legacy hashes still verify and are flagged for upgrade" |
| S7 | Medium | Supply chain | The editor script was loaded from a CDN. It was pinned with an integrity hash, but the CSP still had to allow a third-party origin. | Editor is vendored and served from the app's own origin. `script-src 'self'`. | Fixed. "security headers are set and nothing internal leaks" |
| S8 | Medium | Uploads | Only the file extension and size were checked. A `.docx` is a zip, so a small file could expand to a very large one in memory. | Content-type cross-check, zip signature check, required `word/document.xml` entry, declared expanded size read from the central directory before unpacking, UTF-8 validation for text. | Fixed. "a .docx that claims to expand past the limit is rejected", "import: unsafe or unsupported uploads are rejected" |
| S9 | Medium | Secrets | `SESSION_SECRET` had a hardcoded development fallback. Safe only because production refused to start without it. | No session secret exists any more (S2). The only secrets are the database token and the mail API key, both environment variables. | Fixed by design |
| S10 | Medium | Headers | Hand-written CSP, `nosniff` and Referrer-Policy only. No HSTS, no frame or cross-origin isolation headers. | helmet with an explicit CSP, HSTS in production, default hardening headers. | Fixed. Same header test as S7 |
| S11 | Low | Errors | Error bodies were `{ error: "text" }` with no code and no request id, so a client could not branch on them and support could not trace them. | Uniform envelope `{ error: { code, message, details, requestId } }` from one handler. | Fixed. "unexpected errors return a generic message with a request id" |
| S12 | Low | Account lifecycle | No password change, no reset, no email confirmation, no account deletion. | All four implemented. Reset and confirmation use single-use, hashed, purpose-bound, expiring tokens. | Fixed. Six tests in `auth.test.js` |

## Architecture and code quality

| # | Sev | Component | Finding | Remediation | Status |
|---|---|---|---|---|---|
| A1 | Medium | `src/app.js` | One 250-line function held routing, validation, SQL and business rules. Nothing could be unit tested without HTTP. | Split into routes (`src/http/routes`), schemas, middleware, services, content and security modules. Services take their dependencies as arguments. | Fixed |
| A2 | Medium | Validation | Each route validated by hand with `typeof` checks. Unknown fields were silently ignored. | zod schemas for every body, query and parameter. Unknown fields are rejected. | Fixed. "schemas: reject unknown fields" |
| A3 | Medium | Configuration | `process.env` was read in three files with no validation. A typo surfaced at the first request, or never. | `src/config.js` parses and validates everything once at startup and fails with a readable message. | Fixed. "config: invalid or incomplete settings fail at startup" |
| A4 | Medium | Logging | `console.error` for 500s only. No request ids, no access log, no structure. | JSON logger, request id per request, one access-log line per API call, no bodies or query strings. | Fixed |
| A5 | Medium | Database | Schema was created with `CREATE TABLE IF NOT EXISTS` at startup. No way to change a table in a deployed database. | Versioned, forward-only migrations with a `schema_migrations` table. The first migration adopts existing databases. | Fixed. "a database from the first release is upgraded in place with its data intact" |
| A6 | Medium | Database | Foreign keys were declared but SQLite does not enforce them unless the pragma is set per connection. | Pragma set on open. Deletes are also explicit. | Fixed. "database: foreign keys are enforced" |
| A7 | Low | Front end | One 350-line script with global state. | ES modules: API client, UI toolkit, one module per view. Still no build step. | Fixed |
| A8 | Low | Tooling | No linter, formatter, editor config or Node version pin. | ESLint, Prettier, `.editorconfig`, `.nvmrc`, `npm run check`. | Fixed |

## Product gaps

| # | Sev | Area | Finding | Status |
|---|---|---|---|---|
| P1 | High | Data loss | Delete was immediate and permanent, behind a browser `confirm()`. | Fixed. Trash with restore, 30-day retention, undo toast, explicit "delete forever" |
| P2 | High | Data loss | A conflict (409) told the second writer to copy their text and reload. Their work was easy to lose. | Fixed. Three-way resolution dialog, the replaced version kept in history, local draft kept in the browser |
| P3 | Medium | History | No version history. A bad edit by any editor was unrecoverable. | Fixed. Checkpoints, preview, restore, 50 kept per document |
| P4 | Medium | Sharing | Could only share with existing accounts. No way for a collaborator to leave, no ownership transfer, no record of who changed what. | Fixed. Invitations, leave, transfer, activity log |
| P5 | Medium | Finding documents | No search, sorting, favourites or recents. Two flat lists. | Fixed. Six views, search over titles and text, three sort orders, pagination |
| P6 | Medium | Export | Import only. Content could not leave the product. | Fixed. Word, Markdown, HTML, text, and PDF through print |
| P7 | Low | Editor | No code blocks, no indent controls. | Fixed |
| P8 | Low | UX | No landing page, no loading, empty or error states, browser `confirm()` dialogs, no mobile layout. | Fixed. Design system, states, dialogs, responsive layout |
| P9 | Low | Accessibility | Not tested. | Fixed. axe-core scans (WCAG 2.1 A and AA) on every main screen in the E2E suite, keyboard tests for menus and dialogs |

## Testing and delivery

| # | Sev | Finding | Status |
|---|---|---|---|
| T1 | Medium | 6 tests, integration only. No unit tests, no browser tests, no coverage measurement. | Fixed. 81 unit and integration tests (98% line coverage of `src/`), 20 Playwright tests |
| T2 | Medium | No CI. Nothing stopped a broken commit reaching `main`. | Fixed. GitHub Actions: lint, format, tests with a coverage gate, dependency audit, E2E, Docker build with health check, CodeQL |
| T3 | Low | No health endpoint, so a host could not tell a working instance from a broken one. | Fixed. `/api/health` and `/api/ready` |
| T4 | Low | No container image, Vercel only. | Fixed. Dockerfile with a non-root user, volume and health check, built and probed in CI |

## Production configuration problems found

- On Vercel without a hosted database the app wrote to `/tmp`, losing all data on a cold start,
  with no warning. It now logs `ephemeral_storage` at startup and `/api/ready` reports
  `persistentStorage: false`.
- The session cookie had no `__Host-` prefix. It has one in production now.
- `trust proxy` was never set, so behind Vercel every client would have appeared to be the same
  IP. It is now configured (`TRUST_PROXY`, default 1 on Vercel), which the rate limiter depends on.

## Second-pass review of the new code

After the rewrite, the backend was reviewed again file by file. That review found the following,
all fixed before release except where marked:

| Finding | Outcome |
|---|---|
| The "all documents" query filtered across two tables and scanned every live document | Rewritten to start from the caller's own ids so both indexes are used |
| Viewers and editors could read invited email addresses in the activity log | Invitation entries are owner-only. Test added |
| A network failure in the mail provider made registration and sharing return 500, and made the reset endpoint behave differently for existing accounts | The mailer never throws and has a timeout. Test added |
| Whoever registered an invited address first received the access, without proving they control it | With email delivery configured, an invitation converts only after the address is confirmed. Test added. Without delivery it still converts at registration, which is documented |
| No rate limit on sharing (which sends email), on resending confirmation, or on password checks inside a session | Limits added. Tests added |
| The demo seed used fixed user ids and could attach demo data to a real user in an existing database | Seed matches by email |
| A failed sign-in while already signed in ended the existing session | The old session ends only after the new sign-in succeeds. Test added |
| Housekeeping ran only at startup | Also runs every six hours in a long-lived process |
| Mail subjects (which contain names and titles) were logged | Only the kind of message is logged |
| The size limit was measured before sanitising, and Word images were inlined as base64 first | Measured after sanitising. Images are dropped at conversion |
| Per-email login lockout can be used to lock a known user out for 15 minutes | Accepted. Documented in `SECURITY.md` and `THREAT_MODEL.md` |
| Reset-request response time differs slightly for existing accounts | Accepted. Documented |
| A crash between a migration's schema batch and its data backfill would skip the backfill | Accepted. Backfills are idempotent and documented in `DATABASE.md` |

## Bugs found by the end-to-end suite

Writing the Playwright tests exposed four real defects in the new front end, all fixed:

1. The role badge used the CSS class `editor`, which was also the page layout class. For any
   non-owner with edit access the badge stretched to the full height of the screen and pushed the
   editor off the page.
2. Exported files were always named `document.*`, because the download code only understood a
   quoted file name in the response header and the server quotes it only when it has to.
3. Pressing Enter in the title field also inserted an empty line at the top of the document.
4. The heading dropdown in the toolbar had no accessible name.
