import AxeBuilder from '@axe-core/playwright';
import { expect, test } from '@playwright/test';
import { readFileSync } from 'node:fs';
import {
  createDocument,
  editor,
  expectSaved,
  saveStatus,
  shareWith,
  signIn,
  signInAs,
  typeInEditor,
} from './helpers.js';

test.describe('accounts', () => {
  test('register, land on the dashboard, sign out and sign back in', async ({ page }) => {
    await page.goto('/');
    await expect(page.getByRole('heading', { level: 1 })).toContainText('Shared documents');
    await page.getByRole('link', { name: 'Get started' }).click();

    await page.getByLabel('Name').fill('Rita Novak');
    await page.getByLabel('Email').fill('rita@example.com');
    await page.getByLabel('Password').fill('short');
    await page.getByRole('button', { name: 'Create account' }).click();
    await expect(page.getByLabel('Password')).toHaveJSProperty('validity.valid', false);

    await page.getByLabel('Password').fill('a-long-enough-passphrase');
    await page.getByRole('button', { name: 'Create account' }).click();
    await expect(page.getByRole('heading', { level: 1, name: 'All documents' })).toBeVisible();
    await expect(page.getByText('No documents yet')).toBeVisible();

    await page.getByRole('button', { name: 'Account menu' }).click();
    await page.getByRole('menuitem', { name: 'Sign out' }).click();
    await expect(page.getByRole('heading', { level: 1 })).toContainText('Shared documents');

    await page.goto('/#/login');
    await page.getByLabel('Email').fill('rita@example.com');
    await page.getByLabel('Password').fill('wrong-password-here');
    await page.getByRole('button', { name: 'Sign in', exact: true }).click();
    await expect(page.getByRole('alert')).toHaveText('Wrong email or password');
    await page.getByLabel('Password').fill('a-long-enough-passphrase');
    await page.getByRole('button', { name: 'Sign in', exact: true }).click();
    await expect(page.getByRole('heading', { level: 1, name: 'All documents' })).toBeVisible();
  });

  test('a deep link to a document survives the sign-in redirect', async ({ page }) => {
    await page.goto('/#/d/welcome');
    await expect(page.getByRole('heading', { level: 1, name: 'Sign in' })).toBeVisible();
    await page.getByRole('button', { name: 'Sign in as demo user Alice Chen' }).click();
    await expect(page.getByLabel('Document title')).toHaveValue('Welcome to Draftboard');
  });

  test('Continue with Google is offered and keeps the shared-document link', async ({ page }) => {
    await page.goto('/#/d/welcome');
    const google = page.getByRole('link', { name: 'Continue with Google' });
    await expect(google).toBeVisible();
    await expect(google).toHaveAttribute('href', '/api/auth/google/start?returnTo=%23%2Fd%2Fwelcome');
    await page.goto('/#/login?error=google');
    await expect(page.getByRole('alert')).toContainText('Google sign-in did not complete');
    await page.goto('/#/register');
    await expect(page.getByRole('link', { name: 'Continue with Google' })).toBeVisible();
  });

  test('settings: rename profile, see this device, change password', async ({ page }) => {
    await page.goto('/#/register');
    await page.getByLabel('Name').fill('Sam Ortiz');
    await page.getByLabel('Email').fill('sam@example.com');
    await page.getByLabel('Password').fill('first-passphrase-123');
    await page.getByRole('button', { name: 'Create account' }).click();
    await expect(page.getByRole('heading', { level: 1, name: 'All documents' })).toBeVisible();

    await page.goto('/#/settings');
    await page.getByLabel('Name').fill('Samuel Ortiz');
    await page.getByRole('button', { name: 'Save profile' }).click();
    await expect(page.getByText('Profile saved.')).toBeVisible();
    await expect(page.getByLabel('Active sessions')).toContainText('This device');

    await page.getByLabel('Current password').fill('first-passphrase-123');
    await page.getByLabel('New password').fill('second-passphrase-456');
    await page.getByRole('button', { name: 'Change password' }).click();
    await expect(page.getByText('Password changed.')).toBeVisible();

    await page.reload();
    await expect(page.getByRole('button', { name: 'Account menu' })).toContainText('Samuel Ortiz');
  });
});

