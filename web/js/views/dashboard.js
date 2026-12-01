import { api, download } from '../api.js';
import { navigate } from '../main.js';
import {
  ROLE_LABEL,
  button,
  confirmDialog,
  el,
  fullTime,
  guard,
  icon,
  iconButton,
  menuButton,
  promptDialog,
  relativeTime,
  stateBlock,
  toast,
} from '../ui.js';
import { openShareDialog } from './share.js';
import { VIEWS, appShell, createDocument, importDocument } from './shell.js';

const PAGE_SIZE = 30;
const EMPTY = {
  recent: ['clock', 'Nothing opened yet', 'Documents you open will appear here so you can pick up where you left off.'],
  all: ['folder', 'No documents yet', 'Create your first document or import a file to get started.'],
  owned: ['user', 'You have not created any documents', 'Create a document or import a .txt, .md or .docx file.'],
  shared: [
    'users',
    'Nothing has been shared with you',
    'When someone shares a document with your email address, it will show up here.',
  ],
  starred: ['star', 'No starred documents', 'Star a document to keep it one click away.'],
  trash: ['trash', 'Trash is empty', 'Documents you delete stay here for 30 days before they are removed for good.'],
};
const EXPORTS = [
  ['docx', 'Word (.docx)'],
  ['md', 'Markdown (.md)'],
  ['html', 'Web page (.html)'],
  ['txt', 'Plain text (.txt)'],
];

export const exportItems = (id) =>
  EXPORTS.map(([format, label]) => ({
    label,
    icon: 'download',
    onSelect: () => download(`/documents/${id}/export?format=${format}`),
  }));

