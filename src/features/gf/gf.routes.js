import { Router } from 'express';
import { auth } from '../../lib/auth.js';
import { perm, rbac } from '../../lib/rbac.js';
import { draftSchema, editAnswersSchema, entryParam, submitSchema } from './gf.schemas.js';
import * as service from './gf.service.js';
import { audit } from '../../lib/audit.js';
import { editAnswers, getAnswerSheet, listProgress, refreshMemberFacts } from './gf.progress.js';
import { z } from 'zod';

// Mounted at /api/gf. Every route: auth first, then rbac.
const router = Router();

// The questions come live from WordPress (Admins can preview them too).
router.get('/form', auth, rbac('CEO', 'ADMIN'), async (_req, res) => {
  res.json(await service.getForm());
});

router.get('/draft', auth, rbac('CEO'), async (req, res) => {
  res.json(await service.getDraft(req.user.id));
});

router.post('/draft', auth, rbac('CEO'), async (req, res) => {
  await service.saveDraft(req.user.id, draftSchema.parse(req.body));
  res.json({ message: 'Draft saved' });
});

router.delete('/draft', auth, rbac('CEO'), async (req, res) => {
  await service.deleteDraft(req.user.id);
  res.json({ message: 'Draft deleted' });
});

router.post('/submit', auth, rbac('CEO'), async (req, res) => {
  const { values } = submitSchema.parse(req.body);
  res.json(await service.submit(req.user, req, values));
});

// One member's answer sheet (used by the Form Progress page, built later).
router.get('/entry/:entryId', auth, perm('forms.view'), async (req, res) => {
  const { entryId } = entryParam.parse(req.params);
  res.json(await service.getEntry(entryId));
});

// How far every member has got (no answers). Admin only.
router.get('/progress', auth, perm('forms.view'), async (_req, res) => {
  res.json(await listProgress());
});

// One member's answers. Admin only, and every look is logged (the answers are personal details).
router.get('/progress/:userId', auth, perm('forms.view'), async (req, res) => {
  const { userId } = z.object({ userId: z.string().uuid('Invalid id') }).parse(req.params);
  const sheet = await getAnswerSheet(userId);
  audit(req, req.user.id, 'FORM_ANSWERS_VIEWED', { target_id: userId });
  res.json(sheet);
});

// An Admin corrects some of a member's answers. Saved in the portal only; WordPress is never changed.
// The log holds the member id and the question ids, never the answers themselves.
router.patch('/progress/:userId', auth, perm('forms.view'), async (req, res) => {
  const { userId } = z.object({ userId: z.string().uuid('Invalid id') }).parse(req.params);
  const { answers } = editAnswersSchema.parse(req.body);
  const { changed, sheet } = await editAnswers(userId, answers);
  audit(req, req.user.id, 'FORM_ANSWERS_EDITED', { target_id: userId, field_ids: changed });
  res.json(sheet);
});

// Copies date of birth, diet, allergies and city from the form into the portal (for birthdays and the SPOC tools).
// Admin only. The log holds counts only.
router.post('/facts/refresh', auth, perm('members.manage'), async (req, res) => {
  const result = await refreshMemberFacts();
  audit(req, req.user.id, 'MEMBER_FACTS_REFRESHED', result);
  res.json(result);
});

export default router;
