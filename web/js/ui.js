// Small UI toolkit: element builder, icons, toasts, menus and dialogs. No framework, no build step.
// Text is always set with textContent, never innerHTML, so user data cannot inject markup.

export function el(tag, props = {}, ...children) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(props)) {
    if (value === undefined || value === null || value === false) continue;
    if (key === 'class') node.className = value;
    else if (key === 'text') node.textContent = value;
    else if (key === 'attrs') {
      for (const [name, v] of Object.entries(value)) {
        if (v !== undefined && v !== null && v !== false) node.setAttribute(name, v === true ? '' : v);
      }
    } else if (key.startsWith('on')) node.addEventListener(key.slice(2).toLowerCase(), value);
    else node[key] = value;
  }
  node.append(...children.flat().filter((c) => c !== null && c !== undefined && c !== false));
  return node;
}

// Icon paths are static strings from this file, which is why innerHTML is safe here.
const ICONS = {
  plus: '<path d="M12 5v14M5 12h14"/>',
  upload: '<path d="M12 16V4m0 0-4 4m4-4 4 4M5 20h14"/>',
  download: '<path d="M12 4v12m0 0-4-4m4 4 4-4M5 20h14"/>',
  file: '<path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z"/><path d="M14 3v5h5M9 13h6M9 17h4"/>',
  clock: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>',
  folder: '<path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/>',
  user: '<circle cx="12" cy="8" r="4"/><path d="M4 21a8 8 0 0 1 16 0"/>',
  users:
    '<circle cx="9" cy="8" r="3.5"/><path d="M2.5 20a6.5 6.5 0 0 1 13 0"/><path d="M16 4.6a3.5 3.5 0 0 1 0 6.8M18 14.5a6.5 6.5 0 0 1 3.5 5.5"/>',
  star: '<path d="m12 3 2.7 5.6 6.1.9-4.4 4.3 1 6.1-5.4-2.9-5.4 2.9 1-6.1-4.4-4.3 6.1-.9z"/>',
  trash: '<path d="M4 7h16M10 11v6M14 11v6M6 7l1 13h10l1-13M9 7V4h6v3"/>',
  search: '<circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/>',
  more: '<circle cx="5" cy="12" r="1.2"/><circle cx="12" cy="12" r="1.2"/><circle cx="19" cy="12" r="1.2"/>',
  share: '<circle cx="9" cy="8" r="3.5"/><path d="M2.5 20a6.5 6.5 0 0 1 13 0M19 8v6M16 11h6"/>',
  history: '<path d="M3 12a9 9 0 1 0 3-6.7L3 8"/><path d="M3 3v5h5M12 7v5l3 2"/>',
  back: '<path d="M15 5l-7 7 7 7"/>',
  check: '<path d="m5 12 5 5 9-10"/>',
  close: '<path d="M6 6l12 12M18 6 6 18"/>',
  settings:
    '<circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.7 1.7 0 0 0 .3 1.9l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-2.9 1.2V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-2.9-1.2l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0-1.2-2.9H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.2-2.9l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 2.9-1.2V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 2.9 1.2l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0 1.2 2.9h.1a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z"/>',
  logout: '<path d="M15 4h3a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2h-3M10 16l4-4-4-4M14 12H4"/>',
  copy: '<rect x="8" y="8" width="12" height="12" rx="2"/><path d="M16 8V6a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v8a2 2 0 0 0 2 2h2"/>',
  restore: '<path d="M4 12a8 8 0 1 0 2.5-5.8L4 8.5"/><path d="M4 4v4.5h4.5"/>',
  menu: '<path d="M4 6h16M4 12h16M4 18h16"/>',
  eye: '<path d="M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7S2 12 2 12z"/><circle cx="12" cy="12" r="3"/>',
  edit: '<path d="M4 20h4l11-11-4-4L4 16z"/><path d="m13.5 6.5 4 4"/>',
  alert: '<path d="M12 4 2.5 20h19z"/><path d="M12 10v4.5M12 17.5v.01"/>',
  lock: '<rect x="5" y="11" width="14" height="9" rx="2"/><path d="M8 11V8a4 4 0 0 1 8 0v3"/>',
  printer:
    '<path d="M7 8V4h10v4M7 17H5a2 2 0 0 1-2-2v-5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2v5a2 2 0 0 1-2 2h-2"/><rect x="7" y="14" width="10" height="6"/>',
  inbox: '<path d="M3 13h5l1.5 3h5L16 13h5M5 5h14l2 8v5a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-5z"/>',
};

