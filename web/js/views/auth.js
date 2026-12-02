import { api, session } from '../api.js';
import { navigate, pendingReturnTo } from '../main.js';
import { button, el, field } from '../ui.js';
import { brand } from './landing.js';

const input = (props) => el('input', { class: 'input', required: true, ...props });

/** A form that disables its button while submitting and shows the server's message on failure. */
function authForm({ fields, submitLabel, onSubmit }) {
  const error = el('p', { class: 'form-error', hidden: true, attrs: { role: 'alert' } });
  const submit = button(submitLabel, { variant: 'primary lg block', type: 'submit' });
  const form = el(
    'form',
    {
      attrs: { novalidate: true },
      onSubmit: async (e) => {
        e.preventDefault();
        error.hidden = true;
        if (!form.reportValidity()) return;
        submit.disabled = true;
        try {
          await onSubmit();
        } catch (err) {
          error.textContent = err.message;
          error.hidden = false;
          form.querySelector('input')?.focus();
        } finally {
          submit.disabled = false;
        }
      },
    },
    fields,
    error,
    submit,
  );
  return form;
}

function card(title, ...children) {
  return el(
    'div',
    { class: 'auth' },
    el('main', { id: 'main', class: 'auth-card' }, brand(), el('h1', { text: title }), ...children),
  );
}

// Google's "G" mark in its brand colours. A static string from this file, so innerHTML is safe.
const GOOGLE_MARK =
  '<svg viewBox="0 0 48 48" width="18" height="18" aria-hidden="true">' +
  '<path fill="#EA4335" d="M24 9.5c3.5 0 6.6 1.2 9.1 3.6l6.8-6.8C35.8 2.4 30.3 0 24 0 14.6 0 6.6 5.4 2.6 13.2l7.9 6.2C12.4 13.6 17.7 9.5 24 9.5z"/>' +
  '<path fill="#4285F4" d="M46.5 24.5c0-1.6-.1-3.1-.4-4.5H24v9h12.7c-.6 3-2.3 5.5-4.8 7.2l7.7 6c4.5-4.2 6.9-10.3 6.9-17.7z"/>' +
  '<path fill="#FBBC05" d="M10.5 28.6c-.5-1.4-.8-3-.8-4.6s.3-3.2.8-4.6l-7.9-6.2C.9 16.5 0 20.1 0 24s.9 7.5 2.6 10.8l7.9-6.2z"/>' +
  '<path fill="#34A853" d="M24 48c6.5 0 11.9-2.1 15.9-5.8l-7.7-6c-2.2 1.5-5 2.3-8.2 2.3-6.3 0-11.6-4.2-13.5-9.9l-7.9 6.2C6.6 42.6 14.6 48 24 48z"/>' +
  '</svg>';

/** "Continue with Google", shown only when the server has Google sign-in configured. */
function googleSignIn() {
  if (!session.googleEnabled) return null;
  const returnTo = pendingReturnTo();
  const href = `/api/auth/google/start${returnTo ? `?returnTo=${encodeURIComponent(returnTo)}` : ''}`;
  const mark = el('span', { class: 'google-mark' });
  mark.innerHTML = GOOGLE_MARK;
  return el(
    'div',
    { class: 'stack' },
    el('a', { class: 'btn google lg block', href }, mark, el('span', { text: 'Continue with Google' })),
    el('div', { class: 'divider', attrs: { role: 'presentation' } }, el('span', { text: 'or' })),
  );
}

async function afterSignIn() {
  await session.load();
  // Re-run routing on the current page: the router sends signed-in users on to where they were headed.
  navigate(location.hash);
}

function loginView(params) {
  const email = input({ type: 'email', attrs: { autocomplete: 'username' } });
  const password = input({ type: 'password', attrs: { autocomplete: 'current-password' } });
  const signIn = async (e, p) => {
    await api('/auth/login', { method: 'POST', body: { email: e, password: p } });
    await afterSignIn();
  };
  const form = authForm({
    fields: [field('Email', email), field('Password', password)],
    submitLabel: 'Sign in',
    onSubmit: () => signIn(email.value, password.value),
  });
  const demo =
    session.demo &&
    el(
      'div',
      { class: 'demo-box' },
      el(
        'p',
        { class: 'small muted' },
        'Demo accounts are enabled on this server. Password for all of them: ',
        el('code', { text: session.demo.password }),
      ),
      el(
        'div',
        { class: 'row wrap' },
        session.demo.users.map((u) =>
          button(u.name.split(' ')[0], {
            onClick: async () => {
              email.value = u.email;
              password.value = session.demo.password;
              form.requestSubmit();
            },
            attrs: { 'aria-label': `Sign in as demo user ${u.name}` },
          }),
        ),
      ),
    );
  const googleError =
    params?.get('error') === 'google' &&
    el('p', {
      class: 'form-error',
      attrs: { role: 'alert' },
      text: 'Google sign-in did not complete. Please try again, or sign in with your email and password.',
    });
  return {
    title: 'Sign in',
    node: card(
      'Sign in',
      googleError,
      googleSignIn(),
      form,
      el(
        'div',
        { class: 'auth-links' },
        el('a', { href: '#/forgot', text: 'Forgot password?' }),
        el('a', { href: '#/register', text: 'Create an account' }),
      ),
      demo,
    ),
  };
}

