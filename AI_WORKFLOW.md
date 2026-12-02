# AI workflow note

## Tools

- **Claude Code** (Anthropic's coding agent, desktop app) for planning, writing code and tests,
  running them, and drafting documentation.
- **Claude Code sub-agents** for two bounded jobs: writing reference documentation from the
  finished code, and reviewing that code while doing so.
- **Playwright**, driven by the agent, to exercise the running app in a real browser.

## How the work was run

The project was built in two passes.

**Pass 1** produced a small working slice from the assignment brief: editing, import, sharing
with two roles, optimistic concurrency, six API tests. Scope was agreed before code was written.

**Pass 2** started from an audit of pass 1 (`docs/TECHNICAL_AUDIT.md`) and a written roadmap
(`docs/IMPLEMENTATION_ROADMAP.md`), then went layer by layer: backend structure and security,
backend tests, front end, end-to-end tests, tooling, documentation. Each layer was tested
before the next was started, and the work was committed in those steps.

The decisions that shaped the result were made up front and are recorded in
`docs/ARCHITECTURE_DECISIONS.md`: keep Express, no TypeScript, server-side sessions, HTML as the
stored format, and no real-time editing because the deployment target cannot host it.

## Where AI materially sped things up

- **Volume.** About 2,300 lines of server code, 3,600 of front end and 2,300 of tests in one
  working session. Writing that by hand is days of work.
- **Tests written with the code.** The integration suite was written alongside each service and
  mostly passed on the first run (49 of 51), which says more about writing both from the same
  design than about the tests being weak: they caught real defects later.
- **Browser verification.** The agent wrote and ran the Playwright suite, including scenarios
  that are tedious by hand: two signed-in browsers editing one document, a session expiring
  mid-edit, a failing network.
- **Independent review.** A sub-agent that was asked only to document the backend read every
  file and came back with 25 observations. That is a cheap second reader.

## What was changed or rejected

AI output was not accepted on trust. These are the defects found in it and fixed, with how each
was found.

**Found by the end-to-end tests**
- A CSS class name was used for two things (`editor` as a role badge and as the page layout).
  Every non-owner editor got a broken page. No unit or API test could have seen this.
- Exported files were always named `document.*` because the client only parsed one of the two
  forms the server uses for the file name header.
- Enter in the title field also inserted an empty line into the document.
- The toolbar's heading dropdown had no accessible name (found by the axe scan).
- Secondary text failed WCAG AA contrast on the page background (found by the axe scan).
- The literal text "false" was rendered in two places where a conditional element was passed
  to the DOM unfiltered.

**Found by the review sub-agent, all confirmed against the code before fixing**
- The document list query scanned every live document for every user. Rewritten, then given a
  partial index, with a query-plan test so it cannot regress.
- Viewers could read invited email addresses through the activity log.
- A mail provider outage would have failed registration after the account was created.
- Someone could register an invited email address they do not control and receive the access.
- The demo seed could attach demo data to a real user in an existing database.
- A failed sign-in while signed in ended the existing session.
- Three endpoints that send email or check passwords had no rate limit.

**Found only after deploying**
- Every request on Vercel failed with `FUNCTION_INVOCATION_FAILED`. The runtime logs showed
  `ERR_REQUIRE_ESM`: the HTML sanitiser loads an ES-only dependency with `require()`, which Node
  22 on the development machine allows and Vercel's runtime does not. All local tests had passed.
  The first fix that came to mind, downgrading the sanitiser, was rejected after checking
  `npm audit`: the older version has four published XSS bypasses, and it is the component that
  keeps shared documents safe. The shipped fix keeps the patched sanitiser and pins only its
  parser through an npm override. A test now reproduces Vercel's loader behaviour so this cannot
  come back unnoticed.

**Found by reading and running the code**
- Word import dropped underline. Plain-text import added an empty paragraph.
- A regular expression for code-block export left an unbalanced closing tag. Caught before it
  shipped, by tracing an example through it.
- Plain-text export glued nested list items together.
- A role check ran after a state check, returning 409 where 403 was correct.

**Rejected at the design stage**
- Real-time co-editing "simulated" with polling. Live editing was later built properly, with a CRDT (Yjs) and a hosted live-connection service, after the deployment constraint was worked around (ADR-7).
- Tables and images through the editor's experimental modules (ADR-12).
- An in-memory rate limiter, which does nothing on serverless (ADR-5).
- A front-end framework and build step for five screens (ADR-11).
- Trusting the client for anything: every permission and every validation is on the server.

## How correctness, UX and reliability were verified

| What | How | Result on the last run |
|---|---|---|
| Server logic and security | Unit and integration tests over real HTTP against a temporary database | 81 tests, 81 passing |
| Coverage of `src/` | Node's built-in coverage, 80% threshold enforced | 98% lines, 94% branches, 96% functions |
| User flows | Playwright, desktop and phone profiles | 20 tests, 20 passing |
| Accessibility | axe-core WCAG 2.1 A and AA scans on every main screen, keyboard tests | 0 violations |
| Code quality | ESLint and Prettier | clean |
| Dependencies | `npm audit` | 0 known vulnerabilities at the time of writing |
| Clean-machine build | GitHub Actions on Linux: lint, tests, audit, Playwright, container build with health check | all jobs passing on the first run |
| Live deployment | Scripted run of the main flows against the deployed site, plus a browser check | 23 checks passing, no console errors |

## What was not verified

Stated plainly, because a claim without a check is not worth much:

- The full automated suites against the hosted database. They run on the local SQLite driver;
  the live site was checked with a shorter scripted run.
- Google sign-in and email delivery by the automated suites, which use fakes for Google and the mail server. Both were checked by hand on the live site: a real invitation email arrived and its link plus Continue with Google opened the shared document.
- Word export on the live site. It is covered by local tests only.
- The Docker image by hand. It is built and health-checked by the CI job only.
- Browsers other than Chromium.

## My own review

- **Deployment:** I deployed it on Vercel with a Turso database, set up the Google OAuth client and the
  Gmail sender, and pulled the Vercel logs that identified the crash on the first deployment.
- **Checked by hand:** on the live site I signed in with Google, received the invitation email and
  opened the shared document from it, and recorded the walkthrough video using the live app.
