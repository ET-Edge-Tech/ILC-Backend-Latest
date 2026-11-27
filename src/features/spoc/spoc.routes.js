import { Router } from 'express';
import { z } from 'zod';
import { auth } from '../../lib/auth.js';
import { perm, rbac } from '../../lib/rbac.js';
import { listProgress } from '../gf/gf.progress.js';
import { opsRouter } from '../ops/ops.routes.js';
import { membershipSchema } from '../users/users.schemas.js';
import * as service from './spoc.service.js';

// Mounted at /api/spoc. SPOC only. Every query is limited to the SPOC's OWN members (spoc_id from the
// token), so a SPOC can never see or change another SPOC's members.
const router = Router();
const guard = [auth, rbac('SPOC')];
const canWork = [...guard, perm('spoc.members')];
const canReview = [...guard, perm('spoc.review')];
const idParam = z.object({ id: z.string().uuid('Invalid id') });

router.get('/ceos-progress', canWork, async (req, res) => {
  res.json(await listProgress({ spoc_id: req.user.id }));
});

// Members who have submitted their profile and wait for a decision.
router.get('/review', canReview, async (req, res) => res.json(await service.listReview(req.user)));

router.post('/members/:id/approve', canReview, async (req, res) => {
  const { id } = idParam.parse(req.params);
  res.json(await service.approve(req.user, req, id));
});

router.post('/members/:id/reject', canReview, async (req, res) => {
  const { id } = idParam.parse(req.params);
  res.json(await service.reject(req.user, req, id));
});

router.patch('/members/:id/membership', canReview, async (req, res) => {
  const { id } = idParam.parse(req.params);
  res.json(await service.setMembership(req.user, req, id, membershipSchema.parse(req.body)));
});

// The Operations module: signals, members and the tracker (SPOC's own members only).
router.use('/ops', opsRouter('SPOC'));

export default router;
