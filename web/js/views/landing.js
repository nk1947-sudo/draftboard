import { el, icon } from '../ui.js';

const FEATURES = [
  [
    'edit',
    'Write with real formatting',
    'Headings, lists, quotes, links and code blocks, with autosave and a visible save status.',
  ],
  [
    'share',
    'Share with clear permissions',
    'Invite people by email as viewers or editors. Change or remove access at any time.',
  ],
  [
    'history',
    'Never lose a version',
    'Every editing session is checkpointed. Preview an earlier version and restore it in one click.',
  ],
  [
    'upload',
    'Bring documents in and out',
    'Import Word, Markdown and text files. Export to Word, Markdown, HTML, text or PDF.',
  ],
];

export function brand(href = '#/') {
  return el(
    'a',
    { class: 'brand', href },
    el('img', { src: 'favicon.svg', alt: '' }),
    el('span', { text: 'Draftboard' }),
  );
}

export function landingView() {
  const node = el(
    'div',
    { class: 'landing' },
    el(
      'header',
      { class: 'landing-nav' },
      brand(),
      el('span', { class: 'spacer' }),
      el('a', { class: 'btn ghost', href: '#/login', text: 'Sign in' }),
      el('a', { class: 'btn primary', href: '#/register', text: 'Create account' }),
    ),
    el(
      'main',
      { id: 'main' },
      el(
        'section',
        { class: 'hero' },
        el('h1', { text: 'Shared documents, without the guesswork.' }),
        el('p', {
          text: 'Draftboard is a focused document editor for small teams. Write together, control who can view or edit, and restore any earlier version.',
        }),
        el(
          'div',
          { class: 'row wrap' },
          el('a', { class: 'btn primary lg', href: '#/register', text: 'Get started' }),
          el('a', { class: 'btn lg', href: '#/login', text: 'Sign in' }),
        ),
      ),
      el(
        'section',
        { class: 'features', attrs: { 'aria-label': 'Features' } },
        FEATURES.map(([iconName, title, text]) =>
          el('article', { class: 'feature' }, icon(iconName, 'lg'), el('h2', { text: title }), el('p', { text })),
        ),
      ),
    ),
    el('footer', {}, el('span', { text: 'Draftboard. Your documents stay private until you share them.' })),
  );
  return { node, title: '' };
}
