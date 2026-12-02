# Draftboard HTTP API

All endpoints are under `/api`. The route definitions are in `src/app.js`, `src/http/routes/auth.js` and `src/http/routes/documents.js`. Request validation is in `src/http/schemas.js`.

## Conventions

### Format

- Request bodies are JSON (`Content-Type: application/json`), except `POST /api/documents/import`, which is `multipart/form-data`.
- Responses are JSON, except `GET /api/documents/:id/export`, which returns a file, and the two Google sign-in endpoints, which answer with `302` redirects.
- The JSON body limit is 2 MB (`express.json({ limit: '2mb' })`). Larger bodies return `413 payload_too_large`.
- Every API response carries `Cache-Control: no-store` and an `X-Request-Id` header. A client may send its own `X-Request-Id` (8 to 64 characters of `A-Z a-z 0-9 _ -`); otherwise the server generates a UUID.
- Timestamps are ISO 8601 UTC strings, for example `2026-01-02T10:00:00.000Z`.
- Object schemas for request bodies are strict: an unknown field returns `400 validation_error`. Query strings are not strict: unknown query parameters are ignored.
- Emails are trimmed and lowercased before use. Names and titles are trimmed.

### Session cookie

Signing in (with a password or with Google) or registering sets a session cookie:

| Property | Value |
| --- | --- |
| Name | `draftboard_sid` in development and test, `__Host-draftboard_sid` in production |
| Attributes | `HttpOnly`, `SameSite=Lax`, `Path=/`, `Secure` in production |
| Lifetime | `SESSION_TTL_HOURS`, default 168 hours (7 days). The expiry is fixed at sign-in and is not extended by activity. |

"Production" means `NODE_ENV=production` or running on Vercel (`VERCEL` is set).

### CSRF

Every request whose method is not `GET`, `HEAD` or `OPTIONS` passes through `csrfProtection` in `src/http/middleware.js`:

1. If an `Origin` header is present, its host must equal the request `Host` header. Otherwise: `403 csrf_origin_mismatch`. `Origin: null` is rejected.
2. If `Sec-Fetch-Site: cross-site` is present: `403 csrf_origin_mismatch`.
3. If the request carries a valid session, the header `X-CSRF-Token` must equal the session's CSRF token. Otherwise: `403 csrf_token_invalid`.

The CSRF token is returned as `csrfToken` by `GET /api/session`, `POST /api/auth/register` and `POST /api/auth/login`. Requests without a session (for example a first login) only get checks 1 and 2. The multipart import endpoint is covered by the same checks.

CSRF checks run before authentication and before body validation.

### Pagination

Only `GET /api/documents` is paginated. It takes `limit` (1 to 100, default 50) and `offset` (0 or more, default 0) and returns `total`, `limit` and `offset` with the items. Version lists are capped by retention (50 per document) and activity lists return the newest 100 entries.

### Rate limiting

Rate limits are fixed-window counters stored in the database (`src/services/rateLimiter.js`). When a limit is exceeded the response is `429 rate_limited` with a `Retry-After` header (seconds) and the same value in `error.details.retryAfter`.

| Rule | Limit | Window | Applies to |
| --- | --- | --- | --- |
| `loginPerIp` | 30 | 15 minutes | `POST /api/auth/login`, per client IP |
| `loginPerEmail` | 8 | 15 minutes | `POST /api/auth/login`, per email. Reset on a successful login. |
| `registerPerIp` | 10 | 60 minutes | `POST /api/auth/register`, per client IP |
| `resetPerIp` | 10 | 60 minutes | `POST /api/auth/password-reset/request`, per client IP |
| `resetPerEmail` | 3 | 60 minutes | `POST /api/auth/password-reset/request`, per email. Exceeding it does not return 429: the response is still 202 and no email is sent. |
| `sharePerUser` | 60 | 60 minutes | `PUT /api/documents/:id/shares`, per signed-in user, across all documents. Every call counts, including role changes. |
| `verificationPerUser` | 5 | 60 minutes | `POST /api/account/verification`, per signed-in user. Not counted once the email is verified. |
| `passwordCheckPerUser` | 10 | 15 minutes | `POST /api/account/password` and `DELETE /api/account` together, per signed-in user. Every call counts, including ones with the correct password or email confirmation, and the counter is not reset by success. |
| `googlePerIp` | 30 | 15 minutes | `GET /api/auth/google/start`, per client IP |

