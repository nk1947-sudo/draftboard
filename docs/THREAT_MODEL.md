# Draftboard threat model

A STRIDE-style model of the server in `src/`. Mitigations listed here are ones that exist in the code; each cites the file. The controls are described in more detail in `docs/SECURITY.md`. The browser client in `web/` is outside this model except where a server control depends on it, and that dependency is stated.

STRIDE categories: **S**poofing, **T**ampering, **R**epudiation, **I**nformation disclosure, **D**enial of service, **E**levation of privilege.

## Assets

| Asset | Where it lives | Why it matters |
| --- | --- | --- |
| Document content | `documents.content`, `documents.content_text`, `document_versions.content` | The users' data. Confidentiality and integrity both matter. Version rows keep up to 50 older copies. |
| Credentials | `users.pw_hash` (scrypt), reset and verification tokens (`auth_tokens`, hashed) | Control of an account |
| Sessions | Cookie in the browser; SHA-256 of it in `sessions.id`; CSRF token in `sessions.csrf_token` | A valid cookie is equivalent to being signed in as the user for up to the session lifetime |
| Share graph | `documents.owner_id`, `shares`, `invitations` | Decides who can read and write every document. Also reveals who works with whom. |
| Personal data | `users.email`, `users.name`, `sessions.ip`, `sessions.user_agent`, `invitations.email`, emails inside `activity.detail` | Privacy |
| Deployment secrets | `TURSO_AUTH_TOKEN`, `RESEND_API_KEY` in the host environment | Full database access; ability to send mail as the application |

## Actors

| Actor | Starting capability |
| --- | --- |
| Anonymous internet user | Can reach every endpoint, including register, login and reset request. Can host a web page that a signed-in user visits. |
| Authenticated user with no access to a target document | A valid session of their own. May know or guess a document id. |
| Viewer | Read access to a document |
| Editor | Read and write access to a document |
| Owner | Full control of a document, including sharing and deletion |
| Holder of a stolen database dump | A copy of every table at some point in time, with no access to the running system |
| Malicious file uploader | Any authenticated user sending crafted files to the import endpoint |

Out of scope: an attacker who controls the host, the deployment platform account, the Turso account or the mail provider account; an attacker with a browser extension or malware on the victim's machine.

## Trust boundaries

```mermaid
flowchart LR
    subgraph Internet["Untrusted: internet"]
        B["Browser (user or attacker)"]
        X["Other websites"]
    end
    subgraph Host["Application host (trusted)"]
        E["Express app<br/>validation, CSRF, sessions,<br/>authorization, sanitiser"]
        L["Log stream"]
    end
    subgraph Data["Database provider"]
        D[("libSQL / SQLite<br/>users, documents, sessions,<br/>shares, tokens")]
    end
    subgraph Mail["Mail provider"]
        R["Resend HTTP API"]
        M["Recipient mailbox"]
    end

    B -- "HTTPS: JSON, multipart upload,<br/>session cookie, X-CSRF-Token" --> E
    X -. "cross-site requests<br/>(blocked by origin check, SameSite, token)" .-> E
    E -- "parameterised SQL<br/>TURSO_AUTH_TOKEN" --> D
    E -- "HTTPS, RESEND_API_KEY<br/>plain-text mail with single-use links" --> R
    R --> M
    M -. "user opens link" .-> B
    E -- "structured events,<br/>no bodies or tokens" --> L
```

Boundaries and what crosses them:

1. **Browser to Express app.** Everything from the browser is untrusted: bodies, query strings, path parameters, headers, cookies, uploaded files. This is where validation (`src/http/schemas.js`), CSRF checks and session resolution (`src/http/middleware.js`), authorization (`getAccess` in `src/services/documents.js`) and HTML sanitising (`src/content/sanitize.js`) happen.
2. **Express app to database.** The app is the only client. It authenticates with `TURSO_AUTH_TOKEN` in production. The database trusts the app completely; there is no row-level security in the database itself.
3. **Express app to mail provider.** The app sends recipient address, subject and body. The body of reset and verification mail contains a credential-equivalent link. The provider and the recipient's mailbox are trusted to keep it confidential for its lifetime (1 hour or 24 hours).
4. **Stored content back to browsers.** Document HTML written by one user is served to others. The sanitiser on write and the CSP on read sit on this path.

## Threats

