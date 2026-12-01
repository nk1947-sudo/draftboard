import { api, session } from '../api.js';
import { navigate, signOut } from '../main.js';
import { button, el, guard, icon, iconButton, initials, showMenu, toast } from '../ui.js';
import { brand } from './landing.js';

export const VIEWS = [
  { id: 'recent', label: 'Recent', icon: 'clock' },
  { id: 'all', label: 'All documents', icon: 'folder' },
  { id: 'owned', label: 'My documents', icon: 'user' },
  { id: 'shared', label: 'Shared with me', icon: 'users' },
  { id: 'starred', label: 'Starred', icon: 'star' },
  { id: 'trash', label: 'Trash', icon: 'trash' },
];

const IMPORT_TYPES = ['.txt', '.md', '.docx'];
const MAX_IMPORT_BYTES = 2 * 1024 * 1024;

export const createDocument = guard(async () => {
  const { id } = await api('/documents', { method: 'POST', body: {} });
  navigate(`#/d/${id}`);
});

/** Opens the file picker and imports the chosen file as a new document. */
export function importDocument() {
  const picker = el('input', { type: 'file', accept: IMPORT_TYPES.join(','), hidden: true });
  picker.addEventListener(
    'change',
    guard(async () => {
      const file = picker.files[0];
      picker.remove();
      if (!file) return;
      // Checked here for fast feedback. The server checks again and is the authority.
      const ext = file.name.slice(file.name.lastIndexOf('.')).toLowerCase();
      if (!IMPORT_TYPES.includes(ext))
        throw new Error(`Unsupported file type. Supported types: ${IMPORT_TYPES.join(', ')}`);
      if (file.size > MAX_IMPORT_BYTES) throw new Error('That file is larger than 2 MB.');
      const form = new FormData();
      form.append('file', file);
      const dismiss = toast(`Importing ${file.name}...`, { duration: 30_000 });
      try {
        const { id } = await api('/documents/import', { method: 'POST', body: form });
        navigate(`#/d/${id}`);
      } finally {
        dismiss();
      }
    }),
  );
  document.body.append(picker);
  picker.click();
}

/** The signed-in layout: sidebar navigation on the left, the page on the right. */
export function appShell(activeId, content) {
  const shell = el('div', { class: 'shell' });
  const closeNav = () => shell.classList.remove('nav-open');
  const userChip = el(
    'button',
    { class: 'user-chip', type: 'button', attrs: { 'aria-haspopup': 'menu', 'aria-expanded': 'false' } },
    el('span', { class: 'sr-only', text: 'Account menu' }),
    el('span', { class: 'avatar', text: initials(session.user.name) }),
    el(
      'span',
      { class: 'who' },
      el('span', { class: 'small', text: session.user.name }),
      el('span', { class: 'hint', text: session.user.email }),
    ),
  );
  userChip.addEventListener('click', () =>
    showMenu(userChip, [
      { label: 'Settings', icon: 'settings', onSelect: () => navigate('#/settings') },
      '-',
      { label: 'Sign out', icon: 'logout', onSelect: signOut },
    ]),
  );

  const sidebar = el(
    'aside',
    { class: 'sidebar', attrs: { 'aria-label': 'Sidebar' } },
    brand('#/docs'),
    el(
      'div',
      { class: 'sidebar-actions' },
      button('New document', { variant: 'primary block', iconName: 'plus', onClick: createDocument }),
      button('Import file', {
        variant: 'block',
        iconName: 'upload',
        onClick: importDocument,
        title: 'Import a .txt, .md or .docx file (up to 2 MB)',
      }),
      el('span', { class: 'hint', text: 'Import supports .txt, .md and .docx up to 2 MB.' }),
    ),
    el(
      'nav',
      { attrs: { 'aria-label': 'Documents' } },
      VIEWS.map((v) =>
        el(
          'a',
          {
            class: 'nav-link',
            href: `#/docs/${v.id}`,
            onClick: closeNav,
            attrs: { 'aria-current': v.id === activeId ? 'page' : null },
          },
          icon(v.icon),
          el('span', { text: v.label }),
        ),
      ),
    ),
    el('span', { class: 'spacer' }),
    userChip,
  );

  // Mobile: the sidebar is a drawer. Clicking the dimmed area or pressing Escape closes it.
  shell.addEventListener('click', (e) => {
    if (e.target === shell) closeNav();
  });
  shell.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') closeNav();
  });

  const menuToggle = iconButton('menu', 'Open navigation', {
    variant: 'menu-toggle',
    onClick: () => shell.classList.toggle('nav-open'),
  });
  shell.append(sidebar, el('main', { class: 'main', id: 'main' }, content(menuToggle)));
  return shell;
}
