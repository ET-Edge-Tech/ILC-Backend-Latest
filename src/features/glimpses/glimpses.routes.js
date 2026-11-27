import { Router } from 'express';
import { auth } from '../../lib/auth.js';
import { perm, rbac } from '../../lib/rbac.js';
import * as service from './glimpses.service.js';

// Mounted at /api/glimpses. Every route: auth first, then rbac.
// Reading: any signed-in person. Bookmarking: members and admins (a SPOC has no member row to attach a bookmark to). Adding, editing, deleting: Admin and Super Admin.
const router = Router();

router.get('/', auth, async (req, res) => {
  res.json({ glimpses: await service.listGlimpses(req.user) });
});

// IMPORTANT: "/bookmarks" must be registered BEFORE "/:id". Otherwise Express reads the word
// "bookmarks" as an id and the real bookmarks route is never reached.
router.get('/bookmarks', auth, rbac('CEO', 'ADMIN'), async (req, res) => {
  res.json({ bookmarks: await service.listBookmarks(req.user) });
});

router.post('/', auth, perm('content.manage'), async (req, res) => {
  const glimpse = await service.createGlimpse(req.user, req, service.glimpseSchema.parse(req.body));
  res.status(201).json({ glimpse });
});

router.post('/:id/bookmark', auth, rbac('CEO', 'ADMIN'), async (req, res) => {
  const { id } = service.idParam.parse(req.params);
  res.json(await service.addBookmark(req.user, id));
});

router.delete('/:id/bookmark', auth, rbac('CEO', 'ADMIN'), async (req, res) => {
  const { id } = service.idParam.parse(req.params);
  res.json(await service.removeBookmark(req.user, id));
});

router.put('/:id', auth, perm('content.manage'), async (req, res) => {
  const { id } = service.idParam.parse(req.params);
  const glimpse = await service.updateGlimpse(
    req.user,
    req,
    id,
    service.glimpseSchema.parse(req.body),
  );
  res.json({ glimpse });
});

router.delete('/:id', auth, perm('content.manage'), async (req, res) => {
  const { id } = service.idParam.parse(req.params);
  res.json(await service.deleteGlimpse(req.user, req, id));
});

export default router;
