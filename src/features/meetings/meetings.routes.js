import { Router } from 'express';
import { auth } from '../../lib/auth.js';
import { rbac } from '../../lib/rbac.js';
import { counterSchema, idParam, requestSchema, settingsSchema, slotsQuery } from './meetings.schemas.js';
import * as service from './meetings.service.js';

// Mounted at /api/meetings. Members (CEO) only. Every route: auth first, then rbac.
const router = Router();
const members = [auth, rbac('CEO')];

router.get('/', members, async (req, res) => {
  res.json(await service.myMeetings(req.user));
});

router.put('/settings', members, async (req, res) => {
  res.json(await service.setHidden(req.user, req, settingsSchema.parse(req.body).hidden));
});

router.get('/event/:id/attendees', members, async (req, res) => {
  const { id } = idParam.parse(req.params);
  res.json(await service.attendees(req.user, id));
});

router.get('/event/:id/slots', members, async (req, res) => {
  const { id } = idParam.parse(req.params);
  res.json(await service.freeSlots(req.user, id, slotsQuery.parse(req.query).with));
});

router.post('/event/:id', members, async (req, res) => {
  const { id } = idParam.parse(req.params);
  res.status(201).json(await service.request(req.user, req, id, requestSchema.parse(req.body)));
});

router.post('/:id/accept', members, async (req, res) => {
  res.json(await service.accept(req.user, req, idParam.parse(req.params).id));
});

router.post('/:id/decline', members, async (req, res) => {
  res.json(await service.decline(req.user, req, idParam.parse(req.params).id));
});

router.post('/:id/cancel', members, async (req, res) => {
  res.json(await service.cancel(req.user, req, idParam.parse(req.params).id));
});

router.post('/:id/counter', members, async (req, res) => {
  res.json(await service.counter(req.user, req, idParam.parse(req.params).id, counterSchema.parse(req.body)));
});

export default router;
