/* Draftboard client. Plain JS, no build step. The server is the authority on access and
   content safety; checks here only exist to give faster feedback. */

const $ = (sel) => document.querySelector(sel);
const ROLE_LABEL = { owner: 'Owner', editor: 'Can edit', viewer: 'View only' };
const IMPORT_TYPES = ['.txt', '.md', '.docx'];
const MAX_IMPORT_BYTES = 2 * 1024 * 1024;

let me = null; // signed-in user
let doc = null; // document open in the editor
let quill = null;
let dirty = false;
let saving = false;
let conflicted = false;
let saveTimer = null;

// ---------- helpers ----------

function el(tag, props = {}, ...children) {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...children);
  return node;
}

function show(view) {
  for (const id of ['login', 'list', 'editor']) $('#' + id).hidden = id !== view;
}

let toastTimer;
function toast(message) {
  const t = $('#toast');
  t.textContent = message;
  t.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => (t.hidden = true), 4000);
}

async function api(path, { method = 'GET', body } = {}) {
  const isForm = body instanceof FormData;
  let res;
  try {
    res = await fetch('/api' + path, {
      method,
      headers: body && !isForm ? { 'Content-Type': 'application/json' } : undefined,
      body: isForm ? body : body && JSON.stringify(body),
    });
  } catch {
    throw new Error('Could not reach the server. Check your connection.');
  }
  const data = await res.json().catch(() => ({}));
  if (res.status === 401 && path !== '/login') {
    me = null;
    show('login');
  }
  if (!res.ok) {
    throw Object.assign(new Error(data.error || `Request failed (${res.status})`), { status: res.status, data });
  }
  return data;
}

// Wraps event handlers so a failed request shows a message instead of failing silently.
const act = (fn) => async (event) => {
  try {
    await fn(event);
  } catch (err) {
    if (err.status !== 401) toast(err.message);
  }
};

const formatTime = (iso) =>
  new Date(iso).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });

// ---------- routing ----------

