import { Router } from 'express';
import { auth } from '../../lib/auth.js';
import { rbac } from '../../lib/rbac.js';
import { getMyJourney } from '../ops/ops.service.js';

// Mounted at /api/dashboard. Members only: what a member may see about their own year with ILC.
const router = Router();

router.get('/journey', auth, rbac('CEO'), async (req, res) => {
  res.json(await getMyJourney(req.user));
});

export default router;
