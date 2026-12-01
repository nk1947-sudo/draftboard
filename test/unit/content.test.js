import assert from 'node:assert/strict';
import { test } from 'node:test';
import { toSemanticHtml } from '../../src/content/exporter.js';
import { fileToHtml, inspectZip } from '../../src/content/importer.js';
import { cleanHtml, htmlToText } from '../../src/content/sanitize.js';

const LIMITS = { maxExpandedBytes: 1024 * 1024 };

test('cleanHtml keeps editor formatting', () => {
  const html =
    '<h1>T</h1><p><strong>b</strong> <em>i</em> <u>u</u> <s>s</s></p><blockquote>q</blockquote>' +
    '<ol><li data-list="ordered" class="ql-indent-1">x</li></ol>' +
    '<div class="ql-code-block-container"><div class="ql-code-block">let a = 1;</div></div>' +
    '<a href="https://example.com/a?b=1">link</a>';
  assert.equal(cleanHtml(html), html);
});

test('cleanHtml removes every way of running script', () => {
  const attacks = [
    '<script>alert(1)</script>',
    '<img src=x onerror=alert(1)>',
    '<svg onload=alert(1)></svg>',
    '<p onclick="alert(1)">x</p>',
    '<a href="javascript:alert(1)">x</a>',
    '<a href="data:text/html,<script>alert(1)</script>">x</a>',
    '<a href=" jAvAsCrIpT:alert(1)">x</a>',
    '<iframe src="https://evil.example"></iframe>',
    '<p style="background:url(javascript:alert(1))">x</p>',
    '<form action="https://evil.example"><input name="password"></form>',
    '<object data="x"></object><embed src="x">',
    '<math><mtext><script>alert(1)</script></mtext></math>',
    '<meta http-equiv="refresh" content="0;url=https://evil.example">',
    '<link rel="stylesheet" href="https://evil.example/x.css">',
    '<base href="https://evil.example/">',
  ];
  for (const attack of attacks) {
    const out = cleanHtml(attack);
    assert.doesNotMatch(
      out,
      /<script|onerror|onload|onclick|javascript:|data:|<iframe|<svg|<img|style=|<form|<input|<object|<embed|<meta|<link|<base/i,
      attack,
    );
  }
});

test('cleanHtml drops classes and attributes the editor never produces', () => {
  assert.equal(cleanHtml('<p class="x" id="y" data-z="1">a</p>'), '<p>a</p>');
  assert.equal(
    cleanHtml('<li class="ql-indent-2 evil" data-list="bullet">a</li>'),
    '<li class="ql-indent-2" data-list="bullet">a</li>',
  );
  assert.equal(
    cleanHtml('<a href="https://a.example" target="_blank" onclick="x()">a</a>'),
    '<a href="https://a.example">a</a>',
  );
});

test('htmlToText returns readable text with one line per block', () => {
  assert.equal(
    htmlToText('<h1>Title</h1><p>One &amp; <strong>two</strong></p><ol><li>a</li><li>b</li></ol>'),
    'Title\nOne & two\na\nb',
  );
  assert.equal(htmlToText('<p>a<br>b</p><p>&lt;tag&gt;</p>'), 'a\nb\n<tag>');
  assert.equal(htmlToText(''), '');
});

test('toSemanticHtml rebuilds nested lists from the editor format', () => {
  const quill =
    '<ol><li data-list="bullet">A</li><li data-list="bullet" class="ql-indent-1">A1</li>' +
    '<li data-list="bullet">B</li><li data-list="ordered">One</li><li data-list="ordered">Two</li></ol>';
  assert.equal(
    toSemanticHtml(quill),
    '<ul><li>A<ul><li>A1</li></ul></li><li>B</li></ul><ol><li>One</li><li>Two</li></ol>',
  );
});

test('toSemanticHtml handles a list type change inside a nested level and skipped levels', () => {
  const quill =
    '<ol><li data-list="ordered">1</li><li data-list="bullet" class="ql-indent-1">a</li>' +
    '<li data-list="ordered" class="ql-indent-1">i</li><li data-list="ordered" class="ql-indent-3">deep</li></ol>';
  assert.equal(
    toSemanticHtml(quill),
    '<ol><li>1<ul><li>a</li></ul><ol><li>i<ol><li><ol><li>deep</li></ol></li></ol></li></ol></li></ol>',
  );
});