async function route() {
  if (!me) return show('login');
  await flushSave();
  const match = location.hash.match(/^#\/d\/([\w-]+)$/);
  try {
    if (match) await openDoc(match[1]);
    else await showList();
  } catch (err) {
    if (err.status === 401) return;
    toast(err.message);
    if (match) location.hash = '';
  }
}
window.addEventListener('hashchange', route);
window.addEventListener('beforeunload', (e) => {
  if (dirty) e.preventDefault();
});

// ---------- sign in ----------

async function signIn(email, password) {
  const error = $('#login-error');
  error.hidden = true;
  try {
    me = await api('/login', { method: 'POST', body: { email, password } });
    $('#login-form').reset();
    await afterSignIn();
  } catch (err) {
    error.textContent = err.message;
    error.hidden = false;
  }
}

async function afterSignIn() {
  $('#whoami').textContent = `${me.name} (${me.email})`;
  const users = await api('/users');
  $('#user-emails').replaceChildren(...users.map((u) => el('option', { value: u.email, label: u.name })));
  await route();
}

$('#login-form').addEventListener('submit', (e) => {
  e.preventDefault();
  signIn($('#email').value, $('#password').value);
});
for (const btn of document.querySelectorAll('[data-demo]')) {
  btn.addEventListener('click', () => signIn(btn.dataset.demo, 'docs-demo-2026'));
}
$('#logout').addEventListener(
  'click',
  act(async () => {
    await api('/logout', { method: 'POST' });
    me = null;
    location.hash = '';
    show('login');
  }),
);

// ---------- document list ----------

async function showList() {
  doc = null;
  document.title = 'Draftboard';
  const { owned, shared } = await api('/documents');
  renderDocs($('#owned'), owned, 'No documents yet. Create one or import a file.');
  renderDocs($('#shared'), shared, 'Nothing has been shared with you yet.');
  show('list');
}

function renderDocs(ul, docs, emptyText) {
  ul.replaceChildren(
    ...(docs.length ? docs.map(docItem) : [el('li', { className: 'empty muted', textContent: emptyText })]),
  );
}

function docItem(d) {
  const owned = d.role === 'owner';
  const sharing = owned
    ? d.share_count
      ? `Shared with ${d.share_count} ${d.share_count === 1 ? 'person' : 'people'}`
      : 'Private'
    : `Owner: ${d.owner_name}`;
  const li = el(
    'li',
    {},
    el(
      'div',
      { className: 'doc-main' },
      el('a', { href: `#/d/${d.id}`, className: 'doc-title', textContent: d.title }),
      el('span', { className: 'muted', textContent: `${sharing} · Updated ${formatTime(d.updated_at)}` }),
    ),
    el('span', { className: `badge ${d.role}`, textContent: ROLE_LABEL[d.role] }),
  );
  if (owned) {
    li.append(
      el('button', {
        type: 'button',
        className: 'danger',
        textContent: 'Delete',
        onclick: act(async () => {
          if (!confirm(`Delete "${d.title}"? This cannot be undone.`)) return;
          await api(`/documents/${d.id}`, { method: 'DELETE' });
          await showList();
        }),
      }),
    );
  }
  return li;
}

$('#new-doc').addEventListener(
  'click',
  act(async () => {
    const { id } = await api('/documents', { method: 'POST', body: {} });
    location.hash = `#/d/${id}`;
  }),
);

$('#import-btn').addEventListener('click', () => $('#import-file').click());
$('#import-file').addEventListener(
  'change',
  act(async (e) => {
    const file = e.target.files[0];
    e.target.value = '';
    if (!file) return;
    const ext = file.name.slice(file.name.lastIndexOf('.')).toLowerCase();
    if (!IMPORT_TYPES.includes(ext)) throw new Error(`Unsupported file type. Supported types: ${IMPORT_TYPES.join(', ')}`);
    if (file.size > MAX_IMPORT_BYTES) throw new Error('File is larger than 2 MB');
    const form = new FormData();
    form.append('file', file);
    const { id } = await api('/documents/import', { method: 'POST', body: form });
    location.hash = `#/d/${id}`;
  }),
);

// ---------- editor ----------

function initQuill() {
  if (quill) return;
  quill = new Quill('#quill', {
    theme: 'snow',
    placeholder: 'Start writing...',
    modules: {
      toolbar: [
        [{ header: [1, 2, 3, false] }],
        ['bold', 'italic', 'underline', 'strike'],
        [{ list: 'ordered' }, { list: 'bullet' }],
        ['blockquote', 'link'],
        ['clean'],
      ],
    },
  });
  quill.on('text-change', (delta, old, source) => {
    if (source === 'user') scheduleSave();
  });
}

function setStatus(text) {
  $('#status').textContent = text;
}

async function openDoc(id) {
  const loaded = await api(`/documents/${id}`);
  initQuill();
  doc = loaded;
  const canEdit = doc.role !== 'viewer';
  // Stored HTML goes through Quill's own converter, so only formats Quill knows can render.
  quill.setContents(quill.clipboard.convert({ html: doc.content }), 'silent');
  quill.history.clear();
  quill.enable(canEdit);
  $('.ql-toolbar').hidden = !canEdit;
  $('#title').value = doc.title;
  $('#title').disabled = !canEdit;
  $('#role').textContent = doc.role === 'owner' ? 'Owner' : `${ROLE_LABEL[doc.role]} · Owner: ${doc.owner_name}`;
  $('#role').className = `badge ${doc.role}`;
  $('#share-btn').hidden = doc.role !== 'owner';
  $('#conflict').hidden = true;
  conflicted = false;
  dirty = false;
  setStatus(canEdit ? 'All changes saved' : 'Read only');
  document.title = `${doc.title} · Draftboard`;
  show('editor');
}

function scheduleSave() {
  dirty = true;
  setStatus('Unsaved changes');
  clearTimeout(saveTimer);
  saveTimer = setTimeout(save, 800);
}

async function save() {
  clearTimeout(saveTimer);
  if (!doc || !dirty || conflicted) return;
  if (saving) {
    saveTimer = setTimeout(save, 300);
    return;
  }
  saving = true;
  dirty = false;
  setStatus('Saving...');
  const target = doc;
  try {
    const saved = await api(`/documents/${target.id}`, {
      method: 'PATCH',
      body: { content: quill.root.innerHTML, version: target.version },
    });
    target.version = saved.version;
    if (!dirty) setStatus('All changes saved');
  } catch (err) {
    dirty = true;
    if (err.status === 409) {
      // Someone else saved first. Stop autosaving so we never overwrite their work.
      conflicted = true;
      $('#conflict').hidden = false;
      setStatus('Not saved');
    } else if (err.status !== 401) {
      setStatus(`Not saved: ${err.message} Retrying...`);
      saveTimer = setTimeout(save, 5000);
    }
  } finally {
    saving = false;
  }
}

// Called before leaving the editor so the last keystrokes are not lost.
async function flushSave() {
  while (saving) await new Promise((r) => setTimeout(r, 50));
  if (doc && dirty && !conflicted) await save();
  if (conflicted) dirty = false;
}

$('#title').addEventListener(
  'change',
  act(async (e) => {
    try {
      const saved = await api(`/documents/${doc.id}`, { method: 'PATCH', body: { title: e.target.value } });
      doc.title = saved.title;
      document.title = `${doc.title} · Draftboard`;
    } finally {
      e.target.value = doc.title; // shows the trimmed title, or restores the old one on failure
    }
  }),
);

$('#reload-doc').addEventListener(
  'click',
  act(() => openDoc(doc.id)),
);

// ---------- sharing ----------

function renderShares() {
  $('#share-list').replaceChildren(
    el('li', {}, el('span', { textContent: `${me.name} (you)` }), el('span', { className: 'badge owner', textContent: 'Owner' })),
    ...doc.shares.map((s) => {
      const role = el('select', { ariaLabel: `Access level for ${s.name}` }, new Option('Can view', 'viewer'), new Option('Can edit', 'editor'));
      role.value = s.role;
      role.onchange = act(async () => {
        await api(`/documents/${doc.id}/shares`, { method: 'PUT', body: { email: s.email, role: role.value } });
        s.role = role.value;
      });
      const remove = el('button', {
        type: 'button',
        className: 'danger',
        textContent: 'Remove',
        onclick: act(async () => {
          await api(`/documents/${doc.id}/shares/${s.id}`, { method: 'DELETE' });
          doc.shares = doc.shares.filter((x) => x.id !== s.id);
          renderShares();
        }),
      });
      return el('li', {}, el('span', { textContent: `${s.name} (${s.email})` }), role, remove);
    }),
  );
}

$('#share-btn').addEventListener('click', () => {
  $('#share-error').hidden = true;
  renderShares();
  $('#share-dialog').showModal();
});
$('#share-close').addEventListener('click', () => $('#share-dialog').close());
$('#share-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const error = $('#share-error');
  error.hidden = true;
  try {
    const share = await api(`/documents/${doc.id}/shares`, {
      method: 'PUT',
      body: { email: $('#share-email').value, role: $('#share-role').value },
    });
    doc.shares = [...doc.shares.filter((s) => s.id !== share.id), share];
    renderShares();
    $('#share-email').value = '';
  } catch (err) {
    error.textContent = err.message;
    error.hidden = false;
  }
});

// ---------- boot ----------

api('/me')
  .then((user) => {
    me = user;
    return afterSignIn();
  })
  .catch(() => show('login'));
