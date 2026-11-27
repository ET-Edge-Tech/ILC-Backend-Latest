import { Router } from 'express';
import { z } from 'zod';
import { auth } from '../../lib/auth.js';
import { audit } from '../../lib/audit.js';
import { perm } from '../../lib/rbac.js';
import { prisma } from '../../lib/db.js';

// Mounted at /api/admin. There is only ever one settings row (id = true): read it and update it.
const router = Router();
const adminOnly = [auth, perm('members.manage')];

const updateSchema = z.object({ bulk_upload_hold_emails: z.boolean() });

router.get('/settings', adminOnly, async (_req, res) => {
  const settings = await prisma.systemSettings.upsert({
    where: { id: true },
    create: { id: true },
    update: {},
  });
  res.json(settings);
});

router.put('/settings', adminOnly, async (req, res) => {
  const data = updateSchema.parse(req.body);
  const settings = await prisma.systemSettings.upsert({
    where: { id: true },
    create: { id: true, ...data },
    update: data,
  });
  audit(req, req.user.id, 'SETTINGS_UPDATED', data);
  res.json({ message: 'Settings updated', settings });
});

export default router;
