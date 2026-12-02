/* global Quill */
import { api, session } from '../api.js';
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
  initials,
  menuButton,
  openDialog,
  relativeTime,
  stateBlock,
  toast,
} from '../ui.js';
import { loadCollab, startLiveSession } from '../collab.js';
import { exportItems } from './dashboard.js';
import { openShareDialog } from './share.js';

const SAVE_DELAY_MS = 1000;
const TOOLBAR = [
  [{ header: [1, 2, 3, false] }],
  ['bold', 'italic', 'underline', 'strike'],
  [{ list: 'ordered' }, { list: 'bullet' }, { indent: '-1' }, { indent: '+1' }],
  ['blockquote', 'code-block', 'link'],
  ['clean'],
];
// Quill ignores anything outside this list when converting HTML, so stored or pasted content
// cannot introduce images, video, colours or fonts even if the server allowlist were bypassed.
const FORMATS = [
  'header',
  'bold',
  'italic',
  'underline',
  'strike',
  'list',
  'indent',
  'blockquote',
  'code-block',
  'link',
];
const ACTIVITY_TEXT = {
  created: () => 'created the document',
  imported: (d) => `imported the document from ${d?.filename || 'a file'}`,
  duplicated: (d) => `created this copy of "${d?.from}"`,
  renamed: (d) => `renamed it from "${d?.from}" to "${d?.to}"`,
  shared: (d) => `shared it with ${d?.name} (${d?.role})`,
  invited: (d) => `invited ${d?.email} (${d?.role})`,
  invite_revoked: (d) => `revoked the invitation for ${d?.email}`,
  role_changed: (d) => `changed ${d?.name} from ${d?.from} to ${d?.to}`,
  access_revoked: (d) => `removed ${d?.name || 'a collaborator'}`,
  left: () => 'left the document',
  trashed: () => 'moved it to trash',
  restored: () => 'restored it from trash',
  version_restored: () => 'restored an earlier version',
  ownership_transferred: (d) => `transferred ownership to ${d?.to}`,
};

function notFoundView() {
  const node = el(
    'main',
    { id: 'main', class: 'auth' },
    stateBlock({
      iconName: 'lock',
      title: 'Document not found',
      message:
        'It may have been deleted, or you may not have access to it. Ask the owner to share it with your email address.',
      action: el('a', { class: 'btn primary', href: '#/docs', text: 'Back to documents' }),
    }),
  );
  return { node, title: 'Not found' };
}