function registerView() {
  const name = input({ type: 'text', maxLength: 80, attrs: { autocomplete: 'name' } });
  const email = input({ type: 'email', attrs: { autocomplete: 'email' } });
  const password = input({ type: 'password', minLength: 10, maxLength: 128, attrs: { autocomplete: 'new-password' } });
  const form = authForm({
    fields: [
      field('Name', name),
      field('Email', email),
      field('Password', password, 'At least 10 characters. A long phrase works well.'),
    ],
    submitLabel: 'Create account',
    onSubmit: async () => {
      await api('/auth/register', {
        method: 'POST',
        body: { name: name.value, email: email.value, password: password.value },
      });
      await afterSignIn();
    },
  });
  return {
    title: 'Create account',
    node: card(
      'Create your account',
      googleSignIn(),
      form,
      el('div', { class: 'auth-links' }, el('a', { href: '#/login', text: 'Already have an account? Sign in' })),
    ),
  };
}

function forgotView() {
  const email = input({ type: 'email', attrs: { autocomplete: 'email' } });
  const done = el('p', { class: 'form-ok', hidden: true, attrs: { role: 'status' } });
  const form = authForm({
    fields: [field('Email', email)],
    submitLabel: 'Send reset link',
    onSubmit: async () => {
      await api('/auth/password-reset/request', { method: 'POST', body: { email: email.value } });
      // Same message whether or not the account exists, so this page cannot be used to probe for accounts.
      done.textContent = 'If an account exists for that address, a reset link is on its way. It is valid for one hour.';
      done.hidden = false;
      form.hidden = true;
    },
  });
  return {
    title: 'Reset password',
    node: card(
      'Reset your password',
      el('p', { class: 'muted small', text: 'Enter your email and we will send a link to set a new password.' }),
      form,
      done,
      el('div', { class: 'auth-links' }, el('a', { href: '#/login', text: 'Back to sign in' })),
    ),
  };
}

function resetView(params) {
  const password = input({ type: 'password', minLength: 10, maxLength: 128, attrs: { autocomplete: 'new-password' } });
  const done = el('p', { class: 'form-ok', hidden: true, attrs: { role: 'status' } });
  const form = authForm({
    fields: [field('New password', password, 'At least 10 characters.')],
    submitLabel: 'Set new password',
    onSubmit: async () => {
      await api('/auth/password-reset/confirm', {
        method: 'POST',
        body: { token: params.get('token') || '', password: password.value },
      });
      await session.load();
      done.textContent = 'Your password has been changed and all devices were signed out. You can sign in now.';
      done.hidden = false;
      form.hidden = true;
    },
  });
  return {
    title: 'Set new password',
    node: card(
      'Choose a new password',
      form,
      done,
      el('div', { class: 'auth-links' }, el('a', { href: '#/login', text: 'Go to sign in' })),
    ),
  };
}

function verifyView(params) {
  const status = el('p', { class: 'muted', text: 'Confirming your email address...', attrs: { role: 'status' } });
  api('/auth/verify-email', { method: 'POST', body: { token: params.get('token') || '' } })
    .then(() => {
      status.className = 'form-ok';
      status.textContent = 'Your email address is confirmed.';
    })
    .catch((err) => {
      status.className = 'form-error';
      status.textContent = err.message;
    });
  return {
    title: 'Confirm email',
    node: card(
      'Confirm your email',
      status,
      el(
        'div',
        { class: 'auth-links' },
        el('a', {
          href: session.user ? '#/docs' : '#/login',
          text: session.user ? 'Go to your documents' : 'Go to sign in',
        }),
      ),
    ),
  };
}

export function authView(name, params) {
  return { login: loginView, register: registerView, forgot: forgotView, reset: resetView, verify: verifyView }[name](
    params,
  );
}
