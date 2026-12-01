import { basename, extname } from 'node:path';
import mammoth from 'mammoth';
import { marked } from 'marked';
import sanitizeHtml from 'sanitize-html';

export const SUPPORTED_TYPES = ['.txt', '.md', '.docx'];
export const MAX_UPLOAD_BYTES = 2 * 1024 * 1024;
export const MAX_CONTENT_CHARS = 500_000;

export function fail(status, message, extra) {
  throw Object.assign(new Error(message), { status, extra });
}

// Documents are shared between users, so stored HTML is a stored-XSS risk. Every write
// (editor save or file import) passes through this allowlist. It matches what the editor
// toolbar can produce and nothing else: no scripts, images, styles or event handlers.
export function cleanHtml(html) {
  return sanitizeHtml(html, {
    allowedTags: ['p', 'br', 'h1', 'h2', 'h3', 'strong', 'b', 'em', 'i', 'u', 's', 'ol', 'ul', 'li', 'blockquote', 'a'],
    allowedAttributes: { a: ['href'], li: ['data-list', 'class'] },
    allowedClasses: { li: ['ql-indent-*'] },
    allowedSchemes: ['http', 'https', 'mailto'],
  });
}

const escapeHtml = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

// Turns an uploaded file into { title, html }. The caller still runs cleanHtml on the result.
export async function fileToHtml(filename, buffer) {
  const ext = extname(filename).toLowerCase();
  if (!SUPPORTED_TYPES.includes(ext)) {
    fail(400, `Unsupported file type. Supported types: ${SUPPORTED_TYPES.join(', ')}`);
  }
  const title = basename(filename, extname(filename)).trim().slice(0, 200) || 'Imported document';

  if (ext === '.docx') {
    try {
      // mammoth drops underline unless it is mapped explicitly.
      return { title, html: (await mammoth.convertToHtml({ buffer }, { styleMap: ['u => u'] })).value };
    } catch {
      fail(400, 'Could not read that .docx file. It may be corrupted or not a real Word document.');
    }
  }

  if (buffer.includes(0)) fail(400, 'That file does not look like plain text.');
  const text = buffer.toString('utf8').replace(/^﻿/, '');
  if (ext === '.md') return { title, html: marked.parse(text) };
  const html = text
    .trimEnd()
    .split(/\r?\n/)
    .map((line) => `<p>${escapeHtml(line) || '<br>'}</p>`)
    .join('');
  return { title, html };
}