export function icon(name, extraClass = '') {
  const span = el('span', { class: `icon ${extraClass}`.trim(), attrs: { 'aria-hidden': 'true' } });
  span.innerHTML = `<svg viewBox="0 0 24 24">${ICONS[name] || ''}</svg>`;
  return span;
}

export function button(label, { variant = '', iconName, onClick, type = 'button', title, attrs } = {}) {
  return el(
    'button',
    { class: `btn ${variant}`.trim(), type, onClick, title, attrs },
    iconName && icon(iconName),
    label && el('span', { text: label }),
  );
}

export function iconButton(iconName, label, { onClick, variant = 'ghost', attrs } = {}) {
  return el(
    'button',
    {
      class: `btn icon-only ${variant}`.trim(),
      type: 'button',
      onClick,
      title: label,
      attrs: { 'aria-label': label, ...attrs },
    },
    icon(iconName),
  );
}

// ---------- toasts ----------

export function toast(message, { type = 'info', action, duration = 5000 } = {}) {
  const region = document.getElementById('toasts');
  const node = el('div', { class: `toast ${type}` }, el('span', { text: message }));
  const dismiss = () => node.remove();
  if (action) {
    node.append(
      el('button', {
        type: 'button',
        text: action.label,
        onClick: () => {
          dismiss();
          action.onClick();
        },
      }),
    );
  }
  region.append(node);
  setTimeout(dismiss, duration);
  return dismiss;
}

/** Wraps an async event handler so a failed request shows a message instead of failing silently. */
export const guard = (fn) => async (event) => {
  try {
    await fn(event);
  } catch (err) {
    if (err.code !== 'unauthenticated') toast(err.message || 'Something went wrong', { type: 'error' });
  }
};

// ---------- menu ----------

let openMenu = null;

/** Opens a keyboard-navigable menu under a trigger button. Items: { label, icon, onSelect, danger } or '-' or { heading }. */
export function showMenu(trigger, items) {
  openMenu?.close();
  const menu = el('div', { class: 'menu', attrs: { role: 'menu' } });
  const close = (returnFocus = true) => {
    menu.remove();
    document.removeEventListener('pointerdown', onOutside, true);
    trigger.setAttribute('aria-expanded', 'false');
    if (openMenu?.menu === menu) openMenu = null;
    if (returnFocus) trigger.focus();
  };
  const onOutside = (e) => {
    if (!menu.contains(e.target) && !trigger.contains(e.target)) close(false);
  };
  for (const item of items.filter(Boolean)) {
    if (item === '-') menu.append(el('hr'));
    else if (item.heading) menu.append(el('div', { class: 'menu-label', text: item.heading }));
    else {
      menu.append(
        el(
          'button',
          {
            type: 'button',
            class: item.danger ? 'danger' : '',
            attrs: { role: 'menuitem' },
            onClick: () => {
              close();
              guard(item.onSelect)();
            },
          },
          item.icon && icon(item.icon),
          el('span', { text: item.label }),
        ),
      );
    }
  }
  menu.addEventListener('keydown', (e) => {
    const buttons = [...menu.querySelectorAll('button')];
    const index = buttons.indexOf(document.activeElement);
    if (e.key === 'Escape') close();
    else if (e.key === 'ArrowDown') buttons[(index + 1) % buttons.length].focus();
    else if (e.key === 'ArrowUp') buttons[(index - 1 + buttons.length) % buttons.length].focus();
    else if (e.key === 'Home') buttons[0].focus();
    else if (e.key === 'End') buttons.at(-1).focus();
    else if (e.key === 'Tab') close(false);
    else return;
    if (e.key !== 'Tab') e.preventDefault();
  });
  document.body.append(menu);
  // Keep the menu on screen: prefer below-left of the trigger, flip up or shift when it would overflow.
  const t = trigger.getBoundingClientRect();
  const m = menu.getBoundingClientRect();
  const top = t.bottom + m.height + 8 > window.innerHeight ? Math.max(8, t.top - m.height - 4) : t.bottom + 4;
  const left = Math.min(Math.max(8, t.right - m.width), window.innerWidth - m.width - 8);
  Object.assign(menu.style, { top: `${top}px`, left: `${left}px` });
  trigger.setAttribute('aria-expanded', 'true');
  document.addEventListener('pointerdown', onOutside, true);
  menu.querySelector('button')?.focus();
  openMenu = { menu, close };
}

