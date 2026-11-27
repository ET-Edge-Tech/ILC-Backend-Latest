import { Router } from 'express';
import { prisma } from '../../lib/db.js';
import { auth } from '../../lib/auth.js';
import { perm } from '../../lib/rbac.js';

// Mounted at /api/designations. New designations are added automatically when an Admin saves a member
// with a title that is not in the list yet, so there is no separate "create" route.
const router = Router();

// The list for the "Title" drop-down on the Admin member forms.
router.get('/', auth, perm('members.manage'), async (_req, res) => {
  const rows = await prisma.designation.findMany({ orderBy: { name: 'asc' }, take: 1000 });
  res.json({ designations: rows.map((d) => d.name) });
});

export default router;
