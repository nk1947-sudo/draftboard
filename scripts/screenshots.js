// Regenerates the README screenshots against a throwaway server. Usage: node scripts/screenshots.js
// Uses the same isolated server as the end-to-end tests, so it never touches real data.
import { chromium, devices } from '@playwright/test';
import { spawn } from 'node:child_process';
import { mkdirSync } from 'node:fs';

const PORT = 3190;
const BASE = `http://127.0.0.1:${PORT}`;
const OUT = 'docs/screenshots';
mkdirSync(OUT, { recursive: true });

const server = spawn(process.execPath, ['scripts/e2e-server.js'], {
  env: { ...process.env, PORT: String(PORT) },
  stdio: 'inherit',
});
const ready = async () => {
  for (let i = 0; i < 60; i++) {
    try {
      if ((await fetch(`${BASE}/api/ready`)).ok) return;
    } catch {
      // not listening yet
    }
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error('server did not start');
};

async function signIn(page, name) {
  await page.goto(`${BASE}/#/login`);
  await page.getByRole('button', { name: `Sign in as demo user ${name}` }).click();
  await page.getByRole('heading', { level: 1, name: 'All documents' }).waitFor();
}

async function newDocument(page, title, write) {
  await page.getByRole('button', { name: 'New document' }).first().click();
  await page.getByLabel('Document title').fill(title);
  await page.getByLabel('Document title').press('Enter');
  await write();
  await page.locator('.save-status', { hasText: 'All changes saved' }).waitFor();
}

const browser = await chromium.launch();
try {
  await ready();
  const context = await browser.newContext({ viewport: { width: 1360, height: 850 }, deviceScaleFactor: 2 });
  const page = await context.newPage();

  await page.goto(BASE);
  await page.getByRole('heading', { level: 1 }).waitFor();
  await page.screenshot({ path: `${OUT}/landing.png` });

  await signIn(page, 'Alice Chen');
  const type = (text) => page.keyboard.type(text);
  await newDocument(page, 'Q3 launch plan', async () => {
    await type('Launch goals');
    await page.getByRole('button', { name: 'Text style' }).click();
    await page.getByRole('button', { name: 'Heading 1' }).click();
    await page.keyboard.press('Enter');
    await type('We ship the new onboarding flow to all customers by the end of the quarter. ');
    await page.keyboard.press('Control+b');
    await type('Owner: Alice.');
    await page.keyboard.press('Control+b');
    await page.keyboard.press('Enter');
    await type('Milestones');
    await page.getByRole('button', { name: 'Text style' }).click();
    await page.getByRole('button', { name: 'Heading 2' }).click();
    await page.keyboard.press('Enter');
    await page.locator('.ql-toolbar button.ql-list[value="ordered"]').click();
    await type('Design review signed off');
    await page.keyboard.press('Enter');
    await type('Beta with five customers');
    await page.keyboard.press('Enter');
    await type('General availability');
  });
  await page.getByRole('button', { name: 'Share', exact: true }).click();
  for (const [email, access] of [
    ['bob@example.com', 'Can edit'],
    ['carol@example.com', 'Can view'],
    ['new.hire@example.com', 'Can view'],
  ]) {
    await page.getByLabel('Email address to share with').fill(email);
    await page.getByLabel('Access level for the new person').selectOption({ label: access });
    await page.getByRole('dialog').getByRole('button', { name: 'Share', exact: true }).click();
    await page.getByLabel('People with access').getByText(email).waitFor();
  }
  await page.waitForTimeout(5200); // let the toasts clear
  await page.screenshot({ path: `${OUT}/share.png` });
  await page.getByRole('dialog').getByRole('button', { name: 'Done' }).click();

  await page.getByRole('button', { name: 'History' }).click();
  await page.locator('.panel-list li').first().waitFor();
  await page.screenshot({ path: `${OUT}/editor-history.png` });
  await page.getByRole('button', { name: 'Close history' }).click();
  await page.screenshot({ path: `${OUT}/editor.png` });

  await page.getByRole('link', { name: 'Back to documents' }).click();
  await newDocument(page, 'Team offsite notes', () => type('Agenda, travel and budget for the October offsite.'));
  await page.getByRole('link', { name: 'Back to documents' }).click();
  await page.locator('.doc-row').first().waitFor();
  await page.locator('.doc-row', { hasText: 'Q3 launch plan' }).getByRole('button', { name: 'Add star' }).click();
  await page.screenshot({ path: `${OUT}/dashboard.png` });

  await page.goto(`${BASE}/#/settings`);
  await page.getByLabel('Active sessions').getByText('This device').waitFor();
  await page.screenshot({ path: `${OUT}/settings.png`, fullPage: true });

  const phone = await browser.newContext({ ...devices['Pixel 7'] });
  const mobile = await phone.newPage();
  await signIn(mobile, 'Bob Okafor');
  await mobile.locator('.doc-row').first().waitFor();
  await mobile.screenshot({ path: `${OUT}/mobile-dashboard.png` });
  await mobile.getByRole('link', { name: 'Q3 launch plan' }).click();
  await mobile.locator('.ql-editor').waitFor();
  await mobile.screenshot({ path: `${OUT}/mobile-editor.png` });
  console.log(`Screenshots written to ${OUT}/`);
} finally {
  await browser.close();
  server.kill();
}
