# Deployment

Draftboard has two entry points that build the same Express app (`createApp` in `src/app.js`):

| Entry point | Used by | Behaviour |
| --- | --- | --- |
| `api/index.js` | Vercel | Exports the app as a serverless function. Does not listen on a port. |
| `server.js` | `npm start`, Docker | Listens on `PORT`, repeats housekeeping every six hours, shuts down gracefully on `SIGTERM` and `SIGINT`. |

## Verification status

Read this before relying on the steps below.

- **Vercel and Turso: deployed and checked** on 2026-12-01 at https://draftboard-psi.vercel.app. `/api/ready`
  reported `ready`, schema version 5, `persistentStorage: true`. A scripted check against the live
  site passed: demo sign-in, save, sanitising, stale-save 409, share as viewer, viewer write 403,
  revoke, Markdown export, Markdown import, version history, cross-site request refused. The
  dashboard and editor were also opened in a browser with no console errors.
- The Docker image has not been built or run on the development machine. The `docker` job in
  `.github/workflows/ci.yml` builds it and waits for `/api/ready`; that job is the only check of it.
- No staging environment has been created.
- **Google sign-in and Gmail SMTP: configured and checked** on the live site. Checked on the live deployment on 2026-12-01: an invitation sent by the demo user Alice was delivered through Gmail SMTP to the invited Gmail address, and opening its link and choosing Continue with Google signed that person in and opened the document with the shared role. The Google app is in Testing mode, so only the listed test users can use Google sign-in; publishing it needs a privacy policy page. Resend is not configured.

## Known pitfall: CommonJS packages that load ES-only dependencies

Vercel's Node runtime cannot `require()` an ES-module-only package from CommonJS. Node 22.12 and
later can, so this kind of break does not show up locally. It happened once: `sanitize-html`
2.18 loads `htmlparser2` 12, which is ES only, and every request on Vercel failed with
`ERR_REQUIRE_ESM` and `FUNCTION_INVOCATION_FAILED`. The fix is an `overrides` entry in
`package.json` that keeps `htmlparser2` at 10.1.0 (CommonJS and ESM) under the patched
`sanitize-html`. A unit test loads `api/index.js` with `--no-experimental-require-module`, which
reproduces Vercel's behaviour, so a dependency upgrade that reintroduces the problem fails CI.

## Optional: Continue with Google and real emails

Both are off until their variables are set, and removing the variables turns them off again
without a code change.

**Google sign-in**
1. Google Cloud Console, new project. APIs and Services, OAuth consent screen: External, app name,
   support email, scopes `openid`, `email`, `profile` only. Publish the app (these basic scopes need
   no Google review; in Testing mode only listed test users can sign in).
2. Credentials, Create credentials, OAuth client ID, type Web application. Authorized redirect
   URIs, exactly: `https://<your-domain>/api/auth/google/callback` and, for local use,
   `http://localhost:3000/api/auth/google/callback`.
3. Set `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET` in Vercel and redeploy.
4. Check: `/api/session` returns `"googleEnabled": true` and the sign-in page shows the button.
   Preview deployments have other host names; Google only accepts registered redirect URIs, so
   sign in on the production domain or register the preview URL as well.

**Email through Gmail**
1. Turn on 2-Step Verification for the Gmail account, then create an app password at
   https://myaccount.google.com/apppasswords.
2. Set `SMTP_USER` (the Gmail address), `SMTP_PASS` (the app password) and optionally `MAIL_FROM`
   (`Draftboard <address>`) in Vercel and redeploy.
3. Check: share a document with an address you can read. The logs show `mail_sent` with
   `kind: "invitation"` or `"share_notice"`; a failure logs `mail_send_failed` with the reason.
   Gmail allows about 500 messages a day from a personal account.

With email configured, an invitation to an address only becomes access after that address is
proven: by signing in with Google, or by the confirmation link for a password account.

## Path 1: Vercel and Turso

```mermaid
flowchart LR
    B[Browser] -->|HTTPS| E[Vercel edge network]
    E -->|every path is rewritten to /api| F["Serverless function api/index.js<br/>Express app: static files from web/ and the JSON API"]
    F -->|libSQL over HTTPS| T[(Turso database)]
    F -.->|optional, HTTPS| R[Resend email API]
```

