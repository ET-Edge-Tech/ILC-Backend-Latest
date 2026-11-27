import express, { Router } from 'express';
import { rateLimit } from 'express-rate-limit';
import { z } from 'zod';
import { auth } from '../../lib/auth.js';
import { audit } from '../../lib/audit.js';
import { prisma } from '../../lib/db.js';
import { forbidden, notFound } from '../../lib/errors.js';
import { perm } from '../../lib/rbac.js';
import { makeOpenTicket, readOpenTicket } from '../../lib/file-links.js';
import {
  confirmUpload,
  findFile,
  KINDS,
  publicFileUrl,
  requestUpload,
  storeContent,
  sweepUnattached,
  uploadsEnabled,
  streamFile,
} from '../../lib/uploads.js';

// Mounted at /api/uploads. Any signed-in person; what each role may upload is decided in lib/uploads.js.
const router = Router();

const idParam = z.object({ id: z.string().uuid('Invalid id') });
const requestSchema = z.object({
  kind: z.enum(Object.keys(KINDS)), // image, document, event_photo, chat, video
  filename: z.string().trim().min(1, 'The file needs a name').max(200),
  content_type: z.string().trim().min(1).max(120),
  size: z.number({ invalid_type_error: 'The file size is missing' }).int().positive(),
});

// Per person, so one busy person cannot use up everyone else's turns.
const requestLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 150,
  keyGenerator: (req) => req.user.id,
  standardHeaders: 'draft-7',
  legacyHeaders: false,
  validate: { ip: false },
  handler: (_req, res) => res.status(429).json({ error: 'Too many uploads. Please wait a little.' }),
});

// 1. Ask for permission to upload one file. Answers with a one-time link that the browser sends the file to.
router.post('/request', auth, requestLimiter, async (req, res) => {
  res.status(201).json(await requestUpload(req.user, requestSchema.parse(req.body)));
});

// 1b. For pictures, documents and chat files: the file itself, sent to this server as the raw request body
// (up to 25 MB). The server checks it and stores it in S3. Videos do not use this: they go straight to S3.
router.put('/:id/content', auth, express.raw({ type: '*/*', limit: '26mb' }), async (req, res) => {
  const { id } = idParam.parse(req.params);
  await storeContent(req.user, id, req.body, req.headers['content-type']);
  res.json({ message: 'Uploaded' });
});

// 2. Tell the server the file has arrived. It checks the size and the real kind of file.
router.post('/:id/confirm', auth, async (req, res) => {
  const { id } = idParam.parse(req.params);
  res.json({ file: await confirmUpload(req.user, id) });
});

// Who may open a private file.
async function mayOpen(actor, file) {
  if (file.is_public || file.uploaded_by === actor.id) return true;
  if (file.entity_type === 'resource') return true; // Knowledge is for every signed-in person
  if (file.entity_type === 'event_photo') {
    // A member's photo waiting for approval: the member (above), their own relationship manager, or an Admin who may approve photos.
    if (!(actor.perms ?? []).includes('photos.review')) return false;
    if (actor.role !== 'SPOC') return true;
    const photo = await prisma.eventPhoto.findFirst({ where: { file_id: file.id }, select: { user: { select: { spoc_id: true } } } });
    return photo?.user.spoc_id === actor.id;
  }
  if (file.entity_type === 'chat') {
    if (actor.role !== 'CEO') return false; // not even Admins: conversations are private
    const message = await prisma.memberMessage.findFirst({
      where: { attachment_file_id: file.id, OR: [{ sender_id: actor.id }, { recipient_id: actor.id }] },
      select: { id: true },
    });
    return Boolean(message);
  }
  return false;
}

// 3b. Opening a private file with a ticket from /:id/url. The ticket is the permission (a new browser tab cannot send
// the sign-in token), it names one file and expires after 5 minutes. A video asks for it in parts (Range).
router.get('/open/:ticket', async (req, res) => {
  const t = readOpenTicket(req.params.ticket);
  if (!t) throw notFound('This link has expired. Please open the file again from the portal.');
  const file = await findFile(t.fileId);
  if (!file || file.status === 'PENDING' || file.is_public) throw notFound('File not found');
  await streamFile(file, res, { download: t.download, range: req.headers.range });
});

// 3. A short-lived link to open a file. Every open of a private file is logged (the file id only).
router.get('/:id/url', auth, async (req, res) => {
  const { id } = idParam.parse(req.params);
  const download = req.query.download === '1';
  const file = await findFile(id);
  if (!file || file.status === 'PENDING') throw notFound('File not found');
  if (!(await mayOpen(req.user, file))) throw notFound('File not found'); // not "forbidden": do not reveal it exists

  if (file.is_public) return res.json({ url: publicFileUrl(file), name: file.original_name, content_type: file.content_type });

  if (download && file.entity_type === 'resource' && file.kind === 'document') {
    const resource = await prisma.resource.findFirst({ where: { file_id: file.id }, select: { view_only: true } });
    if (resource?.view_only) throw forbidden('This file can only be viewed, not downloaded.');
  }
  // A short-lived portal address (never a storage link): /api/uploads/open/<ticket>, valid for 5 minutes.
  const url = `${req.protocol}://${req.get('host')}/api/uploads/open/${makeOpenTicket(file.id, { download })}`;
  const details = { file_id: file.id, download };
  if (req.user.role === 'SPOC') audit(req, null, 'FILE_OPENED', { ...details, spoc_id: req.user.id });
  else audit(req, req.user.id, 'FILE_OPENED', details);
  res.json({ url, name: file.original_name, content_type: file.content_type, size: file.size });
});

// ---- Admin: how much is stored ---------------------------------------------------------------------------------------

// Files and space per kind, and how many uploads are waiting to be cleaned up. No file names.
router.get('/storage/summary', auth, perm('storage.manage'), async (_req, res) => {
  const groups = await prisma.fileUpload.groupBy({
    by: ['kind', 'status'],
    where: { status: { not: 'DELETED' } },
    _count: { _all: true },
    _sum: { size: true },
  });
  const kinds = {};
  let waiting = 0;
  for (const g of groups) {
    const k = (kinds[g.kind] ??= { kind: g.kind, files: 0, bytes: 0 });
    if (g.status === 'ATTACHED') {
      k.files += g._count._all;
      k.bytes += g._sum.size ?? 0;
    } else waiting += g._count._all;
  }
  res.json({
    enabled: uploadsEnabled(),
    kinds: Object.keys(KINDS).map((kind) => kinds[kind] ?? { kind, files: 0, bytes: 0 }),
    waiting, // uploaded but not saved anywhere yet; removed automatically after a day
  });
});

// Removes unused uploads older than a day right now (the hourly job does the same).
router.post('/storage/sweep', auth, perm('storage.manage'), async (req, res) => {
  const result = await sweepUnattached();
  audit(req, req.user.id, 'STORAGE_SWEPT', { removed: result.removed });
  res.json(result);
});

export default router;
