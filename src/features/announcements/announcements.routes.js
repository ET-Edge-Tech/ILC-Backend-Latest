import { Router } from 'express';
import { auth } from '../../lib/auth.js';
import { perm } from '../../lib/rbac.js';
import * as service from './announcements.service.js';

// Mounted at /api/announcements. Every route: auth first, then rbac.
// Reading: any signed-in person. Writing: Admin and Super Admin. Delete only hides the post.
const router = Router();

router.get('/', auth, async (_req, res) => {
  res.json({ announcements: await service.listAnnouncements() });
});

router.post('/', auth, perm('content.manage'), async (req, res) => {
  const announcement = await service.createAnnouncement(
    req.user,
    req,
    service.announcementSchema.parse(req.body),
  );
  res.status(201).json({ announcement });
});

router.put('/:id', auth, perm('content.manage'), async (req, res) => {
  const { id } = service.idParam.parse(req.params);
  const announcement = await service.updateAnnouncement(
    req.user,
    req,
    id,
    service.announcementSchema.parse(req.body),
  );
  res.json({ announcement });
});

router.delete('/:id', auth, perm('content.manage'), async (req, res) => {
  const { id } = service.idParam.parse(req.params);
  res.json(await service.deleteAnnouncement(req.user, req, id));
});

export default router;
