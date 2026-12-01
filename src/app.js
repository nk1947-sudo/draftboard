import cookieParser from 'cookie-parser';
import express from 'express';
import multer from 'multer';
import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { MAX_CONTENT_CHARS, MAX_UPLOAD_BYTES, cleanHtml, fail, fileToHtml } from './content.js';
import { verifyPassword } from './db.js';

const WEB_DIR = fileURLToPath(new URL('../web', import.meta.url));
const RANK = { viewer: 1, editor: 2, owner: 3 };

const CSP = [
  "default-src 'self'",
  "script-src 'self' https://cdn.jsdelivr.net",
  "style-src 'self' 'unsafe-inline' https://cdn.jsdelivr.net",
  "img-src 'self' data:",
  "object-src 'none'",
  "base-uri 'self'",
  "frame-ancestors 'none'",
].join('; ');

function parseTitle(value) {
  if (typeof value !== 'string' || !value.trim()) fail(400, 'Title cannot be empty');
  if (value.trim().length > 200) fail(400, 'Title must be 200 characters or fewer');
  return value.trim();
}

async function createDoc(db, ownerId, title, content = '') {
  const id = randomUUID();
  const now = new Date().toISOString();
  await db.execute({
    sql: `INSERT INTO documents (id, owner_id, title, content, version, created_at, updated_at)
          VALUES (?, ?, ?, ?, 1, ?, ?)`,
    args: [id, ownerId, title, content, now, now],
  });
  return id;
}

// Loads a document only if the signed-in user can reach it, and enforces a minimum role.
// A document the user has no access to returns 404, same as a missing one, so ids do not leak.
async function loadDoc(req, need = 'viewer') {
  const { rows } = await req.db.execute({
    sql: `SELECT d.*, u.name AS owner_name,
                 CASE WHEN d.owner_id = :me THEN 'owner' ELSE s.role END AS role
          FROM documents d
          JOIN users u ON u.id = d.owner_id
          LEFT JOIN shares s ON s.doc_id = d.id AND s.user_id = :me
          WHERE d.id = :id`,
    args: { me: req.user.id, id: req.params.id },
  });
  const doc = rows[0];
  if (!doc || !doc.role) fail(404, 'Document not found');
  if (RANK[doc.role] < RANK[need]) {
    fail(403, need === 'owner' ? 'Only the owner can do that' : 'You have view-only access to this document');
  }
  return doc;
}

