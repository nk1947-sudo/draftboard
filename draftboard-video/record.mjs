// Records a captioned walkthrough of the live Draftboard site with Playwright.
import { chromium } from 'file:///C:/Users/nkaus/Desktop/Project/Projects/ajaa/node_modules/@playwright/test/index.mjs';
import { readdirSync, renameSync } from 'node:fs';

const BASE = 'https://draftboard-psi.vercel.app';
const OUT = 'C:/Users/nkaus/Desktop/Project/Projects/draftboard-video';
const GMAIL = 'nkaustubh1947@gmail.com';
const SIZE = { width: 1280, height: 720 };
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

const browser = await chromium.launch();
const ctx = await browser.newContext({ viewport: SIZE, recordVideo: { dir: OUT, size: SIZE } });
const page = await ctx.newPage();

// Caption bar at the bottom, and full-screen title cards. Injected into the page for the recording only.
async function caption(text, ms = 3500) {
  await page.evaluate((t) => {
    let c = document.getElementById('__cap');
    if (!c) {
      c = document.createElement('div');
      c.id = '__cap';
      Object.assign(c.style, {
        position: 'fixed', left: '50%', bottom: '18px', transform: 'translateX(-50%)', maxWidth: '1100px',
        background: 'rgba(17,24,39,.92)', color: '#fff', font: '600 19px/1.4 system-ui,Segoe UI,sans-serif',
        padding: '12px 20px', borderRadius: '10px', zIndex: 2147483647, textAlign: 'center', pointerEvents: 'none',
        boxShadow: '0 6px 24px rgba(0,0,0,.25)',
      });
      document.documentElement.appendChild(c);
    }
    c.textContent = t;
    c.style.display = t ? 'block' : 'none';
  }, text);
  await wait(ms);
}

async function card(title, lines, ms = 9000) {
  await page.evaluate(([t, ls]) => {
    document.getElementById('__cap')?.remove();
    const d = document.createElement('div');
    d.id = '__card';
    Object.assign(d.style, {
      position: 'fixed', inset: '0', background: '#111827', color: '#fff', zIndex: 2147483647, display: 'flex',
      flexDirection: 'column', justifyContent: 'center', padding: '0 110px', font: '20px/1.55 system-ui,Segoe UI,sans-serif',
    });
    const h = document.createElement('div');
    h.textContent = t;
    Object.assign(h.style, { font: '700 38px/1.2 system-ui,Segoe UI,sans-serif', marginBottom: '26px', color: '#c7d4fb' });
    d.appendChild(h);
    for (const l of ls) {
      const p = document.createElement('div');
      p.textContent = l;
      p.style.margin = '6px 0';
      d.appendChild(p);
    }
    document.documentElement.appendChild(d);
  }, [title, lines]);
  await wait(ms);
  await page.evaluate(() => document.getElementById('__card')?.remove());
}

const editor = (p = page) => p.locator('.ql-editor');
async function demoSignIn(p, name) {
  await p.goto(`${BASE}/#/login`);
  await p.getByRole('button', { name: `Sign in as demo user ${name}` }).click();
  await p.getByRole('heading', { level: 1, name: 'All documents' }).waitFor();
}