export function menuButton(iconName, label, getItems, variant = 'ghost') {
  const trigger = iconButton(iconName, label, {
    variant,
    attrs: { 'aria-haspopup': 'menu', 'aria-expanded': 'false' },
  });
  trigger.addEventListener('click', () => showMenu(trigger, getItems()));
  return trigger;
}

export const closeMenus = () => openMenu?.close(false);

// ---------- dialogs ----------

/**
 * Opens a modal <dialog>. The browser provides the focus trap, Escape handling and inert background.
 * `build(close)` returns the dialog's children. Resolves with whatever `close(value)` was given.
 */
export function openDialog(title, build, { wide = false } = {}) {
  return new Promise((resolve) => {
    const dialog = el('dialog', { class: 'dialog', attrs: { 'aria-label': title } });
    if (wide) dialog.style.width = 'min(38rem, calc(100vw - 2rem))';
    const close = (value) => {
      dialog.returnValue = '';
      dialog.result = value;
      dialog.close();
    };
    dialog.append(
      el(
        'div',
        { class: 'dialog-head' },
        el('h2', { text: title }),
        iconButton('close', 'Close', { onClick: () => close() }),
      ),
      ...[build(close)].flat(),
    );
    dialog.addEventListener('close', () => {
      dialog.remove();
      resolve(dialog.result);
    });
    document.body.append(dialog);
    dialog.showModal();
  });
}

export function confirmDialog({ title, message, confirmLabel = 'Confirm', danger = false }) {
  return openDialog(title, (close) => [
    el('div', { class: 'dialog-body' }, el('p', { text: message })),
    el(
      'div',
      { class: 'dialog-foot' },
      button('Cancel', { onClick: () => close(false) }),
      button(confirmLabel, { variant: danger ? 'danger solid' : 'primary', onClick: () => close(true) }),
    ),
  ]).then(Boolean);
}

/** Asks for one line of text. Resolves with the trimmed value, or null if cancelled. */
export function promptDialog({
  title,
  label,
  value = '',
  confirmLabel = 'Save',
  type = 'text',
  maxLength = 200,
  autocomplete,
}) {
  return openDialog(title, (close) => {
    const input = el('input', {
      class: 'input',
      type,
      value,
      maxLength,
      required: true,
      id: 'prompt-input',
      attrs: { autocomplete },
    });
    const form = el(
      'form',
      {
        onSubmit: (e) => {
          e.preventDefault();
          if (input.value.trim()) close(input.value.trim());
        },
      },
      el(
        'div',
        { class: 'dialog-body' },
        el('div', { class: 'field' }, el('label', { text: label, htmlFor: 'prompt-input' }), input),
      ),
      el(
        'div',
        { class: 'dialog-foot' },
        button('Cancel', { onClick: () => close(null) }),
        button(confirmLabel, { variant: 'primary', type: 'submit' }),
      ),
    );
    queueMicrotask(() => input.select());
    return form;
  }).then((v) => v ?? null);
}

// ---------- formatting ----------

const RELATIVE = new Intl.RelativeTimeFormat(undefined, { numeric: 'auto' });
export function relativeTime(iso) {
  const seconds = (Date.parse(iso) - Date.now()) / 1000;
  const abs = Math.abs(seconds);
  if (abs < 45) return 'just now';
  if (abs < 3600) return RELATIVE.format(Math.round(seconds / 60), 'minute');
  if (abs < 86400) return RELATIVE.format(Math.round(seconds / 3600), 'hour');
  if (abs < 7 * 86400) return RELATIVE.format(Math.round(seconds / 86400), 'day');
  return new Date(iso).toLocaleDateString(undefined, { dateStyle: 'medium' });
}
export const fullTime = (iso) => new Date(iso).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
export const initials = (name) =>
  (name || '?')
    .split(/\s+/)
    .slice(0, 2)
    .map((p) => p[0]?.toUpperCase() || '')
    .join('');
export const ROLE_LABEL = { owner: 'Owner', editor: 'Can edit', viewer: 'View only' };

/** A form field with a label wired to its input. */
export function field(label, input, hint) {
  const id = input.id || `f-${Math.random().toString(36).slice(2, 9)}`;
  input.id = id;
  return el(
    'div',
    { class: 'field' },
    el('label', { text: label, htmlFor: id }),
    input,
    hint && el('span', { class: 'hint', text: hint }),
  );
}

/** Empty, error and informational states share one layout. */
export function stateBlock({ iconName, title, message, action }) {
  return el(
    'div',
    { class: 'state' },
    icon(iconName, 'lg'),
    el('h2', { text: title }),
    message && el('p', { text: message }),
    action,
  );
}