How the repository is wired for Vercel:

- `vercel.json` sets `framework` to `null`, rewrites every path to `/api`, and bundles `web/**` with the function (`includeFiles`). The Express app serves the front end itself, so every request, static files included, goes through the function.
- `.vercelignore` keeps `node_modules`, `data`, `.env`, `.e2e`, `coverage`, `test-results`, `playwright-report`, `e2e`, `test` and `docs` out of the upload.
- Vercel sets the `VERCEL` environment variable. `src/config.js` treats that as production (`isProd`), sets `trustProxy` to 1, and derives the public URL from `VERCEL_PROJECT_PRODUCTION_URL` when `APP_URL` is not set.
- There is no build step. `package.json` has no `build` script.

### Steps

1. Push the repository to GitHub and import it as a new project in Vercel. No framework preset or build command is needed.
2. Create a Turso database. With the Turso CLI:

   ```bash
   turso db create draftboard
   turso db show draftboard --url
   turso db tokens create draftboard
   ```

   The first command creates the database, the second prints its `libsql://` URL, the third prints an auth token. The Turso dashboard offers the same.
3. In the Vercel project settings, add environment variables:

   | Variable | Value | Required |
   | --- | --- | --- |
   | `TURSO_DATABASE_URL` | The `libsql://` URL | Yes, for persistent data |
   | `TURSO_AUTH_TOKEN` | The token | Yes, with a remote URL. Startup fails without it. |
   | `SEED_DEMO_DATA` | `true` | Only for a demo or review deployment. It creates three accounts whose password is public and shown on the sign-in page. |
   | `RESEND_API_KEY` | Resend API key | Optional. Enables email. |
   | `MAIL_FROM` | Sender address, for example `Draftboard <no-reply@example.com>` | Required with `RESEND_API_KEY`. Startup fails without it. |
   | `APP_URL` | Public URL | Optional. Only needed if emailed links should not use the Vercel production domain. |

4. Deploy (or redeploy, so the variables take effect).
5. Open `https://<your-domain>/api/ready`. Expect HTTP 200 and:

   ```json
   { "status": "ready", "schemaVersion": 5, "expectedSchemaVersion": 5, "persistentStorage": true }
   ```

   Confirm that `persistentStorage` is `true` and that the two schema versions are equal. The number is the id of the last entry in `src/db/migrations.js`.
6. Register an account and sign in. If `RESEND_API_KEY` is set, request a password reset and confirm the email arrives.

What happens on a cold start: the function loads, `loadConfig` validates the environment, and `openDb` connects, applies pending migrations, seeds demo data if enabled, and runs retention housekeeping. The app is exported before the database is ready; requests wait for it.

Setting `RESEND_API_KEY` also changes sharing: an invitation to an address only turns into access after that address has been confirmed by email (`invitesRequireVerifiedEmail` in `src/config.js`).

### Without Turso on Vercel

If `TURSO_DATABASE_URL` is not set on Vercel:

- The database is a SQLite file at `/tmp/draftboard.db`, the only writable location.
- `/tmp` does not survive a cold start, and separate function instances do not share it. Accounts and documents disappear without notice.
- `api/index.js` logs a warning at start: event `ephemeral_storage`, hint `TURSO_DATABASE_URL is not set. Data will not survive a cold start.`
- `/api/ready` still returns 200 but reports `"persistentStorage": false`.

This mode is only suitable for a short demo. Set `SEED_DEMO_DATA=true` with it, otherwise every cold start begins with no accounts at all.

## Path 2: Docker

```mermaid
flowchart LR
    B[Browser] -->|HTTPS| P["TLS reverse proxy<br/>(not part of this repository)"]
    P -->|HTTP, port 3000| C["Container: node server.js<br/>user node, NODE_ENV=production"]
    C --> V[("Volume /data<br/>draftboard.db")]
    C -.->|optional, HTTPS| R[Resend email API]
    C -.->|optional, replaces the file| T[(Turso database)]
```

What the `Dockerfile` does:

