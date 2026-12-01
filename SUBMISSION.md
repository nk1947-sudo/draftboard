# Submission: AI-Native Full Stack Developer Assignment

**Candidate:** Kaustubh Nimbalkar

## Links

- **Live product:** TODO(Kaustubh): paste the deployed URL
- **Walkthrough video:** TODO(Kaustubh): paste the video URL (also in `VIDEO_URL.txt`)

## Test accounts

All three use the password `docs-demo-2026`. The sign-in page also has one-click buttons for them.

- alice@example.com (owns the seeded "Welcome to Draftboard" document)
- bob@example.com (has edit access to that document)
- carol@example.com (starts with nothing shared)

A two-minute script for reviewing the sharing flow is in `README.md`.

## What is in this folder

| Item | Purpose |
|------|---------|
| `README.md` | What the app does, local setup and run instructions, review script, what works and what does not |
| `ARCHITECTURE.md` | What I prioritised and why, decisions and tradeoffs, known limits |
| `AI_WORKFLOW.md` | AI tools used, where they helped, what I changed or rejected, how I verified |
| `SUBMISSION.md` | This file |
| `VIDEO_URL.txt` | Walkthrough video link |
| `package.json`, `package-lock.json` | Dependencies and scripts |
| `server.js`, `api/`, `src/` | Back end source |
| `web/` | Front end source |
| `test/` | Automated tests (`npm test`) |
| `samples/` | Sample `.txt`, `.md` and `.docx` files to try with Import |
| `vercel.json`, `.env.example` | Deployment configuration |

`node_modules/` and the local database are not included. `npm install` restores the first and the
second is created on first run.

## Status

Working end to end: document create, rename, edit, autosave, reopen, delete. Rich text formatting.
Import of `.txt`, `.md` and `.docx`. Sharing with viewer and editor roles, role change and revoke.
Server-side access control. Edit-conflict detection. Persistence. Automated tests. Deployment.

Incomplete or deliberately left out: real-time co-editing, sign-up, comments, version history,
export, images and tables. Reasons are in `ARCHITECTURE.md`.

With another 2 to 4 hours: a merge view for edit conflicts, version history with restore, export
to Markdown, and login rate limiting.