No other endpoint is rate limited.

### Error envelope

Every error from the API has this shape (`src/http/errors.js`):

```json
{
  "error": {
    "code": "validation_error",
    "message": "Password must be at least 10 characters",
    "details": { "fields": [{ "field": "password", "message": "Password must be at least 10 characters" }] },
    "requestId": "0b7f6c0e-5f0e-4a43-9f0e-2f1c1f6f3c11"
  }
}
```

`details` is present only for some codes. `/api/ready` is the one exception: its 503 responses use their own shape (see below).

### Error codes

| Code | Status | Meaning | `details` |
| --- | --- | --- | --- |
| `validation_error` | 400 | Body, query or path parameter failed validation. Also used for "password cannot be your email address". | `{ fields: [{ field, message }] }` for schema failures, absent otherwise |
| `invalid_json` | 400 | Body is not valid JSON | |
| `invalid_token` | 400 | Reset or verification token is unknown, expired, already used, or issued for another purpose | |
| `invalid_upload` | 400 | No file, wrong field name, more than one file, or extra form fields | |
| `unsupported_file_type` | 400 | File extension is not `.txt`, `.md` or `.docx`, or the declared content type does not match the extension | |
| `invalid_file` | 400 | Empty file, text that is not valid UTF-8 or contains NUL bytes, or a `.docx` that is not a readable Word archive | |
| `cannot_share_with_self` | 400 | Owner tried to share a document with their own email | |
| `owner_cannot_leave` | 400 | Owner called the "leave" endpoint | |
| `not_a_collaborator` | 400 | Ownership transfer target has no share on the document | |
| `unauthenticated` | 401 | No valid session | |
| `invalid_credentials` | 401 | Login: wrong email or password | |
| `invalid_credentials` | 403 | Change password or delete account: the supplied current password is wrong, or (delete account, account without a password) the typed email does not match | |
| `forbidden` | 403 | Caller has access to the document but not the role the operation needs | |
| `csrf_origin_mismatch` | 403 | Cross-site request | |
| `csrf_token_invalid` | 403 | `X-CSRF-Token` missing or wrong | |
| `not_found` | 404 | Unknown route, unknown document, document the caller cannot access, document in the trash (for normal operations), unknown version, share, invitation or session | |
| `email_taken` | 409 | Registration with an email that already has an account | |
| `google_account_mismatch` | 409 | Google sign-in: the email is already linked to a different Google account. Internal only: the callback turns every failure into a redirect, so this code appears in the server log (`google_sign_in_failed`), never in a response. | |
| `version_conflict` | 409 | Content save carried a stale `version` | `{ version, updatedAt, updatedByName }` (current state) |
| `not_in_trash` | 409 | Restore or permanent delete on a document that is not in the trash | |
| `conflict` | 409 | Ownership changed while a transfer was in progress | |
| `payload_too_large` | 413 | JSON body over 2 MB | |
| `document_too_large` | 413 | Submitted HTML over 2,000,000 characters, or over 500,000 characters once sanitised | |
| `file_too_large` | 413 | Upload over 2 MiB, or a `.docx` whose archive declares more than 50 MiB of expanded data | |
| `rate_limited` | 429 | Rate limit exceeded | `{ retryAfter }` (seconds) |
| `internal_error` | 500 | Unexpected failure. The message is generic; use `requestId` to find the log entry. | |

`google_failed` (400 or 502) is also internal: `src/services/google.js` raises it for every rejected Google callback, and the route turns it into a redirect to `/#/login?error=google`.

Errors that any endpoint can return and that are not repeated in the endpoint tables: `invalid_json`, `payload_too_large`, `csrf_origin_mismatch`, `csrf_token_invalid` (non-GET requests), `unauthenticated` (endpoints that require a session), `internal_error`.

### Roles

