import { Router } from 'express';
import { auth } from '../../lib/auth.js';
import { perm } from '../../lib/rbac.js';
import { accessParams, accessUpdateSchema } from './access.schemas.js';
import * as service from './access.service.js';

// Mounted at /api/admin. Only the Super Admin holds 'access.manage' (it can never be handed out).
const router = Router();
const guard = [auth, perm('access.manage')];

router.get('/access', guard, async (_req, res) => res.json(await service.listAccess()));

router.patch('/access/:kind/:id', guard, async (req, res) => {
  const { kind, id } = accessParams.parse(req.params);
  res.json({ message: 'Access updated', account: await service.updateAccess(req.user, req, kind, id, accessUpdateSchema.parse(req.body)) });
});

export default router;
