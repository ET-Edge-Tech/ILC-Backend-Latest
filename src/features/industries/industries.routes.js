import { Router } from 'express';
import { auth } from '../../lib/auth.js';
import { perm } from '../../lib/rbac.js';
import { industryCreateSchema, industryParam, industryUpdateSchema } from './industries.schemas.js';
import * as service from './industries.service.js';

// Mounted at /api/industries. Anyone signed in may read the list (it fills the pickers and filters);
// changing it needs "Manage members".
const router = Router();
const manage = [auth, perm('members.manage')];

router.get('/', auth, async (req, res) => {
  const withCount = (req.user.perms ?? []).includes('members.manage');
  res.json({ industries: await service.listIndustries({ withCount }) });
});

router.post('/', manage, async (req, res) => {
  res.status(201).json({ industry: await service.createIndustry(req.user, req, industryCreateSchema.parse(req.body)) });
});

router.patch('/:id', manage, async (req, res) => {
  const { id } = industryParam.parse(req.params);
  res.json({ industry: await service.updateIndustry(req.user, req, id, industryUpdateSchema.parse(req.body)) });
});

router.delete('/:id', manage, async (req, res) => {
  const { id } = industryParam.parse(req.params);
  res.json(await service.deleteIndustry(req.user, req, id));
});

export default router;
