// Bundles the live co-editing libraries into web/vendor/collab.js, so the app keeps serving every
// script from its own origin (no CDN, Content-Security-Policy stays script-src 'self').
// Quill itself is already loaded as a global from web/vendor/quill.js; any import of 'quill' inside
// these libraries is pointed at that global instead of bundling a second copy.
import { build } from 'esbuild';

const useGlobalQuill = {
  name: 'global-quill',
  setup(b) {
    b.onResolve({ filter: /^quill$/ }, () => ({ path: 'quill', namespace: 'global-quill' }));
    b.onLoad({ filter: /.*/, namespace: 'global-quill' }, () => ({
      contents: 'module.exports = globalThis.Quill;',
      loader: 'js',
    }));
  },
};

await build({
  entryPoints: ['web/src/collab-entry.js'],
  outfile: 'web/vendor/collab.js',
  bundle: true,
  format: 'esm',
  platform: 'browser',
  target: 'es2022',
  minify: true,
  legalComments: 'eof',
  plugins: [useGlobalQuill],
});
console.log('web/vendor/collab.js');
