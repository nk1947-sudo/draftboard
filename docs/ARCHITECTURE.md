# Architecture note

## What I prioritised

The brief asks for depth in a few areas over shallow coverage. I picked three, in this order:

1. **Sharing that is actually enforced.** A sharing feature that only hides buttons is not a
   sharing feature. Every document request goes through one server function, `loadDoc`, which
   resolves the caller's role (owner, editor, viewer or none) and checks it against the role the
   route needs. The UI reflects the role, but the server decides.
2. **Not losing or corrupting work.** Autosave with a visible status, a save flushed before leaving
   the editor, a retry on network failure, and a version check so one person's save cannot silently
   overwrite another's.
3. **Safe content.** Documents are HTML that one user writes and another user's browser renders.
   That is a stored cross-site scripting risk, so I treated it as a core requirement and not polish.

Everything else is as plain as I could make it.

## Shape of the system

```
Browser (web/, plain JS + Quill editor)
   |  JSON over fetch, signed HTTP-only cookie
Express app (src/app.js)  -- one app, two entry points: server.js locally, api/index.js on Vercel
   |  SQL
libSQL client (src/db.js) -- SQLite file locally, hosted Turso database in production
```

Three tables: `users`, `documents` (owner, title, HTML content, version counter, timestamps) and
`shares` (document, user, role).

## Decisions and tradeoffs

**No real-time collaboration.** This is the largest cut. Proper co-editing needs a CRDT or
operational transforms plus a WebSocket service, which would have taken the whole timebox and left
sharing and persistence thin. I chose optimistic concurrency instead: each save carries the version
the client loaded, and the `UPDATE` only succeeds if the stored version still matches. A stale save
gets a 409 and the editor shows a banner and stops autosaving. This is honest about its limit (the
second writer has to reload) but it never loses the first writer's work. Renames do not bump the
version, so renaming never conflicts with someone's typing.

**Role-based sharing (viewer and editor).** This was listed as a stretch goal. I included it because
it was one extra column and a rank comparison once `loadDoc` existed, and view-only access is the
first thing a real user asks for. Only the owner can share, change roles, revoke or delete.

**404 for documents you cannot access.** Returning 403 would confirm that a document id exists.
Missing and forbidden both return "Document not found".

**Content is stored as sanitised HTML.** Every write, from the editor or from a file import, passes
through an allowlist (`cleanHtml` in `src/content.js`) that permits only the tags the toolbar can
produce: no scripts, images, inline styles or event handlers, and links limited to http, https and
mailto. On load the client hands the HTML to Quill's own converter, which builds the document from
formats it knows, so there are two layers. A Content-Security-Policy header limits scripts to the
app itself and the one CDN file, which is pinned with a Subresource Integrity hash.

**Seeded accounts with a real login.** The brief allows mocked auth. I used three seeded users with
scrypt-hashed passwords and a signed, HTTP-only, SameSite=Lax cookie holding the user id. There is
no session table, which keeps the app stateless and lets it run on serverless. The cost is that a
session cannot be revoked server-side before it expires. There is no sign-up because it adds
nothing to what is being evaluated.

**Plain JavaScript front end, no build step.** The UI is three views and a dialog. A framework and
bundler would have added setup and deploy risk without making the product better in this timebox.
The editor is Quill 2, which gives the required formatting with good keyboard behaviour.

**libSQL for storage.** Locally it is a SQLite file, so reviewers run `npm install && npm start`
with no database to set up. In production the same client points at a hosted Turso database by
changing one environment variable. One code path, real persistence in both places.

**File import creates a new document.** Of the options in the brief, this is the one closest to how
people use a document tool (bring an existing draft in and keep working). Conversion happens on the
server (`mammoth` for Word, `marked` for Markdown), then goes through the same sanitiser as editor
saves. Type and size limits are checked on the server and shown in the UI.

## Validation and errors

Inputs are validated on the server: title length, content size, role values, file type and size,
a version number on content saves. All API errors are JSON with a readable `error` message that the
UI shows. Unexpected errors are logged and returned as a generic message, with no stack traces.

## Testing

`npm test` starts the real Express app against a temporary database and exercises it over HTTP.
The tests cover what would hurt most if it broke: unauthenticated and forged-cookie access, the
full sharing lifecycle (private, viewer, editor, revoke), sanitising of hostile HTML, stale-save
rejection, and file import including bad types, a fake `.docx` and an oversized file.

## Known limits

- The share dialog suggests other users' emails. Fine for seeded demo accounts, not for a real
  directory.
- No rate limit on login.
- State-changing requests rely on SameSite=Lax cookies for CSRF protection. A production build
  would add a CSRF token.
- Imported Word tables and images are dropped to text.
- The Quill editor is loaded from a CDN, so the editor needs internet access even when run locally.
