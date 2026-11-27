import { prisma } from '../../lib/db.js';
import { audit } from '../../lib/audit.js';
import { badRequest, forbidden, notFound } from '../../lib/errors.js';
import { cleanOverrides, DEFAULTS, effectivePermissions, PERMISSIONS } from '../../lib/permissions.js';
import { emitToUser, endSessions } from '../../lib/socket.js';
import { notifySecurity } from '../../lib/security-alerts.js';

const userSelect = { id: true, name: true, email: true, title: true, role: true, photo_url: true, initials: true, can_sign_in: true, permission_overrides: true };
const spocSelect = { id: true, name: true, email: true, title: true, photo_url: true, can_sign_in: true, permission_overrides: true };

const shape = (row, kind) => {
  const role = kind === 'spoc' ? 'SPOC' : row.role;
  const overrides = role === 'SUPER_ADMIN' || role === 'CEO' ? {} : cleanOverrides(role, row.permission_overrides);
  return {
    kind,
    id: row.id,
    name: row.name,
    email: row.email,
    title: row.title,
    role,
    photo_url: row.photo_url,
    initials: row.initials ?? null,
    can_sign_in: row.can_sign_in,
    overrides,
    permissions: effectivePermissions(role, row.permission_overrides),
  };
};

// Everyone who works for ILC (Admins, relationship managers, Super Admins), with what each may do.
export async function listAccess() {
  const [admins, spocs] = await Promise.all([
    prisma.user.findMany({
      where: { role: { in: ['ADMIN', 'SUPER_ADMIN'] }, profile_status: { not: 'DELETED' } },
      select: userSelect,
      orderBy: { name: 'asc' },
    }),
    prisma.spoc.findMany({ select: spocSelect, orderBy: { name: 'asc' } }),
  ]);
  return {
    catalog: PERMISSIONS.map(({ key, group, label, hint, grantable }) => ({ key, group, label, hint, grantable: grantable !== false })),
    defaults: DEFAULTS,
    staff: [...admins.map((a) => shape(a, 'user')), ...spocs.map((s) => shape(s, 'spoc'))],
  };
}

// Changes one person's sign-in switch and/or their permissions. Only the Super Admin gets here (perm 'access.manage').
export async function updateAccess(actor, req, kind, id, { can_sign_in, overrides }) {
  const target =
    kind === 'spoc'
      ? await prisma.spoc.findUnique({ where: { id }, select: spocSelect })
      : await prisma.user.findFirst({ where: { id, profile_status: { not: 'DELETED' } }, select: userSelect });
  if (!target) throw notFound('Account not found');
  const role = kind === 'spoc' ? 'SPOC' : target.role;

  if (target.id === actor.id) throw forbidden('You cannot change your own access.');
  if (role === 'SUPER_ADMIN') throw forbidden('A Super Admin account cannot be changed here.');
  if (role === 'CEO' && overrides !== undefined) throw badRequest('Members do not have permissions. Only their sign-in can be switched.');

  const data = {};
  const before = new Set(effectivePermissions(role, target.permission_overrides));
  if (can_sign_in !== undefined) data.can_sign_in = can_sign_in;
  if (overrides !== undefined) data.permission_overrides = cleanOverrides(role, overrides);
  const updated =
    kind === 'spoc'
      ? await prisma.spoc.update({ where: { id }, data, select: spocSelect })
      : await prisma.user.update({ where: { id }, data, select: userSelect });

  const after = new Set(effectivePermissions(role, updated.permission_overrides));
  audit(req, actor.id, 'ACCESS_CHANGED', {
    target_id: id,
    kind,
    added: [...after].filter((k) => !before.has(k)),
    removed: [...before].filter((k) => !after.has(k)),
    ...(can_sign_in !== undefined && { can_sign_in }),
  });

  const added = [...after].filter((k) => !before.has(k));
  const removed = [...before].filter((k) => !after.has(k));
  if (added.length || removed.length || can_sign_in !== undefined) {
    const what = [added.length && `given ${added.join(', ')}`, removed.length && `lost ${removed.join(', ')}`, can_sign_in !== undefined && `sign-in switched ${can_sign_in ? 'on' : 'off'}`].filter(Boolean).join('; ');
    notifySecurity('Access changed', `${updated.name ?? 'An account'} (${kind === 'spoc' ? 'relationship manager' : role}): ${what}.`);
  }

  // Switched off: signed out everywhere at once. Otherwise tell their open screens to refresh what they may see.
  if (can_sign_in === false) endSessions(id);
  else emitToUser(id, 'permissions_changed');

  return shape(updated, kind);
}
