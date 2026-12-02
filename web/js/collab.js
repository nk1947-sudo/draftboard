// Live co-editing: connects one open document to its Liveblocks room and keeps the editor in step
// with everyone else's through Yjs. Loaded only when the server reports `collabEnabled`.
import { api, session } from './api.js';

let lib = null;

/** Loads the bundled libraries once and registers the remote-cursor module with Quill. */
export async function loadCollab() {
  if (!session.collabEnabled) return null;
  if (!lib) {
    lib = await import('/vendor/collab.js');
    globalThis.Quill.register('modules/cursors', lib.QuillCursors, true);
  }
  return lib;
}

const COLORS = ['#2f55d4', '#b42318', '#17663c', '#7a4b00', '#7b2cbf', '#0e7490', '#be185d'];
const colorFor = (id) => COLORS[Number(id) % COLORS.length];

/**
 * Joins the live room for a document. The server issues the room token after its normal access
 * check, so the room only lets editors change the text; viewers watch.
 *
 * Seeding: the shared text starts empty the first time anyone opens the document. The first
 * person to connect copies the saved content in. After that, the shared text is the source of
 * truth while people are connected, and each editor's autosave stores the merged result.
 *
 * Returns null if the connection cannot be made in time; the editor then works as before.
 */
export async function startLiveSession({ docId, quill, onPeers, timeoutMs = 8000 }) {
  const { createClient, LiveblocksYjsProvider, QuillBinding, Y } = lib;
  const client = createClient({
    authEndpoint: async () => {
      const { token } = await api(`/documents/${docId}/collab-token`, { method: 'POST' });
      return { token };
    },
  });
  const { room, leave } = client.enterRoom(`draftboard:doc:${docId}`);
  const ydoc = new Y.Doc();
  const provider = new LiveblocksYjsProvider(room, ydoc);
  const ytext = ydoc.getText('quill');

  const synced = await new Promise((resolve) => {
    if (provider.synced) return resolve(true);
    const timer = setTimeout(() => resolve(false), timeoutMs);
    provider.on('sync', (isSynced) => {
      if (isSynced) {
        clearTimeout(timer);
        resolve(true);
      }
    });
  });
  if (!synced) {
    provider.destroy();
    leave();
    return null;
  }

  if (ytext.length === 0 && quill.getLength() > 1) {
    ydoc.transact(() => ytext.applyDelta(quill.getContents().ops));
  }

  const me = { name: session.user.name, color: colorFor(session.user.id) };
  provider.awareness.setLocalStateField('user', me);
  let binding = new QuillBinding(ytext, quill, provider.awareness);

  const renderPeers = () => {
    const people = new Map();
    for (const [clientId, state] of provider.awareness.getStates()) {
      if (clientId !== ydoc.clientID && state.user) people.set(state.user.name, state.user);
    }
    onPeers([...people.values()]);
  };
  provider.awareness.on('change', renderPeers);
  renderPeers();

  return {
    /** Detaches the editor from the shared text (while an old version is previewed). */
    pause() {
      binding?.destroy();
      binding = null;
    },
    /** Reattaches: the editor shows the current shared text again. */
    resume() {
      if (!binding) binding = new QuillBinding(ytext, quill, provider.awareness);
    },
    /** Replaces the shared text for everyone, for example after restoring a version. */
    replaceWith(delta) {
      this.pause();
      ydoc.transact(() => {
        ytext.delete(0, ytext.length);
        ytext.applyDelta(delta.ops);
      });
      this.resume();
    },
    stop() {
      binding?.destroy();
      provider.awareness.off('change', renderPeers);
      provider.destroy();
      leave();
    },
  };
}