// dbReady may be a client or a promise of one, so serverless entry points can export the app synchronously.
export function createApp(dbReady) {
  const isProd = process.env.NODE_ENV === 'production' || Boolean(process.env.VERCEL);
  const secret = process.env.SESSION_SECRET || (isProd ? null : 'dev-only-secret-do-not-use-in-production');
  if (!secret) throw new Error('SESSION_SECRET must be set in production');
  const cookieOpts = { signed: true, httpOnly: true, sameSite: 'lax', secure: isProd, maxAge: 7 * 24 * 3600 * 1000 };

  const app = express();
  app.disable('x-powered-by');
  app.use((req, res, next) => {
    res.set({
      'Content-Security-Policy': CSP,
      'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'same-origin',
    });
    next();
  });
  app.use(express.static(WEB_DIR));
  app.use(express.json({ limit: '1mb' }));
  app.use(cookieParser(secret));

  const api = express.Router();
  api.use(async (req, res, next) => {
    req.db = await dbReady;
    next();
  });

  // ---- auth (seeded accounts, signed HTTP-only cookie, no server-side session store) ----
  api.post('/login', async (req, res) => {
    const { email, password } = req.body ?? {};
    if (typeof email !== 'string' || typeof password !== 'string') fail(400, 'Email and password are required');
    const { rows } = await req.db.execute({
      sql: 'SELECT * FROM users WHERE email = ?',
      args: [email.trim().toLowerCase()],
    });
    const user = rows[0];
    if (!user || !verifyPassword(password, user.pw_hash)) fail(401, 'Wrong email or password');
    res.cookie('uid', String(user.id), cookieOpts);
    res.json({ id: user.id, name: user.name, email: user.email });
  });

  api.post('/logout', (req, res) => {
    res.clearCookie('uid', { ...cookieOpts, maxAge: undefined });
    res.json({ ok: true });
  });

  // Everything below requires a signed-in user.
  api.use(async (req, res, next) => {
    const uid = Number(req.signedCookies.uid);
    const user =
      uid &&
      (await req.db.execute({ sql: 'SELECT id, name, email FROM users WHERE id = ?', args: [uid] })).rows[0];
    if (!user) fail(401, 'Please sign in');
    req.user = user;
    next();
  });

  api.get('/me', (req, res) => res.json({ ...req.user }));

  // Feeds the share dialog's suggestions. Fine for seeded demo users; a real product
  // would not let any user enumerate the directory.
  api.get('/users', async (req, res) => {
    const { rows } = await req.db.execute({
      sql: 'SELECT id, name, email FROM users WHERE id != ? ORDER BY name',
      args: [req.user.id],
    });
    res.json(rows);
  });

  // ---- documents ----
  api.get('/documents', async (req, res) => {
    const { rows } = await req.db.execute({
      sql: `SELECT d.id, d.title, d.updated_at, u.name AS owner_name,
                   CASE WHEN d.owner_id = :me THEN 'owner' ELSE s.role END AS role,
                   (SELECT COUNT(*) FROM shares x WHERE x.doc_id = d.id) AS share_count
            FROM documents d
            JOIN users u ON u.id = d.owner_id
            LEFT JOIN shares s ON s.doc_id = d.id AND s.user_id = :me
            WHERE d.owner_id = :me OR s.user_id = :me
            ORDER BY d.updated_at DESC`,
      args: { me: req.user.id },
    });
    res.json({
      owned: rows.filter((r) => r.role === 'owner'),
      shared: rows.filter((r) => r.role !== 'owner'),
    });
  });

  api.post('/documents', async (req, res) => {
    const title = req.body?.title === undefined ? 'Untitled document' : parseTitle(req.body.title);
    res.status(201).json({ id: await createDoc(req.db, req.user.id, title) });
  });

  // File import: .txt, .md or .docx becomes a new editable document owned by the uploader.
  const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: MAX_UPLOAD_BYTES, files: 1 } });
  api.post('/documents/import', upload.single('file'), async (req, res) => {
    if (!req.file) fail(400, 'Choose a file to import');
    const { title, html } = await fileToHtml(req.file.originalname, req.file.buffer);
    const content = cleanHtml(html);
    if (content.length > MAX_CONTENT_CHARS) fail(413, 'That file is too large to import as a document');
    res.status(201).json({ id: await createDoc(req.db, req.user.id, title, content) });
  });

  api.get('/documents/:id', async (req, res) => {
    const doc = await loadDoc(req);
    const out = {
      id: doc.id,
      title: doc.title,
      content: doc.content,
      version: doc.version,
      updated_at: doc.updated_at,
      owner_name: doc.owner_name,
      role: doc.role,
    };
    if (doc.role === 'owner') {
      out.shares = (
        await req.db.execute({
          sql: `SELECT u.id, u.name, u.email, s.role FROM shares s
                JOIN users u ON u.id = s.user_id WHERE s.doc_id = ? ORDER BY u.name`,
          args: [doc.id],
        })
      ).rows;
    }
    res.json(out);
  });

  // Rename and/or save content. Content saves carry the version the client last saw; if the
  // stored version has moved on, someone else saved first and we return 409 instead of
  // silently overwriting their work (optimistic concurrency).
  api.patch('/documents/:id', async (req, res) => {
    const doc = await loadDoc(req, 'editor');
    const { title, content, version } = req.body ?? {};
    if (title === undefined && content === undefined) fail(400, 'Nothing to update');

    const newTitle = title === undefined ? null : parseTitle(title);
    let newContent = null;
    if (content !== undefined) {
      if (typeof content !== 'string') fail(400, 'Content must be a string');
      if (content.length > MAX_CONTENT_CHARS) fail(413, 'Document is too large to save');
      if (!Number.isInteger(version)) fail(400, 'A version number is required when saving content');
      newContent = cleanHtml(content);
    }

    const result = await req.db.execute({
      sql: `UPDATE documents
            SET title = COALESCE(:title, title),
                content = COALESCE(:content, content),
                version = version + :bump,
                updated_at = :now
            WHERE id = :id AND (:expected IS NULL OR version = :expected)`,
      args: {
        title: newTitle,
        content: newContent,
        bump: newContent === null ? 0 : 1,
        now: new Date().toISOString(),
        id: doc.id,
        expected: newContent === null ? null : version,
      },
    });
    if (!result.rowsAffected) {
      fail(409, 'This document was changed somewhere else since you opened it.', { version: doc.version });
    }
    const { rows } = await req.db.execute({
      sql: 'SELECT title, version, updated_at FROM documents WHERE id = ?',
      args: [doc.id],
    });
    res.json(rows[0]);
  });

  api.delete('/documents/:id', async (req, res) => {
    const doc = await loadDoc(req, 'owner');
    await req.db.batch(
      [
        { sql: 'DELETE FROM shares WHERE doc_id = ?', args: [doc.id] },
        { sql: 'DELETE FROM documents WHERE id = ?', args: [doc.id] },
      ],
      'write',
    );
    res.json({ ok: true });
  });

  // ---- sharing (owner only) ----
  api.put('/documents/:id/shares', async (req, res) => {
    const doc = await loadDoc(req, 'owner');
    const { email, role = 'viewer' } = req.body ?? {};
    if (typeof email !== 'string' || !email.trim()) fail(400, 'Enter the email of the person to share with');
    if (role !== 'viewer' && role !== 'editor') fail(400, 'Role must be viewer or editor');
    const target = (
      await req.db.execute({
        sql: 'SELECT id, name, email FROM users WHERE email = ?',
        args: [email.trim().toLowerCase()],
      })
    ).rows[0];
    if (!target) fail(404, 'No user with that email');
    if (target.id === doc.owner_id) fail(400, 'You already own this document');
    await req.db.execute({
      sql: `INSERT INTO shares (doc_id, user_id, role) VALUES (?, ?, ?)
            ON CONFLICT (doc_id, user_id) DO UPDATE SET role = excluded.role`,
      args: [doc.id, target.id, role],
    });
    res.json({ ...target, role });
  });

  api.delete('/documents/:id/shares/:userId', async (req, res) => {
    const doc = await loadDoc(req, 'owner');
    await req.db.execute({
      sql: 'DELETE FROM shares WHERE doc_id = ? AND user_id = ?',
      args: [doc.id, Number(req.params.userId) || 0],
    });
    res.json({ ok: true });
  });

  app.use('/api', api);
  app.use('/api', (req, res) => res.status(404).json({ error: 'Not found' }));

  app.use((err, req, res, next) => {
    if (err.code === 'LIMIT_FILE_SIZE') {
      return res.status(413).json({ error: `File is larger than ${MAX_UPLOAD_BYTES / 1024 / 1024} MB` });
    }
    const status = err.status || err.statusCode || (err instanceof multer.MulterError ? 400 : 500);
    if (status >= 500) console.error(err);
    res.status(status).json({
      error: status >= 500 ? 'Something went wrong on our side. Please try again.' : err.message,
      ...err.extra,
    });
  });

  return app;
}
