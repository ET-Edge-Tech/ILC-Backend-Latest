import { Router } from 'express';
import { z } from 'zod';
import { auth } from '../../lib/auth.js';
import { prisma } from '../../lib/db.js';
import { perm } from '../../lib/rbac.js';

// Mounted at /api/admin. SUPER ADMIN ONLY: a regular Admin gets 403.
const router = Router();
const superOnly = [auth, perm('audit.view')];

// The "Security" tab: sign-ins, locks, codes, password and access changes, blocked files.
export const SECURITY_ACTIONS = [
  'LOGIN_FAILED', 'LOGIN_BLOCKED_LOCKED', 'ACCOUNT_LOCKED', 'LOGIN_BLOCKED_ACCOUNT_OFF', 'LOGIN_CODE_SENT', 'LOGIN_CODE_FAILED',
  'LOGIN_SUCCESS', 'PASSWORD_CHANGED', 'OTP_REQUESTED', 'OTP_FAILED', 'PASSWORD_RESET', 'SIGNED_OUT_EVERYWHERE', 'ACCESS_CHANGED',
  'UPLOAD_BLOCKED', 'USER_CREATED', 'USER_HARD_DELETED', 'PASSWORD_RESET_VIA_OTP',
];

const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use the date format YYYY-MM-DD');
const query = z.object({
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(25),
  action: z.string().trim().max(60).optional(),
  category: z.enum(['security']).optional(),
  userId: z.string().uuid().optional(),
  from: day.optional(),
  to: day.optional(),
});

router.get('/audit-logs', superOnly, async (req, res) => {
  const { page, limit, action, category, userId, from, to } = query.parse(req.query);
  const where = {
    ...(action ? { action } : category === 'security' && { action: { in: SECURITY_ACTIONS } }),
    ...(userId && { user_id: userId }),
    ...((from || to) && {
      created_at: {
        ...(from && { gte: new Date(`${from}T00:00:00.000Z`) }),
        ...(to && { lte: new Date(`${to}T23:59:59.999Z`) }),
      },
    }),
  };
  const [total, logs] = await Promise.all([
    prisma.auditLog.count({ where }),
    prisma.auditLog.findMany({
      where,
      orderBy: { created_at: 'desc' },
      skip: (page - 1) * limit,
      take: limit,
      include: { user: { select: { id: true, name: true, email: true, role: true } } },
    }),
  ]);
  res.json({
    logs: logs.map((l) => ({
      id: l.id,
      action: l.action,
      details: l.details,
      ip_address: l.ip_address,
      user_agent: l.user_agent,
      created_at: l.created_at,
      user: l.user,
    })),
    pagination: { page, limit, total, totalPages: Math.max(1, Math.ceil(total / limit)) },
  });
});

// The kinds of action that exist, for the filter drop-down.
router.get('/audit-logs/actions', superOnly, async (_req, res) => {
  const rows = await prisma.auditLog.groupBy({ by: ['action'], orderBy: { action: 'asc' } });
  res.json({ actions: rows.map((r) => r.action) });
});

export default router;
