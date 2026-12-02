import { randomUUID } from 'node:crypto';
import { exportDocument } from '../content/exporter.js';
import { fileToHtml } from '../content/importer.js';
import { cleanHtml, htmlToText } from '../content/sanitize.js';
import { deleteDocumentStatements, nowIso } from '../db/index.js';
import { fail } from '../http/errors.js';

const RANK = { viewer: 1, editor: 2, owner: 3 };
const SORT_COLUMNS = {
  updated: 'd.updated_at',
  created: 'd.created_at',
  title: 'd.title COLLATE NOCASE',
  opened: 'st.last_opened_at',
};
const likePattern = (q) => `%${q.replace(/[\\%_]/g, '\\$&')}%`;

export function createDocumentService({ db, config, mailer, limiter, logger }) {
  const { maxContentChars, maxVersions, versionWindowMs } = config.documents;

  // ---------- access control ----------

  /**
   * The single gate for every document operation. Resolves the caller's role and enforces the
   * minimum the operation needs. A document the caller cannot reach is reported as 404, exactly
   * like one that does not exist, so ids cannot be probed.
   */
  async function getAccess(userId, docId, { need = 'viewer', trashed = false } = {}) {
    const { rows } = await db.execute({
      sql: `SELECT d.*, o.name AS owner_name, ub.name AS updated_by_name, COALESCE(st.starred, 0) AS starred,
                   CASE WHEN d.owner_id = :me THEN 'owner' ELSE s.role END AS role
            FROM documents d
            JOIN users o ON o.id = d.owner_id
            LEFT JOIN users ub ON ub.id = d.updated_by
            LEFT JOIN shares s ON s.doc_id = d.id AND s.user_id = :me
            LEFT JOIN document_user_state st ON st.doc_id = d.id AND st.user_id = :me
            WHERE d.id = :id`,
      args: { me: userId, id: docId },
    });
    const doc = rows[0];
    if (!doc || !doc.role) fail(404, 'not_found', 'Document not found');
    // Only the owner can see or act on a document in the trash.
    if (doc.deleted_at && !(trashed && doc.role === 'owner')) fail(404, 'not_found', 'Document not found');
    if (RANK[doc.role] < RANK[need]) {
      fail(
        403,
        'forbidden',
        need === 'owner' ? 'Only the owner can do that' : 'You have view-only access to this document',
      );
    }
    if (!doc.deleted_at && trashed) fail(409, 'not_in_trash', 'This document is not in the trash');
    return doc;
  }

  // ---------- helpers ----------

  function prepareContent(html) {
    // A cheap bound on the raw input first, so the sanitiser never runs on something enormous.
    if (html.length > maxContentChars * 4) fail(413, 'document_too_large', 'Document is too large to save');
    // The real limit is measured after sanitising: markup the allowlist removes should not count.
    const content = cleanHtml(html);
    if (content.length > maxContentChars) fail(413, 'document_too_large', 'Document is too large to save');
    return { content, text: htmlToText(content) };
  }

  async function recordActivity(docId, actorId, action, detail) {
    await db.execute({
      sql: 'INSERT INTO activity (doc_id, actor_id, action, detail, created_at) VALUES (?, ?, ?, ?, ?)',
      args: [docId, actorId, action, detail ? JSON.stringify(detail) : null, nowIso()],
    });
  }

  /**
   * Records the document's current state in version history. Saves by the same person within a
   * few minutes are folded into one checkpoint, so history is readable instead of one row per
   * autosave. A labelled checkpoint (created, restored, kept before overwrite) is never folded into.
   */
  async function checkpoint(docId, userId, label = null) {
    const now = nowIso();
    if (!label) {
      const latest = (
        await db.execute({
          sql: 'SELECT id, created_by, created_at, label FROM document_versions WHERE doc_id = ? ORDER BY id DESC LIMIT 1',
          args: [docId],
        })
      ).rows[0];
      const foldable =
        latest &&
        !latest.label &&
        latest.created_by === userId &&
        Date.now() - Date.parse(latest.created_at) < versionWindowMs;
      if (foldable) {
        await db.execute({
          sql: `UPDATE document_versions
                SET (version, title, content, saved_at) = (SELECT version, title, content, :now FROM documents WHERE id = :doc)
                WHERE id = :id`,
          args: { now, doc: docId, id: latest.id },
        });
        return;
      }
    }
    await db.batch(
      [
        {
          sql: `INSERT INTO document_versions (doc_id, version, title, content, created_by, created_at, saved_at, label)
                SELECT id, version, title, content, ?, ?, ?, ? FROM documents WHERE id = ?`,
          args: [userId, now, now, label, docId],
        },
        // Retention: keep the newest N checkpoints per document.
        {
          sql: `DELETE FROM document_versions WHERE doc_id = ? AND id NOT IN
                  (SELECT id FROM document_versions WHERE doc_id = ? ORDER BY id DESC LIMIT ?)`,
          args: [docId, docId, maxVersions],
        },
      ],
      'write',
    );
  }

  async function insertDocument(ownerId, title, html, activity) {
    const { content, text } = prepareContent(html);
    const id = randomUUID();
    const now = nowIso();
    await db.execute({
      sql: `INSERT INTO documents (id, owner_id, title, content, content_text, version, created_at, updated_at, updated_by)
            VALUES (?, ?, ?, ?, ?, 1, ?, ?, ?)`,
      args: [id, ownerId, title, content, text, now, now, ownerId],
    });
    await checkpoint(id, ownerId, 'Created');
    await recordActivity(id, ownerId, activity.action, activity.detail);
    return id;
  }

  const findUserByEmail = async (email) =>
    (await db.execute({ sql: 'SELECT id, name, email, email_verified_at FROM users WHERE email = ?', args: [email] }))
      .rows[0];

  async function collaborators(doc, includePrivate) {
    const shares = (
      await db.execute({
        sql: `SELECT u.id, u.name, u.email, s.role FROM shares s JOIN users u ON u.id = s.user_id
              WHERE s.doc_id = ? ORDER BY u.name COLLATE NOCASE`,
        args: [doc.id],
      })
    ).rows;
    const people = [
      { id: doc.owner_id, name: doc.owner_name, role: 'owner' },
      ...shares.map((s) => ({ id: s.id, name: s.name, role: s.role, ...(includePrivate ? { email: s.email } : {}) })),
    ];
    if (!includePrivate) return { collaborators: people };
    const invitations = (
      await db.execute({
        sql: 'SELECT email, role, created_at FROM invitations WHERE doc_id = ? ORDER BY email',
        args: [doc.id],
      })
    ).rows.map((i) => ({ email: i.email, role: i.role, createdAt: i.created_at }));
    return { collaborators: people, invitations };
  }

  const toDetail = (doc) => ({
    id: doc.id,
    title: doc.title,
    content: doc.content,
    version: doc.version,
    role: doc.role,
    owner: { id: doc.owner_id, name: doc.owner_name },
    starred: Boolean(doc.starred),
    createdAt: doc.created_at,
    updatedAt: doc.updated_at,
    updatedByName: doc.updated_by_name,
    deletedAt: doc.deleted_at,
  });

  // ---------- public API ----------

  return {
    getAccess,

    async list(userId, { view, q, sort, order, limit, offset }) {
      // Start from the ids this user can reach (two index lookups) instead of scanning all documents.
      const where = [
        'd.id IN (SELECT id FROM documents WHERE owner_id = :me UNION SELECT doc_id FROM shares WHERE user_id = :me)',
      ];
      const args = { me: userId };
      where.push(view === 'trash' ? 'd.deleted_at IS NOT NULL AND d.owner_id = :me' : 'd.deleted_at IS NULL');
      if (view === 'owned') where.push('d.owner_id = :me');
      if (view === 'shared') where.push('d.owner_id != :me');
      if (view === 'starred') where.push('st.starred = 1');
      if (view === 'recent') where.push('st.last_opened_at IS NOT NULL');
      if (q) {
        where.push(`(d.title LIKE :q ESCAPE '\\' OR d.content_text LIKE :q ESCAPE '\\')`);
        args.q = likePattern(q);
      }
      // Sort column and direction come from fixed allowlists, never from raw input.
      const sortKey = view === 'recent' && sort === 'updated' ? 'opened' : sort;
      const direction = (order ?? (sortKey === 'title' ? 'asc' : 'desc')).toUpperCase();
      const from = `FROM documents d
                    JOIN users o ON o.id = d.owner_id
                    LEFT JOIN users ub ON ub.id = d.updated_by
                    LEFT JOIN shares s ON s.doc_id = d.id AND s.user_id = :me
                    LEFT JOIN document_user_state st ON st.doc_id = d.id AND st.user_id = :me
                    WHERE ${where.join(' AND ')}`;
      const [items, count] = await db.batch(
        [
          {
            sql: `SELECT d.id, d.title, d.created_at, d.updated_at, d.deleted_at, substr(d.content_text, 1, 160) AS snippet,
                         o.name AS owner_name, ub.name AS updated_by_name,
                         CASE WHEN d.owner_id = :me THEN 'owner' ELSE s.role END AS role,
                         COALESCE(st.starred, 0) AS starred, st.last_opened_at,
                         (SELECT COUNT(*) FROM shares x WHERE x.doc_id = d.id) AS share_count
                  ${from}
                  ORDER BY ${SORT_COLUMNS[sortKey]} ${direction}, d.id
                  LIMIT :limit OFFSET :offset`,
            args: { ...args, limit, offset },
          },
          { sql: `SELECT COUNT(*) AS total ${from}`, args },
        ],
        'read',
      );
      return {
        items: items.rows.map((r) => ({
          id: r.id,
          title: r.title,
          snippet: r.snippet,
          role: r.role,
          ownerName: r.owner_name,
          updatedByName: r.updated_by_name,
          starred: Boolean(r.starred),
          shareCount: r.share_count,
          createdAt: r.created_at,
          updatedAt: r.updated_at,
          lastOpenedAt: r.last_opened_at,
          deletedAt: r.deleted_at,
        })),
        total: count.rows[0].total,
        limit,
        offset,
      };
    },

    create: (user, { title = 'Untitled document', content = '' }) =>
      insertDocument(user.id, title, content, { action: 'created' }),

    async importFile(user, file) {
      const { title, html } = await fileToHtml(file, config.uploads);
      return insertDocument(user.id, title, html, {
        action: 'imported',
        detail: { filename: file.originalname.slice(0, 200) },
      });
    },

    async get(user, docId) {
      const doc = await getAccess(user.id, docId);
      await db.execute({
        sql: `INSERT INTO document_user_state (user_id, doc_id, last_opened_at) VALUES (:me, :doc, :now)
              ON CONFLICT (user_id, doc_id) DO UPDATE SET last_opened_at = :now`,
        args: { me: user.id, doc: docId, now: nowIso() },
      });
      return { ...toDetail(doc), ...(await collaborators(doc, doc.role === 'owner')) };
    },

    /**
     * Rename and/or save content. A content save carries the version the client last loaded. The
     * UPDATE only matches if the stored version is still that one, so two people saving at once
     * can never silently overwrite each other: the second gets 409 and decides what to do.
     */
    async update(user, docId, { title, content, version, keepCurrentAsVersion }) {
      const doc = await getAccess(user.id, docId, { need: 'editor' });
      const prepared = content === undefined ? null : prepareContent(content);
      if (prepared && keepCurrentAsVersion && version === doc.version) {
        // Conflict resolved as "keep mine": preserve what is about to be replaced, unfolded.
        await checkpoint(docId, doc.updated_by, `Before overwrite by ${user.name}`);
      }
      const now = nowIso();
      const result = await db.execute({
        sql: `UPDATE documents
              SET title = COALESCE(:title, title),
                  content = COALESCE(:content, content),
                  content_text = COALESCE(:text, content_text),
                  version = version + :bump,
                  updated_at = :now,
                  updated_by = :me
              WHERE id = :id AND deleted_at IS NULL AND (:expected IS NULL OR version = :expected)`,
        args: {
          title: title ?? null,
          content: prepared?.content ?? null,
          text: prepared?.text ?? null,
          bump: prepared ? 1 : 0,
          now,
          me: user.id,
          id: docId,
          expected: prepared ? version : null,
        },
      });
      if (!result.rowsAffected) {
        const current = await getAccess(user.id, docId);
        fail(409, 'version_conflict', 'This document was changed somewhere else since you opened it.', {
          version: current.version,
          updatedAt: current.updated_at,
          updatedByName: current.updated_by_name,
        });
      }
      if (prepared) await checkpoint(docId, user.id);
      if (title !== undefined && title !== doc.title) {
        await recordActivity(docId, user.id, 'renamed', { from: doc.title, to: title });
      }
      const saved = await getAccess(user.id, docId);
      return {
        title: saved.title,
        version: saved.version,
        updatedAt: saved.updated_at,
        updatedByName: saved.updated_by_name,
      };
    },

    async trash(user, docId) {
      await getAccess(user.id, docId, { need: 'owner' });
      await db.execute({ sql: 'UPDATE documents SET deleted_at = ? WHERE id = ?', args: [nowIso(), docId] });
      await recordActivity(docId, user.id, 'trashed');
    },

    async restore(user, docId) {
      await getAccess(user.id, docId, { need: 'owner', trashed: true });
      await db.execute({ sql: 'UPDATE documents SET deleted_at = NULL WHERE id = ?', args: [docId] });
      await recordActivity(docId, user.id, 'restored');
    },

    async deletePermanently(user, docId) {
      await getAccess(user.id, docId, { need: 'owner', trashed: true });
      await db.batch(deleteDocumentStatements('SELECT ?', [docId]), 'write');
      logger.info('document_deleted', { userId: user.id });
    },

    async duplicate(user, docId) {
      const doc = await getAccess(user.id, docId);
      return insertDocument(user.id, `Copy of ${doc.title}`.slice(0, 200), doc.content, {
        action: 'duplicated',
        detail: { from: doc.title },
      });
    },

    async setStar(user, docId, starred) {
      await getAccess(user.id, docId);
      await db.execute({
        sql: `INSERT INTO document_user_state (user_id, doc_id, starred) VALUES (:me, :doc, :starred)
              ON CONFLICT (user_id, doc_id) DO UPDATE SET starred = :starred`,
        args: { me: user.id, doc: docId, starred: starred ? 1 : 0 },
      });
    },

    async export(user, docId, format) {
      return exportDocument(await getAccess(user.id, docId), format);
    },

    // ---------- version history ----------

    async listVersions(user, docId) {
      await getAccess(user.id, docId, { need: 'editor' });
      const { rows } = await db.execute({
        sql: `SELECT v.id, v.version, v.title, v.label, v.created_at, v.saved_at, length(v.content) AS size, u.name AS author
              FROM document_versions v LEFT JOIN users u ON u.id = v.created_by
              WHERE v.doc_id = ? ORDER BY v.id DESC`,
        args: [docId],
      });
      return rows.map((v) => ({
        id: v.id,
        version: v.version,
        title: v.title,
        label: v.label,
        authorName: v.author,
        createdAt: v.created_at,
        savedAt: v.saved_at,
        size: v.size,
      }));
    },

    async getVersion(user, docId, versionId) {
      await getAccess(user.id, docId, { need: 'editor' });
      const v = (
        await db.execute({
          sql: `SELECT v.*, u.name AS author FROM document_versions v LEFT JOIN users u ON u.id = v.created_by
                WHERE v.id = ? AND v.doc_id = ?`,
          args: [versionId, docId],
        })
      ).rows[0];
      if (!v) fail(404, 'not_found', 'Version not found');
      return {
        id: v.id,
        version: v.version,
        title: v.title,
        content: v.content,
        label: v.label,
        authorName: v.author,
        savedAt: v.saved_at,
      };
    },

    /** Restoring is a normal save of older content, so it is itself versioned and can be undone. */
    async restoreVersion(user, docId, versionId) {
      const target = await this.getVersion(user, docId, versionId);
      const { content, text } = prepareContent(target.content);
      await db.execute({
        sql: `UPDATE documents SET content = ?, content_text = ?, version = version + 1, updated_at = ?, updated_by = ?
              WHERE id = ?`,
        args: [content, text, nowIso(), user.id, docId],
      });
      const when = new Date(target.savedAt).toISOString().slice(0, 16).replace('T', ' ');
      await checkpoint(docId, user.id, `Restored version from ${when} UTC`);
      await recordActivity(docId, user.id, 'version_restored', { savedAt: target.savedAt });
      const saved = await getAccess(user.id, docId);
      return { ...toDetail(saved) };
    },

    async listActivity(user, docId) {
      const doc = await getAccess(user.id, docId);
      // Invitation entries contain email addresses, which only the owner may see.
      const ownerOnly = doc.role === 'owner' ? '' : `AND a.action NOT IN ('invited', 'invite_revoked')`;
      const { rows } = await db.execute({
        sql: `SELECT a.id, a.action, a.detail, a.created_at, u.name AS actor
              FROM activity a LEFT JOIN users u ON u.id = a.actor_id
              WHERE a.doc_id = ? ${ownerOnly} ORDER BY a.id DESC LIMIT 100`,
        args: [docId],
      });
      return rows.map((a) => ({
        id: a.id,
        action: a.action,
        detail: a.detail ? JSON.parse(a.detail) : null,
        actorName: a.actor,
        createdAt: a.created_at,
      }));
    },

    // ---------- sharing ----------

    /**
     * Grants access by email. If the address has an account it becomes a collaborator at once.
     * If not, a pending invitation is stored and turns into access when that person registers.
     */
    async share(user, docId, { email, role }) {
      const doc = await getAccess(user.id, docId, { need: 'owner' });
      if (email === user.email) fail(400, 'cannot_share_with_self', 'You already own this document');
      // Sharing can send email, so it is limited per user to stop it being used to spam addresses.
      await limiter.enforce(
        `share:user:${user.id}`,
        config.limits.sharePerUser,
        'You are sharing too quickly. Please wait a few minutes.',
      );
      const link = `${config.appUrl || `http://localhost:${config.port}`}/#/d/${doc.id}`;
      const account = await findUserByEmail(email);
      // With email delivery on, an account that has not confirmed its address is treated like an
      // address with no account: the grant waits as an invitation until the address is confirmed.
      // Otherwise someone could register an address they do not control and collect its shares.
      const target = account && (!config.invitesRequireVerifiedEmail || account.email_verified_at) ? account : null;

      if (!target) {
        await db.execute({
          sql: `INSERT INTO invitations (doc_id, email, role, invited_by, created_at) VALUES (?, ?, ?, ?, ?)
                ON CONFLICT (doc_id, email) DO UPDATE SET role = excluded.role`,
          args: [docId, email, role, user.id, nowIso()],
        });
        await recordActivity(docId, user.id, 'invited', { email, role });
        await mailer.send({
          to: email,
          kind: 'invitation',
          subject: `${user.name} invited you to "${doc.title}" on Draftboard`,
          text: `${user.name} invited you to ${role === 'editor' ? 'edit' : 'view'} "${doc.title}".\n\n${
            config.google
              ? `Open the link and choose "Continue with Google" with this address${
                  account ? ', or confirm your email address in Draftboard' : ', or create an account with it'
                }:`
              : account
                ? 'Confirm your email address in Draftboard (Settings, Send confirmation email) to open it:'
                : 'Create a Draftboard account with this email address to open it:'
          }\n${link}\n`,
        });
        return { type: 'invitation', email, role };
      }

      const existing = (
        await db.execute({ sql: 'SELECT role FROM shares WHERE doc_id = ? AND user_id = ?', args: [docId, target.id] })
      ).rows[0];
      await db.execute({
        sql: `INSERT INTO shares (doc_id, user_id, role) VALUES (?, ?, ?)
              ON CONFLICT (doc_id, user_id) DO UPDATE SET role = excluded.role`,
        args: [docId, target.id, role],
      });
      if (!existing) {
        await recordActivity(docId, user.id, 'shared', { name: target.name, role });
        await mailer.send({
          to: target.email,
          kind: 'share_notice',
          subject: `${user.name} shared "${doc.title}" with you on Draftboard`,
          text: `${user.name} gave you ${role === 'editor' ? 'edit' : 'view'} access to "${doc.title}":\n${link}\n`,
        });
      } else if (existing.role !== role) {
        await recordActivity(docId, user.id, 'role_changed', { name: target.name, from: existing.role, to: role });
      }
      return { type: 'collaborator', id: target.id, name: target.name, email: target.email, role };
    },

    async unshare(user, docId, targetUserId) {
      await getAccess(user.id, docId, { need: 'owner' });
      const target = (await db.execute({ sql: 'SELECT name FROM users WHERE id = ?', args: [targetUserId] })).rows[0];
      const result = await db.execute({
        sql: 'DELETE FROM shares WHERE doc_id = ? AND user_id = ?',
        args: [docId, targetUserId],
      });
      if (!result.rowsAffected) fail(404, 'not_found', 'That person does not have access to this document');
      await recordActivity(docId, user.id, 'access_revoked', { name: target?.name });
    },

    async revokeInvitation(user, docId, email) {
      await getAccess(user.id, docId, { need: 'owner' });
      const result = await db.execute({
        sql: 'DELETE FROM invitations WHERE doc_id = ? AND email = ?',
        args: [docId, email],
      });
      if (!result.rowsAffected) fail(404, 'not_found', 'Invitation not found');
      await recordActivity(docId, user.id, 'invite_revoked', { email });
    },

    /** A collaborator removes their own access. */
    async leave(user, docId) {
      const doc = await getAccess(user.id, docId);
      if (doc.role === 'owner')
        fail(400, 'owner_cannot_leave', 'Owners cannot leave. Transfer ownership or delete the document.');
      await db.execute({ sql: 'DELETE FROM shares WHERE doc_id = ? AND user_id = ?', args: [docId, user.id] });
      await recordActivity(docId, user.id, 'left');
    },

    /**
     * Hands the document to an existing collaborator. The previous owner stays on as an editor, so
     * a transfer never locks anyone out. All three changes happen in one transaction.
     */
    async transferOwnership(user, docId, targetUserId) {
      await getAccess(user.id, docId, { need: 'owner' });
      const target = (
        await db.execute({
          sql: `SELECT u.id, u.name FROM shares s JOIN users u ON u.id = s.user_id WHERE s.doc_id = ? AND s.user_id = ?`,
          args: [docId, targetUserId],
        })
      ).rows[0];
      if (!target)
        fail(400, 'not_a_collaborator', 'Ownership can only be transferred to someone who already has access');
      const results = await db.batch(
        [
          { sql: 'UPDATE documents SET owner_id = ? WHERE id = ? AND owner_id = ?', args: [target.id, docId, user.id] },
          // The next two only apply if the UPDATE above actually changed the owner.
          {
            sql: `DELETE FROM shares WHERE doc_id = ? AND user_id = ?
                  AND EXISTS (SELECT 1 FROM documents WHERE id = ? AND owner_id = ?)`,
            args: [docId, target.id, docId, target.id],
          },
          {
            sql: `INSERT INTO shares (doc_id, user_id, role)
                  SELECT ?, ?, 'editor' WHERE EXISTS (SELECT 1 FROM documents WHERE id = ? AND owner_id = ?)`,
            args: [docId, user.id, docId, target.id],
          },
        ],
        'write',
      );
      if (!results[0].rowsAffected) fail(409, 'conflict', 'Ownership has already changed. Reload and try again.');
      await recordActivity(docId, user.id, 'ownership_transferred', { to: target.name });
    },
  };
}
