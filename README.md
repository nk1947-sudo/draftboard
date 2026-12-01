# Draftboard

A lightweight shared document editor. You can create and format documents in the browser, import
`.txt`, `.md` and `.docx` files as new documents, and share a document with another user as a
viewer or an editor.

- **Live URL:** see `SUBMISSION.md`
- **Walkthrough video:** see `VIDEO_URL.txt`
- **Why it is built this way:** see `ARCHITECTURE.md`
- **How AI was used:** see `AI_WORKFLOW.md`

## Demo accounts

Three seeded users. They all use the same password, which is also printed on the sign-in page.

| Name  | Email             | Password         |
|-------|-------------------|------------------|
| Alice | alice@example.com | `docs-demo-2026` |
| Bob   | bob@example.com   | `docs-demo-2026` |
| Carol | carol@example.com | `docs-demo-2026` |

A "Welcome to Draftboard" document is seeded as owned by Alice and shared with Bob as an editor,
so the owned and shared states are visible on first sign-in.

## Run locally

Requires Node.js 22 or newer. Nothing else: the database is a local SQLite file created on first run.

```bash
npm install
npm start
```

Open http://localhost:3000 and click a demo account.

Run the tests:

```bash
npm test
```

No environment variables are needed for local use. `.env.example` lists the ones used in production.

## Reviewing the sharing flow (about two minutes)

1. Sign in as **Alice**. Create a document, type something, format it. The status next to the title
   goes from "Unsaved changes" to "All changes saved".
2. Click **Share**, enter `carol@example.com`, choose **Can view**, click Share.
3. Sign out, sign in as **Carol**. The document is under **Shared with me** with a "View only" badge.
   Open it: no toolbar, title locked, content read only.
4. Sign back in as Alice, open Share, change Carol to **Can edit**. Carol can now edit and rename,
   but still cannot share or delete.
5. Remove Carol in the Share dialog. The document disappears from Carol's list and its URL returns
   "Document not found" for her.

To see the edit-conflict guard, open the same document as an editor in two tabs, type in the first,
then type in the second. The second tab shows a banner instead of overwriting the first tab's work.

## File import

**Import file** on the document list turns a file into a new document owned by you.

| Type    | What is kept                                                        |
|---------|---------------------------------------------------------------------|
| `.txt`  | Each line becomes a paragraph. Any HTML in the file is shown as text. |
| `.md`   | Headings, bold, italic, lists, links, block quotes.                 |
| `.docx` | Headings, bold, italic, underline, lists, links.                    |

Limits: one file at a time, 2 MB maximum. Other file types are rejected with a message. Images,
tables, fonts and colours are not imported (tables come through as plain text). Sample files to
try are in `samples/`.

## What works, what does not

Working end to end:

- Create, rename, edit, autosave, reopen and delete documents
- Rich text: headings (3 levels), bold, italic, underline, strikethrough, numbered and bulleted lists
  with nesting, block quotes, links
- Import of `.txt`, `.md`, `.docx`
- Sharing by email with viewer or editor role, role changes, revoking, owned and shared lists
- Access rules enforced on the server for every request
- Edit-conflict detection (a stale save is refused, not merged)
- Persistence across refresh and restart

Not built, on purpose (see `ARCHITECTURE.md` for the reasoning):

- Real-time co-editing and presence. Two people can edit the same document, but not at the same
  moment: the second save is refused and that person reloads.
- Sign-up, password reset, or sharing with someone who has no account
- Comments, version history, export
- Images and tables in documents

With another 2 to 4 hours I would build, in this order: a merge view for conflicts so the second
editor does not have to copy and paste, version history (the `version` counter already exists, so
this is one table and a restore button), export to Markdown, and login rate limiting.

## Deployment

The live build runs on Vercel (serverless Express, `api/index.js`) with a hosted libSQL database
on Turso's free tier. Both are free and need no card. Environment variables in production:

| Variable             | Purpose                                         |
|----------------------|-------------------------------------------------|
| `SESSION_SECRET`     | Signs the session cookie. The app refuses to start in production without it. |
| `TURSO_DATABASE_URL` | Hosted database URL                             |
| `TURSO_AUTH_TOKEN`   | Hosted database token                           |

The app is a plain Node server, so `npm start` also runs it on any Node host (Render, Railway, a VM).
Without the two `TURSO_*` variables it stores data in `data/draftboard.db`.

## Project layout

```
server.js          local entry point (listens on PORT)
api/index.js       Vercel entry point (exports the same app)
src/app.js         routes, auth, access control, error handling
src/content.js     HTML allowlist sanitiser and file-to-HTML import
src/db.js          schema, seeded users, password hashing
web/               static front end (index.html, app.js, style.css), no build step
test/api.test.js   API tests against a real server and a temporary database
samples/           files to try with Import
```