A user's role on a document is `owner` (the `owner_id` of the document), or the role of their share: `editor` or `viewer`. A user with no role gets `404 not_found` for every document endpoint, the same answer as for a document that does not exist. A user whose role is too low gets `403 forbidden`. Documents in the trash return `404` to everyone for normal operations, and are reachable by the owner only through the restore and permanent-delete endpoints and the `trash` list view.

## Health

### GET /api/health

No auth. Liveness only.

`200`: `{ "status": "ok", "uptimeSeconds": 123 }`

### GET /api/ready

No auth. Checks that the database is reachable and at the expected schema version.

| Status | Body |
| --- | --- |
| 200 | `{ "status": "ready", "schemaVersion": 6, "expectedSchemaVersion": 6, "persistentStorage": true }` |
| 503 | Same fields with `"status": "schema_out_of_date"` |
| 503 | `{ "status": "database_unavailable" }` |

`persistentStorage` is `false` only when running on Vercel without `TURSO_DATABASE_URL`.

## Session and authentication

### User object

Returned as `user` by several endpoints:

```json
{
  "id": 4,
  "name": "Dana Reyes",
  "email": "dana@example.com",
  "emailVerified": false,
  "hasPassword": true,
  "googleLinked": false,
  "createdAt": "2026-01-02T10:00:00.000Z"
}
```

- `hasPassword`: `false` for an account that has no password, because it was created through Google or because Google sign-in took it over while its email was unverified. Such an account cannot sign in with a password, and confirms account deletion with its email address instead.
- `googleLinked`: `true` once a Google account has been linked (`users.google_sub` is set).

### GET /api/session

No auth. Boot information for a client.

`200`:

```json
{ "user": null, "csrfToken": null, "demo": null, "googleEnabled": false }
```

- `user`: the user object, or `null` when signed out.
- `csrfToken`: the session's CSRF token, or `null` when signed out.
- `demo`: `null`, or `{ "password": "...", "users": [{ "name", "email" }] }` when demo data is enabled (`SEED_DEMO_DATA=true`, or by default outside production).
- `googleEnabled`: `true` when `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET` are set. The client shows "Continue with Google" only then.

### GET /api/auth/google/start

No auth. Exists only when Google sign-in is configured; otherwise the route is not registered and returns `404 not_found`. Meant to be opened by the browser as a normal navigation (a link), not called with `fetch`.

| Query parameter | Constraints |
| --- | --- |
| `returnTo` | optional string, max 200 characters. The in-app route to open after sign-in. Only `#/d/<id>` (id of 1 to 64 word characters or `-`), `#/docs`, `#/docs/<lowercase letters>` and `#/settings` are kept; anything else, or no value, becomes `#/docs` (`safeReturnTo` in `src/services/google.js`). |

