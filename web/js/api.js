// HTTP client for the Draftboard API. Holds the CSRF token and turns error envelopes into ApiError.

export class ApiError extends Error {
  constructor(status, body) {
    super(body?.error?.message || `Request failed (${status})`);
    this.status = status;
    this.code = body?.error?.code;
    this.details = body?.error?.details;
  }
}

let csrfToken = null;
const listeners = new Set();

/** Called when a request finds the session gone (expired, revoked, signed out elsewhere). */
export const onSessionLost = (fn) => listeners.add(fn);

export async function api(path, { method = 'GET', body, keepalive = false } = {}) {
  const isForm = body instanceof FormData;
  const headers = {};
  if (csrfToken) headers['X-CSRF-Token'] = csrfToken;
  if (body !== undefined && !isForm) headers['Content-Type'] = 'application/json';
  let res;
  try {
    res = await fetch('/api' + path, {
      method,
      headers,
      body: isForm ? body : body === undefined ? undefined : JSON.stringify(body),
      keepalive,
      credentials: 'same-origin',
    });
  } catch {
    throw new ApiError(0, {
      error: { code: 'network_error', message: 'Could not reach the server. Check your connection.' },
    });
  }
  const data = await res.json().catch(() => null);
  if (data?.csrfToken !== undefined) csrfToken = data.csrfToken;
  if (!res.ok) {
    const error = new ApiError(res.status, data);
    if (res.status === 401 && error.code === 'unauthenticated') listeners.forEach((fn) => fn());
    throw error;
  }
  return data;
}

/** Downloads a document export through fetch so failures surface as messages, not broken pages. */
export async function download(path) {
  const res = await fetch('/api' + path, { credentials: 'same-origin' });
  if (!res.ok) throw new ApiError(res.status, await res.json().catch(() => null));
  const name = filenameFrom(res.headers.get('Content-Disposition') || '');
  const url = URL.createObjectURL(await res.blob());
  const link = Object.assign(document.createElement('a'), { href: url, download: name });
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

/** Reads the download name from a Content-Disposition header: quoted, bare token, or RFC 5987 encoded. */
function filenameFrom(header) {
  const encoded = /filename\*=UTF-8''([^;]+)/i.exec(header);
  if (encoded) return decodeURIComponent(encoded[1]);
  return /filename="?([^";]+)"?/i.exec(header)?.[1] || 'document';
}

export const session = {
  user: null,
  demo: null,
  async load() {
    const data = await api('/session');
    this.user = data.user;
    this.demo = data.demo;
    this.googleEnabled = Boolean(data.googleEnabled);
    this.collabEnabled = Boolean(data.collabEnabled);
    return data;
  },
};
