import { forbidden, unauthorized } from './errors.js';

// rbac('CEO'), rbac('ADMIN'), rbac('SPOC'), rbac('SUPER_ADMIN'), or several: rbac('CEO', 'SPOC').
// 'ADMIN' also lets SUPER_ADMIN in (a Super Admin can do everything an Admin can).
// 'SUPER_ADMIN' lets only Super Admin in.
// perm('events.manage'): the person must hold that permission (a Super Admin always does). Role does not matter,
// so a relationship manager who was given an extra permission can use it. Members never hold any.
// Pass several keys to allow a person who holds ANY of them.
export function perm(...keys) {
  return (req, _res, next) => {
    if (!req.user) return next(unauthorized('Authentication required'));
    const mine = req.user.perms ?? [];
    if (!keys.some((k) => mine.includes(k))) return next(forbidden());
    next();
  };
}

export function rbac(...roles) {
  const allowed = new Set(roles);
  if (allowed.has('ADMIN')) allowed.add('SUPER_ADMIN');

  return (req, _res, next) => {
    if (!req.user) return next(unauthorized('Authentication required'));
    if (!allowed.has(req.user.role)) return next(forbidden());
    next();
  };
}
