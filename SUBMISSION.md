# Submission: AI-Native Full Stack Developer Assignment

**Candidate:** Kaustubh Nimbalkar

## Links

- **Live product:** https://draftboard-psi.vercel.app
- **Walkthrough video:** TODO(Kaustubh): paste the video URL (also in `VIDEO_URL.txt`)
- **Source repository:** https://github.com/nk1947-sudo/draftboard

## Test accounts

The review deployment runs with demo accounts enabled. All three use the password
`docs-demo-2026`, and the sign-in page has a button for each.

- alice@example.com (owns the seeded "Welcome to Draftboard" document)
- bob@example.com (has edit access to that document)
- carol@example.com (starts with nothing shared)

You can also create your own account from the landing page.

## Reviewing the main flows (about five minutes)

1. **Edit.** Sign in as Alice. New document, give it a title, type, use the toolbar. The status
   beside the title goes from "Unsaved changes" to "All changes saved". Refresh: it is all there.
2. **Import and export.** On the dashboard, Import file, pick `samples/sample.docx`. Then use the
   download button in the editor to export it as Markdown or Word.
3. **Share.** Open a document, Share, enter `carol@example.com`, "Can view". In a private window
   sign in as Carol: the document is under "Shared with me", read only. Change Carol to "Can edit"
   or remove her, and reload her window.
4. **Conflict handling.** Share a document with Bob as editor and open it as Bob in a private
   window. Type in Alice's window, wait for "All changes saved", then type in Bob's. Bob is asked
   what to do. Whatever he chooses, nothing is lost: the other version is in History.
5. **History.** In the editor, History. Click an earlier version to preview it, then restore it.
6. **Trash.** On the dashboard, the menu at the end of a row, Move to trash. Undo from the toast,
   or restore from Trash.
7. **Account.** Account menu (bottom left), Settings: signed-in devices, password change.

## What is in this folder

| Item | Purpose |
|------|---------|
| `README.md` | Overview, features, screenshots, local setup, environment variables, tests, deployment |
| `docs/ARCHITECTURE.md` | Architecture note: what was prioritised and how the system is built |
| `docs/ARCHITECTURE_DECISIONS.md` | Decisions and tradeoffs, including what was deliberately not built |
| `AI_WORKFLOW.md` | AI tools used, where they helped, what was changed or rejected, how it was verified |
| `docs/` (other files) | API, database, security, threat model, testing, deployment, operations, audit, roadmap |
| `SUBMISSION.md` | This file |
| `VIDEO_URL.txt` | Walkthrough video link |
| `server.js`, `api/`, `src/` | Back end |
| `web/` | Front end |
| `test/`, `e2e/` | Automated tests |
| `samples/` | Sample `.txt`, `.md` and `.docx` files to try with Import |
| `.github/`, `Dockerfile`, `vercel.json`, `.env.example` | CI and deployment configuration |

`node_modules/` and the local database are not included. `npm install` restores the first and
the second is created on first run.

## Status

**Working and tested end to end:** document create, rename, edit, autosave, duplicate, star,
search, trash and restore. Rich text formatting. Import of `.txt`, `.md`, `.docx`. Export to
Word, Markdown, HTML, text and PDF (print). Sharing with viewer and editor roles, invitations,
role change, revoke, leave, ownership transfer. Version history with preview and restore.
Conflict detection and resolution. Registration, sign in, password change and reset, session
management, account deletion, Continue with Google, emailed invitations. 94 server tests and 21 browser tests pass.

**Live co-editing:** two or more people in one document see each other's typing, cursors and presence live. Checked on the live site on 2026-12-01 with two browsers in one document: each person's typing appeared for the other in 113 to 144 ms, simultaneous edits at both ends of the text merged into identical content, remote cursors and the live badge showed, no conflict dialog appeared, and the merged text was saved to the database.

**Deliberately not built:** comments, tables and images
in documents. Reasons are in `docs/ARCHITECTURE_DECISIONS.md` (ADR-7 and ADR-12).

**Checked by hand on the live site:** Google sign-in (the Google app is in Testing mode, so only the owner's test accounts can use it; reviewers use the demo accounts) and email delivery through Gmail. The Docker image is built and health-checked in CI only.

**Next with more time:** real-time editing on a long-running host, tables and images with a
different editor model, multi-factor authentication, full-text search index.