export async function editorView(docId) {
  let doc;
  try {
    doc = await api(`/documents/${docId}`);
  } catch (err) {
    if (err.status === 404 || err.status === 400) return notFoundView();
    throw err;
  }

  const path = `/documents/${docId}`;
  const draftKey = `draftboard:draft:${session.user.id}:${docId}`;
  const canEdit = doc.role !== 'viewer';
  const isOwner = doc.role === 'owner';
  let baseVersion = doc.version; // the server version our local content is based on
  let dirty = false;
  let saving = null; // the in-flight save promise, if any
  let conflict = null; // details of an unresolved 409
  let blocked = false; // true once the server says we can no longer write here
  let preview = null; // { delta } while an old version is on screen
  let saveTimer;
  let draftTimer;

  let live = null; // the live co-editing session, when enabled and connected

  // ---------- editor ----------
  // Live co-editing libraries are loaded only when the server has it enabled. If they cannot be
  // loaded, the editor works exactly as it does without them.
  const collabLib = await loadCollab().catch(() => null);
  const editorHost = el('div');
  const paper = el('div', { class: 'paper' }, editorHost);
  const quill = new Quill(editorHost, {
    theme: 'snow',
    placeholder: canEdit ? 'Start writing...' : '',
    readOnly: !canEdit,
    formats: FORMATS,
    modules: { toolbar: canEdit ? TOOLBAR : false, ...(collabLib ? { cursors: true } : {}) },
  });
  // Stored HTML goes through Quill's own converter, so only formats Quill knows can ever render.
  const load = (html) => {
    quill.setContents(quill.clipboard.convert({ html }), 'silent');
    quill.history.clear();
  };
  load(doc.content);
  quill.root.setAttribute('aria-label', 'Document content');
  // Quill renders the heading dropdown as an unlabeled button. Give it and its options names.
  paper.querySelector('.ql-header .ql-picker-label')?.setAttribute('aria-label', 'Text style');
  paper.querySelectorAll('.ql-header .ql-picker-item').forEach((item) => {
    const level = item.getAttribute('data-value');
    item.setAttribute('aria-label', level ? `Heading ${level}` : 'Normal text');
  });

  // ---------- header ----------
  const status = el('span', { class: 'save-status', attrs: { role: 'status', 'aria-live': 'polite' } });
  const setStatus = (text, state = '') => {
    status.className = `save-status ${state}`;
    status.replaceChildren(state === 'saved' ? icon('check') : '', text);
  };
  setStatus(canEdit ? 'All changes saved' : 'Read only', canEdit ? 'saved' : '');

  const title = el('input', {
    class: 'title-input',
    type: 'text',
    value: doc.title,
    maxLength: 200,
    disabled: !canEdit,
    attrs: { 'aria-label': 'Document title' },
    onChange: guard(async (e) => {
      try {
        const saved = await api(path, { method: 'PATCH', body: { title: e.target.value } });
        doc.title = saved.title;
        document.title = `${doc.title} · Draftboard`;
      } finally {
        e.target.value = doc.title; // shows the trimmed title, or the old one if the rename failed
      }
    }),
    onKeydown: (e) => {
      if (e.key === 'Enter') {
        e.preventDefault(); // otherwise the same keystroke also lands in the document as a new line
        quill.focus();
      }
    },
  });

  // Who else has this document open right now (live co-editing only).
  const livePeople = el('div', {
    class: 'live-people',
    hidden: true,
    attrs: { role: 'status', 'aria-live': 'polite' },
  });
  const renderLivePeople = (people) => {
    livePeople.hidden = !live && people.length === 0;
    livePeople.replaceChildren(
      el('span', { class: 'live-dot', attrs: { 'aria-hidden': 'true' } }),
      el('span', { class: 'small', text: people.length ? `Live · ${people.length} here` : 'Live' }),
      ...people
        .slice(0, 4)
        .map((p) =>
          el('span', {
            class: 'avatar',
            text: initials(p.name),
            title: `${p.name} is here`,
            style: `background:${p.color};color:#fff`,
          }),
        ),
    );
    livePeople.setAttribute(
      'aria-label',
      people.length ? `Editing live with ${people.map((p) => p.name).join(', ')}` : 'Live editing connected',
    );
  };

  const avatars = el('div', { class: 'avatars hide-sm' });
  const renderAvatars = () => {
    const shown = doc.collaborators.slice(0, 4);
    avatars.replaceChildren(
      ...shown.map((p) =>
        el('span', { class: 'avatar', text: initials(p.name), title: `${p.name} (${ROLE_LABEL[p.role]})` }),
      ),
      ...(doc.collaborators.length > 4
        ? [el('span', { class: 'avatar', text: `+${doc.collaborators.length - 4}` })]
        : []),
    );
    avatars.setAttribute(
      'aria-label',
      `${doc.collaborators.length} ${doc.collaborators.length === 1 ? 'person has' : 'people have'} access`,
    );
  };
  renderAvatars();

  const star = iconButton('star', 'Star this document', {
    attrs: { 'aria-pressed': String(doc.starred) },
    onClick: guard(async () => {
      const { starred } = await api(`${path}/star`, { method: 'PUT', body: { starred: !doc.starred } });
      doc.starred = starred;
      renderStar();
    }),
  });
  const renderStar = () => {
    star.setAttribute('aria-pressed', String(doc.starred));
    star.setAttribute('aria-label', doc.starred ? 'Remove star' : 'Star this document');
    star.firstChild.classList.toggle('filled', doc.starred);
  };
  renderStar();

  const shareButton = button(isOwner ? 'Share' : 'People', {
    variant: isOwner ? 'primary' : '',
    iconName: isOwner ? 'share' : 'users',
    onClick: guard(async () => {
      const result = await openShareDialog(docId);
      if (result?.left) return navigate('#/docs');
      if (result?.transferred) return navigate(location.hash); // role changed: rebuild the view
      doc = { ...doc, ...(await api(path)), content: doc.content };
      renderAvatars();
    }),
  });

  const exportMenu = menuButton('download', 'Export', () => [
    { heading: 'Export as' },
    ...exportItems(docId).map((item) => ({ ...item, onSelect: async () => (await flush(), item.onSelect()) })),
    '-',
    { label: 'Print / Save as PDF', icon: 'printer', onSelect: () => window.print() },
  ]);

  const moreMenu = menuButton('more', 'More actions', () => [
    {
      label: 'Make a copy',
      icon: 'copy',
      onSelect: async () => {
        await flush();
        const { id } = await api(`${path}/duplicate`, { method: 'POST' });
        toast('Copy created.', { action: { label: 'Open', onClick: () => navigate(`#/d/${id}`) } });
      },
    },
    isOwner && '-',
    isOwner && {
      label: 'Move to trash',
      icon: 'trash',
      danger: true,
      onSelect: async () => {
        const ok = await confirmDialog({
          title: 'Move to trash?',
          message: `"${doc.title}" will be removed for everyone it is shared with. You can restore it from Trash for 30 days.`,
          confirmLabel: 'Move to trash',
          danger: true,
        });
        if (!ok) return;
        await flush();
        await api(path, { method: 'DELETE' });
        navigate('#/docs');
      },
    },
  ]);

  // ---------- banners ----------
  const banner = el('div', { hidden: true });
  const showBanner = (kind, ...children) => {
    banner.className = `banner ${kind}`;
    banner.replaceChildren(...children);
    banner.hidden = false;
  };
  const hideBanner = () => {
    banner.hidden = true;
    if (!canEdit) viewerBanner();
  };
  const viewerBanner = () =>
    showBanner(
      'info',
      icon('eye'),
      el('span', { text: `You have view-only access. Ask ${doc.owner.name} if you need to edit.` }),
    );
  if (!canEdit) viewerBanner();

  // ---------- saving ----------
  const hasUnsavedChanges = () => dirty && !blocked;

  function onEdit() {
    dirty = true;
    setStatus('Unsaved changes');
    clearTimeout(saveTimer);
    saveTimer = setTimeout(save, SAVE_DELAY_MS);
    // A local draft survives a crash, a closed tab or a lost connection, and is offered back on return.
    clearTimeout(draftTimer);
    draftTimer = setTimeout(() => {
      try {
        localStorage.setItem(draftKey, JSON.stringify({ content: quill.root.innerHTML, baseVersion, at: Date.now() }));
      } catch {
        // Storage full or disabled: autosave to the server still runs.
      }
    }, 300);
  }

  function clearDraft() {
    clearTimeout(draftTimer);
    localStorage.removeItem(draftKey);
  }

  async function save({ keepalive = false } = {}) {
    clearTimeout(saveTimer);
    if (!dirty || conflict || blocked || preview) return;
    if (saving) {
      await saving;
      return save();
    }
    dirty = false;
    setStatus('Saving...');
    const content = quill.root.innerHTML;
    saving = api(path, { method: 'PATCH', body: { content, version: baseVersion }, keepalive })
      .then((saved) => {
        baseVersion = saved.version;
        doc.content = content;
        if (!dirty) {
          clearDraft();
          setStatus('All changes saved', 'saved');
        }
      })
      .catch((err) => {
        dirty = true;
        if (err.code === 'version_conflict' && live) {
          // Live: everyone's edits are already merged into this editor, so the newest save
          // simply becomes the base and this content is saved on top of it.
          baseVersion = err.details.version;
          saveTimer = setTimeout(save, 0);
        } else if (err.code === 'version_conflict') {
          conflict = err.details;
          setStatus('Not saved: newer version exists', 'error');
          showBanner(
            '',
            icon('alert'),
            el('span', { text: 'Someone else saved a newer version. Your latest changes are not saved yet.' }),
            button('Resolve', { onClick: resolveConflict }),
          );
          resolveConflict();
        } else if (err.status === 403 || err.status === 404) {
          // Access was reduced or removed while the document was open.
          blocked = true;
          quill.enable(false);
          setStatus('Not saved', 'error');
          showBanner(
            '',
            icon('lock'),
            el('span', {
              text: 'You can no longer edit this document. Your unsaved text is still on screen so you can copy it.',
            }),
          );
        } else if (err.status === 0 || err.status === 429 || err.status >= 500) {
          // Temporary problems: offline, rate limited, server error. Try again shortly.
          setStatus(`Not saved. Retrying... (${err.message})`, 'error');
          saveTimer = setTimeout(save, 5000);
        } else if (err.code !== 'unauthenticated') {
          // The server rejected this content (too large, invalid). Retrying would fail the same way.
          // The text stays on screen and in the local draft; the next edit tries again.
          setStatus(`Not saved: ${err.message}`, 'error');
        }
      })
      .finally(() => {
        saving = null;
      });
    return saving;
  }

  /** Saves pending changes now and waits for the result. Used before leaving, exporting or previewing. */
  async function flush() {
    if (dirty) await save();
    else if (saving) await saving;
  }

  let conflictDialogOpen = false;
  async function resolveConflict() {
    if (!conflict || conflictDialogOpen) return;
    conflictDialogOpen = true;
    const who = conflict.updatedByName || 'Someone';
    const choice = await openDialog('This document was changed elsewhere', (close) => [
      el(
        'div',
        { class: 'dialog-body' },
        el('p', {
          text: `${who} saved a newer version ${relativeTime(conflict.updatedAt)}. Your latest changes have not been saved. Choose what to do with them.`,
        }),
        el(
          'div',
          { class: 'choice' },
          el(
            'button',
            { class: 'btn', type: 'button', onClick: () => close('mine') },
            el(
              'span',
              {},
              'Keep my version',
              el('small', { text: 'Replaces the newer version. It stays available in History.' }),
            ),
          ),
          el(
            'button',
            { class: 'btn', type: 'button', onClick: () => close('theirs') },
            el('span', {}, 'Use the newer version', el('small', { text: 'Discards my unsaved changes.' })),
          ),
          el(
            'button',
            { class: 'btn', type: 'button', onClick: () => close('copy') },
            el('span', {}, 'Save mine as a new document', el('small', { text: 'Keeps both. Opens my copy.' })),
          ),
        ),
      ),
    ]);
    conflictDialogOpen = false;
    if (!choice) return; // dismissed: the banner keeps a way back in

    const mine = quill.root.innerHTML;
    try {
      if (choice === 'mine') {
        const saved = await api(path, {
          method: 'PATCH',
          body: { content: mine, version: conflict.version, keepCurrentAsVersion: true },
        });
        baseVersion = saved.version;
        doc.content = mine;
      } else if (choice === 'theirs') {
        const fresh = await api(path);
        doc = fresh;
        baseVersion = fresh.version;
        load(fresh.content);
        title.value = fresh.title;
      } else {
        const { id } = await api('/documents', {
          method: 'POST',
          body: { title: `${doc.title} (my copy)`.slice(0, 200), content: mine },
        });
        conflict = null;
        dirty = false;
        clearDraft();
        return navigate(`#/d/${id}`);
      }
      conflict = null;
      dirty = false;
      clearDraft();
      hideBanner();
      setStatus('All changes saved', 'saved');
      if (panel) refreshPanel();
    } catch (err) {
      if (err.code === 'version_conflict') {
        conflict = err.details; // it moved again while the dialog was open
        return resolveConflict();
      }
      toast(err.message, { type: 'error' });
    }
  }

  if (canEdit) {
    quill.on('text-change', (delta, old, source) => {
      if (source === 'user') onEdit();
    });
    // Ctrl/Cmd+S saves immediately instead of opening the browser's "save page" dialog.
    paper.addEventListener('keydown', (e) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
        e.preventDefault();
        save();
      }
    });
  }

  // ---------- draft recovery ----------
  function offerDraft() {
    let draft;
    try {
      draft = JSON.parse(localStorage.getItem(draftKey));
    } catch {
      draft = null;
    }
    if (!draft?.content || !canEdit) return clearDraft();
    const probe = quill.clipboard.convert({ html: draft.content });
    if (JSON.stringify(probe.ops) === JSON.stringify(quill.getContents().ops)) return clearDraft();
    showBanner(
      'info',
      icon('restore'),
      el('span', {
        text: `Unsaved changes from ${relativeTime(new Date(draft.at).toISOString())} were found in this browser.`,
      }),
      button('Restore them', {
        onClick: () => {
          quill.setContents(probe, 'silent');
          baseVersion = draft.baseVersion; // if the document moved on since, the save reports a conflict
          hideBanner();
          onEdit();
        },
      }),
      button('Discard', {
        variant: 'ghost',
        onClick: () => {
          clearDraft();
          hideBanner();
        },
      }),
    );
  }
  // ---------- live co-editing ----------
  if (collabLib) {
    live = await startLiveSession({ docId, quill, onPeers: renderLivePeople }).catch(() => null);
    if (live) {
      renderLivePeople([]);
      clearDraft(); // the shared live text replaces the per-browser draft
    }
  }
  if (!live) offerDraft();

  // ---------- history panel ----------
  let panel = null;
  let panelTab = 'versions';
  const body = el('div', { class: 'editor-body' }, el('div', { class: 'paper-wrap' }, paper));

  async function refreshPanel() {
    if (!panel) return;
    const listEl = panel.querySelector('.panel-list');
    listEl.replaceChildren(el('li', { class: 'activity muted', text: 'Loading...' }));
    try {
      if (panelTab === 'versions') {
        const { versions } = await api(`${path}/versions`);
        listEl.replaceChildren(
          ...versions.map((v, i) =>
            el(
              'li',
              {},
              el(
                'button',
                {
                  type: 'button',
                  onClick: guard(() => previewVersion(v)),
                  attrs: { 'aria-current': preview?.id === v.id ? 'true' : null },
                },
                el('strong', { class: 'small', text: fullTime(v.savedAt) }),
                el('span', {
                  class: 'small muted',
                  text: `${v.authorName || 'Former member'}${v.label ? ` · ${v.label}` : ''}${i === 0 ? ' · Current' : ''}`,
                }),
              ),
            ),
          ),
        );
      } else {
        const { activity } = await api(`${path}/activity`);
        listEl.replaceChildren(
          ...activity.map((a) =>
            el(
              'li',
              { class: 'activity' },
              el('span', {
                text: `${a.actorName || 'Former member'} ${(ACTIVITY_TEXT[a.action] || (() => a.action))(a.detail)}`,
              }),
              el('span', { class: 'hint', text: fullTime(a.createdAt) }),
            ),
          ),
        );
      }
    } catch (err) {
      listEl.replaceChildren(el('li', { class: 'activity form-error', text: err.message }));
    }
  }

  function togglePanel() {
    if (panel) {
      panel.remove();
      panel = null;
      body.classList.remove('with-panel');
      historyButton?.setAttribute('aria-expanded', 'false');
      return;
    }
    const tab = (id, label) =>
      el('button', {
        class: 'tab',
        type: 'button',
        text: label,
        attrs: { role: 'tab', 'aria-selected': String(panelTab === id) },
        onClick: () => {
          panelTab = id;
          panel
            .querySelectorAll('.tab')
            .forEach((t) => t.setAttribute('aria-selected', String(t.textContent === label)));
          refreshPanel();
        },
      });
    panel = el(
      'aside',
      { class: 'panel', attrs: { 'aria-label': 'Version history and activity' } },
      el(
        'div',
        { class: 'panel-head' },
        el('h2', { text: 'History' }),
        iconButton('close', 'Close history', { onClick: togglePanel }),
      ),
      el(
        'div',
        { class: 'tabs', attrs: { role: 'tablist' } },
        tab('versions', 'Versions'),
        tab('activity', 'Activity'),
      ),
      el('ul', { class: 'panel-list' }),
    );
    body.append(panel);
    body.classList.add('with-panel');
    historyButton?.setAttribute('aria-expanded', 'true');
    refreshPanel();
  }

  async function previewVersion(v) {
    await flush();
    if (conflict || blocked) return toast('Resolve the unsaved changes first.', { type: 'error' });
    const version = await api(`${path}/versions/${v.id}`);
    if (!preview) preview = { delta: quill.getContents() };
    preview.id = v.id;
    live?.pause(); // show the old version without sending it to anyone
    quill.setContents(quill.clipboard.convert({ html: version.content }), 'silent');
    quill.enable(false);
    showBanner(
      'info',
      icon('history'),
      el('span', {
        text: `Viewing the version from ${fullTime(version.savedAt)} by ${version.authorName || 'a former member'}.`,
      }),
      button('Restore this version', {
        variant: 'primary',
        onClick: guard(async () => {
          const restored = await api(`${path}/versions/${v.id}/restore`, { method: 'POST' });
          doc = { ...doc, ...restored, collaborators: doc.collaborators };
          baseVersion = restored.version;
          preview = null;
          load(restored.content);
          live?.replaceWith(quill.getContents()); // everyone in the document sees the restore
          quill.enable(canEdit);
          hideBanner();
          setStatus('All changes saved', 'saved');
          toast('Version restored. The previous state is still in History.');
          refreshPanel();
        }),
      }),
      button('Back to current', { onClick: exitPreview }),
    );
    refreshPanel();
  }

  function exitPreview() {
    if (!preview) return;
    quill.setContents(preview.delta, 'silent');
    preview = null;
    live?.resume();
    quill.enable(canEdit);
    hideBanner();
    refreshPanel();
  }

  const historyButton = canEdit
    ? button('History', {
        iconName: 'history',
        variant: 'ghost',
        onClick: togglePanel,
        attrs: { 'aria-expanded': 'false' },
      })
    : null;

  // Save when the tab is hidden or closed, while the page can still send a request.
  const onHidden = () => {
    if (document.visibilityState === 'hidden' && hasUnsavedChanges() && !conflict) save({ keepalive: true });
  };
  document.addEventListener('visibilitychange', onHidden);

  const node = el(
    'div',
    { class: 'editor-page' },
    el(
      'header',
      { class: 'editor-bar' },
      el(
        'a',
        {
          class: 'btn ghost icon-only',
          href: '#/docs',
          title: 'Back to documents',
          attrs: { 'aria-label': 'Back to documents' },
        },
        icon('back'),
      ),
      title,
      status,
      el('span', { class: `badge ${doc.role} hide-sm`, text: ROLE_LABEL[doc.role] }),
      livePeople,
      avatars,
      star,
      historyButton,
      exportMenu,
      shareButton,
      moreMenu,
    ),
    banner,
    el('main', { id: 'main' }, body),
  );

  return {
    node,
    title: doc.title,
    keepFocus: true,
    hasUnsavedChanges,
    async leave() {
      if (preview) exitPreview();
      await flush();
      live?.stop();
      document.removeEventListener('visibilitychange', onHidden);
      clearTimeout(saveTimer);
      return true;
    },
  };
}
