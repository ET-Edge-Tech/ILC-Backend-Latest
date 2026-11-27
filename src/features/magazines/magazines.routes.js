import { Router } from 'express';
import { rateLimit } from 'express-rate-limit';
import { auth } from '../../lib/auth.js';
import { perm, rbac } from '../../lib/rbac.js';
import * as service from './magazines.service.js';

// Mounted at /api/magazines. Members, relationship managers and Admins read; Admins with content access add and change issues.
const router = Router();
const readers = [auth, rbac('CEO', 'ADMIN', 'SPOC')];
const admins = [auth, perm('content.manage')];

// A PDF can be large, so one person may only open so many per quarter hour.
const fileLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 40,
  keyGenerator: (req) => req.user.id,
  standardHeaders: 'draft-7',
  legacyHeaders: false,
  validate: { ip: false },
  handler: (_req, res) => res.status(429).json({ error: 'Too many requests. Please wait a little.' }),
});

router.get('/', readers, async (req, res) => {
  res.json(await service.listIssues(req.user));
});

router.post('/', admins, async (req, res) => {
  res.status(201).json({ issue: await service.createIssue(req.user, req, service.issueSchema.parse(req.body)) });
});

router.get('/:id', readers, async (req, res) => {
  res.json(await service.getIssue(req.user, service.idParam.parse(req.params).id));
});

// The PDF for the flip book reader (read inside the portal).
router.get('/:id/file', readers, fileLimiter, async (req, res) => {
  const bytes = await service.pdfBytes(req.user, req, service.idParam.parse(req.params).id);
  res.set({ 'Content-Type': 'application/pdf', 'Cache-Control': 'private, max-age=300', 'Content-Disposition': 'inline; filename="magazine.pdf"', 'X-Content-Type-Options': 'nosniff' });
  res.send(bytes);
});

router.get('/:id/download', readers, fileLimiter, async (req, res) => {
  const { bytes, name } = await service.downloadFile(req.user, req, service.idParam.parse(req.params).id);
  res.set({ 'Content-Type': 'application/pdf', 'Cache-Control': 'private, no-store', 'Content-Disposition': `attachment; filename="${name}"`, 'X-Content-Type-Options': 'nosniff' });
  res.send(bytes);
});

// Remember the last page read (members).
router.put('/:id/progress', [auth, rbac('CEO')], async (req, res) => {
  res.json(await service.saveProgress(req.user, service.idParam.parse(req.params).id, service.progressSchema.parse(req.body).page));
});

router.put('/:id', admins, async (req, res) => {
  const { id } = service.idParam.parse(req.params);
  res.json({ issue: await service.updateIssue(req.user, req, id, service.issueSchema.parse(req.body)) });
});

router.delete('/:id', admins, async (req, res) => {
  res.json(await service.deleteIssue(req.user, req, service.idParam.parse(req.params).id));
});

export default router;