const created = [];
try {
  await page.goto(BASE);
  await page.getByRole('heading', { level: 1 }).waitFor();
  await card('Draftboard: walkthrough', [
    'A shared document editor built for the Ajaia AI-Native Full Stack assignment.',
    'Candidate: Kaustubh Nimbalkar',
    `Live: ${BASE}`,
    'This video has captions instead of a voice-over. About 4 minutes.',
  ], 7000);
  await caption('Landing page. Every script is served from this site: the security policy allows no inline or third-party script.', 4500);

  await page.goto(`${BASE}/#/login`);
  await page.getByRole('heading', { level: 1, name: 'Sign in' }).waitFor();
  await caption('Sign in: email and password, Continue with Google, and demo accounts for reviewers.', 4500);
  await page.getByRole('button', { name: 'Sign in as demo user Alice Chen' }).click();
  await page.getByRole('heading', { level: 1, name: 'All documents' }).waitFor();
  await caption('Signed in as Alice. Server-side sessions: an HttpOnly cookie plus a CSRF token on every change.', 4500);
  await caption('Dashboard: All, Recent, My documents, Shared with me, Starred, Trash. Search covers titles and text.', 4500);

  console.log('step: create and format', new Date().toISOString().slice(11,19));
  await page.getByRole('button', { name: 'New document' }).first().click();
  await editor().waitFor();
  created.push(page.url().split('/#/d/')[1]);
  await caption('A new document. Rename it in the title field.', 2500);
  await page.getByLabel('Document title').fill('Q3 launch plan');
  await page.getByLabel('Document title').press('Enter');
  await caption('Rich text: headings, bold, italic, underline, lists, quotes, code blocks, links.', 1500);
  await editor().click();
  await page.keyboard.type('Launch goals', { delay: 35 });
  await page.getByRole('button', { name: 'Text style' }).click();
  await page.getByRole('button', { name: 'Heading 1' }).click();
  await page.keyboard.press('Enter');
  await page.keyboard.type('We ship the new onboarding flow by the end of the quarter. ', { delay: 25 });
  await page.keyboard.press('Control+b');
  await page.keyboard.type('Owner: Alice.', { delay: 35 });
  await page.keyboard.press('Control+b');
  await page.keyboard.press('Enter');
  await page.locator('.ql-toolbar button.ql-list[value="bullet"]').click();
  for (const item of ['Design review signed off', 'Beta with five customers', 'General availability']) {
    await page.keyboard.type(item, { delay: 25 });
    await page.keyboard.press('Enter');
  }
  await page.keyboard.press('Enter');
  await page.locator('.save-status', { hasText: 'All changes saved' }).waitFor({ timeout: 15000 });
  await caption('Autosave: "Unsaved changes" becomes "All changes saved" about a second after typing stops.', 4000);
  await page.reload();
  await editor().waitFor();
  await caption('After a full page refresh everything is still there, stored in a hosted SQLite database (Turso).', 4500);

  console.log('step: import / export', new Date().toISOString().slice(11,19));
  await page.getByRole('link', { name: 'Back to documents' }).click();
  await page.getByRole('heading', { level: 1, name: 'All documents' }).waitFor();
  await caption('File import: .txt, .md and .docx (up to 2 MB) become new documents. Importing a Word file.', 3000);
  const chooser = page.waitForEvent('filechooser');
  await page.getByRole('button', { name: 'Import file' }).first().click();
  await (await chooser).setFiles('C:/Users/nkaus/Desktop/Project/Projects/ajaa/samples/sample.docx');
  await editor().waitFor();
  await page.waitForURL(/#\/d\//);
  created.push(page.url().split('/#/d/')[1]);
  await caption('Headings, bold, italic, underline and lists come through. The file is checked on the server and sanitised.', 4500);
  await page.getByRole('button', { name: 'Export' }).click();
  await caption('Export as Word, Markdown, HTML, plain text, or PDF through the print dialog.', 4000);
  await page.keyboard.press('Escape');

  console.log('step: share', new Date().toISOString().slice(11,19));
  await page.goto(`${BASE}/#/d/${created[0]}`);
  await editor().waitFor();
  await page.getByRole('button', { name: 'Share', exact: true }).click();
  const dialog = page.getByRole('dialog');
  await caption('Sharing: the owner adds people by email as viewer or editor.', 2500);
  for (const [email, label] of [['bob@example.com', 'Can edit'], ['carol@example.com', 'Can view'], [GMAIL, 'Can edit']]) {
    await dialog.getByLabel('Email address to share with').fill(email);
    await dialog.getByLabel('Access level for the new person').selectOption({ label });
    await dialog.getByRole('button', { name: 'Share', exact: true }).click();
    await dialog.getByLabel('People with access').getByText(email).waitFor();
    await wait(900);
  }
  await caption('Bob can edit, Carol can view. The Gmail address has no account yet, so it becomes an invitation.', 4500);
  await caption('An invitation email is sent through Gmail. The person opens the link, clicks Continue with Google, and lands in the document.', 5000);
  await caption('Owners can also change roles, remove people, revoke invitations and transfer ownership.', 4000);
  await dialog.getByRole('button', { name: 'Done' }).click();

  console.log('step: live co-editing', new Date().toISOString().slice(11,19));
  await caption('Live co-editing. Bob now opens the same document in a separate browser.', 3000);
  const bobCtx = await browser.newContext({ viewport: SIZE });
  const bob = await bobCtx.newPage();
  await demoSignIn(bob, 'Bob Okafor');
  await bob.goto(`${BASE}/#/d/${created[0]}`);
  await editor(bob).waitFor();
  await bob.locator('.live-people').waitFor({ timeout: 20000 }).catch(() => {});
  console.log('bob url:', bob.url(), '| bob badge:', await bob.locator('.live-people').innerText().catch(() => 'none'));
  await page.locator('.live-people', { hasText: 'here' }).waitFor({ timeout: 25000 }).catch(() => console.log('alice did not see bob in presence'));
  await caption('Bob has joined: the green badge shows who is here.', 3000);
  await editor(bob).click();
  await bob.keyboard.press('Control+End');
  await caption('Bob types in his own browser. His text and cursor appear in this editor as he types.', 500);
  await bob.keyboard.type('Bob: I will run the beta with five customers.', { delay: 70 });
  await wait(1500);
  await caption('Alice types at the top at the same moment. Yjs (a CRDT) merges both, with no conflict dialog.', 500);
  await editor().click();
  await page.keyboard.press('Control+Home');
  const aliceTyping = page.keyboard.type('[Updated live] ', { delay: 70 });
  await bob.keyboard.press('Control+End');
  await Promise.all([aliceTyping, bob.keyboard.type(' Dates next week.', { delay: 70 })]);
  await wait(2500);
  await caption('Live connections run through Liveblocks, because Vercel serverless functions cannot hold WebSockets.', 4500);
  await caption('The server still decides access: it issues a token for this one room, write for editors, watch-only for viewers.', 5000);
  await page.locator('.save-status', { hasText: 'All changes saved' }).waitFor({ timeout: 15000 });
  await caption('Autosave stores the merged text in the database, so it is there for everyone later.', 3500);

  console.log('step: history', new Date().toISOString().slice(11,19));
  await page.getByRole('button', { name: 'History' }).click();
  await page.locator('.panel-list li').first().waitFor();
  await caption('Version history: checkpoints per editing session, by author.', 3500);
  await page.locator('.panel-list li').last().getByRole('button').click();
  await caption('Preview any earlier version, then restore it. A restore is itself a version, so it can be undone.', 4500);
  await page.getByRole('button', { name: 'Back to current' }).click();
  await page.getByRole('tab', { name: 'Activity' }).click();
  await caption('The activity log records who created, renamed, shared and restored.', 4000);
  await page.getByRole('button', { name: 'Close history' }).click();
  await bobCtx.close();

  console.log('step: viewer', new Date().toISOString().slice(11,19));
  await page.getByRole('link', { name: 'Back to documents' }).click();
  await page.getByRole('button', { name: 'Account menu' }).click();
  await page.getByRole('menuitem', { name: 'Sign out' }).click();
  await page.getByRole('heading', { level: 1 }).waitFor();
  await demoSignIn(page, 'Carol Diaz');
  await page.getByRole('link', { name: 'Shared with me' }).click();
  await page.locator('.doc-row', { hasText: 'Q3 launch plan' }).waitFor();
  await caption('Signed in as Carol: the document is under "Shared with me", marked View only.', 4000);
  await page.getByRole('link', { name: 'Q3 launch plan' }).click();
  await editor().waitFor();
  await caption('Viewers get no toolbar, a locked title, and live updates. The server refuses any write from them.', 5000);

  console.log('step: settings', new Date().toISOString().slice(11,19));
  await page.goto(`${BASE}/#/settings`);
  await page.getByLabel('Active sessions').getByText('This device').waitFor();
  await caption('Settings: profile, password change, signed-in devices that can be signed out one by one, account deletion.', 5000);

  console.log('step: closing cards', new Date().toISOString().slice(11,19));
  await card('What works end to end', [
    'Create, rename, rich text, autosave, refresh-safe persistence, duplicate, star, search, trash and restore.',
    'Import .txt / .md / .docx. Export Word, Markdown, HTML, text, PDF.',
    'Sharing with viewer and editor roles, invitations by email, ownership transfer, activity log.',
    'Live co-editing with cursors and presence. Version history with preview and restore.',
    'Accounts: register, Google sign-in, password reset by email, sessions, account deletion.',
  ], 10000);
  await card('Key decisions', [
    'Kept Node and Express, split into routes, validation (zod), services and one access-check function.',
    'Server-side sessions, CSRF token plus origin check, rate limits stored in the database.',
    'Stored HTML passes an allowlist sanitiser on every write; the editor converts it again on load.',
    'SQLite locally, hosted Turso in production: one code path, versioned migrations.',
    'Live editing through Yjs and Liveblocks, because the serverless host cannot keep live connections.',
  ], 11000);
  await card('Deliberately left out', [
    'Comments and suggestions, tables and images in documents, server-side PDF rendering.',
    'Google sign-in is in Google "Testing" mode: only listed accounts; reviewers use the demo buttons.',
    'Next: comments on top of the CRDT, tables, multi-factor sign-in, a full-text search index.',
  ], 8000);
  await card('How AI was used', [
    'Claude Code wrote most of the code, the tests and the first drafts of the docs; I directed scope and decisions.',
    'Caught by tests and review: a CSS clash that broke the editor for non-owners, wrong export file names,',
    'a list query that scanned every document, invited emails visible to viewers, a Vercel-only crash on load.',
    'Rejected: downgrading the HTML sanitiser to fix that crash (it had 4 known XSS bypasses); fake polling sync.',
    'Verified: 98 server tests, 21 browser tests with accessibility scans, CI, and checks on the live site.',
  ], 12000);
  await card('Thank you', [
    'Source, docs and this video are in the submission folder.',
    `Live: ${BASE}`,
    'Demo accounts: alice / bob / carol @example.com, password docs-demo-2026',
  ], 5000);
} catch (e) {
  console.log('url at failure:', page.url());
  await page.screenshot({ path: `${OUT}/failure.png` }).catch(() => {});
  console.log('FAILED:', e.message.split('\n')[0]);
} finally {
  await ctx.close();
  // Remove the documents created for the recording, so the demo account stays tidy.
  const clean = await browser.newContext();
  const p = await clean.newPage();
  await demoSignIn(p, 'Alice Chen').catch(() => {});
  for (const id of created) {
    await p
      .evaluate(async (docId) => {
        const s = await (await fetch('/api/session')).json();
        const h = { 'x-csrf-token': s.csrfToken };
        await fetch(`/api/documents/${docId}`, { method: 'DELETE', headers: h });
        await fetch(`/api/documents/${docId}/permanent`, { method: 'DELETE', headers: h });
      }, id)
      .catch(() => {});
  }
  await clean.close();
  await browser.close();
  const webm = readdirSync(OUT).filter((f) => f.endsWith('.webm') && f !== 'draftboard-walkthrough.webm');
  if (webm.length) renameSync(`${OUT}/${webm[0]}`, `${OUT}/draftboard-walkthrough.webm`);
  console.log('video:', `${OUT}/draftboard-walkthrough.webm`);
}
