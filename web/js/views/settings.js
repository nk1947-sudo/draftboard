import { api, session } from '../api.js';
import { navigate } from '../main.js';
import { button, confirmDialog, el, field, fullTime, guard, promptDialog, relativeTime, toast } from '../ui.js';
import { appShell } from './shell.js';

/** A settings form: shows the server's validation message inline and a confirmation on success. */
function settingsForm({ fields, submitLabel, onSubmit, successText, resetOnSuccess = false }) {
  const message = el('p', { hidden: true, attrs: { role: 'status' } });
  const submit = button(submitLabel, { variant: 'primary', type: 'submit' });
  const form = el(
    'form',
    {
      class: 'stack',
      onSubmit: async (e) => {
        e.preventDefault();
        message.hidden = true;
        submit.disabled = true;
        try {
          await onSubmit();
          message.className = 'form-ok';
          message.textContent = successText;
          if (resetOnSuccess) form.reset();
        } catch (err) {
          message.className = 'form-error';
          message.textContent = err.message;
        } finally {
          message.hidden = false;
          submit.disabled = false;
        }
      },
    },
    fields,
    message,
    el('div', {}, submit),
  );
  return form;
}

function describeDevice(userAgent = '') {
  const browser = /Edg\//.test(userAgent)
    ? 'Edge'
    : /Chrome\//.test(userAgent)
      ? 'Chrome'
      : /Firefox\//.test(userAgent)
        ? 'Firefox'
        : /Safari\//.test(userAgent)
          ? 'Safari'
          : 'Unknown browser';
  const os = /Windows/.test(userAgent)
    ? 'Windows'
    : /Android/.test(userAgent)
      ? 'Android'
      : /iPhone|iPad/.test(userAgent)
        ? 'iOS'
        : /Mac OS X/.test(userAgent)
          ? 'macOS'
          : /Linux/.test(userAgent)
            ? 'Linux'
            : 'unknown device';
  return `${browser} on ${os}`;
}

