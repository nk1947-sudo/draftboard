# Implementation roadmap

What was planned from the audit, in dependency order, and where each item stands. Findings are
referenced by their id in `TECHNICAL_AUDIT.md`.

Status as of 2026-12-01: phases 1 to 8 are complete and verified by tests. The items under
"Not done" were considered and deliberately left out, with the reason given.

## Order and dependencies

```mermaid
flowchart TD
  P1[1. Foundations<br/>config, logging, errors, migrations] --> P2[2. Authentication and sessions]
  P1 --> P3[3. Document services]
  P2 --> P3
  P3 --> P4[4. Collaboration<br/>versions, invitations, transfer]
  P2 --> P5[5. Front end]
  P3 --> P5
  P4 --> P5
  P5 --> P6[6. End-to-end and accessibility tests]
  P1 --> P7[7. CI, lint, container]
  P6 --> P7
  P7 --> P8[8. Documentation]
```

Security fixes came first inside each phase: nothing new was built on the unrevocable cookie or
the unvalidated routes.

## Phase 1: Foundations (done)

| Item | Findings | Verified by |
|---|---|---|
| Central config with validation | A3 | `core.test.js` config tests |
| Structured logging, request ids | A4 | header test, manual log inspection |
| Error envelope and single handler | S11 | error-shape assertions across integration tests |
| Request validation with zod | A2 | `core.test.js` schema tests |
| Versioned migrations, foreign keys | A5, A6 | migration and foreign-key tests |
| Layered structure | A1 | all tests run against the new structure |

## Phase 2: Authentication and security (done)

| Item | Findings | Verified by |
|---|---|---|
| Registration, password policy | S1 | `auth.test.js` |
| Server-side sessions, revocation | S2 | `auth.test.js` |
| CSRF: origin check and token | S3 | `sharing-security.test.js` |
| Rate limiting and lockout | S4 | `auth.test.js`, `core.test.js` |
| Password hashing upgrade path | S6 | `core.test.js` |
| Password change, reset, email confirmation, account deletion | S12 | `auth.test.js` |
| helmet, CSP limited to self, vendored editor | S7, S10 | header test |
| Upload validation | S8 | `content.test.js`, `documents.test.js` |
| Remove user directory endpoint | S5 | sharing tests |

## Phase 3: Document management (done)

| Item | Findings | Verified by |
|---|---|---|
| Trash, restore, permanent delete, retention purge | P1 | `documents.test.js`, E2E |
| Duplicate, star, recent | P5 | `documents.test.js`, E2E |
| Search, sort, pagination | P5 | `documents.test.js`, E2E |
| Export: Word, Markdown, HTML, text | P6 | `documents.test.js` including round trips, E2E |
| Code blocks, indent controls | P7 | `content.test.js`, manual check |

## Phase 4: Collaboration (done)

| Item | Findings | Verified by |
|---|---|---|
| Version checkpoints, preview, restore | P3 | `documents.test.js`, E2E |
| Conflict resolution (three outcomes) | P2 | `documents.test.js`, two E2E tests with two browsers |
| Invitations for addresses without accounts | P4 | `sharing-security.test.js` |
| Leave, ownership transfer | P4 | `sharing-security.test.js`, E2E |
| Activity log | P4 | `documents.test.js`, E2E |

## Phase 5: Front end (done)

Design tokens and components in `web/style.css`. Landing page, sign in, registration, password
reset, email confirmation, dashboard with six views, editor, history panel, share dialog,
settings. Loading, empty and error states. Menus and dialogs with keyboard support. Responsive
layout with a drawer on small screens. Draft recovery from local storage.

## Phase 6: End-to-end and accessibility tests (done)

20 Playwright tests: accounts, documents, collaboration with two simultaneous browser sessions,
accessibility scans, keyboard navigation, and a phone-sized run. See `TESTING.md`.

## Phase 7: Delivery (done)

ESLint, Prettier, `.editorconfig`, `.nvmrc`. GitHub Actions: lint, format, tests with coverage
gate, dependency audit, E2E, container build with a readiness check, CodeQL. Dependabot.
Dockerfile. Health and readiness endpoints. Graceful shutdown.

The first CI run on GitHub (commit `83e139f`) passed all four jobs: lint, format and tests on
Linux, the dependency audit, the Playwright suite, and the container build with its readiness
check. The CodeQL workflow also completed. Its alert list has not been reviewed. The Docker image was not built on
the development machine (the Docker daemon was not running there), so CI is the evidence for it.

## Phase 8: Documentation (done)

README, architecture, decisions, API, database, security, threat model, testing, deployment,
operations, contributing, and this roadmap.

## Added after the first submission plan

- Continue with Google and email delivery through Gmail SMTP.
- Live co-editing with Yjs through Liveblocks (ADR-7). Checked on the live site on 2026-12-01 with two browsers in one document: each person's typing appeared for the other in 113 to 144 ms, simultaneous edits at both ends of the text merged into identical content, remote cursors and the live badge showed, no conflict dialog appeared, and the merged text was saved to the database.

## Not done, and why

| Item | Reason | What it would take |
|---|---|---|
| Tables and images in documents | Not possible to do properly with the current editor in the time available. ADR-12 | An editor with a real table model, plus image storage and export handling |
| Server-side PDF | Needs a headless browser. ADR-13 | A rendering service outside the serverless function |
| Multi-factor authentication | Out of scope for this pass | TOTP enrolment, recovery codes, a second step at sign-in |
| Comments and suggestions | Out of scope for this pass | Anchored ranges that survive edits, which is easiest on top of a CRDT |
| Full-text search index | `LIKE` is adequate at the current scale. ADR-10 | An FTS5 table kept in step with `content_text` |
| Error tracking service | The integration point exists (single error handler). No account was available to wire one in | A few lines in `src/http/errors.js` |
| Staging environment | Described in `DEPLOYMENT.md`, not created | A second Vercel project and Turso database |
| Firefox and WebKit in E2E | Only Chromium is configured | Two more Playwright projects and browser downloads |

## Not verified

- Email delivery through Resend. Not configured; the live site sends through Gmail SMTP, which was checked by hand along with Google sign-in.
- The automated test suites run on the local SQLite driver. The hosted Turso database was checked
  by a scripted run of the main flows against the live site (https://draftboard-psi.vercel.app), not by the full suites.
- The Docker image has only been built and health-checked in CI, never run by hand.

## Next steps, in order

1. Point the Playwright suite at the deployed URL as well as the local server.
2. Configure Resend and send one real reset email.
3. Add an error tracker.
4. Decide on real-time editing based on how often users actually hit the conflict dialog. The
   activity log and server logs can answer that.