test.describe('documents', () => {
  test.beforeEach(async ({ page }) => signIn(page, 'alice'));

  test('create, format, autosave, and find everything intact after a refresh', async ({ page }) => {
    await createDocument(page, 'Quarterly plan');
    await editor(page).click();
    await page.keyboard.type('Goals');
    await page.getByRole('button', { name: 'Text style' }).click();
    await page.getByRole('button', { name: 'Heading 1' }).click();
    await page.keyboard.press('Enter');
    await page.keyboard.press('Control+b');
    await page.keyboard.type('Bold start');
    await page.keyboard.press('Control+b');
    await page.keyboard.type(' then plain');
    await page.keyboard.press('Enter');
    await page.locator('.ql-toolbar button.ql-list[value="bullet"]').click();
    await page.keyboard.type('First point');
    await page.keyboard.press('Enter');
    await page.keyboard.type('Second point');

    await expect(saveStatus(page)).toHaveText('Unsaved changes');
    await expectSaved(page);

    await page.reload();
    await expect(page.getByLabel('Document title')).toHaveValue('Quarterly plan');
    await expect(editor(page).locator('h1')).toHaveText('Goals');
    await expect(editor(page).locator('strong')).toHaveText('Bold start');
    await expect(editor(page).locator('li[data-list="bullet"]')).toHaveText(['First point', 'Second point']);
  });

  test('undo and redo with the keyboard', async ({ page }) => {
    await createDocument(page, 'Undo test');
    await typeInEditor(page, 'Keep this.');
    await page.waitForTimeout(1200); // Quill groups edits made within a second into one undo step
    await page.keyboard.type(' Remove this.');
    await page.keyboard.press('Control+z');
    await expect(editor(page)).toHaveText('Keep this.');
    await page.keyboard.press('Control+Shift+z');
    await expect(editor(page)).toHaveText('Keep this. Remove this.');
  });

  test('unsaved work survives a session that expires mid-edit', async ({ page }) => {
    await createDocument(page, 'Session expiry');
    await typeInEditor(page, 'Saved before the session ended.');
    await expectSaved(page);

    // The session disappears (expired or revoked from another device) while the user keeps typing.
    await page.context().clearCookies();
    await page.keyboard.type(' Typed after it ended.');
    await expect(page.getByRole('heading', { level: 1, name: 'Sign in' })).toBeVisible();
    await expect(page.locator('.toast')).toContainText('Your session has ended');

    // Signing back in returns to the same document and offers the unsaved text back.
    await page.getByRole('button', { name: 'Sign in as demo user Alice Chen' }).click();
    await expect(page.getByLabel('Document title')).toHaveValue('Session expiry');
    await expect(editor(page)).toHaveText('Saved before the session ended.');
    await expect(page.getByText(/Unsaved changes from .* were found in this browser/)).toBeVisible();
    await page.getByRole('button', { name: 'Restore them' }).click();
    await expect(editor(page)).toHaveText('Saved before the session ended. Typed after it ended.');
    await expectSaved(page);

    await page.reload();
    await expect(editor(page)).toHaveText('Saved before the session ended. Typed after it ended.');
    await expect(page.getByText(/were found in this browser/)).toBeHidden();
  });

  test('a failed save is reported, retried automatically, and nothing is lost', async ({ page }) => {
    await createDocument(page, 'Flaky network');
    await typeInEditor(page, 'Saved before the outage.');
    await expectSaved(page);

    await page.route('**/api/documents/*', (route) =>
      route.request().method() === 'PATCH' ? route.abort() : route.continue(),
    );
    await page.keyboard.type(' Typed while offline.');
    await expect(saveStatus(page)).toContainText('Not saved. Retrying');

    await page.unroute('**/api/documents/*');
    await expectSaved(page); // the automatic retry goes through once the connection is back
    await page.reload();
    await expect(editor(page)).toHaveText('Saved before the outage. Typed while offline.');
  });

  test('import a Markdown file, then export it as Word and Markdown', async ({ page }) => {
    const chooser = page.waitForEvent('filechooser');
    await page.getByRole('button', { name: 'Import file' }).first().click();
    await (await chooser).setFiles('samples/sample.md');

    await expect(page.getByLabel('Document title')).toHaveValue('sample');
    await expect(editor(page).locator('h1')).toHaveText('Weekly sync');
    await expect(editor(page).locator('li[data-list="ordered"]').first()).toHaveText('Ship the import flow first');

    await page.getByRole('button', { name: 'Export' }).click();
    const word = page.waitForEvent('download');
    await page.getByRole('menuitem', { name: 'Word (.docx)' }).click();
    const docx = await word;
    expect(docx.suggestedFilename()).toBe('sample.docx');
    expect(
      readFileSync(await docx.path())
        .subarray(0, 2)
        .toString(),
    ).toBe('PK');

    await page.getByRole('button', { name: 'Export' }).click();
    const md = page.waitForEvent('download');
    await page.getByRole('menuitem', { name: 'Markdown (.md)' }).click();
    const markdown = readFileSync(await (await md).path(), 'utf8');
    expect(markdown).toContain('# Weekly sync');
    expect(markdown).toContain('1.  Ship the import flow first');
  });

  test('importing an unsupported file shows a clear message', async ({ page }) => {
    const chooser = page.waitForEvent('filechooser');
    await page.getByRole('button', { name: 'Import file' }).first().click();
    await (
      await chooser
    ).setFiles({ name: 'photo.png', mimeType: 'image/png', buffer: Buffer.from('not really a png') });
    await expect(page.locator('.toast.error')).toContainText('Unsupported file type');
  });

  test('search, star, trash with undo, and permanent delete', async ({ page }) => {
    await createDocument(page, 'Budget forecast');
    await typeInEditor(page, 'Contains the word pineapple.');
    await expectSaved(page);
    await page.getByRole('link', { name: 'Back to documents' }).click();

    // Search matches body text, not only titles.
    await page.getByLabel('Search documents').fill('pineapple');
    await expect(page.locator('.doc-row')).toHaveCount(1);
    await expect(page.locator('.doc-row')).toContainText('Budget forecast');
    await page.getByLabel('Search documents').fill('no-such-term-xyz');
    await expect(page.getByText('No results for "no-such-term-xyz"')).toBeVisible();
    await page.getByLabel('Search documents').fill('');
    await expect(page.locator('.list-foot')).toHaveText(/^Showing \d+ of \d+$/);

    const row = page.locator('.doc-row', { hasText: 'Budget forecast' });
    await row.getByRole('button', { name: 'Add star' }).click();
    await page.getByRole('link', { name: 'Starred' }).click();
    await expect(page.locator('.doc-row')).toContainText(['Budget forecast']);

    await page.getByRole('button', { name: 'Actions for Budget forecast' }).click();
    await page.getByRole('menuitem', { name: 'Move to trash' }).click();
    await expect(page.getByText('No starred documents')).toBeVisible();
    await page.locator('.toast').getByRole('button', { name: 'Undo' }).click();
    await expect(page.locator('.doc-row')).toContainText(['Budget forecast']);

    await page.getByRole('button', { name: 'Actions for Budget forecast' }).click();
    await page.getByRole('menuitem', { name: 'Move to trash' }).click();
    await page.getByRole('link', { name: 'Trash' }).click();
    await page.getByRole('button', { name: 'Actions for Budget forecast' }).click();
    await page.getByRole('menuitem', { name: 'Delete forever' }).click();
    await page.getByRole('dialog').getByRole('button', { name: 'Delete forever' }).click();
    await expect(page.getByText('Trash is empty')).toBeVisible();
  });

  test('version history: preview an earlier version and restore it', async ({ page }) => {
    await createDocument(page, 'History test');
    await typeInEditor(page, 'Second state.');
    await expectSaved(page);

    await page.getByRole('button', { name: 'History' }).click();
    const versions = page.locator('.panel-list li');
    await expect(versions).toHaveCount(2);
    await expect(versions.first()).toContainText('Current');
    await expect(versions.last()).toContainText('Created');

    await versions.last().getByRole('button').click();
    await expect(page.getByText(/Viewing the version from/)).toBeVisible();
    await expect(editor(page)).toHaveText('');
    await page.getByRole('button', { name: 'Restore this version' }).click();
    await expect(page.getByText(/Viewing the version from/)).toBeHidden();
    await expect(versions.first()).toContainText('Restored version');

    // The state that was replaced is still there, so the restore itself can be undone.
    await versions.nth(1).getByRole('button').click();
    await expect(editor(page)).toHaveText('Second state.');
    await page.getByRole('button', { name: 'Back to current' }).click();
    await expect(editor(page)).toHaveText('');

    await page.getByRole('tab', { name: 'Activity' }).click();
    await expect(page.locator('.panel-list')).toContainText('Alice Chen restored an earlier version');
  });
});

