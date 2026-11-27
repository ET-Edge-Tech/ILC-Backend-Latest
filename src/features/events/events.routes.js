import { Router } from 'express';
import { auth } from '../../lib/auth.js';
import { perm, rbac } from '../../lib/rbac.js';
import { eventSchema, idParam, interestIdParam, interestListQuery, interestStatusSchema, listQuery, photoFileSchema, photoIdParam, photoRejectSchema, photoReviewQuery } from './events.schemas.js';
import * as photos from './events.photos.js';
import * as interest from './events.interest.js';
import * as service from './events.service.js';
import { cateringList } from './events.catering.js';

// Mounted at /api/events. Every route: auth first, then rbac.
// Reading: any signed-in person. Writing: Admin. Booking and RSVP: members (CEO) only.
const router = Router();

router.get('/', auth, async (req, res) => {
  res.json({ events: await service.listEvents(req.user, listQuery.parse(req.query)) });
});

// ET Edge "I'm interested" requests. Relationship managers see their own members' requests; Admins see all.
// (These two-part paths come first so they are never read as an event id.)
const handlers = [auth, perm('spoc.members', 'events.manage')];

router.get('/et-edge/interests', handlers, async (req, res) => {
  res.json({ interests: await interest.listInterests(req.user, interestListQuery.parse(req.query)) });
});

router.patch('/et-edge/interests/:interestId', handlers, async (req, res) => {
  const { interestId } = interestIdParam.parse(req.params);
  res.json({ interest: await interest.setInterestStatus(req.user, req, interestId, interestStatusSchema.parse(req.body).status) });
});

// Members' own event photos. The review paths come first so they are never read as an event id.
const reviewers = [auth, perm('photos.review')];

router.get('/photos/review', reviewers, async (req, res) => {
  res.json({ photos: await photos.listForReview(req.user, photoReviewQuery.parse(req.query)) });
});

router.post('/photos/:photoId/approve', reviewers, async (req, res) => {
  const { photoId } = photoIdParam.parse(req.params);
  res.json(await photos.approvePhoto(req.user, req, photoId));
});

router.post('/photos/:photoId/reject', reviewers, async (req, res) => {
  const { photoId } = photoIdParam.parse(req.params);
  res.json(await photos.rejectPhoto(req.user, req, photoId, photoRejectSchema.parse(req.body ?? {}).reason));
});

router.delete('/photos/:photoId', auth, rbac('CEO'), async (req, res) => {
  const { photoId } = photoIdParam.parse(req.params);
  res.json(await photos.withdrawPhoto(req.user, req, photoId));
});

router.get('/:id', auth, async (req, res) => {
  const { id } = idParam.parse(req.params);
  res.json(await service.getEvent(req.user, id));
});

router.post('/', auth, perm('events.manage'), async (req, res) => {
  const event = await service.createEvent(req.user, req, eventSchema.parse(req.body));
  res.status(201).json({ event });
});

router.put('/:id', auth, perm('events.manage'), async (req, res) => {
  const { id } = idParam.parse(req.params);
  res.json({ event: await service.updateEvent(req.user, req, id, eventSchema.parse(req.body)) });
});

router.delete('/:id', auth, perm('events.manage'), async (req, res) => {
  const { id } = idParam.parse(req.params);
  res.json(await service.deleteEvent(req.user, req, id));
});

// The catering list: what attending members eat and must avoid (an Admin sees all, a relationship manager their own).
router.get('/:id/catering', auth, perm('spoc.members', 'events.manage'), async (req, res) => {
  const { id } = idParam.parse(req.params);
  if (req.query.format === 'csv') {
    res.set({ 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': 'attachment; filename="catering-list.csv"' });
    return res.send(await cateringList(req.user, req, id, { csv: true }));
  }
  res.json(await cateringList(req.user, req, id));
});

router.post('/:id/book', auth, rbac('CEO'), async (req, res) => {
  const { id } = idParam.parse(req.params);
  res.json(await service.book(req.user, req, id));
});

router.post('/:id/rsvp-no', auth, rbac('CEO'), async (req, res) => {
  const { id } = idParam.parse(req.params);
  res.json(await service.rsvpNo(req.user, req, id));
});

router.get('/:id/photos/mine', auth, rbac('CEO'), async (req, res) => {
  const { id } = idParam.parse(req.params);
  res.json({ photos: await photos.myPhotos(req.user, id), max: photos.MAX_PHOTOS_PER_EVENT });
});

router.post('/:id/photos', auth, rbac('CEO'), async (req, res) => {
  const { id } = idParam.parse(req.params);
  res.status(201).json({ photo: await photos.addPhoto(req.user, req, id, photoFileSchema.parse(req.body).file_id) });
});

router.post('/:id/interest', auth, rbac('CEO'), async (req, res) => {
  const { id } = idParam.parse(req.params);
  res.json(await interest.showInterest(req.user, req, id));
});

router.delete('/:id/interest', auth, rbac('CEO'), async (req, res) => {
  const { id } = idParam.parse(req.params);
  res.json(await interest.withdrawInterest(req.user, req, id));
});

export default router;
