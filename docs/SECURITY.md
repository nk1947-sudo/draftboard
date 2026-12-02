# Draftboard security controls

This document lists the security controls that exist in the code, with the file that implements each one. It covers the server (`src/`) and the parts of the browser client (`web/js/`) that the server's controls depend on. Residual risks are discussed per threat in `docs/THREAT_MODEL.md`; the "Known gaps" section at the end lists what is missing.

## Password hashing

Implemented in `src/security/passwords.js`, parameters in `src/config.js`.

| Item | Value |
| --- | --- |
| Algorithm | scrypt (`node:crypto`) |
| Cost parameters | N = 2^15 (32768), r = 8, p = 3 |
| Salt | 16 random bytes per password |
| Output | 32 bytes |
| Stored format | `scrypt$N$r$p$<salt>$<hash>`, salt and hash in base64url |
| Input handling | The password is Unicode-normalised (NFKC) before hashing |
| Comparison | `crypto.timingSafeEqual` |
| Policy | 10 to 128 characters, must not equal the account email (`src/http/schemas.js`, `src/services/auth.js`) |

The parameters are stored with each hash, so the cost can be raised later. `needsRehash` compares the prefix of a stored hash with the current parameters; `login` in `src/services/auth.js` re-hashes the password with the current parameters after a successful sign-in when they differ.