test.describe('collaboration', () => {
  test('share as viewer, upgrade to editor, then revoke', async ({ page, browser }) => {
    await signIn(page, 'alice');
    const id = await createDocument(page, 'Shared plan');
    await typeInEditor(page, 'Written by Alice.');
    await expectSaved(page);
    await shareWith(page, 'carol@example.com', 'Can view');

    const carol = await signInAs(browser, 'carol');
    await carol.getByRole('link', { name: 'Shared with me' }).click();
    const row = carol.locator('.doc-row', { hasText: 'Shared plan' });
    await expect(row).toContainText('Alice Chen');
    await expect(row).toContainText('View only');
    await row.getByRole('link', { name: 'Shared plan' }).click();

    // Viewer: content is visible, nothing is editable, owner-only controls are absent.
    await expect(editor(carol)).toHaveText('Written by Alice.');
    await expect(carol.getByText('You have view-only access')).toBeVisible();
    await expect(carol.getByLabel('Document title')).toBeDisabled();
    await expect(carol.locator('.ql-toolbar')).toHaveCount(0);
    await expect(editor(carol)).toHaveAttribute('contenteditable', 'false');
    await expect(carol.getByRole('button', { name: 'History' })).toHaveCount(0);
    await expect(carol.getByRole('button', { name: 'Share', exact: true })).toHaveCount(0);

    // Owner upgrades Carol to editor.
    await page.getByRole('button', { name: 'Share', exact: true }).click();
    await page.getByLabel('Access level for Carol Diaz').selectOption({ label: 'Can edit' });
    await page.getByRole('dialog').getByRole('button', { name: 'Done' }).click();

    await carol.reload();
    await typeInEditor(carol, ' Edited by Carol.');
    await expectSaved(carol);
    await page.reload();
    await expect(editor(page)).toHaveText('Written by Alice. Edited by Carol.');

    // Owner revokes. Carol's next load is refused and the document leaves her lists.
    await page.getByRole('button', { name: 'Share', exact: true }).click();
    await page.getByRole('button', { name: 'Remove Carol Diaz' }).click();
    await expect(page.getByRole('dialog').getByLabel('People with access')).not.toContainText('Carol Diaz');
    await page.getByRole('dialog').getByRole('button', { name: 'Done' }).click();

    await carol.goto(`/#/d/${id}`);
    await carol.reload();
    await expect(carol.getByRole('heading', { name: 'Document not found' })).toBeVisible();
    await carol.goto('/#/docs/shared');
    await expect(carol.locator('.doc-row', { hasText: 'Shared plan' })).toHaveCount(0);
    await carol.context().close();
  });

  test('an editor whose access is revoked mid-session cannot save and is told so', async ({ page, browser }) => {
    await signIn(page, 'alice');
    const id = await createDocument(page, 'Revoked mid-edit');
    await shareWith(page, 'bob@example.com', 'Can edit');

    const bob = await signInAs(browser, 'bob');
    await bob.goto(`/#/d/${id}`);
    await typeInEditor(bob, 'First save works.');
    await expectSaved(bob);

    await page.getByRole('button', { name: 'Share', exact: true }).click();
    await page.getByRole('button', { name: 'Remove Bob Okafor' }).click();
    await page.getByRole('dialog').getByRole('button', { name: 'Done' }).click();

    await bob.keyboard.type(' This must not be saved.');
    await expect(bob.getByText('You can no longer edit this document')).toBeVisible();
    await page.reload();
    await expect(editor(page)).toHaveText('First save works.');
    await bob.context().close();
  });

  test('two people editing at once: the second save is caught and resolved without losing work', async ({
    page,
    browser,
  }) => {
    await signIn(page, 'alice');
    const id = await createDocument(page, 'Concurrent edit');
    await shareWith(page, 'bob@example.com', 'Can edit');

    const bob = await signInAs(browser, 'bob');
    await bob.goto(`/#/d/${id}`);
    await expect(bob.getByLabel('Document title')).toHaveValue('Concurrent edit');

    // Both have the same version open. Alice saves first.
    await typeInEditor(page, 'Alice was here.');
    await expectSaved(page);

    // Bob, unaware, types. His save is refused and he is asked what to do.
    await typeInEditor(bob, 'Bob was here.');
    const dialog = bob.getByRole('dialog', { name: 'This document was changed elsewhere' });
    await expect(dialog).toContainText('Alice Chen saved a newer version');
    await expect(saveStatus(bob)).toContainText('Not saved');
    await dialog.getByRole('button', { name: /Keep my version/ }).click();
    await expectSaved(bob);

    // Bob's text is now current, and Alice's is preserved in history, not lost.
    await bob.getByRole('button', { name: 'History' }).click();
    const kept = bob.locator('.panel-list li', { hasText: 'Before overwrite by Bob Okafor' });
    await expect(kept).toHaveCount(1);
    await kept.getByRole('button').click();
    await expect(editor(bob)).toHaveText('Alice was here.');
    await bob.getByRole('button', { name: 'Back to current' }).click();
    await expect(editor(bob)).toHaveText('Bob was here.');

    // Alice still has the old version open. Her next edit conflicts too; she takes the newer one.
    await typeInEditor(page, ' More from Alice.');
    const aliceDialog = page.getByRole('dialog', { name: 'This document was changed elsewhere' });
    await aliceDialog.getByRole('button', { name: /Use the newer version/ }).click();
    await expect(editor(page)).toHaveText('Bob was here.');
    await expectSaved(page);
    await bob.context().close();
  });

  test('conflict resolved by saving a separate copy keeps both documents', async ({ page, browser }) => {
    await signIn(page, 'alice');
    const id = await createDocument(page, 'Fork me');
    await shareWith(page, 'bob@example.com', 'Can edit');
    const bob = await signInAs(browser, 'bob');
    await bob.goto(`/#/d/${id}`);
    await expect(bob.getByLabel('Document title')).toHaveValue('Fork me');

    await typeInEditor(page, 'Original line.');
    await expectSaved(page);
    await typeInEditor(bob, 'Divergent line.');
    await bob
      .getByRole('dialog')
      .getByRole('button', { name: /Save mine as a new document/ })
      .click();

    await expect(bob.getByLabel('Document title')).toHaveValue('Fork me (my copy)');
    await expect(editor(bob)).toHaveText('Divergent line.');
    await bob.goto(`/#/d/${id}`);
    await expect(editor(bob)).toHaveText('Original line.');
    await bob.context().close();
  });

  test('ownership transfer moves control and keeps the previous owner as editor', async ({ page, browser }) => {
    await signIn(page, 'alice');
    const id = await createDocument(page, 'Handover doc');
    await shareWith(page, 'bob@example.com', 'Can view');

    await page.getByRole('button', { name: 'Share', exact: true }).click();
    await page.getByRole('button', { name: 'Make owner' }).click();
    await page.getByRole('button', { name: 'Transfer ownership' }).click();
    await expect(page.getByRole('button', { name: 'People' })).toBeVisible();
    await expect(page.locator('.editor-bar .badge')).toHaveText('Can edit');

    const bob = await signInAs(browser, 'bob');
    await bob.goto(`/#/d/${id}`);
    await expect(bob.locator('.editor-bar .badge')).toHaveText('Owner');
    await expect(bob.getByRole('button', { name: 'Share', exact: true })).toBeVisible();
    await bob.context().close();
  });
});

