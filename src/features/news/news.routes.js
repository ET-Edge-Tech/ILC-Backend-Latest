import { Router } from 'express';
import { z } from 'zod';
import { auth } from '../../lib/auth.js';
import { audit } from '../../lib/audit.js';
import { AppError } from '../../lib/errors.js';
import { perm, rbac } from '../../lib/rbac.js';
import * as service from './news.service.js';
import { syncNews } from './news.sync.js';
import { enrichArticles } from './news.ai.js';

// Mounted at /api/news. Members, relationship managers and Admins read; members save. Comments are switched off
// (the owner's decision): nobody can add one. Older comments can still be read and removed by an Admin.
const router = Router();
const readers = [auth, rbac('CEO', 'ADMIN', 'SPOC')];
const members = [auth, rbac('CEO')];
const admins = [auth, perm('content.manage')];

const idParam = z.object({ id: z.string().uuid('Invalid id') });
const commentIdParam = z.object({ cid: z.string().uuid('Invalid id') });
const listQuery = z
  .object({
    filter: z.enum(['foryou', 'industry', 'related', 'saved', 'all', 'theme']).default('foryou'),
    theme: z.string().trim().min(1).max(60).optional(),
    page: z.coerce.number().int().min(1).max(50).default(1),
  })
  .refine((q) => q.filter !== 'theme' || q.theme, { message: 'Pick a topic', path: ['theme'] });
const settingsSchema = z
  .object({ full_text: z.boolean({ invalid_type_error: 'Send true or false' }), ai_enabled: z.boolean({ invalid_type_error: 'Send true or false' }) })
  .partial()
  .strict()
  .refine((v) => Object.keys(v).length > 0, 'Nothing to change');

router.get('/themes', readers, async (_req, res) => {
  res.json({ themes: await service.listThemes() });
});

// Admin: the setting, when the feed was last read, and a "read it now" button. (Two-part paths first.)
router.get('/admin/status', admins, async (_req, res) => {
  res.json(await service.adminStatus());
});

router.put('/admin/settings', admins, async (req, res) => {
  res.json(await service.setNewsSettings(req.user, req, settingsSchema.parse(req.body)));
});

router.post('/admin/sync', admins, async (req, res) => {
  let result;
  try {
    result = await syncNews();
  } catch (err) {
    console.error('News sync failed:', err.message);
    throw new AppError(502, 'The news feed could not be read. Please try again later.');
  }
  audit(req, req.user.id, 'NEWS_SYNCED', { fetched: result.fetched, saved: result.saved, removed: result.removed });
  enrichArticles().catch((err) => console.error('News AI failed:', err.message)); // in the background: the button answers at once
  res.json(result);
});

router.delete('/comments/:cid', [auth, rbac('CEO', 'ADMIN')], async (req, res) => {
  res.json(await service.deleteComment(req.user, req, commentIdParam.parse(req.params).cid));
});

router.get('/', readers, async (req, res) => {
  res.json(await service.listArticles(req.user, listQuery.parse(req.query)));
});

router.get('/:id', readers, async (req, res) => {
  res.json(await service.getArticle(req.user, idParam.parse(req.params).id));
});

router.post('/:id/save', members, async (req, res) => {
  res.json(await service.save(req.user, idParam.parse(req.params).id));
});

router.delete('/:id/save', members, async (req, res) => {
  res.json(await service.unsave(req.user, idParam.parse(req.params).id));
});

router.get('/:id/comments', readers, async (req, res) => {
  res.json(await service.listComments(req.user, idParam.parse(req.params).id));
});

export default router;