`302` to `https://accounts.google.com/o/oauth2/v2/auth` with `response_type=code`, `scope=openid email profile`, `state`, `nonce`, `code_challenge` (S256), `prompt=select_account`, and `redirect_uri` set to `<APP_URL>/api/auth/google/callback` (or the request's own origin when `APP_URL` is not set). The response also sets the state cookie:

| Property | Value |
| --- | --- |
| Name | `draftboard_oauth` in development and test, `__Host-draftboard_oauth` in production |
| Value | The `state` sent to Google |
| Attributes | `HttpOnly`, `SameSite=Lax`, `Path=/`, `Secure` in production, `Max-Age` 10 minutes |

Errors: `validation_error`, `rate_limited` (`googlePerIp`). These are returned as JSON error responses, not redirects.

### GET /api/auth/google/callback

No auth. Exists only when Google sign-in is configured (`404 not_found` otherwise). Google redirects the browser here; clients do not call it directly.

| Query parameter | Constraints |
| --- | --- |
| `code` | optional string, max 2048 characters |
| `state` | optional string, max 200 characters |
| `error` | optional string, max 200 characters |

A query parameter over its length limit is rejected with a JSON `400 validation_error` before the handler runs. Otherwise the state cookie is cleared and the response is a `302`:

| Outcome | Location |
| --- | --- |
| Signed in | `/<returnTo>`, for example `/#/d/<id>`, with a `Set-Cookie` header for a new session. If the request already carried a session, that session is deleted. |
| `error=access_denied` (the person cancelled at Google) | `/#/login` |
| Any other failure | `/#/login?error=google` |

A failure is anything that stops the sign-in: missing `code` or `state`; `state` not equal to the state cookie; state unknown, expired or already used; Google unreachable or refusing the code; an identity token whose issuer, audience, expiry, nonce, `email_verified`, `sub` or `email` does not check out; or an email already linked to a different Google account (`google_account_mismatch`). The reason is logged as `google_sign_in_failed` with the error code and is not shown to the client.

On success the account is chosen as follows (`signInWithGoogle` in `src/services/auth.js`):

| Situation | Result |
| --- | --- |
| A user already has this Google account id | That user is signed in |
| A user with this email exists, has a verified email and no Google account | The Google account is linked. The password, if any, keeps working. |
| A user with this email exists and the email is not verified | The account is taken over: its password stops working (`hasPassword` becomes `false`), the email is marked verified, all of its sessions and reset and verification tokens are deleted, and the Google account is linked |
| A user with this email exists and is linked to another Google account | Refused (`google_account_mismatch`) |
| No user with this email | A new account is created with the email marked verified, no password, and the name from Google (or the part of the email before `@`), cut to 80 characters |

In every successful case pending invitations addressed to the email become shares straight away, because Google has confirmed the address.

### POST /api/auth/register

No auth. Creates an account, signs it in, and sends a verification email.

Pending invitations addressed to the email are handled according to the server setting `invitesRequireVerifiedEmail`, which is on when SMTP (`SMTP_USER` and `SMTP_PASS`) or `RESEND_API_KEY` is set. When it is on, the invitations stay pending until the address is confirmed through `POST /api/auth/verify-email`. When it is off (no mail delivery configured), they become shares at registration.

| Field | Constraints |
| --- | --- |
| `name` | string, trimmed, 1 to 80 characters |
| `email` | valid email, trimmed, lowercased, max 254 characters |
| `password` | string, 10 to 128 characters, must not equal the email (case-insensitive) |

`201`: `{ "user": { ... }, "csrfToken": "..." }` and a `Set-Cookie` header.

Errors: `validation_error`, `email_taken` (409), `rate_limited` (`registerPerIp`).

### POST /api/auth/login

No auth. If the request already carries a session, that session is deleted once the new credentials have been accepted and is replaced by the new one. A failed attempt leaves the existing session untouched.

| Field | Constraints |
| --- | --- |
| `email` | valid email, trimmed, lowercased, max 254 characters |
| `password` | string, 1 to 128 characters |

`200`: `{ "user": { ... }, "csrfToken": "..." }` and a `Set-Cookie` header with a new session.

An account without a password (`hasPassword: false`) cannot sign in here; it gets `invalid_credentials`.

Errors: `validation_error`, `invalid_credentials` (401, same message for an unknown email and a wrong password), `rate_limited` (`loginPerIp`, `loginPerEmail`). The per-email limit is checked before the password, so a locked email returns 429 even with the correct password.

### POST /api/auth/logout

No auth required. Deletes the current session on the server, if there is one, and clears the cookie.

`200`: `{ "ok": true }`

### POST /api/auth/password-reset/request

No auth.

| Field | Constraints |
| --- | --- |
| `email` | valid email, trimmed, lowercased, max 254 characters |

`202`: `{ "ok": true }`, whether or not the email has an account. If it does, and the per-email limit has not been exceeded, a single-use reset link valid for 1 hour is emailed. Requesting a new link invalidates the previous one. This also applies to an account without a password; completing the reset gives it one.

Errors: `validation_error`, `rate_limited` (`resetPerIp` only).

### POST /api/auth/password-reset/confirm

No auth.

| Field | Constraints |
| --- | --- |
| `token` | string, 20 to 200 characters (the token from the emailed link) |
| `password` | string, 10 to 128 characters |

`200`: `{ "ok": true }`. The password is replaced, every session of the user is deleted, and the cookie on this response is cleared.

Errors: `validation_error`, `invalid_token`.

### POST /api/auth/verify-email

No auth.

| Field | Constraints |
| --- | --- |
| `token` | string, 20 to 200 characters (the token from the verification link, valid for 24 hours) |

`200`: `{ "ok": true }`. The address is marked verified, and any pending invitations addressed to it become shares.

Errors: `validation_error`, `invalid_token`.

## Account

All endpoints in this section require a session.

### GET /api/account

`200`: `{ "user": { ... } }`

### PATCH /api/account

| Field | Constraints |
| --- | --- |
| `name` | string, trimmed, 1 to 80 characters |

`200`: `{ "user": { ... } }`. The email cannot be changed (any other field is a `validation_error`).

### POST /api/account/password

| Field | Constraints |
| --- | --- |
| `currentPassword` | string, 1 to 128 characters |
| `newPassword` | string, 10 to 128 characters, must not equal the email (case-insensitive) |

`200`: `{ "ok": true }`. All other sessions of the user are deleted; the current one stays valid. Outstanding reset and verification tokens are deleted.

An account without a password always gets `invalid_credentials` here, because there is no current password to match.

Errors: `validation_error`, `invalid_credentials` (403), `rate_limited` (`passwordCheckPerUser`).

### POST /api/account/verification

No body. Sends a new verification email if the address is not verified yet; does nothing otherwise.

`202`: `{ "ok": true }`

Errors: `rate_limited` (`verificationPerUser`).

### GET /api/account/sessions

`200`:

```json
{
  "sessions": [
    {
      "id": "3b0d9a0e-7c57-4d0b-8a52-0d6a6e4f6c11",
      "createdAt": "2026-01-02T10:00:00.000Z",
      "lastSeenAt": "2026-01-02T10:05:00.000Z",
      "expiresAt": "2026-01-09T10:00:00.000Z",
      "userAgent": "Mozilla/5.0 ...",
      "ip": "203.0.113.7",
      "current": true
    }
  ]
}
```

Only unexpired sessions are listed, most recently seen first. `id` is a public identifier, not the cookie value. `lastSeenAt` is refreshed at most once every five minutes.

### POST /api/account/sessions/revoke-others

No body. Deletes every session of the user except the current one.

`200`: `{ "ok": true }`

### DELETE /api/account/sessions/:sessionId

`sessionId` must be a UUID (the `id` from the session list). The current session can be revoked this way too.

`200`: `{ "ok": true }`

Errors: `validation_error`, `not_found` (also returned for another user's session).

### DELETE /api/account

| Field | Constraints |
| --- | --- |
| `password` | optional string, 1 to 128 characters. The current password. Required for an account that has a password. |
| `confirmEmail` | optional string, max 254 characters. The account's email address, for an account without a password (`hasPassword: false`). Compared after trimming and lowercasing. |

At least one of the two must be present, or the response is `400 validation_error`. An account with a password must send the correct `password`; `confirmEmail` is not accepted in its place. An account without a password must send a matching `confirmEmail`.

`200`: `{ "ok": true }`, and the cookie is cleared. Deletes the user, every document they own (including documents shared with other people), their shares, stars, pending invitations addressed to them, tokens and sessions. Their edits in other people's documents remain, without attribution.

Errors: `validation_error`, `invalid_credentials` (403), `rate_limited` (`passwordCheckPerUser`).

## Documents

All endpoints in this section require a session. Path parameter `:id` must be 1 to 64 characters of `A-Z a-z 0-9 _ -`; anything else is a `validation_error`. Document ids are UUIDs.

Every endpoint that takes `:id` can return `not_found` (404) and, where a minimum role above viewer is listed, `forbidden` (403).

### GET /api/documents

Lists documents the caller owns or has a share on.

| Query | Constraints | Default |
| --- | --- | --- |
| `view` | `all`, `owned`, `shared`, `starred`, `recent`, `trash` | `all` |
| `q` | string, trimmed, max 100 characters | none |
| `sort` | `updated`, `title`, `created`, `opened` | `updated` |
| `order` | `asc`, `desc` | `asc` for `title`, `desc` otherwise |
| `limit` | integer 1 to 100 | 50 |
| `offset` | integer 0 or more | 0 |

- `all`: owned or shared, not in the trash. `owned`, `shared`, `starred` narrow that set. `recent` is documents the caller has opened; with the default `sort=updated` it is ordered by last-opened time instead.
- `trash`: documents in the trash that the caller owns.
- `q` matches a substring of the title or of the plain text of the content (SQL `LIKE`, case-insensitive for ASCII). `%` and `_` are matched literally.
- Ties are broken by document id.

`200`:

```json
{
  "items": [
    {
      "id": "6f2c0a3e-...",
      "title": "Mango budget",
      "snippet": "Quarterly forecast 100%_done",
      "role": "owner",
      "ownerName": "Carol Diaz",
      "updatedByName": "Carol Diaz",
      "starred": false,
      "shareCount": 0,
      "createdAt": "2026-01-02T10:00:00.000Z",
      "updatedAt": "2026-01-02T10:05:00.000Z",
      "lastOpenedAt": null,
      "deletedAt": null
    }
  ],
  "total": 1,
  "limit": 50,
  "offset": 0
}
```

`snippet` is the first 160 characters of the plain text. `starred` and `lastOpenedAt` are per user.

Errors: `validation_error`.

### POST /api/documents

| Field | Constraints | Default |
| --- | --- | --- |
| `title` | string, trimmed, 1 to 200 characters | `Untitled document` |
| `content` | string of HTML | empty |

The content is sanitised before it is stored (see `docs/SECURITY.md`). The submitted string may be at most 2,000,000 characters and the sanitised result at most 500,000 characters. The caller becomes the owner.

`201`: `{ "id": "..." }`

Errors: `validation_error`, `document_too_large`.

### POST /api/documents/import

`multipart/form-data` with exactly one part: a file in the field `file`. No other form fields are accepted. Maximum file size is 2 MiB.

Supported extensions: `.txt` (each line becomes a paragraph), `.md` (rendered to HTML), `.docx` (converted to HTML; images are dropped). The result is sanitised and stored as a new document owned by the caller. The title is the file name without its extension (max 200 characters), or `Imported document`.

`201`: `{ "id": "..." }`

Errors: `invalid_upload`, `file_too_large`, `unsupported_file_type`, `invalid_file`, `document_too_large` (the converted, sanitised HTML is over 500,000 characters).

### GET /api/documents/:id

Minimum role: viewer. Also records the time the caller opened the document (used by `view=recent`).

`200`:

```json
{
  "id": "6f2c0a3e-...",
  "title": "Roadmap",
  "content": "<p>Edited by Bob</p>",
  "version": 2,
  "role": "owner",
  "owner": { "id": 1, "name": "Alice Chen" },
  "starred": false,
  "createdAt": "2026-01-02T10:00:00.000Z",
  "updatedAt": "2026-01-02T10:05:00.000Z",
  "updatedByName": "Bob Okafor",
  "deletedAt": null,
  "collaborators": [
    { "id": 1, "name": "Alice Chen", "role": "owner" },
    { "id": 2, "name": "Bob Okafor", "role": "editor", "email": "bob@example.com" }
  ],
  "invitations": [{ "email": "newhire@example.com", "role": "editor", "createdAt": "2026-01-02T10:06:00.000Z" }]
}
```

`collaborators[].email` and the whole `invitations` array are present only when the caller is the owner. The owner's own entry never has an email.

### PATCH /api/documents/:id

Minimum role: editor. Renames the document, saves content, or both.

| Field | Constraints |
| --- | --- |
| `title` | optional. string, trimmed, 1 to 200 characters |
| `content` | optional. string of HTML, at most 2,000,000 characters as submitted and 500,000 characters after sanitising |
| `version` | positive integer. Required when `content` is present: the version the client last loaded |
| `keepCurrentAsVersion` | optional boolean |

At least one of `title` and `content` is required.

- A content save succeeds only if `version` equals the stored version. It then increments the version by 1. Otherwise the response is `409 version_conflict` with the current `version`, `updatedAt` and `updatedByName` in `details`.
- A title-only request is not version-checked and does not change the version.
- `keepCurrentAsVersion: true` on a content save whose `version` is current stores the state about to be replaced as a labelled history checkpoint first. It is how a client resolves a conflict as "keep mine" without losing the other person's text.

`200`: `{ "title": "Roadmap 2027", "version": 3, "updatedAt": "2026-01-02T10:07:00.000Z", "updatedByName": "Alice Chen" }`

Errors: `validation_error`, `forbidden`, `not_found`, `version_conflict`, `document_too_large`.

### DELETE /api/documents/:id

Minimum role: owner. Moves the document to the trash. Shares are kept and come back on restore. Trashed documents are deleted permanently once they have been in the trash for 30 days, at the next housekeeping run (application start, and every six hours in a long-running server).

`200`: `{ "ok": true }`

### POST /api/documents/:id/restore

Owner only. Takes the document out of the trash.

`200`: `{ "ok": true }`

Errors: `not_found`, `forbidden`, `not_in_trash` (409).

### DELETE /api/documents/:id/permanent

Owner only. The document must be in the trash. Deletes the document with its shares, invitations, stars, version history and activity.

`200`: `{ "ok": true }`

Errors: `not_found`, `forbidden`, `not_in_trash` (409).

### POST /api/documents/:id/duplicate

Minimum role: viewer. Creates a private copy owned by the caller, titled `Copy of <title>` (cut to 200 characters).

`201`: `{ "id": "..." }`

### PUT /api/documents/:id/star

Minimum role: viewer. Stars are per user.

| Field | Constraints |
| --- | --- |
| `starred` | boolean |

`200`: `{ "starred": true }`

Errors: `validation_error`.

### GET /api/documents/:id/export

Minimum role: viewer.

| Query | Constraints |
| --- | --- |
| `format` | `txt`, `md`, `html`, `docx` |

`200`: the file, with `Content-Disposition: attachment` and a file name built from the title (characters `\ / : * ? " < > |` and control characters replaced, max 100 characters, fallback `document`).

| Format | Content-Type |
| --- | --- |
| `txt` | `text/plain; charset=utf-8` |
| `md` | `text/markdown; charset=utf-8` |
| `html` | `text/html; charset=utf-8` |
| `docx` | `application/vnd.openxmlformats-officedocument.wordprocessingml.document` |

Errors: `validation_error`.

## Version history and activity

### GET /api/documents/:id/versions

Minimum role: editor. Newest first. At most 50 checkpoints are kept per document. Consecutive saves by the same person within five minutes are folded into one checkpoint.

`200`:

```json
{
  "versions": [
    {
      "id": 12,
      "version": 4,
      "title": "Versioned",
      "label": null,
      "authorName": "Bob Okafor",
      "createdAt": "2026-01-02T10:00:00.000Z",
      "savedAt": "2026-01-02T10:03:00.000Z",
      "size": 18
    }
  ]
}
```

`label` is `null` for ordinary saves, or one of `Created`, `Before overwrite by <name>`, `Restored version from <time> UTC`. `size` is the length of the stored HTML. `authorName` is `null` if the author's account was deleted.

### GET /api/documents/:id/versions/:versionId

Minimum role: editor. `versionId` is a positive integer and must belong to this document.

`200`: `{ "id": 12, "version": 4, "title": "Versioned", "content": "<p>...</p>", "label": null, "authorName": "Bob Okafor", "savedAt": "..." }`

Errors: `validation_error`, `not_found`.

### POST /api/documents/:id/versions/:versionId/restore

Minimum role: editor. No body. Replaces the document content with the content of that checkpoint, increments the document version by 1, and adds a new labelled checkpoint. The title is not changed. The restore is not version-checked.

`200`: the document object as in `GET /api/documents/:id`, without `collaborators` and `invitations`.

Errors: `validation_error`, `not_found`.

### GET /api/documents/:id/activity

Minimum role: viewer. The newest 100 entries. `invited` and `invite_revoked` entries contain an email address and are returned only to the owner; for viewers and editors they are left out before the 100 are counted.

`200`:

```json
{
  "activity": [
    { "id": 31, "action": "renamed", "detail": { "from": "Audited", "to": "Audited v2" }, "actorName": "Alice Chen", "createdAt": "..." }
  ]
}
```

| `action` | `detail` |
| --- | --- |
| `created` | `null` |
| `imported` | `{ filename }` |
| `duplicated` | `{ from }` (title of the source document) |
| `renamed` | `{ from, to }` |
| `trashed`, `restored`, `left` | `null` |
| `version_restored` | `{ savedAt }` |
| `shared` | `{ name, role }` |
| `role_changed` | `{ name, from, to }` |
| `access_revoked` | `{ name }` |
| `invited` (owner only) | `{ email, role }` |
| `invite_revoked` (owner only) | `{ email }` |
| `ownership_transferred` | `{ to }` |

`actorName` is `null` if the actor's account was deleted.

## Sharing

### PUT /api/documents/:id/shares

Owner only. Grants access by email, or changes the role of an existing collaborator or invitation.

| Field | Constraints | Default |
| --- | --- | --- |
| `email` | valid email, trimmed, lowercased, max 254 characters | |
| `role` | `viewer` or `editor` | `viewer` |

The outcome depends on the address and on the server setting `invitesRequireVerifiedEmail` (on when SMTP or `RESEND_API_KEY` is set):

| Address | Setting off | Setting on |
| --- | --- | --- |
| Has an account with a verified email | `collaborator`, access at once | `collaborator`, access at once |
| Has an account whose email is not verified | `collaborator`, access at once | `invitation`; becomes a share when that account verifies its email |
| Has no account | `invitation`; becomes a share when the address registers | `invitation`; becomes a share when the address registers and verifies its email |

`200`, type `collaborator`:

```json
{ "type": "collaborator", "id": 2, "name": "Bob Okafor", "email": "bob@example.com", "role": "viewer" }
```

`200`, type `invitation` (a pending invitation is stored, or its role updated):

```json
{ "type": "invitation", "email": "newhire@example.com", "role": "editor" }
```

A notification email is sent the first time an existing user is given access, and on every call that creates or updates an invitation.

Errors: `validation_error`, `cannot_share_with_self`, `forbidden`, `not_found`, `rate_limited` (`sharePerUser`).

### DELETE /api/documents/:id/shares/me

Minimum role: viewer. The caller removes their own access.

`200`: `{ "ok": true }`

Errors: `owner_cannot_leave` (400), `not_found`.

### DELETE /api/documents/:id/shares/:userId

Owner only. `userId` is a positive integer.

`200`: `{ "ok": true }`

Errors: `validation_error`, `forbidden`, `not_found` (the document, or that user has no share on it).

### DELETE /api/documents/:id/invitations/:email

Owner only. `email` is the invited address (URL-encoded if needed).

`200`: `{ "ok": true }`

Errors: `validation_error`, `forbidden`, `not_found` (the document, or no such invitation).

### POST /api/documents/:id/transfer

Owner only. Transfers ownership to a user who already has a share on the document. The previous owner becomes an editor.

| Field | Constraints |
| --- | --- |
| `userId` | positive integer (a JSON number, not a string) |

`200`: `{ "ok": true }`

Errors: `validation_error`, `forbidden`, `not_found`, `not_a_collaborator` (400), `conflict` (409).

## Examples

Sign in, keeping the session cookie in a jar. The response body contains the CSRF token.

```bash
curl -s -c cookies.txt \
  -H 'Content-Type: application/json' \
  -d '{"email":"you@example.com","password":"your-password"}' \
  http://localhost:3000/api/auth/login
# {"user":{"id":4,"name":"You","email":"you@example.com","emailVerified":false,"hasPassword":true,"googleLinked":false,"createdAt":"..."},"csrfToken":"kq3...Zw"}
```

Save content to a document. The cookie jar authenticates the request, the `X-CSRF-Token` header carries the token from the login response, and `version` is the version last read from `GET /api/documents/:id`.

```bash
curl -s -b cookies.txt -X PATCH \
  -H 'Content-Type: application/json' \
  -H 'X-CSRF-Token: kq3...Zw' \
  -d '{"content":"<p>Hello</p>","version":1}' \
  http://localhost:3000/api/documents/6f2c0a3e-1111-4222-8333-444455556666
# {"title":"Untitled document","version":2,"updatedAt":"...","updatedByName":"You"}
```

Without the header the same request returns `403 csrf_token_invalid`. With a stale `version` it returns `409 version_conflict`.
