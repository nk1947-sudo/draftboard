// Copies the editor's browser build from node_modules into web/vendor, so the app serves it from
// its own origin (no CDN, and the Content-Security-Policy can stay at script-src 'self').
// Run after upgrading the quill devDependency, then commit the result.
import { copyFileSync, mkdirSync } from 'node:fs';

mkdirSync('web/vendor', { recursive: true });
for (const file of ['quill.js', 'quill.snow.css']) {
  copyFileSync(`node_modules/quill/dist/${file}`, `web/vendor/${file}`);
  console.log(`web/vendor/${file}`);
}
