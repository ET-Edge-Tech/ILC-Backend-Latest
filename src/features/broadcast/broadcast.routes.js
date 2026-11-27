import { Router } from 'express';
import { auth } from '../../lib/auth.js';
import { perm } from '../../lib/rbac.js';
import { broadcastSchema } from './broadcast.schemas.js';
import * as service from './broadcast.service.js';

// Mounted at /api/admin. Admin and Super Admin only.
const router = Router();

router.post('/broadcast', auth, perm('broadcast.send'), async (req, res) => {
  res.json(await service.sendBroadcast(req.user, req, broadcastSchema.parse(req.body)));
});

export default router;