export function settingsView() {
  const user = session.user;

  // ---- profile ----
  const name = el('input', {
    class: 'input',
    type: 'text',
    value: user.name,
    maxLength: 80,
    required: true,
    attrs: { autocomplete: 'name' },
  });
  const profile = settingsForm({
    fields: [
      field('Name', name),
      field(
        'Email',
        el('input', { class: 'input', type: 'email', value: user.email, disabled: true }),
        'Your email address identifies your account and cannot be changed here.',
      ),
    ],
    submitLabel: 'Save profile',
    successText: 'Profile saved.',
    onSubmit: async () => {
      const { user: updated } = await api('/account', { method: 'PATCH', body: { name: name.value } });
      session.user = updated;
      name.value = updated.name;
    },
  });
  const verification = user.emailVerified
    ? el('p', {
        class: 'form-ok',
        text: user.googleLinked
          ? 'Your email address is confirmed. Your Google account is linked for sign-in.'
          : 'Your email address is confirmed.',
      })
    : el(
        'div',
        { class: 'row wrap' },
        el('span', { class: 'small muted', text: 'Your email address is not confirmed yet.' }),
        button('Send confirmation email', {
          onClick: guard(async () => {
            await api('/account/verification', { method: 'POST' });
            toast('Confirmation email sent. The link is valid for 24 hours.');
          }),
        }),
      );

  // ---- password ----
  const current = el('input', {
    class: 'input',
    type: 'password',
    required: true,
    attrs: { autocomplete: 'current-password' },
  });
  const next = el('input', {
    class: 'input',
    type: 'password',
    required: true,
    minLength: 10,
    maxLength: 128,
    attrs: { autocomplete: 'new-password' },
  });
  const password = settingsForm({
    fields: [
      field('Current password', current),
      field('New password', next, 'At least 10 characters. Changing it signs out your other devices.'),
    ],
    submitLabel: 'Change password',
    successText: 'Password changed. Other devices have been signed out.',
    resetOnSuccess: true,
    onSubmit: async () => {
      await api('/account/password', {
        method: 'POST',
        body: { currentPassword: current.value, newPassword: next.value },
      });
      loadSessions();
    },
  });

  // ---- sessions ----
  const sessionList = el('ul', { class: 'session-list', attrs: { 'aria-label': 'Active sessions' } });
  async function loadSessions() {
    try {
      const { sessions } = await api('/account/sessions');
      sessionList.replaceChildren(
        ...sessions.map((s) =>
          el(
            'li',
            {},
            el(
              'span',
              { class: 'who' },
              el('span', { text: describeDevice(s.userAgent) }),
              el('span', {
                class: 'hint',
                title: fullTime(s.lastSeenAt),
                text: `Last active ${relativeTime(s.lastSeenAt)} · signed in ${fullTime(s.createdAt)}${s.ip ? ` · ${s.ip}` : ''}`,
              }),
            ),
            s.current
              ? el('span', { class: 'badge owner', text: 'This device' })
              : button('Sign out', {
                  onClick: guard(async () => {
                    await api(`/account/sessions/${s.id}`, { method: 'DELETE' });
                    loadSessions();
                  }),
                }),
          ),
        ),
      );
    } catch (err) {
      sessionList.replaceChildren(el('li', { class: 'form-error', text: err.message }));
    }
  }
  loadSessions();

  // ---- delete account ----
  const deleteAccount = guard(async () => {
    const ok = await confirmDialog({
      title: 'Delete your account?',
      message:
        'Your account and every document you own will be permanently deleted, including their history and sharing. Documents other people shared with you are not affected. This cannot be undone.',
      confirmLabel: 'Continue',
      danger: true,
    });
    if (!ok) return;
    // Accounts that only sign in with Google have no password, so they confirm by typing their email.
    const answer = user.hasPassword
      ? await promptDialog({
          title: 'Confirm with your password',
          label: 'Password',
          type: 'password',
          confirmLabel: 'Delete my account',
          maxLength: 128,
          autocomplete: 'current-password',
        })
      : await promptDialog({
          title: 'Confirm with your email address',
          label: `Type ${user.email} to confirm`,
          type: 'email',
          confirmLabel: 'Delete my account',
          maxLength: 254,
          autocomplete: 'off',
        });
    if (!answer) return;
    await api('/account', {
      method: 'DELETE',
      body: user.hasPassword ? { password: answer } : { confirmEmail: answer },
    });
    await session.load();
    toast('Your account has been deleted.');
    navigate('#/');
  });

  const node = appShell(null, (menuToggle) => [
    el('header', { class: 'page-head' }, menuToggle, el('h1', { text: 'Settings' })),
    el(
      'div',
      { class: 'page-body' },
      el(
        'div',
        { class: 'settings' },
        el('section', { class: 'card' }, el('h2', { text: 'Profile' }), profile, verification),
        el(
          'section',
          { class: 'card' },
          el('h2', { text: 'Password' }),
          user.hasPassword
            ? password
            : el(
                'p',
                { class: 'small muted' },
                'You sign in with Google, so this account has no password. To add one, use ',
                el('a', { href: '#/forgot', text: 'Forgot password' }),
                ' with your email address while signed out.',
              ),
        ),
        el(
          'section',
          { class: 'card' },
          el('h2', { text: 'Signed-in devices' }),
          el('p', { class: 'small muted', text: 'Sign out a device you no longer use or do not recognise.' }),
          sessionList,
          el(
            'div',
            {},
            button('Sign out all other devices', {
              onClick: guard(async () => {
                await api('/account/sessions/revoke-others', { method: 'POST' });
                toast('All other devices were signed out.');
                loadSessions();
              }),
            }),
          ),
        ),
        el(
          'section',
          { class: 'card danger-zone' },
          el('h2', { text: 'Delete account' }),
          el('p', { class: 'small muted', text: 'Permanently delete your account and the documents you own.' }),
          el('div', {}, button('Delete account', { variant: 'danger', onClick: deleteAccount })),
        ),
      ),
    ),
  ]);
  return { node, title: 'Settings' };
}