export function dashboardView(viewId) {
  const view = VIEWS.find((v) => v.id === viewId);
  if (!view) {
    navigate('#/docs/all');
    return null;
  }
  const state = { q: '', sort: viewId === 'recent' ? 'opened' : 'updated', items: [], total: 0 };
  const list = el('div', { attrs: { 'aria-live': 'polite' } });
  const foot = el('div', { class: 'list-foot' });

  async function load({ append = false } = {}) {
    if (!append) {
      list.replaceChildren(
        el(
          'div',
          { class: 'doc-list', attrs: { 'aria-label': 'Loading documents' } },
          Array.from({ length: 5 }, () => el('div', { class: 'skeleton' })),
        ),
      );
      foot.replaceChildren();
    }
    const query = new URLSearchParams({
      view: viewId,
      sort: state.sort,
      limit: PAGE_SIZE,
      offset: append ? state.items.length : 0,
    });
    if (state.q) query.set('q', state.q);
    let page;
    try {
      page = await api(`/documents?${query}`);
    } catch (err) {
      if (err.code === 'unauthenticated') return;
      list.replaceChildren(
        stateBlock({
          iconName: 'alert',
          title: 'Could not load documents',
          message: err.message,
          action: button('Try again', { onClick: () => load() }),
        }),
      );
      return;
    }
    state.items = append ? [...state.items, ...page.items] : page.items;
    state.total = page.total;
    render();
  }

  function render() {
    if (!state.items.length) {
      const [iconName, title, message] = state.q
        ? ['search', `No results for "${state.q}"`, 'Try a different word, or check another section.']
        : EMPTY[viewId];
      const action =
        !state.q && ['all', 'owned', 'recent'].includes(viewId)
          ? el(
              'div',
              { class: 'row wrap' },
              button('New document', { variant: 'primary', iconName: 'plus', onClick: createDocument }),
              button('Import file', { iconName: 'upload', onClick: importDocument }),
            )
          : null;
      list.replaceChildren(stateBlock({ iconName, title, message, action }));
      foot.replaceChildren();
      return;
    }
    list.replaceChildren(
      el(
        'div',
        { class: 'doc-list-head', attrs: { 'aria-hidden': 'true' } },
        el('span'),
        el('span', { text: 'Name' }),
        el('span', { class: 'col-owner', text: 'Owner' }),
        el('span', { class: 'col-role', text: 'Access' }),
        el('span', { class: 'col-modified', text: viewId === 'trash' ? 'Deleted' : 'Last modified' }),
        el('span'),
      ),
      el('ul', { class: 'doc-list' }, state.items.map(row)),
    );
    foot.replaceChildren(
      el('span', { text: `Showing ${state.items.length} of ${state.total}` }),
      ...(state.items.length < state.total ? [button('Load more', { onClick: () => load({ append: true }) })] : []),
    );
  }

  function row(doc) {
    const trashed = viewId === 'trash';
    const star = iconButton('star', doc.starred ? 'Remove star' : 'Add star', {
      attrs: { 'aria-pressed': String(doc.starred) },
      onClick: guard(async () => {
        const { starred } = await api(`/documents/${doc.id}/star`, { method: 'PUT', body: { starred: !doc.starred } });
        doc.starred = starred;
        if (viewId === 'starred' && !starred) return load();
        render();
      }),
    });
    star.firstChild.classList.toggle('filled', doc.starred);
    if (trashed) star.style.visibility = 'hidden';

    const title = trashed
      ? el('span', { class: 'doc-title', text: doc.title })
      : el('a', { class: 'doc-title', href: `#/d/${doc.id}`, text: doc.title });
    const when = trashed ? doc.deletedAt : doc.updatedAt;
    return el(
      'li',
      { class: 'doc-row' },
      star,
      el('div', {}, title, el('span', { class: 'doc-snippet', text: doc.snippet || 'Empty document' })),
      el('span', { class: 'doc-cell col-owner', text: doc.role === 'owner' ? 'You' : doc.ownerName }),
      el('span', { class: 'col-role' }, el('span', { class: `badge ${doc.role}`, text: ROLE_LABEL[doc.role] })),
      el('span', {
        class: 'doc-cell col-modified',
        title: fullTime(when),
        text: trashed
          ? relativeTime(when)
          : `${relativeTime(when)}${doc.updatedByName ? ` by ${doc.updatedByName.split(' ')[0]}` : ''}`,
      }),
      menuButton('more', `Actions for ${doc.title}`, () => (trashed ? trashMenu(doc) : rowMenu(doc))),
    );
  }

  function rowMenu(doc) {
    const canEdit = doc.role !== 'viewer';
    const owner = doc.role === 'owner';
    return [
      { label: 'Open', icon: 'file', onSelect: () => navigate(`#/d/${doc.id}`) },
      canEdit && {
        label: 'Rename',
        icon: 'edit',
        onSelect: async () => {
          const title = await promptDialog({ title: 'Rename document', label: 'Name', value: doc.title });
          if (!title || title === doc.title) return;
          await api(`/documents/${doc.id}`, { method: 'PATCH', body: { title } });
          load();
        },
      },
      {
        label: 'Make a copy',
        icon: 'copy',
        onSelect: async () => {
          await api(`/documents/${doc.id}/duplicate`, { method: 'POST' });
          toast('Copy created in My documents.');
          load();
        },
      },
      {
        label: owner ? 'Share' : 'See who has access',
        icon: 'share',
        onSelect: () => openShareDialog(doc.id).then(() => load()),
      },
      '-',
      { heading: 'Export as' },
      ...exportItems(doc.id),
      '-',
      owner
        ? {
            label: 'Move to trash',
            icon: 'trash',
            danger: true,
            onSelect: async () => {
              await api(`/documents/${doc.id}`, { method: 'DELETE' });
              toast(`"${doc.title}" moved to trash.`, {
                action: {
                  label: 'Undo',
                  onClick: guard(async () => (await api(`/documents/${doc.id}/restore`, { method: 'POST' }), load())),
                },
              });
              load();
            },
          }
        : {
            label: 'Remove from my documents',
            icon: 'close',
            danger: true,
            onSelect: async () => {
              const ok = await confirmDialog({
                title: 'Remove this document?',
                message: `You will lose access to "${doc.title}". The owner can share it with you again.`,
                confirmLabel: 'Remove',
                danger: true,
              });
              if (!ok) return;
              await api(`/documents/${doc.id}/shares/me`, { method: 'DELETE' });
              load();
            },
          },
    ];
  }

  function trashMenu(doc) {
    return [
      {
        label: 'Restore',
        icon: 'restore',
        onSelect: async () => {
          await api(`/documents/${doc.id}/restore`, { method: 'POST' });
          toast(`"${doc.title}" restored.`);
          load();
        },
      },
      {
        label: 'Delete forever',
        icon: 'trash',
        danger: true,
        onSelect: async () => {
          const ok = await confirmDialog({
            title: 'Delete forever?',
            message: `"${doc.title}", its version history and its sharing settings will be permanently deleted. This cannot be undone.`,
            confirmLabel: 'Delete forever',
            danger: true,
          });
          if (!ok) return;
          await api(`/documents/${doc.id}/permanent`, { method: 'DELETE' });
          load();
        },
      },
    ];
  }

  let searchTimer;
  const search = el('input', {
    class: 'input',
    type: 'search',
    placeholder: 'Search titles and text',
    attrs: { 'aria-label': 'Search documents' },
    onInput: (e) => {
      clearTimeout(searchTimer);
      searchTimer = setTimeout(() => {
        state.q = e.target.value.trim();
        load();
      }, 250);
    },
  });
  const sort = el(
    'select',
    {
      class: 'input',
      attrs: { 'aria-label': 'Sort documents' },
      onChange: (e) => {
        state.sort = e.target.value;
        load();
      },
    },
    viewId === 'recent' && new Option('Last opened', 'opened'),
    new Option('Last modified', 'updated'),
    new Option('Name', 'title'),
    new Option('Date created', 'created'),
  );
  sort.style.width = 'auto';

  const node = appShell(viewId, (menuToggle) => [
    el(
      'header',
      { class: 'page-head' },
      menuToggle,
      el('h1', { text: view.label }),
      el('div', { class: 'search' }, icon('search'), search),
      sort,
    ),
    el('div', { class: 'page-body' }, list, foot),
  ]);
  load();
  return { node, title: view.label };
}