- Two stages on `node:22-alpine`. The first runs `npm ci --omit=dev`. The second copies `node_modules`, `package.json`, `server.js`, `src` and `web`.
- Sets `NODE_ENV=production`, `PORT=3000` and `DATABASE_FILE=/data/draftboard.db`.
- Creates `/data`, gives it to the `node` user, declares it a volume, and switches to `USER node`. The process does not run as root.
- `HEALTHCHECK`: every 30 seconds, `wget -qO- http://127.0.0.1:3000/api/ready`, 3 second timeout, 10 second start period, 3 retries.
- `CMD ["node", "server.js"]`.

`.dockerignore` keeps `node_modules`, `data`, `.env`, `.git`, `.github`, `.e2e`, `coverage`, `test-results`, `playwright-report`, `e2e`, `test`, `docs`, `samples` and all `*.md` files out of the build context.

### Steps

1. Build:

   ```bash
   docker build -t draftboard .
   ```

2. Run with a named volume on `/data`, so the SQLite file survives container replacement:

   ```bash
   docker run -d --name draftboard -p 3000:3000 -v draftboard-data:/data draftboard
   ```

3. Pass configuration with `-e`. Typical production values:

   | Variable | Why |
   | --- | --- |
   | `APP_URL` | Emailed links use it. Without it they point to `http://localhost:3000`. |
   | `TRUST_PROXY` | Number of reverse proxies in front of the container, usually `1`. Without it every client appears to have the proxy's IP address. |
   | `RESEND_API_KEY`, `MAIL_FROM` | Email delivery. Without them nothing is sent and `mail_not_configured` is logged. |
   | `TURSO_DATABASE_URL`, `TURSO_AUTH_TOKEN` | Only if the container should use Turso instead of the file on the volume. |
   | `SEED_DEMO_DATA=true` | Only for a demo. |

4. Check health:

   ```bash
   docker inspect --format '{{.State.Health.Status}}' draftboard
   curl -fsS http://localhost:3000/api/ready
   ```

Things to know when running the image:

- In production mode the session cookie is named `__Host-draftboard_sid` and is `Secure` (`sessionCookie` in `src/http/middleware.js`), and HSTS is sent. Browsers only keep a `Secure` cookie over HTTPS, so put the container behind a TLS-terminating proxy. Some browsers make an exception for `http://localhost`, which is enough for a local check.
- The proxy must pass the original `Host` header through. The CSRF check compares the host of the `Origin` header with the `Host` header (see [OPERATIONS.md](OPERATIONS.md), troubleshooting).
- `docker stop` sends `SIGTERM`. The app stops accepting connections, finishes in-flight requests, closes the database and exits. It forces an exit after 10 seconds.
- With the SQLite file, run one container per volume. For several instances use Turso.

## Environment separation

| Environment | How it is started | Database | Demo seed | Email |
| --- | --- | --- | --- | --- |
| Development | `npm start` or `npm run dev`, `NODE_ENV` unset | Local file `data/draftboard.db` (git-ignored) | On | Printed to the log (`mail_dev_preview`), never sent |
| Test | `npm test` | A temporary database per `startApp()` call, so at least one per test file, under the OS temp directory | On | In-memory outbox |
| End to end | `npm run test:e2e` | `.e2e/e2e.db`, deleted and recreated on every run | On | Not sent |
| Production | Vercel or Docker | Turso, or the SQLite file on a volume | Off unless `SEED_DEMO_DATA=true` | Resend if configured, otherwise nothing is sent |
| Staging | Not created | Its own Turso database | Operator's choice | Operator's choice |

Staging: the recommended setup is a second Vercel project (or the Preview environment of the same project) with its own `TURSO_DATABASE_URL` and `TURSO_AUTH_TOKEN`, so staging never reads or migrates the production database. No staging environment has been created. Two details from `src/config.js` matter when one is:

- `NODE_ENV` accepts only `development`, `test` and `production`. `staging` is rejected at startup. A staging deployment runs as production with different variables.
- On Vercel the default public URL comes from `VERCEL_PROJECT_PRODUCTION_URL`. Set `APP_URL` on a staging or preview deployment, otherwise emailed links point at the production domain.

Differences that follow from the environment (`isProd` is true when `NODE_ENV=production` or `VERCEL` is set):