test.describe('accessibility', () => {
  const scan = async (page) => {
    const results = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa']).analyze();
    return results.violations.map((v) => `${v.id} (${v.impact}): ${v.nodes.map((n) => n.target.join(' ')).join(', ')}`);
  };

  test('public pages have no WCAG A/AA violations', async ({ page }) => {
    await page.goto('/');
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
    expect(await scan(page)).toEqual([]);
    for (const route of ['login', 'register', 'forgot']) {
      await page.goto(`/#/${route}`);
      await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
      expect(await scan(page), route).toEqual([]);
    }
  });

  test('dashboard, editor, share dialog and settings have no WCAG A/AA violations', async ({ page }) => {
    await signIn(page, 'alice');
    await expect(page.locator('.doc-row').first()).toBeVisible();
    expect(await scan(page), 'dashboard').toEqual([]);

    await page.goto('/#/d/welcome');
    await expect(editor(page)).toBeVisible();
    expect(await scan(page), 'editor').toEqual([]);

    await page.getByRole('button', { name: 'History' }).click();
    await expect(page.locator('.panel-list li').first()).toBeVisible();
    expect(await scan(page), 'history panel').toEqual([]);

    await page.getByRole('button', { name: 'Share', exact: true }).click();
    await expect(page.getByRole('dialog')).toBeVisible();
    expect(await scan(page), 'share dialog').toEqual([]);
    await page.getByRole('dialog').getByRole('button', { name: 'Done' }).click();

    await page.goto('/#/settings');
    await expect(page.getByLabel('Active sessions')).toContainText('This device');
    expect(await scan(page), 'settings').toEqual([]);
  });

  test('menus and dialogs work from the keyboard', async ({ page }) => {
    await signIn(page, 'alice');
    const trigger = page.getByRole('button', { name: 'Actions for Welcome to Draftboard' });
    await trigger.focus();
    await page.keyboard.press('Enter');
    await expect(page.getByRole('menuitem', { name: 'Open' })).toBeFocused();
    await page.keyboard.press('ArrowDown');
    await expect(page.getByRole('menuitem', { name: 'Rename' })).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(page.getByRole('menu')).toHaveCount(0);
    await expect(trigger).toBeFocused();

    await page.keyboard.press('Enter');
    await page.getByRole('menuitem', { name: 'Rename' }).press('Enter');
    const dialog = page.getByRole('dialog', { name: 'Rename document' });
    await expect(dialog.getByLabel('Name')).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(dialog).toHaveCount(0);
  });
});

test.describe('mobile @mobile', () => {
  test('dashboard and editor work on a phone-sized screen @mobile', async ({ page }) => {
    await signIn(page, 'alice');
    const noSidewaysScroll = async () =>
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    await noSidewaysScroll();

    // The sidebar is a drawer on small screens.
    const nav = page.getByRole('navigation', { name: 'Documents' });
    await expect(nav).not.toBeInViewport();
    await page.getByRole('button', { name: 'Open navigation' }).click();
    await expect(nav).toBeInViewport();
    await nav.getByRole('link', { name: 'Shared with me' }).click();
    await expect(page.getByRole('heading', { level: 1, name: 'Shared with me' })).toBeVisible();
    await expect(nav).not.toBeInViewport();

    await page.goto('/#/d/welcome');
    await expect(editor(page)).toBeVisible();
    await noSidewaysScroll();
    await editor(page).click();
    await page.keyboard.press('Control+End');
    await page.keyboard.type(' Typed on a phone.');
    await expectSaved(page);
    await expect(page.getByRole('button', { name: 'Share', exact: true })).toBeVisible();
  });
});
