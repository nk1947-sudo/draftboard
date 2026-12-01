import { expect } from '@playwright/test';

export const DEMO = { alice: 'Alice Chen', bob: 'Bob Okafor', carol: 'Carol Diaz' };

/** Signs in through the UI with a demo account and waits for the dashboard. */
export async function signIn(page, who) {
  await page.goto('/#/login');
  await page.getByRole('button', { name: `Sign in as demo user ${DEMO[who]}` }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'All documents' })).toBeVisible();
}

/** A second, independent browser session (its own cookies and storage) signed in as another user. */
export async function signInAs(browser, who) {
  const context = await browser.newContext();
  const page = await context.newPage();
  await signIn(page, who);
  return page;
}

/** Creates a document from the dashboard, gives it a title, and returns its id. */
export async function createDocument(page, title) {
  await page.getByRole('button', { name: 'New document' }).first().click();
  await expect(page.locator('.ql-editor')).toBeVisible();
  const titleInput = page.getByLabel('Document title');
  await titleInput.fill(title);
  await titleInput.press('Enter');
  await expect(page).toHaveTitle(`${title} · Draftboard`);
  return page.url().split('/#/d/')[1];
}

export const editor = (page) => page.locator('.ql-editor');
export const saveStatus = (page) => page.locator('.save-status');

export async function typeInEditor(page, text) {
  await editor(page).click();
  await page.keyboard.press('Control+End');
  await page.keyboard.type(text);
}

export async function expectSaved(page) {
  await expect(saveStatus(page)).toHaveText('All changes saved');
}

export async function shareWith(page, email, access) {
  await page.getByRole('button', { name: 'Share', exact: true }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel('Email address to share with').fill(email);
  await dialog.getByLabel('Access level for the new person').selectOption({ label: access });
  await dialog.getByRole('button', { name: 'Share', exact: true }).click();
  await expect(dialog.getByLabel('People with access')).toContainText(email);
  await dialog.getByRole('button', { name: 'Done' }).click();
}
