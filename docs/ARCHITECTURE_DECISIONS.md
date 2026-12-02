# Architecture decisions

Each record states the context, the decision, the alternatives that were considered, and what
the decision costs. Records are numbered in the order they were made.

## ADR-1: Keep Node.js and Express. Restructure, do not rewrite

**Context.** The first release was a single Express file. The audit found structural problems
(routing, validation, SQL and rules mixed together) but nothing that Express itself caused.

**Decision.** Keep Express 5 and split the code into layers: routes that only validate and
delegate, zod schemas as the request contract, services that hold the rules and the SQL, and
small content and security modules. Services receive their dependencies (database, config,
mailer, rate limiter, logger) as arguments, so tests construct the real app against a temporary
database.

**Alternatives.** NestJS or Fastify: a migration cost with no finding it would resolve. A
separate repository layer under the services: with one database and about forty queries it would
double the file count without isolating anything that needs isolating.

**Cost.** Services contain SQL. If a second storage engine were ever needed, the queries would
have to be extracted then.

## ADR-2: Stay on JavaScript with JSDoc, no TypeScript

**Context.** TypeScript would catch a class of mistakes at compile time.

**Decision.** Not now. The project has no build step: the server runs the source files and the
browser loads ES modules directly. Adding TypeScript means a compiler, a second output tree, and
a build stage in the Vercel and Docker paths. Runtime input is already typed where it matters
most, at the boundary, by zod. Test coverage of the server is 98% of lines.

**Revisit when** more than one or two people work on the code, or the front end grows past the
point where plain modules are comfortable.

## ADR-3: Server-side sessions instead of signed cookies or JWTs

**Context.** The first release stored the user id in a signed cookie. It could not be revoked.

**Decision.** The cookie holds a random 256-bit token. The database holds its SHA-256, the user,
an expiry, and a CSRF token. Every request looks the session up.

**Alternatives.** JWT: revocation needs a server-side list anyway, at which point it is a session
table with extra steps. Signed cookie plus a per-user "valid after" timestamp: revokes all
devices at once but not one.

**Cost.** One indexed read per API request. In return: logout that really ends the session,
per-device revocation, forced sign-out on password change and reset, and no signing secret to
manage or rotate.

## ADR-4: scrypt for password hashing, not Argon2id

**Context.** Argon2id is the usual first recommendation. It needs a native module.

**Decision.** scrypt from Node's standard library with N=2^15, r=8, p=3, one of the parameter
sets OWASP lists as acceptable. The parameters are stored inside each hash, and a hash made with
older parameters is upgraded the next time its owner signs in.

**Why.** No native dependency to compile or to break on the serverless host, and no extra
package in the trust chain for the most sensitive code path.

**Cost.** scrypt is somewhat weaker than Argon2id against GPU attackers at equal cost. The hash
format carries a scheme prefix, so moving to Argon2id later is a change to one file plus the
same upgrade-on-login path.

## ADR-5: Rate limiting in the database

**Context.** On serverless, each instance has its own memory and instances are created and
destroyed constantly. An in-memory counter limits nothing.

**Decision.** A `rate_limits` table and one atomic upsert per check (`src/services/rateLimiter.js`).
Applied to the endpoints where abuse matters: sign-in (per IP and per email), registration,
password reset, sharing, confirmation emails, and password checks inside a session.

**Alternatives.** Redis: correct, but a second piece of infrastructure for a handful of counters.
`express-rate-limit` with its memory store: wrong on serverless for the reason above.