| # | Threat | STRIDE | Implemented mitigation | Residual risk |
| --- | --- | --- | --- | --- |
| 1 | **Credential stuffing and password guessing** against `POST /api/auth/login` | S | Per-IP limit of 30 and per-email limit of 8 attempts per 15 minutes, counted in the database so they hold across instances (`src/services/rateLimiter.js`, `src/config.js`, `src/services/auth.js`). scrypt with N = 2^15, r = 8, p = 3 makes each attempt expensive (`src/security/passwords.js`). Minimum password length 10 (`src/http/schemas.js`). | No MFA. No check against breached-password lists. A distributed attack that tries a few passwords per account from many IPs stays under both limits. Per-IP limits depend on `TRUST_PROXY` matching the real proxy chain. |
| 2 | **Account lockout as an attack**: sending bad logins for a victim's email | D | The per-email counter is limited to a 15 minute window and is cleared by a successful login (`src/services/auth.js`). | The limit is checked before the password, so an attacker who repeats 8 bad attempts every 15 minutes keeps a known email locked out indefinitely. There is no bypass for the legitimate user other than waiting. |
| 3 | **Session theft and replay** (stolen cookie) | S | Cookie is `HttpOnly`, `SameSite=Lax`, `Secure` and `__Host-` prefixed in production (`src/http/middleware.js`). HSTS in production (`src/app.js`). Sessions expire after 7 days by default and the expiry is not extended. Logout, "revoke others", password change and password reset delete the server-side row, so a copied cookie stops working (`src/services/auth.js`). Users can list sessions with IP and user agent and revoke any of them. | A stolen cookie works until it expires or is revoked. Sessions are not bound to IP or device, and there is no anomaly detection. A CSRF token is still needed for writes, but an attacker holding the cookie can fetch it from `GET /api/session`. |
| 4 | **Forged or guessed session cookie** | S | Tokens are 256 random bits, looked up by SHA-256 hash; there is no signature or structure to forge (`src/security/tokens.js`, `resolveSession` in `src/services/auth.js`). | None of note. |
| 5 | **Session fixation** | S | Tokens are created only by the server. A planted cookie value matches no session row. Login deletes the session the request arrived with and issues a new one (`src/http/routes/auth.js`). `__Host-` prefix stops a sibling subdomain from setting the cookie in production. | In development the cookie has no `__Host-` prefix and no `Secure` flag. That mode is for localhost only. |
| 6 | **CSRF on state-changing endpoints** | T | `SameSite=Lax` cookie; `Origin` host must match `Host`; `Sec-Fetch-Site: cross-site` rejected; per-session token required in `X-CSRF-Token`, compared in constant time (`csrfProtection` in `src/http/middleware.js`). Applies to all non-GET API requests, including the multipart import. | The origin check compares against the `Host` header as received. A reverse proxy that rewrites `Host` would make same-origin requests fail (availability, not a bypass). A same-site sibling subdomain under attacker control is treated as cross-origin by the `Origin` check, but nothing else isolates it. |
| 7 | **Login CSRF** (signing the victim into the attacker's account) | S | The origin check and `Sec-Fetch-Site` check apply to `POST /api/auth/login` and `POST /api/auth/register` even without a session (`src/http/middleware.js`). | A request with no `Origin` and no `Sec-Fetch-Site` header is accepted, so the control relies on browsers sending at least one of them on cross-site POSTs. Current browsers do. |
| 8 | **Stored XSS through editor content** | T, E | Allowlist sanitiser on every content write: create, save, import, duplicate, version restore (`cleanHtml` in `src/content/sanitize.js`, `prepareContent` in `src/services/documents.js`). CSP with `script-src 'self'`, `object-src 'none'`, `base-uri 'self'` (`src/app.js`). | Depends on `sanitize-html` being correct. `style-src 'unsafe-inline'` remains, although the sanitiser strips `style` attributes. Links may point to any `http`, `https` or `mailto` target, so a document can carry phishing links. |
| 9 | **Stored XSS through imported files** (`.md` with raw HTML, crafted `.docx`) | T, E | Import output is HTML that goes through the same `prepareContent` path. `.txt` lines are HTML-escaped first (`src/content/importer.js`). | Same as threat 8. |
| 10 | **Stored XSS through titles, names and file names** | T, E | Server side: titles are length-limited plain text; the HTML export escapes the title; export file names are stripped of path and control characters (`src/content/exporter.js`). CSP blocks inline script. | Titles and user names are returned by the API unescaped, by design. Safety depends on the client inserting them as text (`textContent`). That client code is not part of this review. Titles and names also appear in plain-text email subjects and bodies. |
| 11 | **IDOR on documents and sub-resources**: content, export, duplicate, star, versions, activity, shares, invitations, transfer, trash | I, T, E | Every operation calls `getAccess` first (`src/services/documents.js`). No role returns 404, identical to a missing document. Versions, shares and invitations are selected by both their own id and the document id, so an id from another document returns 404. The list query filters on ownership or a share row. Tested for every route in `test/integration/sharing-security.test.js`. | Authorization lives in application code only; a new route that forgets `getAccess` would be unprotected. Document ids are UUIDs, except the seeded demo document `welcome`. |
| 12 | **IDOR on account resources**: another user's sessions or profile | I, T | Account routes use the user id from the session and accept no user id. `revokeSession` deletes by `user_id` and `public_id` (`src/services/auth.js`). | None of note. |
| 13 | **Privilege escalation, viewer to editor** | E | Rename and save require `need: 'editor'`. Version history, which exposes and can restore older content, also requires editor (`src/services/documents.js`). | A viewer can duplicate and export, which is inherent in read access: revoking a viewer does not take back copies. |
| 14 | **Privilege escalation, editor to owner** | E | Share, role change, unshare, invitation revoke, transfer, trash, restore and permanent delete require `need: 'owner'`. `shares.role` cannot be `owner` (schema enum and `CHECK` constraint in `src/db/migrations.js`). Transfer requires the caller to be the current owner inside the `UPDATE` itself. | An editor can replace the whole content and can restore any kept version. Recovery relies on version history, which keeps 50 checkpoints. |
| 15 | **Mass assignment** (`owner_id`, `role`, `email_verified_at`, `id` in a body) | T, E | All body schemas are `.strict()`; unknown fields return 400. SQL names its columns explicitly (`src/http/schemas.js`). | Query-string schemas are not strict, but unknown query parameters are dropped by validation and never reach a service. |
| 16 | **SQL injection** through search, sort, ids, emails | T, I | Bound parameters everywhere; sort column and direction from fixed allowlists; `LIKE` wildcards escaped; path parameters validated by regex or coerced to integers (`src/services/documents.js`, `src/services/auth.js`, `src/http/schemas.js`). | None of note while new queries follow the same pattern. |
| 17 | **Zip bomb** in a `.docx` upload | D | Upload capped at 2 MiB. `inspectZip` reads the central directory without decompressing and rejects archives that declare more than 50 MiB expanded (`src/content/importer.js`). | The check trusts the sizes the archive declares; a crafted archive can understate them. The scan for central-directory records is a byte search, so it can also miscount. The 2 MiB input cap is the hard bound on what can be submitted, but this code places no cap on the decompression done afterwards by the `.docx` converter. |
| 18 | **Malicious uploads**: executables, HTML, polyglots, path traversal in file names, parser exploits | T, E, D | Extension allowlist; MIME cross-check; UTF-8 and NUL checks for text; zip magic bytes and `word/document.xml` presence for docx; memory storage only, nothing written to disk; the file name is used only as a title string; uploads are never served back, only the sanitised HTML derived from them (`src/content/importer.js`, `src/http/routes/documents.js`). | Parsing happens in process with third-party libraries (`mammoth`, `marked`). A parser bug or a pathological input could consume CPU or memory in the request handler. There is no malware scanning, which matters little because the original file is discarded. |
| 19 | **Account enumeration** | I | Login gives one answer for unknown email and wrong password and equalises timing with a dummy hash. Reset request always returns 202 (`src/services/auth.js`). | Registration returns `409 email_taken` (accepted tradeoff, limited to 10 attempts per hour per IP). Sharing tells a document owner whether an email has an account, and its name; this endpoint has no rate limit. Reset request does more work (token write, mail send) for an existing account, so response time can differ. |
| 20 | **Reset-link abuse**: guessing, reuse, replay after password change, cross-purpose use, flooding a victim's inbox, Host header poisoning | S, D | 256-bit token, stored hashed, 1 hour lifetime, consumed atomically once, bound to `purpose`, superseded by a newer request, deleted on password change. Reset signs out every session. Requests limited to 10 per hour per IP and 3 mails per hour per email. Links are built from configured `APP_URL`, not from the request (`src/services/auth.js`). | Anyone who can read the victim's mailbox during the hour can take the account; there is no second factor. Up to 3 unsolicited reset mails per hour can be sent to any registered address. If `APP_URL` is unset outside Vercel, links point at localhost and do not work. |
| 21 | **Invitation takeover**: registering with an invited email address the attacker does not control | S, E | Invitations are tied to the exact lowercased email and can be revoked by the owner (`src/services/documents.js`). | Email verification is not required, so whoever registers that address first receives the access. The owner sees the new collaborator by name in the document. |
| 22 | **Mail abuse through sharing**: using invitations to send mail to arbitrary addresses | D, S | Only authenticated users can share, and only on documents they own. Mail is plain text (`src/services/documents.js`, `src/services/mailer.js`). | No rate limit on sharing. Each call for an address without an account sends a mail whose subject and body include the sender's chosen name and document title. This can be used for spam or phishing and can harm the sending domain's reputation. |
| 23 | **Lost updates from concurrent edits** | T | Optimistic concurrency: a content save must carry the current `version`, checked and incremented in one `UPDATE`. The loser gets `409 version_conflict` with the current version and editor. "Keep mine" stores the overwritten state as a checkpoint first (`update` in `src/services/documents.js`). | Renames are last-writer-wins. A version restore is not version-checked; the replaced state stays in history. There is no merge: the second writer must choose. |
| 24 | **Data loss from deletion** (mistaken or malicious) | T, D | Delete is a move to trash, owner only, reversible for 30 days. Permanent delete works only on trashed documents. Account deletion requires the password again. Version history keeps 50 checkpoints per document (`src/services/documents.js`, `src/services/auth.js`, `src/db/index.js`). | Account deletion removes the owner's documents at once, including for collaborators, with no trash period. Permanent deletion and the 30 day purge are final. The only recovery is a database restore, which this project has not exercised (`docs/DATABASE.md`). |
| 25 | **Database dump disclosure** | I, S | Passwords are scrypt hashes with per-user salts. Session ids and reset or verification tokens are stored only as SHA-256 hashes, so a dump yields no usable cookie or link (`src/security/passwords.js`, `src/security/tokens.js`). | Everything else is plaintext: all document content and history, emails, names, the share graph, session IPs and user agents, pending invitation addresses. There is no application-level encryption; encryption at rest is whatever the database provider supplies. Weak passwords can be cracked offline at scrypt cost. CSRF tokens are stored unhashed but are useless without the matching cookie. |
| 26 | **Log leakage** | I | Access logs contain method, route pattern, status, duration and user id only: no bodies, query strings, cookies or tokens. Auth events log user ids, not emails. Unknown errors are logged, not returned (`src/logger.js`, `src/http/middleware.js`, `src/http/errors.js`). Tokens travel in request bodies and URL fragments, never in paths or query strings. | Mail subjects are logged and can contain user names and document titles. In development the full mail body, including the single-use link, is logged. Error stacks are logged and may include driver messages. Paths of unmatched routes are logged as sent. |
| 27 | **Repudiation**: a user denies an action | R | Per-document activity log with actor and time for create, rename, share, role change, revoke, trash, restore, version restore, transfer (`recordActivity` in `src/services/documents.js`). Version rows record their author. Structured logs record sign-ins, password changes and deletions with user id and request id. | The activity log is in the same database and is deleted with the document. Attribution is set to NULL when the actor deletes their account. Content saves are not individually logged, only checkpointed. There is no tamper-evident audit trail. |
| 28 | **Dependency compromise** or known-vulnerable dependency | T, E | Versions locked by `package-lock.json`. `npm audit` is used to check for known vulnerabilities. Password hashing, tokens and sessions use only `node:crypto`, with no third-party code. The CSP limits what a compromised front-end asset could load or contact. | `npm audit` is run by hand, not in CI. File conversion libraries (`mammoth`, `marked`, `html-to-docx`, `turndown`) and `sanitize-html` process untrusted input in the server process with full access to the database credentials. There is no sandbox. |
| 29 | **Denial of service** by request volume or expensive requests | D | JSON bodies capped at 1 MB, uploads at 2 MiB, documents at 500,000 characters, list page size at 100, search term at 100 characters (`src/app.js`, `src/config.js`, `src/http/schemas.js`). Login, registration and reset are rate limited. | No global rate limit; that is expected at the edge or WAF and is not part of this code. Each login costs about 32 MiB of memory and significant CPU for scrypt, so a flood within the limits from many IPs is costly. Search and the default list view scan all live documents (`docs/DATABASE.md`). Import and docx export run in the request handler. Any authenticated user can create documents without a quota. |
| 30 | **Secrets exposure** | I, E | No secrets in the repository; `.env` and `data/` are git-ignored; secrets come from host environment variables and are not logged (`src/config.js`). No signing secret exists to leak. | A leaked `TURSO_AUTH_TOKEN` gives full read and write access to the database. Rotation is a manual operation on the platform. |
| 31 | **Demo accounts** | S | Seeding is off by default in production and must be enabled with `SEED_DEMO_DATA=true` (`src/config.js`, `src/db/seed.js`). | When enabled, three accounts have a password that is published in the source and returned by `GET /api/session`. Anything stored in or shared with those accounts is public. |

## Summary of the main residual risks

1. A stolen session cookie or a compromised mailbox gives full account access; there is no second factor.
2. The database holds document content and personal data in plaintext. Its confidentiality rests on the provider's access control and on `TURSO_AUTH_TOKEN`.
3. Authorization is correct only as long as every document route calls `getAccess`. The integration tests enumerate the routes, so a new route needs a new test.
4. Invitations can be claimed by registering the invited address without proving control of it.
5. Sharing can be used to send unsolicited mail and to test whether an address has an account, without a rate limit.
6. Availability depends on an edge rate limiter that is not part of this repository, and on a single database.
7. Backups and restore rely on platform features that have not been exercised.
