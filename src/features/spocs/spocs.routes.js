import { Router } from 'express';
import { auth } from '../../lib/auth.js';
import { perm } from '../../lib/rbac.js';
import * as service from './spocs.service.js';

// Mounted at /api/admin. Admin and Super Admin only.
const router = Router();
const adminOnly = [auth, perm('spocs.manage')];
const canSeeSpocs = [auth, perm('spocs.manage', 'members.manage')];

router.get('/spocs', canSeeSpocs, async (_req, res) => {
  res.json({ spocs: await service.listSpocs() });
});

router.post('/spocs', adminOnly, async (req, res) => {
  const spoc = await service.createSpoc(req.user, req, service.createSpocSchema.parse(req.body));
  res.status(201).json({ message: 'SPOC created', spoc });
});

router.post('/spocs/bulk', adminOnly, async (req, res) => {
  const { spocs } = service.bulkSpocsSchema.parse(req.body);
  res.status(201).json(await service.bulkCreateSpocs(req.user, req, spocs));
});

router.post('/spocs/:id/handover', adminOnly, async (req, res) => {
  const { id } = service.spocIdParam.parse(req.params);
  const { to_spoc_id } = service.handoverSchema.parse(req.body);
  res.json(await service.handover(req.user, req, id, to_spoc_id));
});

router.delete('/spocs/:id', adminOnly, async (req, res) => {
  const { id } = service.spocIdParam.parse(req.params);
  res.json(await service.deleteSpoc(req.user, req, id));
});

export default router;
