import { basename, extname } from 'node:path';
import mammoth from 'mammoth';
import { marked } from 'marked';
import { fail } from '../http/errors.js';
import { escapeHtml } from './sanitize.js';

export const SUPPORTED_TYPES = ['.txt', '.md', '.docx'];

// Browsers report these MIME types for the supported extensions. The header is client-controlled,
// so it is only used to reject obvious mismatches. The real check is the file content below.
const ALLOWED_MIME = {
  '.txt': ['text/plain', 'application/octet-stream', ''],
  '.md': ['text/markdown', 'text/x-markdown', 'text/plain', 'application/octet-stream', ''],
  '.docx': [
    'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    'application/zip',
    'application/octet-stream',
    '',
  ],
};

const ZIP_MAGIC = Buffer.from([0x50, 0x4b, 0x03, 0x04]);
const ZIP_CENTRAL_HEADER = Buffer.from([0x50, 0x4b, 0x01, 0x02]);

/**
 * Reads a zip's central directory without decompressing anything. Returns the entry names and the
 * total size the archive claims it will expand to, which is how a zip bomb is caught early.
 */
export function inspectZip(buffer) {
  const names = [];
  let expandedBytes = 0;
  let at = buffer.indexOf(ZIP_CENTRAL_HEADER);
  while (at !== -1 && at + 46 <= buffer.length) {
    expandedBytes += buffer.readUInt32LE(at + 24);
    const nameLength = buffer.readUInt16LE(at + 28);
    names.push(buffer.toString('utf8', at + 46, at + 46 + nameLength));
    at = buffer.indexOf(ZIP_CENTRAL_HEADER, at + 46 + nameLength);
  }
  return { names, expandedBytes };
}

function decodeText(buffer) {
  if (buffer.includes(0)) fail(400, 'invalid_file', 'That file does not look like plain text.');
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(buffer).replace(/^\uFEFF/, '');
  } catch {
    fail(400, 'invalid_file', 'That file is not valid UTF-8 text.');
  }
}

/** Turns an uploaded file into { title, html }. The caller still sanitises the HTML. */
export async function fileToHtml({ originalname, mimetype, buffer }, limits) {
  const ext = extname(originalname).toLowerCase();
  if (!SUPPORTED_TYPES.includes(ext)) {
    fail(400, 'unsupported_file_type', `Unsupported file type. Supported types: ${SUPPORTED_TYPES.join(', ')}`);
  }
  if (!ALLOWED_MIME[ext].includes((mimetype || '').split(';')[0].trim().toLowerCase())) {
    fail(400, 'unsupported_file_type', `That file's content type does not match a ${ext} file.`);
  }
  if (buffer.length === 0) fail(400, 'invalid_file', 'That file is empty.');
  const title = basename(originalname, extname(originalname)).trim().slice(0, 200) || 'Imported document';

  if (ext === '.docx') {
    const unreadable = 'Could not read that .docx file. It may be corrupted or not a real Word document.';
    if (!buffer.subarray(0, 4).equals(ZIP_MAGIC)) fail(400, 'invalid_file', unreadable);
    const { names, expandedBytes } = inspectZip(buffer);
    if (!names.includes('word/document.xml')) fail(400, 'invalid_file', unreadable);
    if (expandedBytes > limits.maxExpandedBytes) {
      fail(413, 'file_too_large', 'That .docx file expands to more data than can be imported.');
    }
    try {
      // mammoth drops underline unless it is mapped explicitly.
      // Images are not supported, so they are dropped here instead of being inlined as base64.
      const options = { styleMap: ['u => u'], convertImage: mammoth.images.imgElement(async () => ({ src: '' })) };
      return { title, html: (await mammoth.convertToHtml({ buffer }, options)).value };
    } catch {
      fail(400, 'invalid_file', unreadable);
    }
  }

  const text = decodeText(buffer);
  if (ext === '.md') return { title, html: marked.parse(text) };
  const html = text
    .trimEnd()
    .split(/\r?\n/)
    .map((line) => `<p>${escapeHtml(line) || '<br>'}</p>`)
    .join('');
  return { title, html };
}
