# AI workflow note

## Tools

- **Claude Code** (Anthropic's coding agent, desktop app), as the main tool for planning, writing
  code, running tests and writing first drafts of these notes.
- **Claude Code's built-in browser**, driven by the agent, to exercise the running app.

## How I worked with it

I gave the agent the full assignment brief and had it propose a scope before writing code: which
stack, what to cut, where to go deep. The stack and the main cuts (no real-time editing, no
framework, sharing enforced on the server, sanitised content) were settled first and the code
followed from that. The build went backend, then API tests, then front end, then browser checks,
then docs, with the tests run after each change to the server.

## Where AI materially sped things up

- **Scaffolding.** The Express routes, schema, seed data and front end were written in one pass
  each. This is the bulk of the time saved.
- **Tests.** The API test file was written alongside the routes and passed on the first run, apart
  from a cleanup step (see below).
- **Verification.** The agent drove the app in a browser: it created a document, applied every
  format through the editor's API, saved, reloaded, and compared the editor HTML before and after
  the round trip. It did the same for sharing (sign in as a second user, confirm read-only state,
  confirm a direct write returns 403) and for the conflict banner.
- **Small chores.** Computing Subresource Integrity hashes for the CDN files, generating a sample
  `.docx` for the import test.

## What I changed or rejected

Found by checking the output, not assumed:

- **Word import dropped underline.** The first import of the sample `.docx` kept bold and italic
  but lost underline, because the converter ignores it by default. Fixed with an explicit style
  mapping and added an assertion for it in the tests.
- **Plain-text import added an empty paragraph** at the end of every file. Fixed by trimming.
- **A heading style leaked into the editor.** The list page's small uppercase section-heading style
  was written as a global `h2` rule, so H2 headings inside documents rendered in grey capitals.
  Caught in a screenshot and scoped to the list page.
- **CDN script had no integrity hash.** A security lint flagged the editor script tag. Added SRI
  hashes and `crossorigin` to both CDN tags.
- **Test cleanup failed on Windows** because the SQLite file was still locked when the temporary
  folder was deleted. Made the cleanup tolerant.

Rejected at the design stage:

- **Real-time co-editing.** Too large for the timebox. Replaced with version-checked saves.
- **Saving the editor's "semantic HTML" export.** Quill's `getSemanticHTML()` is known to turn
  ordinary spaces into non-breaking spaces, which would build up over repeated saves. The app
  saves the editor's own HTML and sanitises it on the server.
- **Trusting editor output.** The server sanitises every write with an allowlist. Nothing the
  client sends is stored as is.
- **A React front end with a bundler.** More setup and deploy risk than three views justify.

## How I verified correctness, UX and reliability

- **Automated:** `npm test`, 6 tests over HTTP against the real app and a temporary database.
  They cover auth, the sharing lifecycle, sanitising, conflict handling and import.
- **In the browser:** the round-trip, sharing, read-only and conflict checks described above,
  against the running app.
- **Security checks:** hostile HTML (script tag, `onerror`, `javascript:` link, inline style) is
  covered by a test. Response headers were checked with curl.
- **Deployment:** TODO(Kaustubh): one or two sentences on what you checked on the live URL.
- **My own review:** TODO(Kaustubh): replace this line with what you read through and tested by
  hand, in your own words, and anything you changed after reading the code.
