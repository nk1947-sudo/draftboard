// Entry point: boots the session, then maps the URL hash to a view.
import { api, onSessionLost, session } from './api.js';
import { closeMenus, toast } from './ui.js';
import { authView } from './views/auth.js';
import { dashboardView } from './views/dashboard.js';
import { editorView } from './views/editor.js';
import { landingView } from './views/landing.js';
import { settingsView } from './views/settings.js';

const app = document.getElementById('app');
const PUBLIC_ROUTES = new Set(['', 'login', 'register', 'forgot', 'reset', 'verify']);
let current = null; // the mounted view: { node, title, leave? }
let returnTo = null; // where to go after signing in (for example a shared document link)
let routing = Promise.resolve();

/** The in-app route a signed-out visitor was trying to reach, so sign-in can return them there. */
export const pendingReturnTo = () => returnTo;

export function navigate(hash) {
  if (location.hash === hash) route();
  else location.hash = hash;
}

function parseHash() {
  const [path, query = ''] = location.hash.replace(/^#\/?/, '').split('?');
  const [name = '', ...rest] = path.split('/');
  return { name, rest, params: new URLSearchParams(query) };
}

async function render() {
  const { name, rest, params } = parseHash();

  if (!session.user && !PUBLIC_ROUTES.has(name)) {
    returnTo = location.hash;
    return navigate('#/login');
  }
  if (session.user && ['', 'login', 'register', 'forgot'].includes(name)) {
    const target = returnTo || '#/docs';
    returnTo = null;
    return navigate(target);
  }

  // Give the view being left a chance to save. It can veto by returning false.
  if (current?.leave && (await current.leave()) === false) return;
  closeMenus();

  let view;
  if (name === '') view = landingView();
  else if (PUBLIC_ROUTES.has(name)) view = authView(name, params);
  else if (name === 'docs') view = dashboardView(rest[0] || 'all');
  else if (name === 'd' && rest[0]) view = await editorView(rest[0]);
  else if (name === 'settings') view = settingsView();
  else return navigate(session.user ? '#/docs' : '#/');
  if (!view) return; // the view redirected

  current = view;
  app.replaceChildren(view.node);
  app.removeAttribute('aria-busy');
  document.title = view.title ? `${view.title} · Draftboard` : 'Draftboard';
  // Move focus to the new page's heading so keyboard and screen-reader users land in the right place.
  const heading = view.node.querySelector('[data-focus]') || view.node.querySelector('h1');
  if (heading && !view.keepFocus) {
    heading.tabIndex = -1;
    heading.focus({ preventScroll: true });
  }
  window.scrollTo(0, 0);
}

// Route changes are queued so a slow view cannot be overtaken by the next navigation.
function route() {
  routing = routing.then(render).catch((err) => {
    console.error(err);
    toast(err.message || 'Something went wrong', { type: 'error' });
  });
  return routing;
}

export async function signOut() {
  try {
    await api('/auth/logout', { method: 'POST' });
  } finally {
    Object.keys(localStorage)
      .filter((k) => k.startsWith('draftboard:draft:'))
      .forEach((k) => localStorage.removeItem(k));
    await session.load().catch(() => (session.user = null));
    navigate('#/');
  }
}

onSessionLost(() => {
  if (!session.user) return;
  session.user = null;
  current = null;
  returnTo = location.hash;
  toast('Your session has ended. Please sign in again.');
  navigate('#/login');
});

window.addEventListener('hashchange', route);
window.addEventListener('beforeunload', (e) => {
  if (current?.hasUnsavedChanges?.()) e.preventDefault();
});

session
  .load()
  .catch(() => toast('Could not reach the server.', { type: 'error' }))
  .then(route);
