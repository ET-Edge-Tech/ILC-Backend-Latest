import { prisma } from './db.js';
import { unauthorized } from './errors.js';
import { hashToken, verifyToken } from './jwt.js';
import { effectivePermissions } from './permissions.js';
import { env } from './env.js';

// Middleware order is always: auth, then rbac.
// Reads the Bearer token, checks the signature, checks the blacklist, sets req.user.
const STAFF = ['ADMIN', 'SUPER_ADMIN', 'SPOC'];
const TOUCH_MS = 60_000; // "last active" is saved at most once a minute

// Two more checks on a valid token:
//  - it was made after the account's cut-off ("sign out of all devices", or a new password);
//  - staff only: it has been used in the last STAFF_IDLE_MINUTES (members keep their 24-hour sign-in).
export function checkSession(payload, account, kind) {
  const cutOff = account.sessions_valid_after?.getTime();
  if (cutOff && (payload.iat ?? 0) * 1000 < cutOff - 999) throw unauthorized('Session expired. Please log in again.');
  if (!STAFF.includes(payload.role)) return;
  const now = Date.now();
  const last = account.last_active_at?.getTime();
  if (last && now - last > env.STAFF_IDLE_MINUTES * 60_000) throw unauthorized('You were signed out after a while without activity. Please sign in again.');
  if (!last || now - last > TOUCH_MS) {
    const table = kind === 'spoc' ? prisma.spoc : prisma.user;
    table.update({ where: { id: account.id ?? payload.id }, data: { last_active_at: new Date(now) } }).catch(() => {});
  }
}

export async function auth(req, _res, next) {
  try {
    const header = req.headers.authorization || '';
    const token = header.startsWith('Bearer ') ? header.slice(7) : null;
    if (!token) throw unauthorized('Authentication required');

    let payload;
    try {
      payload = verifyToken(token);
    } catch {
      throw unauthorized('Invalid or expired token');
    }

    // Both checks at the same time (one database round trip instead of two in a row).
    // A deleted member's or SPOC's token must stop working at once (SPOC ids live in another table).
    // The role must also still match the account, so a role change takes effect straight away.
    // An account that an Admin has switched off (can_sign_in = false) stops working at once too.
    // Permissions are read fresh on every request, so a change made on the Access screen applies straight away.
    const isSpoc = payload.role === 'SPOC';
    const [blocked, account] = await Promise.all([
      prisma.tokenBlacklist.findUnique({ where: { token_hash: hashToken(token) }, select: { id: true } }),
      isSpoc
        ? prisma.spoc.findUnique({
            where: { id: payload.id },
            select: { id: true, can_sign_in: true, permission_overrides: true, sessions_valid_after: true, last_active_at: true },
          })
        : prisma.user.findUnique({
            where: { id: payload.id },
            select: { id: true, profile_status: true, role: true, can_sign_in: true, permission_overrides: true, sessions_valid_after: true, last_active_at: true },
          }),
    ]);
    if (blocked) throw unauthorized('Session expired. Please log in again.');
    if (!account || !account.can_sign_in || (!isSpoc && (account.profile_status === 'DELETED' || account.role !== payload.role))) {
      throw unauthorized('Session expired. Please log in again.');
    }
    checkSession(payload, account, isSpoc ? 'spoc' : 'user');
    const perms = effectivePermissions(isSpoc ? 'SPOC' : account.role, account.permission_overrides);

    req.user = { ...payload, perms };
    req.token = token;
    next();
  } catch (err) {
    next(err);
  }
}