| Behaviour | Development and test | Production |
| --- | --- | --- |
| Session cookie | `draftboard_sid`, not `Secure` | `__Host-draftboard_sid`, `Secure` |
| HSTS header | Not sent | `max-age=15552000; includeSubDomains` |
| Demo accounts | Seeded by default | Not seeded by default |
| Mail without `RESEND_API_KEY` | Logged in full (development) | Dropped, `mail_not_configured` warning |

## Environment variables

All variables are declared and validated in `src/config.js`. Anything else in the environment is ignored. An empty value counts as not set. None is required for local development. The app reads the process environment only; it does not load a `.env` file. `.env.example` lists the variables for reference.

| Variable | Accepted values | Default | Effect |
| --- | --- | --- | --- |
| `NODE_ENV` | `development`, `test`, `production` | `development` | `production` turns on production behaviour. `test` makes the default log level `silent`. |
| `PORT` | Integer 1 to 65535 | `3000` | Port for `server.js`. Not used on Vercel. |
| `APP_URL` | A URL | On Vercel, `https://` plus `VERCEL_PROJECT_PRODUCTION_URL`. Otherwise unset. | Base of links in emails. When unset, links use `http://localhost:<PORT>`. A trailing slash is removed. |
| `TURSO_DATABASE_URL` | libSQL URL, or a `file:` URL | Unset | Database to connect to. When unset, a local SQLite file is used. |
| `TURSO_AUTH_TOKEN` | String | Unset | Required when `TURSO_DATABASE_URL` is set and is not a `file:` URL. |
| `DATABASE_FILE` | File path | `data/draftboard.db`; `/tmp/draftboard.db` on Vercel | Location of the SQLite file. Ignored when `TURSO_DATABASE_URL` is set. |
| `SEED_DEMO_DATA` | `true`, `false` | `true` outside production, `false` in production | Creates the three demo accounts and the welcome document. |
| `TRUST_PROXY` | Integer 0 to 10 | `0`; `1` on Vercel | Number of reverse proxies whose `X-Forwarded-*` headers are trusted. Affects the client IP used for rate limits and shown in the session list. |
| `LOG_LEVEL` | `debug`, `info`, `warn`, `error`, `silent` | `info`; `silent` when `NODE_ENV=test` | Minimum level written to the log. |
| `SESSION_TTL_HOURS` | Integer 1 to 2160 | `168` (7 days) | Session lifetime. |
| `RESEND_API_KEY` | String | Unset | Enables email through Resend. Also makes invitations wait for a confirmed email address. |
| `MAIL_FROM` | String | Unset | Sender. Required with `RESEND_API_KEY`. |
| `VERCEL` | Set by Vercel | Unset | Any value turns on production behaviour, the `/tmp` database default and `TRUST_PROXY=1`. Do not set it by hand. |
| `VERCEL_PROJECT_PRODUCTION_URL` | Set by Vercel | Unset | Used for the default `APP_URL`. |

Startup stops with `Invalid environment configuration: ...` when a value is outside its accepted range, when a remote `TURSO_DATABASE_URL` has no `TURSO_AUTH_TOKEN`, or when `RESEND_API_KEY` has no `MAIL_FROM`. The message names each invalid variable.

There is no session secret. Sessions are random tokens stored hashed in the database.

Values that are fixed in `src/config.js` and not configurable through the environment: the scrypt cost, all rate limits, the upload limits (2 MB per file, 50 MB declared expansion for `.docx`), and the document limits (500,000 characters, 50 versions, 5 minute version window, 30 day trash retention).

## Database migrations

Migrations run automatically every time the database is opened, on both entry points, before the first request is served. There is no separate migration command. They are forward-only: there are no down migrations. Each applied migration is logged as `migration_applied`. Details, including concurrent cold starts, are in [DATABASE.md](DATABASE.md).

`/api/ready` returns 503 `schema_out_of_date` when the highest applied migration id differs from the last id in the code.

## CI pipeline

### `.github/workflows/ci.yml`

Runs on every push to `main` and `dev` and on every pull request. A newer run for the same ref cancels the older one. The token has read-only access to repository contents. Node comes from `.nvmrc` (22).

