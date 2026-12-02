// Source of web/vendor/collab.js (built by scripts/build-collab.js, then committed).
// Everything live co-editing needs in the browser, in one ES module loaded only when it is enabled.
import { createClient } from '@liveblocks/client';
import { LiveblocksYjsProvider } from '@liveblocks/yjs';
import QuillCursors from 'quill-cursors';
import { QuillBinding } from 'y-quill';
import * as Y from 'yjs';

export { createClient, LiveblocksYjsProvider, QuillBinding, QuillCursors, Y };