test('toSemanticHtml leaves standard lists alone and converts code blocks', () => {
  assert.equal(toSemanticHtml('<ol><li>x</li></ol>'), '<ol><li>x</li></ol>');
  assert.equal(
    toSemanticHtml(
      '<p>a</p><div class="ql-code-block-container"><div class="ql-code-block">x &lt; 1</div><div class="ql-code-block">y</div></div><p>b</p>',
    ),
    '<p>a</p><pre><code>x &lt; 1\ny</code></pre><p>b</p>',
  );
});

test('fileToHtml escapes plain text and renders markdown', async () => {
  const txt = await fileToHtml(
    { originalname: 'Notes.TXT', mimetype: 'text/plain', buffer: Buffer.from('a\n\n<b>x</b>\n') },
    LIMITS,
  );
  assert.deepEqual(txt, { title: 'Notes', html: '<p>a</p><p><br></p><p>&lt;b&gt;x&lt;/b&gt;</p>' });
  const md = await fileToHtml(
    { originalname: 'r.md', mimetype: 'text/markdown', buffer: Buffer.from('# H\n\n- a') },
    LIMITS,
  );
  assert.match(md.html, /<h1>H<\/h1>/);
  assert.match(md.html, /<li>a<\/li>/);
});

test('fileToHtml rejects wrong types, mismatched content types, binary data and bad encodings', async () => {
  const reject = (file, code) =>
    assert.rejects(fileToHtml(file, LIMITS), (err) => {
      assert.equal(err.code, code, `${file.originalname}: ${err.message}`);
      return true;
    });
  await reject({ originalname: 'a.exe', mimetype: '', buffer: Buffer.from('MZ') }, 'unsupported_file_type');
  await reject({ originalname: 'a.html', mimetype: 'text/html', buffer: Buffer.from('<p>') }, 'unsupported_file_type');
  await reject({ originalname: 'a.txt', mimetype: 'image/png', buffer: Buffer.from('x') }, 'unsupported_file_type');
  await reject(
    { originalname: 'a.txt', mimetype: 'text/plain', buffer: Buffer.from([0x41, 0x00, 0x42]) },
    'invalid_file',
  );
  await reject(
    { originalname: 'a.txt', mimetype: 'text/plain', buffer: Buffer.from([0xff, 0xfe, 0xfd]) },
    'invalid_file',
  );
  await reject({ originalname: 'a.txt', mimetype: 'text/plain', buffer: Buffer.alloc(0) }, 'invalid_file');
  await reject({ originalname: 'a.docx', mimetype: '', buffer: Buffer.from('not a zip at all') }, 'invalid_file');
});

// Builds the smallest structure inspectZip reads: one central-directory record per entry.
function centralDirectory(entries) {
  return Buffer.concat(
    entries.map(({ name, size }) => {
      const header = Buffer.alloc(46);
      header.writeUInt32LE(0x02014b50, 0);
      header.writeUInt32LE(size, 24);
      header.writeUInt16LE(Buffer.byteLength(name), 28);
      return Buffer.concat([header, Buffer.from(name)]);
    }),
  );
}

test('inspectZip reads entry names and declared sizes without decompressing', () => {
  const zip = centralDirectory([
    { name: 'word/document.xml', size: 1000 },
    { name: 'docProps/app.xml', size: 24 },
  ]);
  assert.deepEqual(inspectZip(zip), { names: ['word/document.xml', 'docProps/app.xml'], expandedBytes: 1024 });
});

test('a .docx that claims to expand past the limit is rejected before it is unpacked (zip bomb)', async () => {
  const bomb = Buffer.concat([
    Buffer.from([0x50, 0x4b, 0x03, 0x04]),
    centralDirectory([{ name: 'word/document.xml', size: 0xffffffff }]),
  ]);
  await assert.rejects(fileToHtml({ originalname: 'bomb.docx', mimetype: '', buffer: bomb }, LIMITS), {
    code: 'file_too_large',
  });
  const notWord = Buffer.concat([
    Buffer.from([0x50, 0x4b, 0x03, 0x04]),
    centralDirectory([{ name: 'evil.txt', size: 1 }]),
  ]);
  await assert.rejects(fileToHtml({ originalname: 'zip.docx', mimetype: '', buffer: notWord }, LIMITS), {
    code: 'invalid_file',
  });
});
