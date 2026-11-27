import { Router } from 'express';
import { auth } from '../../lib/auth.js';
import { perm } from '../../lib/rbac.js';
import { devOnly } from '../../lib/dev-only.js';
import {
  assignSpocSchema,
  bulkApproveSchema,
  bulkUsersSchema,
  createUserSchema,
  hardDeleteSchema,
  idParam,
  listQuery,
  membershipSchema,
  updateUserSchema,
} from './users.schemas.js';
import * as service from './users.service.js';

// Mounted at /api/admin. Every route: auth first, then rbac. Admin and Super Admin only.
// SPOCs are never allowed to delete or edit members through these routes.
const router = Router();
// A Super Admin account is invisible to an Admin: a request about one answers "not found".
const hideSuperAdmin = async (req, _res, next) => {
  try {
    // (a malformed id is left for the route's own check, which answers 400)
    if (req.user.role !== 'SUPER_ADMIN' && idParam.safeParse(req.params).success) await service.assertVisibleTo(req.user, req.params.id);
    next();
  } catch (err) {
    next(err);
  }
};
const adminOnly = [auth, perm('members.manage'), hideSuperAdmin];

router.get('/users', adminOnly, async (req, res) => {
  const users = await service.listUsers(req.user, listQuery.parse(req.query));
  res.json({ users });
});

router.get('/users/:id', adminOnly, async (req, res) => {
  const { id } = idParam.parse(req.params);
  res.json({ user: await service.getUser(id) });
});

router.get('/stats', adminOnly, async (_req, res) => {
  res.json(await service.getStats());
});

router.post('/users', adminOnly, async (req, res) => {
  const user = await service.createUser(req.user, req, createUserSchema.parse(req.body));
  res.status(201).json({ message: 'User created successfully', user });
});

// Registered before /users/:id routes so "bulk" and "approve-many" are not read as an id.
router.post('/users/bulk', adminOnly, async (req, res) => {
  const { users } = bulkUsersSchema.parse(req.body);
  const result = await service.bulkCreate(req.user, req, users);
  res.status(201).json({
    message: `${result.created} users created, ${result.skipped.length} skipped (already exist)`,
    ...result,
  });
});

router.post('/users/approve-many', adminOnly, async (req, res) => {
  const { ids } = bulkApproveSchema.parse(req.body);
  const result = await service.approveMany(req.user, req, ids);
  res.json({ message: `${result.approved} members approved`, ...result });
});

router.patch('/users/:id', adminOnly, async (req, res) => {
  const { id } = idParam.parse(req.params);
  const user = await service.updateUser(req.user, req, id, updateUserSchema.parse(req.body));
  res.json({ message: 'Member updated', user });
});

router.patch('/users/:id/approve', adminOnly, async (req, res) => {
  const { id } = idParam.parse(req.params);
  await service.approveUser(req.user, req, id);
  res.json({ message: 'User approved successfully' });
});

router.patch('/users/:id/reject', adminOnly, async (req, res) => {
  const { id } = idParam.parse(req.params);
  await service.rejectUser(req.user, req, id);
  res.json({ message: 'User rejected. Sent back to pending' });
});

// A testing helper (skips the member's form). It does not exist in production.
router.patch('/users/:id/mark-submitted', adminOnly, devOnly(), async (req, res) => {
  const { id } = idParam.parse(req.params);
  await service.markSubmitted(req.user, req, id);
  res.json({ message: 'Marked as submitted' });
});

router.patch('/users/:id/assign-spoc', adminOnly, async (req, res) => {
  const { id } = idParam.parse(req.params);
  const { spocId } = assignSpocSchema.parse(req.body);
  const user = await service.assignSpoc(req.user, req, id, spocId);
  res.json({ message: 'SPOC assigned successfully', user });
});

router.patch('/users/:id/membership', adminOnly, async (req, res) => {
  const { id } = idParam.parse(req.params);
  const user = await service.updateMembership(req.user, req, id, membershipSchema.parse(req.body));
  res.json({ message: 'Membership dates updated', user });
});

router.post('/users/:id/extend-year', adminOnly, async (req, res) => {
  const { id } = idParam.parse(req.params);
  const user = await service.extendOneYear(req.user, req, id);
  res.json({ message: 'Membership extended by one year', user });
});

// Soft delete (reversible in spirit: data kept, account off, email freed).
router.delete('/users/:id', adminOnly, async (req, res) => {
  const { id } = idParam.parse(req.params);
  res.json(await service.softDelete(req.user, req, id));
});

// Hard delete (permanent). A separate route, and the member's name must be typed in the body,
// so it can never be triggered by accident and the name never travels in a URL.
router.post('/users/:id/hard-delete', adminOnly, async (req, res) => {
  const { id } = idParam.parse(req.params);
  const { confirm_name } = hardDeleteSchema.parse(req.body);
  res.json(await service.hardDelete(req.user, req, id, confirm_name));
});

router.get('/pending-invites', adminOnly, async (_req, res) => {
  res.json({ pending: await service.listPendingInvites() });
});

router.post('/pending-invites/send', adminOnly, async (req, res) => {
  res.json(await service.sendPendingInvites(req.user, req));
});

export default router;