| Job | Steps | Fails when |
| --- | --- | --- |
| `quality` | `npm ci`, `npm run lint`, `npm run format:check`, `npm run test:coverage`, then a production configuration check | ESLint reports an error, Prettier finds an unformatted file, any unit or integration test fails, line or function coverage of `src/` is below 80%, `NODE_ENV=production` would seed demo data by default, or `server.js` starts with an invalid `PORT` |
| `audit` | `npm ci`, `npm run audit` (`npm audit --omit=dev --audit-level=high`) | A runtime dependency has a high or critical advisory |
| `e2e` | `npm ci`, `npx playwright install --with-deps chromium`, `npm run test:e2e` | Any end-to-end test fails after one retry. On failure, `playwright-report/` and `test-results/` are uploaded and kept 7 days. |
| `docker` | `docker build -t draftboard:ci .`, run the container, poll `http://localhost:3000/api/ready` once a second for 30 seconds | The image does not build, or the container never answers readiness (its logs are printed) |

The four jobs are independent. The workflow reports their status on the commit and the pull request. Nothing in this repository makes a merge or a deployment wait for them: that requires branch protection on GitHub and, for Vercel, a setting on the Vercel project. Neither is configured from files in this repository.

### `.github/workflows/codeql.yml`

CodeQL static analysis for JavaScript with the `security-extended` query suite. Runs on pushes to `main`, pull requests into `main`, and weekly (Mondays 04:23 UTC). Results appear under the repository's code scanning alerts.

### `.github/dependabot.yml`

| Ecosystem | Schedule | Notes |
| --- | --- | --- |
| npm | Weekly | At most 5 open pull requests. Development dependencies are grouped into one pull request. |
| GitHub Actions | Monthly | |
| Docker base image | Monthly | |

## Pre-deploy checklist

- [ ] `npm run check` passes locally (lint, format check, unit and integration tests).
- [ ] `npm run test:e2e` passes locally.
- [ ] All four CI jobs are green on the commit being deployed.
- [ ] `npm run audit` reports no high or critical advisory.
- [ ] New migrations are appended to `src/db/migrations.js` with the next id. No shipped migration was edited.
- [ ] New migrations keep the previous release working: they add tables, columns or indexes and do not remove or rename a table or column that the previous code reads.
- [ ] `TURSO_DATABASE_URL` and `TURSO_AUTH_TOKEN` are set for the target environment and point at that environment's database, not another one.
- [ ] `SEED_DEMO_DATA` is unset or `false`, unless this is a demo deployment.
- [ ] If `RESEND_API_KEY` is set, `MAIL_FROM` is set and is a sender Resend accepts.
- [ ] For Docker: `APP_URL` and `TRUST_PROXY` are set, a volume is mounted on `/data`, and TLS is terminated in front of the container.
- [ ] A backup or restore point exists if this release contains a migration (see [DATABASE.md](DATABASE.md), backup and recovery).

After deploying:

- [ ] `GET /api/ready` returns 200 with `"status": "ready"` and `"persistentStorage": true`.
- [ ] Sign-in works and a document saves.
- [ ] The log has no `ephemeral_storage`, `database_unavailable` or unexpected `mail_not_configured` entries.

## Rollback

Code:

- Vercel: promote or redeploy the previous deployment from the project's deployment list.
- Docker: start the previous image tag against the same volume.

Database:

- Migrations are forward-only. Rolling back the code does not roll back the schema; the database stays at the newer version.
- The previous code keeps working against the newer schema as long as the newer migrations only added things. Migrations 2 to 4 add tables and columns. Migration 5 replaces one index with another, which does not change query results. This is the reason for the additive rule in the checklist.
- When the rolled-back code starts, `migrate()` finds every migration it knows already recorded and does nothing.
- Known side effect: `/api/ready` compares the applied version with the code's own last migration id using strict equality (`src/app.js`). Code that is older than the schema therefore answers 503 `schema_out_of_date` even though it serves requests. The Docker `HEALTHCHECK` and any monitor on `/api/ready` will report the instance as unhealthy for as long as the rollback lasts. Roll forward with a fix as soon as possible, and use `/api/health` plus a real request to judge the rolled-back instance in the meantime.
- Undoing data changes needs a restore from backup, which discards everything written after the backup. See [DATABASE.md](DATABASE.md).
