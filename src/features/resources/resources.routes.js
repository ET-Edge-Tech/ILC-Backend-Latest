import { Router } from 'express';
import { auth } from '../../lib/auth.js';
import { perm } from '../../lib/rbac.js';
import * as service from './resources.service.js';

// Mounted at /api/resources. Every route: auth first, then rbac.
// Reading: any signed-in person. Writing: Admin and Super Admin.
const router = Router();

router.get('/', auth, async (_req, res) => {
  res.json({ resources: await service.listResources() });
});

router.post('/', auth, perm('content.manage'), async (req, res) => {
  const resource = await service.createResource(
    req.user,
    req,
    service.resourceSchema.parse(req.body),
  );
  res.status(201).json({ resource });
});

router.put('/:id', auth, perm('content.manage'), async (req, res) => {
  const { id } = service.idParam.parse(req.params);
  const resource = await service.updateResource(
    req.user,
    req,
    id,
    service.resourceSchema.parse(req.body),
  );
  res.json({ resource });
});

router.delete('/:id', auth, perm('content.manage'), async (req, res) => {
  const { id } = service.idParam.parse(req.params);
  res.json(await service.deleteResource(req.user, req, id));
});

export default router;
