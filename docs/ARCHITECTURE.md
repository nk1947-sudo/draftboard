# Architecture

How Draftboard is put together and why. The reasoning behind individual choices, with the
alternatives that were rejected, is in `ARCHITECTURE_DECISIONS.md`.

## What was prioritised

1. **Access control that is enforced in one place.** Every document operation goes through one
   function, `getAccess` in `src/services/documents.js`, which resolves the caller's role and
   checks it against what the operation needs. The UI reflects the role. The server decides.
2. **Not losing work.** Autosave with a visible status, retry on failure, save on tab close, a
   local draft that survives a crash or an expired session, version history, a trash with a
   retention period, and conflict handling that never overwrites silently.
3. **Safe content.** A document is HTML written by one person and rendered in another person's
   browser. Every write passes an allowlist, the client never inserts stored HTML directly, and
   the Content-Security-Policy allows scripts from this origin only.

## System overview

```mermaid
flowchart LR
  subgraph Browser
    UI[Views and UI toolkit<br/>web/js] --> Q[Quill editor<br/>web/vendor]
    UI --> LS[(localStorage<br/>unsaved drafts)]
  end
  UI -- "fetch /api<br/>session cookie + X-CSRF-Token" --> MW
  subgraph Express app
    MW[Middleware<br/>request id, helmet, session, CSRF] --> RT[Routes<br/>validate with zod, delegate]
    RT --> AU[Auth service]
    RT --> DS[Document service]
    AU --> RL[Rate limiter]
    DS --> CT[Content<br/>sanitise, import, export]
    AU --> ML[Mailer]
    DS --> ML
  end
  AU --> DB[(libSQL / SQLite)]
  DS --> DB
  RL --> DB
  ML -. HTTPS .-> RS[Resend]
```

One process, one database. The same Express app is started two ways: `server.js` listens on a
port and handles shutdown and housekeeping, and `api/index.js` exports the app for Vercel.

## Layers

| Layer | Location | Responsibility | Must not |
|---|---|---|---|
| Entry points | `server.js`, `api/index.js` | Load config, open the database, start or export the app | Contain logic |
| App assembly | `src/app.js` | Build the app from config, database, logger and mailer. Health endpoints | Know about SQL |
| Middleware | `src/http/middleware.js` | Request id and access log, session lookup, CSRF checks | Make authorisation decisions about documents |
| Routes | `src/http/routes/` | Validate the request against a schema, call one service method, shape the response | Contain rules or SQL |
| Schemas | `src/http/schemas.js` | The request contract for every endpoint | |
| Services | `src/services/` | Rules, authorisation, SQL | Touch `req` or `res` |
| Content | `src/content/` | Sanitising, file import, export | Touch the database |
| Security | `src/security/` | Password hashing, tokens | |
| Database | `src/db/` | Connection, migrations, seed, retention purge | |

Services are created by factory functions that take their dependencies as arguments. That is
what lets the tests start the real app against a temporary database with an in-memory mailer.

## Request flow: saving a document

```mermaid
sequenceDiagram
  participant B as Browser
  participant M as Middleware
  participant R as Route
  participant S as Document service
  participant D as Database
  B->>M: PATCH /api/documents/:id {content, version} + cookie + X-CSRF-Token
  M->>D: look up session by SHA-256(cookie)
  M->>M: origin check, CSRF token check
  M->>R: req.user, req.session
  R->>R: zod: body and params
  R->>S: update(user, id, body)
  S->>D: getAccess: role for this user and document
  S->>S: cleanHtml(content), plain-text copy
  S->>D: UPDATE ... WHERE id = ? AND version = ?
  alt version matched
    S->>D: checkpoint (fold or insert)
    S-->>B: 200 {version, updatedAt}
  else someone saved first
    S-->>B: 409 version_conflict {version, updatedByName}
  end
```

## Authentication flow

```mermaid
sequenceDiagram
  participant B as Browser
  participant A as Auth service
  participant D as Database
  B->>A: POST /api/auth/login {email, password}
  A->>D: rate limit: per IP, per email
  A->>D: load user by email
  A->>A: scrypt verify (a dummy hash if the user is unknown)
  A->>D: INSERT session (SHA-256 of a random token, CSRF token, expiry)
  A-->>B: Set-Cookie: session token (HttpOnly, SameSite=Lax), body {user, csrfToken}
  Note over B: the client keeps csrfToken in memory<br/>and sends it as X-CSRF-Token
```

On a later page load the client calls `GET /api/session`, which returns the user and the CSRF
token for the existing session.

## Authorisation model

Three roles per document: owner (exactly one), editor, viewer. A user with no role gets 404 for
every operation, the same as for a document that does not exist.

| Operation | Viewer | Editor | Owner |
|---|---|---|---|
| Read, export, duplicate, star, see who has access, see activity | yes | yes | yes |
| Edit content, rename | | yes | yes |
| See and restore version history | | yes | yes |
| Leave the document | yes | yes | |
| Share, change roles, remove people, revoke invitations | | | yes |
| See collaborator emails and pending invitations | | | yes |
| Transfer ownership | | | yes |
| Move to trash, restore from trash, delete permanently | | | yes |

## Concurrency

Saves use optimistic concurrency. The document row has a `version` counter. A content save
carries the version the client loaded, and the `UPDATE` has `AND version = ?` in its `WHERE`
clause, so the check and the write are one atomic statement. Eight simultaneous saves from the
same version produce exactly one success and seven conflicts (there is a test for this). Renames
do not carry or bump the version, so renaming never conflicts with typing.

When a save conflicts, the client stops autosaving and asks. "Keep my version" sends the save
again against the current version with `keepCurrentAsVersion`, which first stores what is about
to be replaced as a labelled checkpoint.

Single-use tokens and rate-limit counters use the same approach: one conditional statement, no
read-then-write.

## Front end

No framework and no build step. `web/js/main.js` maps the URL hash to a view. Each view module
returns a DOM node and, where needed, a `leave` hook that saves before navigation. `ui.js`
provides the element builder, icons, toasts, menus and dialogs. Dialogs use the native
`<dialog>` element, which supplies the focus trap and Escape handling.

The design system is a set of CSS custom properties at the top of `web/style.css` (colour, type
scale, spacing, radius, elevation) and a small set of components (button, field, badge, avatar,
menu, dialog, toast, state block) that every screen is built from.

## Data

Nine tables. See `DATABASE.md` for the schema, the ER diagram, indexes, migrations and retention.

## What this design does not do

- Real-time co-editing on its own servers. Live editing goes through Liveblocks (ADR-7).
- Horizontal write scaling. One SQLite or libSQL database. See ADR-10.
- Background jobs. Housekeeping runs at startup and on a timer in the long-running process.
  On serverless it runs at cold start only.
