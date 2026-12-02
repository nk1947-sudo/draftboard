import { fail } from '../http/errors.js';

const AUTHORIZE_URL = 'https://api.liveblocks.io/v2/authorize-user';
// What each document role may do in the live room. Viewers see edits and cursors as they happen
// and can show their own presence, but the room refuses any change they try to send.
const PERMISSIONS = {
  owner: ['room:write'],
  editor: ['room:write'],
  viewer: ['room:read', 'room:presence:write'],
};

export const roomFor = (docId) => `draftboard:doc:${docId}`;

/**
 * Live co-editing runs through Liveblocks, a hosted service that keeps a live connection per
 * document and merges everyone's edits with Yjs (a CRDT), because a serverless host cannot hold
 * those connections itself. Liveblocks never decides who may join: this service issues a token for
 * exactly one document room, with permissions taken from the same access check as every other
 * document operation (`getAccess`).
 */
export function createCollabService({ config, docs, logger, fetchImpl = fetch }) {
  return {
    async authorize(user, docId) {
      const doc = await docs.getAccess(user.id, docId);
      let res;
      try {
        res = await fetchImpl(AUTHORIZE_URL, {
          method: 'POST',
          headers: { Authorization: `Bearer ${config.collab.secret}`, 'Content-Type': 'application/json' },
          body: JSON.stringify({
            userId: String(user.id),
            userInfo: { name: user.name },
            permissions: { [roomFor(doc.id)]: PERMISSIONS[doc.role] },
          }),
          signal: AbortSignal.timeout(8000),
        });
      } catch (err) {
        logger.error('collab_authorize_failed', { errorMessage: err.message });
        fail(502, 'collab_unavailable', 'Live editing is not available right now');
      }
      const body = await res.json().catch(() => ({}));
      if (!res.ok || !body.token) {
        logger.error('collab_authorize_rejected', { status: res.status });
        fail(502, 'collab_unavailable', 'Live editing is not available right now');
      }
      return { token: body.token, role: doc.role };
    },
  };
}