A legacy format from the first release (`<salt>:<hex hash>`, scrypt with Node's default cost) is still verified. Such a hash is replaced by the current format the next time that user signs in.

Why scrypt and not Argon2id: scrypt is built into Node, so there is no native module to compile on the serverless host, and N = 2^15, r = 8, p = 3 is one of the parameter sets listed in the OWASP Password Storage Cheat Sheet. Argon2id would need a third-party native or WASM dependency.

Passwords are verified again, in addition to the session, before a password change and before account deletion. These in-session checks are rate limited per user (`passwordCheckPerUser`, see Rate limiting). An account without a password (see "Google sign-in and account linking") confirms deletion by typing its email address instead, under the same limit.

## Sessions

Implemented in `src/services/auth.js` (`createSession`, `resolveSession`), `src/security/tokens.js` and `src/http/middleware.js` (`sessionCookie`, `loadSession`).

- The session token is 32 random bytes from `crypto.randomBytes`, base64url encoded. It carries no data and is not signed; it is only a lookup key.
- The database stores only the SHA-256 of the token, as the primary key of `sessions`. A copy of the `sessions` table cannot be replayed as cookies (`test/integration/sharing-security.test.js` checks this).
- Cookie attributes: `HttpOnly`, `SameSite=Lax`, `Path=/`, and `Secure` in production. In production the name is `__Host-draftboard_sid`. The `__Host-` prefix makes browsers reject the cookie unless it is Secure, has no Domain attribute and has `Path=/`, so a sibling subdomain cannot set it. In development the name is `draftboard_sid`, without `Secure`, so it works over `http://localhost`.
- Lifetime: `SESSION_TTL_HOURS`, default 168 hours (7 days), allowed range 1 to 2160. The expiry is absolute: `expires_at` is set at sign-in and never extended. `resolveSession` ignores rows whose `expires_at` has passed.
- Each session records the user agent (first 300 characters) and IP address at sign-in, and a `last_seen_at` refreshed at most every five minutes. The account page lists sessions by a separate public UUID, never by the token or its hash.

Revocation paths, all of which delete rows from `sessions` so the cookie stops working at once:

| Event | Sessions removed | Code |
| --- | --- | --- |
| Logout | The current session | `logout` |
| Revoke one | The chosen session of the caller (matched on `user_id` and `public_id`, so another user's session id returns 404) | `revokeSession` |
| Revoke others | All of the caller's sessions except the current one | `revokeOtherSessions` |
| Password change | All except the current one. Outstanding reset and verification tokens are deleted too. | `changePassword` |
| Password reset | All of the user's sessions | `confirmPasswordReset` |
| Account deletion | All of the user's sessions | `deleteAccount` |
| Google sign-in takes over an unverified account | All of that account's sessions. Its reset and verification tokens are deleted too. | `signInWithGoogle` |
| Sign-in while already signed in (password or Google) | The session the request arrived with, once the new credentials have been accepted. A failed attempt leaves it in place. | `src/http/routes/auth.js` |

## Session fixation

A session token is only ever created by the server, at registration, at login and at the end of a successful Google sign-in. `resolveSession` looks a cookie value up by its hash, so a value chosen by an attacker and planted in the victim's browser matches no row and has no effect. Every successful login, password or Google, issues a new random token and sets it as the cookie; `src/http/routes/auth.js` then deletes the session the request arrived with, so a session that existed before authentication is never carried across it.

## CSRF

Implemented in `csrfProtection` in `src/http/middleware.js`, mounted in `src/app.js` for the whole API. It applies to every request whose method is not `GET`, `HEAD` or `OPTIONS`. Most state a `GET` request changes is bookkeeping: `last_opened_at` when a document is fetched, and the session's `last_seen_at`. The exceptions are the two Google sign-in endpoints, which must be `GET` because they are browser navigations: `GET /api/auth/google/start` stores a pending sign-in and sets the state cookie, and `GET /api/auth/google/callback` creates a session. They are not covered by `csrfProtection`; their protection against login CSRF is the state cookie described under "Google sign-in and account linking".

| Layer | Check | Failure |
| --- | --- | --- |
| Cookie | `SameSite=Lax`: browsers do not send the cookie on cross-site `POST`, `PUT`, `PATCH` or `DELETE` | Request arrives without a session |
| Origin | If `Origin` is present, its host must equal the `Host` header. `Origin: null` and malformed values are rejected. `Sec-Fetch-Site: cross-site` is rejected. | `403 csrf_origin_mismatch` |
| Synchroniser token | If the request has a session, `X-CSRF-Token` must equal the token stored for that session (32 random bytes, compared in constant time). A cross-site page can neither read the token nor set a custom header without a CORS preflight, which the API never approves. | `403 csrf_token_invalid` |

Coverage of the two cases that are often missed:

- **Login.** A request with no session has no token to check, so login relies on the origin layer: a cross-site login attempt is rejected with `403 csrf_origin_mismatch`. If the browser is already signed in, the login request must also carry that session's token.
- **Multipart upload.** `POST /api/documents/import` is a "simple" cross-origin request type. The CSRF middleware runs before the upload parser and checks the header, so an upload without the token is rejected before the file is read.

Both cases are tested in `test/integration/sharing-security.test.js`.

## Authorization

Authentication is enforced by `requireAuth` (`src/http/middleware.js`), mounted at the top of the documents router and the account router.

Document authorization has a single gate: `getAccess(userId, docId, { need, trashed })` in `src/services/documents.js`. Every operation on a document calls it first. It loads the document with the caller's role (`owner` if `documents.owner_id` is the caller, otherwise the `role` of the caller's row in `shares`, otherwise none) and then:

1. No role: `404 not_found`. The response is identical to that for a document that does not exist, so document ids cannot be probed.
2. Document is in the trash: `404 not_found`, unless the operation is a trash operation and the caller is the owner. Collaborators cannot see or act on a trashed document.
3. Role below the required minimum: `403 forbidden`.
4. Trash operation on a document that is not in the trash: `409 not_in_trash`.

The document list (`list`) does not go through `getAccess`; it applies the same rule in its `WHERE` clause (`d.id IN (SELECT id FROM documents WHERE owner_id = :me UNION SELECT doc_id FROM shares WHERE user_id = :me)`), and the `trash` view additionally requires `d.owner_id = :me`.

The activity log has one field-level rule on top of the role check: entries of type `invited` and `invite_revoked`, which contain an email address, are returned only to the owner (`listActivity`).

Sub-resources are bound to the document in the query: a version is fetched with `WHERE v.id = ? AND v.doc_id = ?`, a share with `doc_id` and `user_id`, an invitation with `doc_id` and `email`. A valid id from another document returns 404.

Roles and operations (taken from the `need` argument at each call site):

| Operation | viewer | editor | owner |
| --- | --- | --- | --- |
| Open, export, duplicate (copy becomes the caller's own document) | yes | yes | yes |
| Star or unstar (per user) | yes | yes | yes |
| Read the activity log, without invitation entries | yes | yes | yes |
| Read invitation entries in the activity log | no | no | yes |
| Leave the document (remove own share) | yes | yes | no (`400 owner_cannot_leave`) |
| Rename, save content | no | yes | yes |
| List versions, read a version, restore a version | no | yes | yes |
| See collaborator emails and pending invitations | no | no | yes |
| Share, change a role, remove a collaborator, revoke an invitation | no | no | yes |
| Transfer ownership | no | no | yes |
| Move to trash, restore from trash, delete permanently | no | no | yes |
| See the document while it is in the trash | no | no | yes |

Privilege boundaries in the data model: `shares.role` can only be `viewer` or `editor` (request schema and a `CHECK` constraint). Ownership exists only as `documents.owner_id` and changes only through `transferOwnership`, which requires the caller to be the owner and the target to already hold a share.

Account endpoints act on `req.user.id` from the session and take no user id from the client.

### Mass assignment

Every request body schema in `src/http/schemas.js` is `.strict()`: a field that is not declared returns `400 validation_error`. Services receive only the validated object (`req.valid`). SQL statements name their columns explicitly, so there is no path from a request field to an arbitrary column.

## XSS

Document content is HTML written by one user and rendered in other users' browsers, so it is treated as hostile.

- **Allowlist sanitiser** (`src/content/sanitize.js`, `cleanHtml`, using `sanitize-html`). Allowed tags: `p br h1 h2 h3 strong b em i u s ol ul li blockquote a pre code div`. Allowed attributes: `href` on `a`; `data-list` and `class` on `li` (classes matching `ql-indent-*` only); `class` on `div` (`ql-code-block-container`, `ql-code-block` only). Allowed URL schemes: `http`, `https`, `mailto`. Every other attribute on a link is dropped. There are no images, no `style` attributes, no event handlers, no scripts, no iframes.
- **Applied on every write path.** `prepareContent` in `src/services/documents.js` calls `cleanHtml` and is the only way content reaches the `documents` table from a request: create, save, file import, duplicate, and version restore all pass through it. It first rejects raw input longer than 2,000,000 characters (four times `maxContentChars`), so the sanitiser never runs on more than that, and then applies the 500,000 character limit to the sanitised result. Version rows are copied from `documents` inside SQL, so they hold sanitised content too.
- **Titles** are stored as plain text and are not sanitised. They are safe only when rendered as text. The server does this where it produces HTML: the HTML export escapes the title (`escapeHtml` in `src/content/exporter.js`).
- **Client rendering of API strings** (`web/js/ui.js`). The client builds all DOM through the `el` helper, which sets text with `textContent`. Titles, names, emails, snippets and messages from the API are inserted this way. The only `innerHTML` assignment in `web/js/` is in `icon()`, and it writes SVG path strings that are constants in the same file.
- **Client rendering of document HTML** (`web/js/views/editor.js`). Stored HTML is never assigned to the DOM directly. The current document, a history version being previewed and a recovered local draft are each passed through Quill's clipboard converter (`quill.clipboard.convert({ html })`) and applied with `setContents`, so only formats the editor accepts can render. Quill is created with a `formats` allowlist (`header`, `bold`, `italic`, `underline`, `strike`, `list`, `indent`, `blockquote`, `code-block`, `link`), so the converter drops everything else, including images and embeds. This is a second layer behind the server sanitiser.
- **Exports** are sent with `Content-Disposition: attachment` and `X-Content-Type-Options: nosniff`, so an exported HTML file is downloaded and not rendered on the application origin.
- **Content Security Policy** (`src/app.js`, via helmet, defaults disabled so the list below is the whole policy):

```
default-src 'self';
script-src 'self';
style-src 'self' 'unsafe-inline';
img-src 'self' data:;
connect-src 'self';
font-src 'self';
object-src 'none';
base-uri 'self';
form-action 'self';
frame-ancestors 'none'
```

`script-src 'self'` with no `'unsafe-inline'` means that an injected `<script>` or event handler would not run even if the sanitiser were bypassed. The policy allows no third-party origin: the editor script and stylesheet are vendored in `web/vendor/` and loaded from the application origin (`web/index.html`), with no CDN.

### Local drafts in the browser

`web/js/views/editor.js` keeps a copy of unsaved edits in `localStorage` so they survive a crash or a lost connection.

| Property | Behaviour |
| --- | --- |
| Key | `draftboard:draft:<userId>:<docId>`, so a draft is only offered back to the same user on the same document |
| Value | The editor HTML, the document version it was based on, and a timestamp |
| Written | 300 ms after an edit |
| Cleared | When a save succeeds with nothing further pending, when the user discards the draft, when the draft equals the server content, and when the user has no edit access |
| On sign-out | `signOut` in `web/js/main.js` removes every `draftboard:draft:*` key |
| On restore | The draft is converted through Quill like server content, and saved with its original base version, so a document that has moved on produces a normal `409 version_conflict` |

Drafts are not removed when a session ends without an explicit sign-out (expiry or revocation from another device). That is what lets unsaved text be offered back after the user signs in again. Until then the text stays readable in that browser profile's storage, which matters on a shared device.

## SQL injection

- Every statement in `src/services/*.js` and `src/db/*.js` passes values as bound parameters (`?` or named `:name` arguments to `db.execute` and `db.batch`). No request value is concatenated into SQL.
- The few dynamic SQL fragments come from fixed tables in code: the sort column from `SORT_COLUMNS` in `src/services/documents.js`, keyed by a value that `src/http/schemas.js` restricts to `updated | title | created | opened`; the sort direction from an `asc | desc` enum; the `WHERE` fragments chosen by the `view` enum and by the caller's role in `listActivity`; table names in `deleteDocumentStatements` from a fixed array; the demo email constants in `src/db/seed.js`.
- Search input is escaped for `LIKE` (`likePattern`: `\`, `%` and `_` are prefixed with `\`, and the query uses `ESCAPE '\'`), so a user cannot inject wildcards.
- Path parameters are validated before use: document ids must match `^[\w-]+$`, numeric ids are coerced to positive integers, session ids must be UUIDs.

## Rate limiting and brute-force protection

Implemented in `src/services/rateLimiter.js`, rules in `src/config.js`, applied in `src/services/auth.js`, `src/services/documents.js` and `src/services/google.js`.

| Rule | Limit | Window | Key | Protects |
| --- | --- | --- | --- | --- |
| `loginPerIp` | 30 attempts | 15 minutes | client IP | Login against guessing from one address |
| `loginPerEmail` | 8 attempts | 15 minutes | submitted email | One account against guessing from many addresses |
| `registerPerIp` | 10 registrations | 60 minutes | client IP | Bulk account creation, and probing with `email_taken` |
| `resetPerIp` | 10 requests | 60 minutes | client IP | Reset mail flooding from one address |
| `resetPerEmail` | 3 requests | 60 minutes | submitted email | One inbox against reset mail flooding |
| `sharePerUser` | 60 share calls | 60 minutes | signed-in user | Use of sharing to send mail to arbitrary addresses or to probe for accounts |
| `verificationPerUser` | 5 requests | 60 minutes | signed-in user | Repeated verification mail |
| `passwordCheckPerUser` | 10 checks | 15 minutes | signed-in user | Guessing the password through change-password or delete-account from a hijacked session |
| `googlePerIp` | 30 starts | 15 minutes | client IP | Filling `oauth_states` by starting Google sign-ins in bulk |

- Fixed windows. Exceeding a limit returns `429 rate_limited` with `Retry-After`, except `resetPerEmail`, which silently stops sending email so the response does not change.
- The per-email login counter is reset by a successful login. It is checked before the password is verified, so once an email is locked, the correct password is refused too until the window ends. This is intended; the cost is that a third party can lock a known email out (see Known gaps).
- `passwordCheckPerUser` is shared by `changePassword` and `deleteAccount`, counts every call, and is not reset by a correct password.
- Counters are stored in the `rate_limits` table and updated with one atomic upsert. They are in the database because the production deployment is serverless: an in-memory counter would reset on each cold start and would differ between instances.
- The client IP is `req.ip`, which depends on Express `trust proxy` (`TRUST_PROXY`, default 1 on Vercel and 0 elsewhere). It must match the number of proxies in front of the application, or the per-IP limits either merge all clients or can be evaded with a forged `X-Forwarded-For`.
- Password guessing is also slowed by the scrypt cost of each attempt.

## Account enumeration

| Endpoint | Behaviour | Decision |
| --- | --- | --- |
| Login | Same status (`401`), code and message for an unknown email and a wrong password. When the email is unknown the password is still verified against a dummy hash, so the response takes about as long. Failed logins are logged with the user id or null, not the email. | Does not reveal accounts |
| Password reset request | Always `202 { ok: true }`. No email is sent for an unknown address. A mail provider failure is caught inside the mailer, so it cannot turn into an error for existing accounts only. | Does not reveal accounts in the response body or status. The request does more work for an existing account (token write, mail call), so response time can differ. Listed under Known gaps. |
| Login, account without a password | Same `401` and message as a wrong password. The password is checked against the dummy hash, exactly as for an unknown email (`login` in `src/services/auth.js`). | Neither the response nor its timing shows that an email belongs to an account without a password. |
| Google sign-in | Every failure, including `google_account_mismatch`, redirects to the same `/#/login?error=google` | Does not reveal which check failed |
| Registration | `409 email_taken` for an existing email | Reveals accounts. Accepted tradeoff: a clear message for a person who already registered, bounded by `registerPerIp` (10 per hour per IP). |
| Sharing | The owner of a document sees `type: "collaborator"` with the name for an existing account (with mail delivery configured: an existing account with a verified email), or `type: "invitation"` otherwise | Reveals accounts to any signed-in user, bounded by `sharePerUser` (60 per hour per user). Listed under Known gaps. |

## Upload security

Implemented in `src/http/routes/documents.js` (multer configuration) and `src/content/importer.js`.

| Control | Detail |
| --- | --- |
| Authentication and CSRF | The import route requires a session and the CSRF header |
| Size limit | 2 MiB per file (`uploads.maxFileBytes`), one file, no other form fields. Enforced by multer while the body is being read. |
| Storage | `multer.memoryStorage()`: the upload is held in memory for the duration of the request and is never written to disk |
| Extension allowlist | `.txt`, `.md`, `.docx` only |
| MIME cross-check | The declared content type must be one that browsers send for that extension. This header is client-controlled, so it only rejects obvious mismatches. |
| Content check, text | `.txt` and `.md` must be valid UTF-8 with no NUL bytes |
| Content check, docx | The file must start with the zip magic bytes `PK\x03\x04` and its central directory must list `word/document.xml` |
| Zip bomb check | `inspectZip` reads the zip central directory without decompressing anything and sums the declared uncompressed sizes. More than 50 MiB (`uploads.maxExpandedBytes`) is rejected with `413 file_too_large`. |
| Images | Images inside a `.docx` are not imported. The converter is configured to emit an empty image element instead of inlining the data as base64, and the sanitiser then removes the element. |
| Output | Converted HTML over 2,000,000 characters is rejected. Otherwise it goes through the same sanitiser as editor content, and the sanitised result is capped at 500,000 characters. |
| File name | Used only to derive the document title (base name without extension, max 200 characters) and, cut to 200 characters, as a field in the activity log. It is never used as a path. |

## Security headers

Set by helmet 8 in `src/app.js` on every response, including static files.

| Header | Value |
| --- | --- |
| `Content-Security-Policy` | As listed under XSS |
| `Strict-Transport-Security` | `max-age=15552000; includeSubDomains` in production only |
| `Referrer-Policy` | `same-origin` |
| `X-Content-Type-Options` | `nosniff` |
| `X-Frame-Options` | `SAMEORIGIN` (framing is also blocked by `frame-ancestors 'none'`) |
| `Cross-Origin-Opener-Policy` | `same-origin` |
| `Cross-Origin-Resource-Policy` | `same-origin` |
| `Origin-Agent-Cluster` | `?1` |
| `X-DNS-Prefetch-Control` | `off` |
| `X-Download-Options` | `noopen` |
| `X-Permitted-Cross-Domain-Policies` | `none` |
| `X-XSS-Protection` | `0` |

The rows from `X-Frame-Options` down are helmet defaults. `X-Powered-By` is disabled. API responses also carry `Cache-Control: no-store`.

## CORS

There is none. The application sets no `Access-Control-*` headers and has no CORS middleware, so browsers allow only same-origin scripts to read API responses or send requests with JSON bodies or custom headers. The API and the front end are served from the same origin by the same Express app.

## Secrets management

- The repository contains no secrets. `.env` and the `data/` directory are git-ignored.
- All configuration is read from environment variables, validated once at startup by `src/config.js`. A remote `TURSO_DATABASE_URL` without `TURSO_AUTH_TOKEN`, `RESEND_API_KEY` without `MAIL_FROM`, only one of `SMTP_USER` and `SMTP_PASS`, or only one of `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET` stops startup with a clear error.
- The secrets are `TURSO_AUTH_TOKEN` (database), `SMTP_PASS` and `RESEND_API_KEY` (email), and `GOOGLE_CLIENT_SECRET` (Google sign-in). They are set as environment variables on the host and are never logged or returned by the API. `GOOGLE_CLIENT_ID` is not secret: it appears in the redirect to Google.
- There is no `SESSION_SECRET` any more. Session cookies are opaque random tokens looked up by hash, so nothing is signed and there is no signing key to protect or rotate. `src/config.js` does not read that variable.
- The demo password in `src/db/seed.js` is public on purpose (see Known gaps).

## Logging hygiene

Implemented in `src/logger.js` and `requestContext` in `src/http/middleware.js`.

- Logs are one JSON object per line. Each request gets an id (`X-Request-Id`), which is also returned in error responses.
- The access log line contains: method, route pattern (for example `/api/documents/:id`, not the concrete URL), status, duration and user id. Request bodies, query strings, cookies and headers are not logged. A request that matches no route is logged with its path, with UUIDs replaced by `:id`.
- Service events (`login_failed`, `login_succeeded`, `user_registered`, `password_changed`, `password_reset_requested`, `password_reset_completed`, `account_deleted`, `document_deleted`, `unverified_account_claimed_by_google`) log a user id only. `login_succeeded` and `user_registered` add `method: "google"` for Google sign-ins. Emails, passwords, tokens and document content are not passed to the logger.
- Google sign-in failures are logged as `google_sign_in_failed` (error code and message), `google_token_request_failed` (network error message), `google_token_rejected` (HTTP status and Google's `error` field) and `google_token_invalid` (which claim check failed). The authorization code, state, nonce, identity token and Google's response body are not logged.
- Unhandled errors are logged with name, message and stack, on the server only.

- The mailer (`src/services/mailer.js`) logs only the kind of message (`email_verify`, `password_reset`, `invitation`, `share_notice`) on `mail_sent`, `mail_send_failed` and `mail_not_configured`, plus the HTTP status or error message on failure. It does not log the recipient, subject or body.

One exception to "no content in logs": in development only, with neither SMTP nor `RESEND_API_KEY` configured, the mailer logs the full message including recipient and single-use link (`mail_dev_preview`), so links can be followed locally. This branch is not reachable in production.

## Error hygiene

`src/http/errors.js` is the only place where errors become responses. An `HttpError` thrown by the application, a validation error, an upload error and a body-parser error are mapped to their code and message. Anything else returns `500 internal_error` with a fixed message and the request id; the real error goes to the log. No stack trace, SQL text or driver message reaches the client (`test/integration/sharing-security.test.js` drops a table and checks the response).

## Email

Token handling is in `src/services/auth.js` (`issueToken`, `consumeToken`), transports in `src/services/mailer.js`.

| Property | Reset link | Verification link |
| --- | --- | --- |
| Token | 32 random bytes, base64url | same |
| Stored as | SHA-256 hash only (`auth_tokens.token_hash`) | same |
| Lifetime | 1 hour | 24 hours |
| Single use | Yes: consumed by one atomic `UPDATE ... WHERE used_at IS NULL ... RETURNING` | same |
| Purpose-bound | `purpose = 'password_reset'`; a verification token is refused | `purpose = 'email_verify'`; a reset token is refused |
| Superseded | Issuing a new token deletes the previous one of the same purpose | same |

- Links are built from the configured `APP_URL` (or the Vercel production URL), never from the request `Host` header, so a forged Host header cannot redirect a reset link. If neither is set the link points at `http://localhost:<port>`.
- The token is in the URL fragment (`/#/reset?token=...`), which browsers do not send to the server or in `Referer`.
- Emails are plain text.

Transports:

The first matching row is used:

| Condition | Behaviour |
| --- | --- |
| `SMTP_USER` and `SMTP_PASS` set | Sends over SMTP with nodemailer. `SMTP_HOST` defaults to `smtp.gmail.com` and `SMTP_PORT` to `465`. On port 465 the connection uses implicit TLS (`secure: true`). Connection, greeting and socket timeouts are 10 seconds each. The sender is `MAIL_FROM`, or `SMTP_USER` when `MAIL_FROM` is not set. With Gmail, `SMTP_PASS` is a Google app password. |
| `RESEND_API_KEY` and `MAIL_FROM` set | Sends through the Resend HTTP API (`POST https://api.resend.com/emails`) with an 8 second timeout |
| Production without either | Sends nothing and logs `mail_not_configured` |
| Development without either | Logs the message |
| Tests | In-memory outbox (`createMemoryMailer`) |

On any port other than 465 the connection starts in plain text and must upgrade with STARTTLS: the code sets nodemailer's `requireTLS` option, so the message and the credentials are never sent without TLS.

`send()` never throws, whichever transport is used. An SMTP error, a non-2xx response from Resend, a network error and a timeout are all caught and logged as `mail_send_failed` with only the message `kind` and the error message, and the request that triggered the mail continues. A mail outage therefore does not fail registration, sharing or a reset request. The cost is that the caller is not told the mail was not delivered.

Neither real transport has been verified from the development machine. Delivery through Gmail SMTP has not been exercised; it is to be checked by the owner on the live deployment. Delivery through Resend has never been run against the real service, because no API key was available. The reset and verification flows are covered by tests using the in-memory mailer. Failure handling is covered by a test that stubs `fetch` for Resend and by a test that points the SMTP transport at a closed local port (`test/integration/google.test.js`).

### Invitations and email verification

Access is granted to an email address, so it is only as good as the proof that the account holder controls that address. The behaviour depends on `invitesRequireVerifiedEmail` in `src/config.js`, which is true exactly when SMTP (`SMTP_USER` and `SMTP_PASS`) or `RESEND_API_KEY` is set:

| `invitesRequireVerifiedEmail` | Sharing with an address | Invitations become shares | Consequence |
| --- | --- | --- | --- |
| true (mail delivery configured) | A direct share only if the address has an account with a verified email. An address with no account, or with an unverified account, gets a pending invitation (`share` in `src/services/documents.js`). | In `verifyEmail`, after the address has been confirmed with the emailed link | Registering someone else's address, before or after a document is shared with it, gives nothing until the link sent to that address is opened |
| false (no mail delivery) | A direct share for any existing account. An address with no account gets a pending invitation. | In `register`, immediately | Whoever registers an address first gets the access granted to it, without proving control of it. This is the documented risk of running without email: nobody could confirm an address, so the alternative would be invitations that never work. |

Conversion uses `acceptInvitations` in `src/services/auth.js` in both modes. A Google sign-in also runs it, in both modes, because Google has confirmed the address (see the next section).

The setting follows the presence of mail credentials, not proof that mail is delivered. If the credentials or sender are wrong, verification mail never arrives, invitations never convert, and the only signal is `mail_send_failed` in the log (see Known gaps).

## Google sign-in and account linking

"Continue with Google" is implemented in `src/services/google.js` (the OpenID Connect flow), `src/http/routes/auth.js` (the two endpoints and the state cookie) and `signInWithGoogle` in `src/services/auth.js` (account matching). It is the OpenID Connect authorization code flow with PKCE, run entirely on the server.

### Configuration

Enabled only when both `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET` are set; setting only one stops startup (`src/config.js`). When it is off, `GET /api/session` returns `googleEnabled: false` and the two routes are not registered, so they return `404`. The redirect URI sent to Google is `<APP_URL>/api/auth/google/callback`, or the request's own origin when `APP_URL` is not set; Google accepts only redirect URIs registered for the client.

### Flow and checks

| Step | Control |
| --- | --- |
| Start (`GET /api/auth/google/start`) | Limited by `googlePerIp`. Generates `state`, `nonce` and a PKCE `code_verifier`, each 32 random bytes (`randomToken`). Stores the SHA-256 of `state`, the verifier, the nonce and the sanitised `returnTo` in `oauth_states` with a 10 minute expiry. Sends `code_challenge` = base64url(SHA-256(verifier)) with `code_challenge_method=S256`. |
| State cookie | `state` is also set as an `HttpOnly`, `SameSite=Lax` cookie (`draftboard_oauth`; `__Host-draftboard_oauth` and `Secure` in production), 10 minutes. `Lax` so the browser sends it on Google's top-level redirect back. |
| Callback: state | The `state` query parameter must equal the state cookie (constant-time `safeEqual`), so a callback URL from a sign-in started in another browser is refused (login CSRF). The row is then claimed with `DELETE FROM oauth_states WHERE state_hash = ? AND expires_at > ? RETURNING ...`: unknown, expired or already used states are refused, and a state works once. The cookie is cleared on every callback. |
| Callback: code exchange | `POST https://oauth2.googleapis.com/token` with the code, client id and secret, redirect URI and the stored `code_verifier`, with an 8 second timeout. An intercepted authorization code cannot be redeemed without the verifier, which never leaves the server. |
| Callback: identity token | Claims checked: `iss` is `https://accounts.google.com` or `accounts.google.com`; `aud` equals `GOOGLE_CLIENT_ID`; `exp` is in the future; `nonce` equals the stored nonce (constant time); `email_verified` is exactly `true`; `sub` and `email` are present. Any failure refuses the sign-in. |
| Signature | Not checked. The identity token is received directly from Google's token endpoint over TLS, in the response to a request the server made itself, which OpenID Connect Core 1.0 section 3.1.3.7 allows in place of signature validation. A token that arrives any other way (a query parameter, a request body) is never accepted. |
| Google tokens | Google's access token is not used or stored. Only `sub`, the lowercased `email` and `name` are passed on. |
| Redirect after sign-in | `returnTo` is matched against an allowlist of in-app routes (`safeReturnTo`: `#/d/<id>`, `#/docs`, `#/docs/<view>`, `#/settings`). Anything else becomes `#/docs`, and the redirect is always to `/<returnTo>` on this site, so the flow cannot be used as an open redirect. |
| Failure | Every failure redirects to `/#/login?error=google` with no detail; the reason is logged. Pressing Cancel at Google (`error=access_denied`) redirects to `/#/login`. |
| Session | A new session is created exactly as for a password login (same cookie, same lifetime), and a session the request arrived with is deleted. |

### Account matching

`signInWithGoogle` looks the user up by Google account id (`users.google_sub`) first, then by email:

| Situation | Result |
| --- | --- |
| Google account id already linked | Sign in to that account |
| Email belongs to an account with a verified email and no Google account | The Google account is linked. The account keeps its password, and both sign-in methods work. |
| Email belongs to an account whose email was never verified | Taken over by the Google user: `pw_hash` is replaced by the `NO_PASSWORD` marker, the email is marked verified, every session and every reset or verification token of the account is deleted, and the event is logged as `unverified_account_claimed_by_google` |
| Email belongs to an account linked to a different Google account | Refused with `google_account_mismatch` (shown to the user only as the generic Google error) |
| No account with this email | A new account is created with a verified email, the `NO_PASSWORD` marker and the Google display name |

The takeover rule exists to stop pre-account hijacking: someone who registers a victim's address with a password, before the victim ever signs in, would otherwise keep a working password on an account that the victim then uses through Google. Nobody had proved control of the address, and Google now has, so the unproven password is removed and every existing session is ended.

`acceptInvitations` runs on every Google sign-in, in both `invitesRequireVerifiedEmail` modes, because the address is verified by Google.

### Accounts without a password

`NO_PASSWORD` (`!`) is not a valid hash in any supported format, so `verifyPassword` always returns `false` for it and password sign-in fails with the usual `invalid_credentials`. `publicUser` reports `hasPassword: false` and the settings page adapts:

- Change password always fails, because there is no current password to match.
- Account deletion is confirmed with the account's email address (`confirmEmail`) instead of a password, under `passwordCheckPerUser`. An account that has a password cannot use `confirmEmail` instead.
- The password reset flow is not blocked for these accounts, so the owner of the mailbox can set a password through a reset link.

### Not verified

The tests replace Google's token endpoint with a fake injected through `createApp({ googleFetch })` (`test/integration/google.test.js`). The real round trip with Google has not been exercised from the development machine; it is to be checked by the owner on the live deployment.

## Dependency scanning

Dependencies are pinned by `package-lock.json`. Known vulnerabilities are checked with `npm audit`. It is run by hand: there is no npm script or CI job for it in this repository.

## Known gaps

- No multi-factor authentication.
- Email verification is tracked (`email_verified_at`) but is not required to sign in, create, edit or share. Its one effect is on receiving access granted by email, and only when mail delivery is configured.
- Without SMTP or `RESEND_API_KEY`, access granted to an email address goes to whoever registers that address first, whether they register before or after the document is shared.
- `invitesRequireVerifiedEmail` is switched on by the presence of SMTP or Resend credentials, not by working delivery. Neither real delivery through Gmail SMTP nor delivery through Resend has been verified, and the mailer does not report failures to the caller, so misconfigured credentials leave invitations pending with no visible error.
- `SMTP_PASS` is a long-lived credential for the sending mailbox (a Gmail app password by default). Whoever obtains it can send mail as that address. Rotation is a manual operation.
- The Google sign-in round trip with the real Google service has not been exercised from the development machine.
- Google sign-in trusts Google's account security. Whoever controls the Google account for an address can sign in to the matching Draftboard account, including one that also has a password, and there is no Draftboard-side second factor.
- When Google sign-in takes over an unverified account, the account's documents, shares and display name stay as the earlier registrant left them; only the password, sessions and tokens are removed.
- A sign-in attempt for an account without a password returns faster than for an unknown email, because no scrypt run happens, so response time can reveal that such an account exists.
- The Google identity token's signature is not verified; this relies on TLS to Google's token endpoint, as described above.
- `oauth_states` stores the PKCE verifier and nonce unhashed for up to 10 minutes. On their own they cannot complete a sign-in: the state is stored only as a hash, and the callback needs the state itself plus an authorization code from Google.
- The state cookie stops a victim's browser from completing a sign-in someone else started. It does not protect a callback URL that leaks with its `code` and `state` before the victim's browser uses it: whoever holds that URL can set a matching cookie in their own browser and use it once. The browser follows the redirect at once and the state is single use, so the window is short.
- Rate limits are per IP and per email on login, registration and reset requests, and per user on sharing, verification mail and in-session password checks. There is no global API limiter; that belongs at the edge or WAF.
- `sharePerUser` still allows one account to trigger up to 60 invitation or share mails an hour, with the account's chosen name and document title in the text.
- `style-src 'unsafe-inline'` is still in the CSP because the editor sets inline style attributes.
- The demo accounts use a published password when `SEED_DEMO_DATA=true`, and `GET /api/session` returns that password. Demo mode is off by default in production.
- An owner learns whether an email has an account when sharing a document (with mail delivery configured: whether it has a verified account).
- A password reset request takes measurably longer for an existing account than for an unknown address.
- No audit log for sign-ins beyond the structured logs.
- The per-email login limit lets anyone lock a known email out of signing in for up to 15 minutes at a time, repeatedly (targeted lockout). This is the intended tradeoff of limiting by email.
- The zip bomb check trusts the uncompressed sizes that the archive declares.
- The `.docx` converter runs on the whole upload before any limit on its output applies; only its result is bounded (2,000,000 characters before sanitising).
- Unsaved drafts stay in the browser's `localStorage` when a session ends without an explicit sign-out. This is deliberate: it is what lets unsaved text be offered back after signing in again. The cost is that the text is readable on a shared device.
- On the serverless deployment, expired rows and old trash are purged only at cold start.
