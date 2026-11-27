import { Router } from 'express';
import { z } from 'zod';
import { auth } from '../../lib/auth.js';
import { prisma } from '../../lib/db.js';

// Mounted at /api/notifications. Any logged-in person. A notification belongs either to a member/admin
// (user_id) or to a SPOC (spoc_id), so every query below is limited to the caller's own column.
const router = Router();

const ownerOf = (user) => (user.role === 'SPOC' ? { spoc_id: user.id } : { user_id: user.id });

router.get('/', auth, async (req, res) => {
  const owner = ownerOf(req.user);
  const [notifications, unread] = await Promise.all([
    prisma.notification.findMany({ where: owner, orderBy: { created_at: 'desc' }, take: 20 }),
    prisma.notification.count({ where: { ...owner, is_read: false } }),
  ]);
  res.json({ notifications, unread });
});

// Registered before "/:id/read" so "read-all" is not read as an id.
router.patch('/read-all', auth, async (req, res) => {
  await prisma.notification.updateMany({
    where: { ...ownerOf(req.user), is_read: false },
    data: { is_read: true },
  });
  res.json({ message: 'All marked as read' });
});

router.patch('/:id/read', auth, async (req, res) => {
  const { id } = z.object({ id: z.string().uuid('Invalid id') }).parse(req.params);
  // Scoped to the caller, so nobody can mark someone else's notification.
  await prisma.notification.updateMany({ where: { id, ...ownerOf(req.user) }, data: { is_read: true } });
  res.json({ message: 'Marked as read' });
});

export default router;
