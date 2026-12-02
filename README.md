# Draftboard

A shared document editor for small teams. Write with rich formatting, bring documents in from
Word, Markdown or text, share them with clear viewer and editor permissions, and restore any
earlier version.

![Dashboard](docs/screenshots/dashboard.png)

| Editor with version history | Sharing |
|---|---|
| ![Editor with the history panel open](docs/screenshots/editor-history.png) | ![Share dialog](docs/screenshots/share.png) |

More screenshots: [landing](docs/screenshots/landing.png), [editor](docs/screenshots/editor.png),
[settings](docs/screenshots/settings.png), [mobile dashboard](docs/screenshots/mobile-dashboard.png),
[mobile editor](docs/screenshots/mobile-editor.png).

- **Live URL and reviewer notes:** see `SUBMISSION.md`
- **Walkthrough video:** see `VIDEO_URL.txt`

## Features

**Documents**
- Create, rename, edit, duplicate, star, search, sort, move to trash, restore, delete for good
- Rich text: three heading levels, bold, italic, underline, strikethrough, numbered and bulleted
  lists with nesting, block quotes, code blocks, links, undo and redo, keyboard shortcuts
- Autosave with a visible status, save on tab close, automatic retry after a network failure
- Unsaved text is kept in the browser and offered back after a crash, refresh or expired session
- Import `.txt`, `.md` and `.docx` (up to 2 MB). Export to Word, Markdown, HTML, plain text,
  or PDF through the print dialog

**Collaboration**
- **Live co-editing**: several people type in the same document at once and see each other's changes, cursors and presence as they happen (Yjs through Liveblocks). Viewers watch live but cannot change anything
- Share by email as viewer or editor. Change roles, remove people, leave a document
- Invite an address that has no account yet. Access starts when that person signs up
- Transfer ownership to a collaborator
- Version history: checkpoints per editing session, preview, restore
- Activity log per document
- Conflict detection: two people saving the same version never overwrite each other silently.
  The second person chooses to keep theirs, take the newer one, or save a separate copy

**Accounts and security**
- **Continue with Google**: someone a document was shared with opens the emailed link, signs in
  with Google, and lands in the document. Google proves the address, so the invitation turns into
  access at once
- Registration, sign in, sign out, password change, password reset by emailed link, email
  confirmation, account deletion
- Server-side sessions that can be listed and revoked per device
- CSRF protection, rate limiting, strict Content-Security-Policy, HTML allowlist sanitising,
  upload validation. See [docs/SECURITY.md](docs/SECURITY.md)

**Not included.** Comments, tables and images in
documents. The reasons are in [docs/ARCHITECTURE_DECISIONS.md](docs/ARCHITECTURE_DECISIONS.md).

## Tech stack

| Layer | Choice |
|---|---|
| Runtime | Node.js 22, ES modules, no build step |
| Server | Express 5, zod for request validation, helmet for security headers |
| Database | SQLite through libSQL: a local file in development, hosted Turso in production |
| Front end | Plain JavaScript modules, Quill 2 editor (served from this origin, no CDN) |
| Tests | Node test runner (unit and integration), Playwright and axe-core (end to end and accessibility) |
| Delivery | GitHub Actions, Vercel (serverless) or Docker (long-running) |

## Architecture

```mermaid
flowchart LR
  B[Browser<br/>web/ static app + Quill] -- "JSON over fetch<br/>session cookie + CSRF header" --> A
  subgraph A[Express app]
    direction TB
    R[Routes<br/>src/http/routes] --> V[Validation<br/>src/http/schemas.js]
    V --> S[Services<br/>src/services]
    S --> C[Content<br/>sanitise, import, export]
  end
  S -- SQL --> D[(libSQL / SQLite)]
  S -- HTTPS --> M[Resend<br/>email, optional]
```

One Express app with two entry points: `server.js` listens on a port, `api/index.js` exports the
same app for Vercel. Details in [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md).

## Run locally

Requires Node.js 22 or newer. Nothing else: the database is a SQLite file created on first run.

```bash
npm install
npm start
```

Open http://localhost:3000. In development three demo accounts are created, and the sign-in page
has a button for each:

| Name  | Email             | Password         |
|-------|-------------------|------------------|
| Alice | alice@example.com | `docs-demo-2026` |
| Bob   | bob@example.com   | `docs-demo-2026` |
| Carol | carol@example.com | `docs-demo-2026` |

You can also create your own account from the landing page. In development, emails (password
reset, confirmation, share notices) are printed to the server log instead of being sent.

## Environment variables

None are required for local development. The app validates all of them at startup and refuses
to start with a clear message if one is invalid.