**Cost.** One write per limited request. There is no global per-IP limiter on ordinary API
calls. That belongs at the edge (Vercel's firewall or a CDN), not in the app.

## ADR-6: Sanitised HTML as the stored document format

**Context.** The editor (Quill) can produce HTML or its own Delta JSON. Imports from Word and
Markdown arrive as HTML.

**Decision.** Store HTML, and pass every write through one allowlist (`cleanHtml`). The client
never inserts stored HTML into the page directly: it hands it to Quill's converter, which builds
the document from formats it knows.

**Alternatives.** Store Delta: safe by construction, but imports and exports would need an
HTML-to-Delta step on the server, which needs a DOM. Store raw editor output and sanitise on
read: one forgotten read path becomes a stored XSS.

**Cost.** The stored HTML uses the editor's flat list encoding. `toSemanticHtml` converts it to
standard nested lists for export. A plain-text copy (`content_text`) is kept beside it for search.

## ADR-7: Optimistic concurrency with conflict resolution, then live co-editing

**Update.** Live co-editing was added later without giving up the serverless deployment: the live connections are held by Liveblocks, a hosted service, and edits are merged with Yjs (a CRDT). The server never hands out a general key. For each document it issues a token for that one room, with permissions from the same `getAccess` check as every other operation: editors write, viewers only watch (`src/services/collab.js`). The HTML in the database stays the stored format; each editor's autosave writes the merged text, and a version conflict during a live session is resolved by saving the merged text on top of the newer version. Without `LIVEBLOCKS_SECRET_KEY` the app runs exactly as described below. Checked on the live site on 2026-12-01 with two browsers in one document: each person's typing appeared for the other in 113 to 144 ms, simultaneous edits at both ends of the text merged into identical content, remote cursors and the live badge showed, no conflict dialog appeared, and the merged text was saved to the database. Known limit: if two people open a never-shared document for the very first time at the same instant, both may copy the saved text into the empty room.

**Original decision, which still applies when live editing is off:**

**Context.** The brief for this work asks for real-time collaboration (a CRDT such as Yjs, live
cursors, presence) if it is justified, and says not to fake it with polling.

**Decision.** Not built. What is built instead: every save carries the version it was based on,
the update is a single conditional statement, and a mismatch returns 409. The client then offers
three outcomes (keep mine, take theirs, save mine as a copy). Whatever is replaced is preserved
as a labelled checkpoint in version history, and unsaved text is also kept in the browser.

**Why.** Real-time editing needs a long-lived, stateful WebSocket service that holds each open
document in memory and relays updates between clients. The supported production target is Vercel
serverless functions, which cannot hold connections open between requests. Doing it properly
means adding and operating a second service (for example a Yjs WebSocket server on a
long-running host), changing the storage format to CRDT updates, and rewriting save, history and
conflict handling around it. That is a project of its own, and a half-version would be worse
than none.

**Cost.** Two people cannot type in the same document at the same moment without one of them
seeing a conflict dialog. For the target use (small teams, mostly taking turns) this is an
acceptable limit, and no work is lost when it happens.

**Path to real-time later.** Run the Docker image on a long-lived host, add a Yjs provider next
to the Express app, store the Yjs document state alongside the HTML snapshot, and keep the
current checkpoint model for history. The access-control gate (`getAccess`) would authorise the
WebSocket upgrade.

## ADR-8: Version history as coalesced checkpoints

**Context.** Autosave fires about once a second while someone types. One history row per save
would be unusable and would grow without bound.

**Decision.** A checkpoint is opened when a different person saves, or more than five minutes
after the current checkpoint was opened. Saves in between fold into it. Labelled checkpoints
(created, restored, kept before an overwrite) are never folded into. The newest 50 are kept per
document.

**Cost.** History is per editing session, not per keystroke. A restore is itself a save, so it
creates a checkpoint and can be undone.

## ADR-9: Soft delete with a retention period

**Decision.** Deleting moves a document to the owner's trash (`deleted_at`). It disappears for
collaborators at once. The owner can restore it for 30 days or delete it permanently. A purge
runs at startup and every six hours. Permanent deletion removes the document and every row that
references it in one transaction.

## ADR-10: SQLite through libSQL stays

**Context.** Evaluate whether the database is adequate.

**Decision.** Keep it. The same client talks to a local file in development and tests and to
Turso in production, so there is one code path and tests exercise real SQL. The data is
relational and small: documents are capped at 500,000 characters, history at 50 checkpoints.

**Limits, stated plainly.** Search is a `LIKE` scan over the caller's own documents, which is
fine for hundreds of documents per user and not for hundreds of thousands. A single writer at a
time is a property of SQLite. Both are acceptable at the intended scale. The first changes at
larger scale would be an FTS5 index for search and moving old checkpoints to object storage.
PostgreSQL would become the right choice if row-level locking or heavy concurrent writes were
needed. See `DATABASE.md`.

**One driver quirk** shaped the code: the local driver opens a new connection after an
interactive transaction, which drops the foreign-key pragma. The app therefore uses only
`db.batch()` (atomic, non-interactive) and writes its conditional updates as single statements.

## ADR-11: No front-end framework and no build step

**Decision.** The client is plain ES modules: an API client, a small UI toolkit (`el`, menus,
dialogs, toasts) and one module per view. The editor is Quill 2, vendored into `web/vendor`.

**Why.** Five screens and three dialogs. A framework and bundler would add a build stage to
every deployment path and a dependency tree larger than the application, without making any of
those screens better. All DOM is built with `textContent`, so user data cannot inject markup.

**Cost.** No component model, no type checking in the client. The E2E suite is the safety net.
**Revisit when** the client needs shared state across many components, or a second developer
joins.

## ADR-12: Editor scope. No tables or images

**Context.** Tables and images were requested.

**Decision.** Not built. Quill 2 ships only an experimental table module whose cells hold plain
text and whose markup does not survive a round trip through a sanitiser without custom handling.
Images need upload storage, access-checked serving, copying on duplicate, and handling in every
export format. Each is several days of work to do properly. Code blocks, nested lists and
indent controls were added because they were cheap and complete.

**Effect on import.** Word tables arrive as their text, and images are dropped. Both are stated
in the UI hint and the README.

## ADR-13: PDF export through the browser's print dialog

**Decision.** "Print / Save as PDF" opens the print dialog with a print stylesheet that shows
only the document. Server-side PDF generation needs a headless browser, which does not fit a
serverless function's size and time limits, or a layout engine that would not match what the
user sees.

## ADR-14: Email behind an interface, Resend as the provider

**Decision.** `mailer.send()` has four implementations chosen by configuration: Resend over
HTTPS (no SDK, one `fetch`), a production no-op that logs a warning, a development transport
that prints the message, and an in-memory outbox for tests. `send()` never throws.

**Not verified.** Delivery through Resend has not been exercised, because no API key was
available. The reset and confirmation flows are tested end to end against the in-memory outbox.

## ADR-15: Demo accounts are opt-in in production

**Decision.** Three demo users with a published password make the product easy to review. They
are created by default in development and tests and only with `SEED_DEMO_DATA=true` in
production. The sign-in page shows the demo buttons only when the server reports that demo mode
is on.
