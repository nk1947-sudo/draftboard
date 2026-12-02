import { Router } from 'express';
import multer from 'multer';
import { fail } from '../errors.js';
import { requireAuth } from '../middleware.js';
import * as s from '../schemas.js';

export function documentRoutes({ docs, collab, config }) {
  const router = Router();
  router.use(requireAuth);

  const doc = s.validate({ params: s.docParams });
  const upload = multer({
    storage: multer.memoryStorage(),
    limits: { fileSize: config.uploads.maxFileBytes, files: 1, fields: 0 },
  });

  router.get('/', s.validate({ query: s.listDocuments }), async (req, res) => {
    res.json(await docs.list(req.user.id, req.valid.query));
  });

  router.post('/', s.validate({ body: s.createDocument }), async (req, res) => {
    res.status(201).json({ id: await docs.create(req.user, req.valid.body) });
  });

  // File import: a .txt, .md or .docx file becomes a new document owned by the uploader.
  router.post('/import', upload.single('file'), async (req, res) => {
    if (!req.file) fail(400, 'invalid_upload', 'Choose a file to import');
    res.status(201).json({ id: await docs.importFile(req.user, req.file) });
  });

  router.get('/:id', doc, async (req, res) => {
    res.json(await docs.get(req.user, req.valid.params.id));
  });

  router.patch('/:id', doc, s.validate({ body: s.updateDocument }), async (req, res) => {
    res.json(await docs.update(req.user, req.valid.params.id, req.valid.body));
  });

  router.delete('/:id', doc, async (req, res) => {
    await docs.trash(req.user, req.valid.params.id);
    res.json({ ok: true });
  });

  router.post('/:id/restore', doc, async (req, res) => {
    await docs.restore(req.user, req.valid.params.id);
    res.json({ ok: true });
  });

  router.delete('/:id/permanent', doc, async (req, res) => {
    await docs.deletePermanently(req.user, req.valid.params.id);
    res.json({ ok: true });
  });

  // A token for this document's live editing room, with the caller's role. Off unless configured.
  router.post('/:id/collab-token', doc, async (req, res) => {
    if (!config.collab) fail(404, 'not_found', 'Live editing is not enabled');
    res.json(await collab.authorize(req.user, req.valid.params.id));
  });

  router.post('/:id/duplicate', doc, async (req, res) => {
    res.status(201).json({ id: await docs.duplicate(req.user, req.valid.params.id) });
  });

  router.put('/:id/star', doc, s.validate({ body: s.star }), async (req, res) => {
    await docs.setStar(req.user, req.valid.params.id, req.valid.body.starred);
    res.json({ starred: req.valid.body.starred });
  });

  router.get('/:id/export', doc, s.validate({ query: s.exportQuery }), async (req, res) => {
    const file = await docs.export(req.user, req.valid.params.id, req.valid.query.format);
    res.attachment(file.filename).type(file.mime).send(file.body);
  });

  // ---- version history and activity ----
  router.get('/:id/versions', doc, async (req, res) => {
    res.json({ versions: await docs.listVersions(req.user, req.valid.params.id) });
  });

  const versionParams = s.validate({ params: s.docParams.extend(s.idParam('versionId').shape) });
  router.get('/:id/versions/:versionId', versionParams, async (req, res) => {
    res.json(await docs.getVersion(req.user, req.valid.params.id, req.valid.params.versionId));
  });

  router.post('/:id/versions/:versionId/restore', versionParams, async (req, res) => {
    res.json(await docs.restoreVersion(req.user, req.valid.params.id, req.valid.params.versionId));
  });

  router.get('/:id/activity', doc, async (req, res) => {
    res.json({ activity: await docs.listActivity(req.user, req.valid.params.id) });
  });

  // ---- sharing ----
  router.put('/:id/shares', doc, s.validate({ body: s.share }), async (req, res) => {
    res.json(await docs.share(req.user, req.valid.params.id, req.valid.body));
  });

  // Declared before /:userId so "me" is not parsed as a user id.
  router.delete('/:id/shares/me', doc, async (req, res) => {
    await docs.leave(req.user, req.valid.params.id);
    res.json({ ok: true });
  });

  router.delete(
    '/:id/shares/:userId',
    s.validate({ params: s.docParams.extend(s.idParam('userId').shape) }),
    async (req, res) => {
      await docs.unshare(req.user, req.valid.params.id, req.valid.params.userId);
      res.json({ ok: true });
    },
  );

  router.delete(
    '/:id/invitations/:email',
    s.validate({ params: s.docParams.extend(s.emailParam.shape) }),
    async (req, res) => {
      await docs.revokeInvitation(req.user, req.valid.params.id, req.valid.params.email);
      res.json({ ok: true });
    },
  );

  router.post('/:id/transfer', doc, s.validate({ body: s.transfer }), async (req, res) => {
    await docs.transferOwnership(req.user, req.valid.params.id, req.valid.body.userId);
    res.json({ ok: true });
  });

  return router;
}