| Variable | Default | Purpose |
|---|---|---|
| `NODE_ENV` | `development` | `development`, `test` or `production` |
| `PORT` | `3000` | Port for `server.js`. Not used on Vercel |
| `TURSO_DATABASE_URL` | none | Hosted libSQL database. Without it, a local SQLite file is used |
| `TURSO_AUTH_TOKEN` | none | Required with a remote `TURSO_DATABASE_URL` |
| `DATABASE_FILE` | `data/draftboard.db` | Path of the local SQLite file |
| `SEED_DEMO_DATA` | `true` outside production, `false` in production | Creates the demo accounts above |
| `APP_URL` | derived on Vercel | Public URL used in emailed links |
| `SMTP_USER`, `SMTP_PASS` | none | Email delivery over SMTP (Gmail with an app password by default). Without any mail settings production sends nothing and logs a warning |
| `SMTP_HOST`, `SMTP_PORT` | `smtp.gmail.com`, `465` | SMTP server |
| `RESEND_API_KEY` | none | Alternative email delivery through Resend |
| `MAIL_FROM` | `SMTP_USER` | Sender address |
| `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` | none | Turns on "Continue with Google" |
| `LIVEBLOCKS_SECRET_KEY` | none | Turns on live co-editing (secret key only; the public key is not used) |
| `TRUST_PROXY` | `0`, `1` on Vercel | Number of reverse proxies in front of the app |
| `LOG_LEVEL` | `info` | `debug`, `info`, `warn`, `error`, `silent` |
| `SESSION_TTL_HOURS` | `168` | Session lifetime |

There is no session secret to configure: sessions are random tokens stored hashed in the database.

## Tests

```bash
npm test                # unit + integration (94 tests)
npm run test:coverage   # same, with a coverage report and an 80% threshold
npm run test:e2e        # Playwright: 20 desktop tests + 1 mobile test, including accessibility scans
npm run lint            # ESLint
npm run format:check    # Prettier
npm run check           # lint + format check + unit and integration tests
```

The first end-to-end run needs a browser: `npx playwright install chromium`. Strategy and
coverage numbers are in [docs/TESTING.md](docs/TESTING.md).

## Deployment

Two supported paths, both documented step by step in [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md):

- **Vercel + Turso** (serverless). Import the repository, add a Turso database, set
  `TURSO_DATABASE_URL` and `TURSO_AUTH_TOKEN`. For a demo or review deployment also set
  `SEED_DEMO_DATA=true`.
- **Docker** (long-running process, SQLite file on a volume): `docker build -t draftboard .` then
  `docker run -p 3000:3000 -v draftboard-data:/data draftboard`.

Health endpoints: `GET /api/health` (process is up) and `GET /api/ready` (database reachable and
schema current).

## Documentation

| Document | Contents |
|---|---|
| [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) | Structure, request flow, main design choices |
| [docs/ARCHITECTURE_DECISIONS.md](docs/ARCHITECTURE_DECISIONS.md) | Decision records with the alternatives considered |
| [docs/API.md](docs/API.md) | HTTP API reference |
| [docs/DATABASE.md](docs/DATABASE.md) | Schema, ER diagram, migrations, retention, backups |
| [docs/SECURITY.md](docs/SECURITY.md) | Implemented controls and known gaps |
| [docs/THREAT_MODEL.md](docs/THREAT_MODEL.md) | Threats, mitigations, residual risk |
| [docs/TESTING.md](docs/TESTING.md) | Test strategy, how to run, coverage |
| [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md) | Vercel, Docker, CI/CD |
| [docs/OPERATIONS.md](docs/OPERATIONS.md) | Logs, health checks, housekeeping, troubleshooting |
| [docs/CONTRIBUTING.md](docs/CONTRIBUTING.md) | Workflow, conventions, adding migrations |
| [docs/TECHNICAL_AUDIT.md](docs/TECHNICAL_AUDIT.md) | Audit of the first release and what was done about each finding |
| [docs/IMPLEMENTATION_ROADMAP.md](docs/IMPLEMENTATION_ROADMAP.md) | What was built in which order, and what is left |
| [AI_WORKFLOW.md](AI_WORKFLOW.md) | How AI tools were used on this project |

## Project layout

```
server.js              long-running entry point (listens, graceful shutdown, housekeeping)
api/index.js           Vercel entry point (exports the same app)
src/app.js             builds the Express app from its dependencies
src/config.js          environment parsing and validation
src/logger.js          structured JSON logging
src/http/              routes, request schemas, middleware (sessions, CSRF), error handling
src/services/          business logic: auth, documents, rate limiter, mailer
src/content/           HTML sanitiser, file import, export
src/security/          password hashing, token helpers
src/db/                connection, versioned migrations, demo seed
web/                   static front end (design system in style.css, views in js/views)
test/unit, test/integration   Node test runner suites
e2e/                   Playwright suites
docs/                  documentation
```
