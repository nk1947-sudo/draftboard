import HTMLtoDOCX from 'html-to-docx';
import TurndownService from 'turndown';
import { escapeHtml, htmlToText } from './sanitize.js';

const turndown = new TurndownService({ headingStyle: 'atx', bulletListMarker: '-', codeBlockStyle: 'fenced' });

/**
 * The editor stores lists flat, the way Quill does: <ol><li data-list="bullet" class="ql-indent-1">.
 * Other tools expect real nested <ul>/<ol>. This rewrites stored content into standard HTML.
 * It relies on the content having been through cleanHtml, which guarantees well-formed markup.
 */
export function toSemanticHtml(html) {
  const lists = html.replace(/<ol>([\s\S]*?)<\/ol>/g, (whole, inner) => {
    const items = [...inner.matchAll(/<li([^>]*)>([\s\S]*?)<\/li>/g)];
    if (!items.some((m) => m[1].includes('data-list'))) return whole;
    let out = '';
    const open = []; // stack of list tags currently open, one per indent level
    for (const [, attrs, body] of items) {
      const tag = /data-list="bullet"/.test(attrs) ? 'ul' : 'ol';
      const depth = Number(/ql-indent-(\d)/.exec(attrs)?.[1] ?? 0);
      while (open.length > depth + 1) out += `</li></${open.pop()}>`;
      if (open.length === depth + 1 && open[depth] !== tag) out += `</li></${open.pop()}>`;
      else if (open.length === depth + 1) out += '</li>';
      while (open.length < depth + 1) {
        out += `<${tag}>`;
        open.push(tag);
        if (open.length < depth + 1) out += '<li>';
      }
      out += `<li>${body}`;
    }
    while (open.length) out += `</li></${open.pop()}>`;
    return out;
  });
  // Code lines hold escaped text only (no nested divs), so matching line by line is exact.
  return lists.replace(
    /<div class="ql-code-block-container">((?:<div class="ql-code-block">[\s\S]*?<\/div>)*)<\/div>/g,
    (whole, inner) => {
      const lines = [...inner.matchAll(/<div class="ql-code-block">([\s\S]*?)<\/div>/g)].map((m) =>
        m[1].replace(/<br\s*\/?>/g, ''),
      );
      return `<pre><code>${lines.join('\n')}</code></pre>`;
    },
  );
}

const safeFilename = (title) =>
  title
    // eslint-disable-next-line no-control-regex -- control characters are what must be removed here
    .replace(/[\\/:*?"<>|\u0000-\u001f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 100) || 'document';

function standaloneHtml(title, body) {
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<title>${escapeHtml(title)}</title>
<style>
body { font-family: system-ui, sans-serif; line-height: 1.6; max-width: 46rem; margin: 2rem auto; padding: 0 1rem; color: #1c2330; }
pre { background: #f3f4f6; padding: 1rem; border-radius: 6px; overflow-x: auto; }
blockquote { border-left: 4px solid #d9dde3; margin-left: 0; padding-left: 1rem; color: #5d6776; }
</style>
</head>
<body>
${body}
</body>
</html>
`;
}

export const EXPORT_FORMATS = {
  txt: { mime: 'text/plain; charset=utf-8', build: (doc) => htmlToText(toSemanticHtml(doc.content)) + '\n' },
  md: {
    mime: 'text/markdown; charset=utf-8',
    build: (doc) => turndown.turndown(toSemanticHtml(doc.content)) + '\n',
  },
  html: { mime: 'text/html; charset=utf-8', build: (doc) => standaloneHtml(doc.title, toSemanticHtml(doc.content)) },
  docx: {
    mime: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    build: async (doc) =>
      Buffer.from(
        await HTMLtoDOCX(toSemanticHtml(doc.content) || '<p></p>', null, { title: doc.title, creator: 'Draftboard' }),
      ),
  },
};

export async function exportDocument(doc, format) {
  const { mime, build } = EXPORT_FORMATS[format];
  return { mime, filename: `${safeFilename(doc.title)}.${format}`, body: await build(doc) };
}
