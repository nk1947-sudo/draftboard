import sanitizeHtml from 'sanitize-html';

// Documents are shared between users, so stored HTML is a stored-XSS risk. Every write (editor
// save, file import, version restore, duplicate) passes through this allowlist. It matches what
// the editor can produce and nothing else: no scripts, images, styles or event handlers.
const OPTIONS = {
  allowedTags: [
    'p', 'br', 'h1', 'h2', 'h3', 'strong', 'b', 'em', 'i', 'u', 's',
    'ol', 'ul', 'li', 'blockquote', 'a', 'pre', 'code', 'div',
  ],
  allowedAttributes: { a: ['href'], li: ['data-list', 'class'], div: ['class'] },
  allowedClasses: { li: ['ql-indent-*'], div: ['ql-code-block-container', 'ql-code-block'] },
  allowedSchemes: ['http', 'https', 'mailto'],
  transformTags: {
    // Links always open safely: no window.opener, no referrer leak to the target site.
    a: (tagName, attribs) => ({ tagName, attribs: attribs.href ? { href: attribs.href } : {} }),
  },
};

export function cleanHtml(html) {
  return sanitizeHtml(html, OPTIONS);
}

const ENTITIES = { '&amp;': '&', '&lt;': '<', '&gt;': '>', '&quot;': '"', '&#39;': "'", '&nbsp;': ' ' };

/** Plain text of a document, one line per block. Used for search, snippets and .txt export. */
export function htmlToText(html) {
  const withBreaks = html
    // A nested list starts on its own line, and closing it does not add a blank one.
    .replace(/([^>\s])\s*<(ul|ol)\b/gi, '$1\n<$2')
    .replace(/(<\/(?:ul|ol)>)\s*<\/li>/gi, '$1')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|h[1-6]|li|div|blockquote|pre)>/gi, '\n');
  return sanitizeHtml(withBreaks, { allowedTags: [], allowedAttributes: {} })
    .replace(/&(amp|lt|gt|quot|#39|nbsp);/g, (m) => ENTITIES[m])
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

export const escapeHtml = (s) =>
  s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
