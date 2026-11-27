import { Router } from 'express';
import { z } from 'zod';
import { auth } from '../../lib/auth.js';
import { notFound } from '../../lib/errors.js';
import { rbac } from '../../lib/rbac.js';
import * as service from './calendar.service.js';

// Mounted at /api/calendar. The link and reset are for members. The .ics file itself has no sign-in:
// the long secret in its address is the key, and a calendar app cannot sign in.
const router = Router();
const members = [auth, rbac('CEO')];
const baseUrl = (req) => `${req.protocol}://${req.get('host')}`;

router.get('/link', members, async (req, res) => {
  res.json(await service.getLink(req.user, baseUrl(req)));
});

router.post('/link/reset', members, async (req, res) => {
  res.json(await service.resetLink(req.user, req, baseUrl(req)));
});

const fileParam = z.object({ file: z.string().max(80) });
router.get('/:file', async (req, res) => {
  const { file } = fileParam.parse(req.params);
  const feed = file.endsWith('.ics') ? await service.feedFor(file.slice(0, -4)) : null;
  if (!feed) throw notFound('Calendar not found');
  res.set({
    'Content-Type': 'text/calendar; charset=utf-8',
    'Cache-Control': 'private, max-age=300',
    'Content-Disposition': 'inline; filename="ilc-events.ics"',
  });
  res.send(feed);
});

export default router;
