import crypto from 'node:crypto';
import bcrypt from 'bcryptjs';
import { prisma } from '../../lib/db.js';
import { badRequest, notFound, unauthorized } from '../../lib/errors.js';
import { hashToken, signToken } from '../../lib/jwt.js';
import { sendAccountLockedEmail, sendLoginCodeEmail, sendNewSignInEmail, sendOtpEmail, sendPasswordChangedEmail, sendRenewalRequestEmail } from '../../lib/email.js';
import { env } from '../../lib/env.js';
import { BCRYPT_ROUNDS, hashPassword, needsRehash, weakPasswordReason } from '../../lib/passwords.js';
import { notifySecurity } from '../../lib/security-alerts.js';
import { computeInitials } from '../../lib/initials.js';
import { notifyUser } from '../../lib/notify.js';
import { SPOC_CONTACT_SELECT } from '../../lib/spoc-contact.js';
import { effectivePermissions } from '../../lib/permissions.js';
import { assertIndustry, industrySelect } from '../../lib/industry.js';
import { deleteByUrl, resolvePhoto } from '../../lib/s3.js';
import { comparePassword, hashWithRounds } from '../../lib/password-pool.js';

const DAY_MS = 24 * 60 * 60 * 1000;
const OTP_MINUTES = 10;
const LOCK_AFTER = 10; // wrong passwords in a row before the account is locked
const LOCK_MINUTES = 15;
const CODE_MINUTES = 10; // staff sign-in code
const CODE_TRIES = 5;
const CODE_SENDS = 3;
const STAFF_ROLES = ['ADMIN', 'SUPER_ADMIN', 'SPOC'];

// Compared when the email is unknown, so "no such user" takes as long as "wrong password".
const DUMMY_HASH = bcrypt.hashSync('not-a-real-password', BCRYPT_ROUNDS);

const dateOnly = (d) => (d ? d.toISOString().slice(0, 10) : null);

// ---- token + user shapes ----------------------------------------------------

function memberTokenPayload(u) {
  return {
    id: u.id,
    email: u.email,
    name: u.name,
    title: u.title,
    initials: u.initials,
    role: u.role,
    isFirstLogin: u.is_first_login,
    profileStatus: u.profile_status,
    spoc_id: u.spoc_id,
  };
}

function spocTokenPayload(s) {
  return {
    id: s.id,
    email: s.email,
    name: s.name,
    title: s.title,
    initials: null,
    role: 'SPOC',
    isFirstLogin: s.is_first_login,
    profileStatus: 'APPROVED',
    spoc_id: null,
  };
}

// What the browser gets back. membership_end lets the app show the Expired screen.
function publicUser(payload, extra) {
  return {
    ...payload,
    photo_url: extra.photo_url ?? null,
    membership_end: dateOnly(extra.membership_end),
    // What this person may do, so the menu shows only what they can use. The server checks every request too.
    permissions: effectivePermissions(payload.role, extra.permission_overrides),
  };
}

function sessionFor(payload, extra) {
  return { token: signToken(payload), user: publicUser(payload, extra) };
}

// ---- login / logout -----------------------------------------------------------

// The account behind an email: a member or staff account first, else a relationship manager.
async function accountFor(email) {
  const user = await prisma.user.findUnique({ where: { email } });
  if (user && user.profile_status !== 'DELETED') return { kind: 'user', row: user, role: user.role };
  const spoc = await prisma.spoc.findUnique({ where: { email } });
  if (spoc?.password_hash) return { kind: 'spoc', row: spoc, role: 'SPOC' };
  return null;
}

const table = (kind) => (kind === 'spoc' ? prisma.spoc : prisma.user);

// A wrong password: count it, and lock the account for a while after too many in a row (kept in the database,
// so a server restart does not reset it). The owner gets an email and the Super Admins an alert.
async function wrongPassword(acc) {
  const updated = await table(acc.kind).update({ where: { id: acc.row.id }, data: { failed_logins: { increment: 1 } }, select: { failed_logins: true } });
  if (updated.failed_logins < LOCK_AFTER) return false;
  const locked_until = new Date(Date.now() + LOCK_MINUTES * 60_000);
  await table(acc.kind).update({ where: { id: acc.row.id }, data: { failed_logins: 0, locked_until } });
  if (acc.row.email) sendAccountLockedEmail({ to: acc.row.email, name: acc.row.name, minutes: LOCK_MINUTES });
  notifySecurity('Account locked', `${acc.role === 'CEO' ? 'A member account' : `The ${acc.role === 'SPOC' ? 'relationship manager' : 'staff'} account of ${acc.row.name}`} was locked for ${LOCK_MINUTES} minutes after ${LOCK_AFTER} wrong passwords in a row.`);
  return true;
}

// The session for a signed-in account, after the password (and for staff the emailed code) was right.
async function startSession(acc) {
  const data = { failed_logins: 0, locked_until: null, ...(STAFF_ROLES.includes(acc.role) && { last_active_at: new Date() }) };
  const row = await table(acc.kind).update({ where: { id: acc.row.id }, data });
  const payload = acc.kind === 'spoc' ? spocTokenPayload(row) : memberTokenPayload(row);
  return { ...sessionFor(payload, row), userId: row.id, role: acc.role };
}

// `ctx` = { device } from the request, for the "new sign-in" email.
export async function login(email, password, ctx = {}) {
  const acc = await accountFor(email);
  if (!acc) {
    await comparePassword(password, DUMMY_HASH); // the same time as a real check, so unknown emails cannot be spotted
    return { failed: true, userId: null };
  }
  if (acc.row.locked_until && acc.row.locked_until > new Date()) {
    await comparePassword(password, DUMMY_HASH);
    return { locked: true, userId: acc.kind === 'user' ? acc.row.id : null, spocId: acc.kind === 'spoc' ? acc.row.id : null };
  }
  if (!(await comparePassword(password, acc.row.password_hash))) {
    const justLocked = await wrongPassword(acc);
    return { failed: true, justLocked, userId: acc.kind === 'user' ? acc.row.id : null, spocId: acc.kind === 'spoc' ? acc.row.id : null };
  }
  // Right password. Older, weaker scrambling is upgraded now, while the password is known.
  if (needsRehash(acc.row.password_hash)) await table(acc.kind).update({ where: { id: acc.row.id }, data: { password_hash: await hashPassword(password) } });
  // An Admin has switched this account off.
  if (!acc.row.can_sign_in) return { disabled: true, userId: acc.kind === 'user' ? acc.row.id : null, spocId: acc.kind === 'spoc' ? acc.row.id : null };

  // Staff: a second step, a code sent by email.
  if (env.STAFF_2FA_ENABLED && STAFF_ROLES.includes(acc.role)) {
    await table(acc.kind).update({ where: { id: acc.row.id }, data: { failed_logins: 0 } });
    const code = String(crypto.randomInt(100000, 1000000));
    const challenge = await prisma.loginChallenge.create({
      data: {
        ...(acc.kind === 'spoc' ? { spoc_id: acc.row.id } : { user_id: acc.row.id }),
        code_hash: await hashWithRounds(code, 10),
        expires_at: new Date(Date.now() + CODE_MINUTES * 60_000),
      },
    });
    sendLoginCodeEmail({ to: acc.row.email, name: acc.row.name, code });
    return { mfa: true, challenge: challenge.id, email_hint: maskEmail(acc.row.email), device: ctx.device, userId: acc.kind === 'user' ? acc.row.id : null, spocId: acc.kind === 'spoc' ? acc.row.id : null };
  }
  return startSession(acc);
}

// "g***h@gmail.com": enough for the person to recognise their address.
const maskEmail = (email) => {
  const [local, domain] = String(email).split('@');
  return `${local.slice(0, 1)}***${local.length > 1 ? local.slice(-1) : ''}@${domain}`;
};

async function challengeAccount(c) {
  if (c.spoc_id) {
    const row = await prisma.spoc.findUnique({ where: { id: c.spoc_id } });
    return row && { kind: 'spoc', row, role: 'SPOC' };
  }
  const row = await prisma.user.findUnique({ where: { id: c.user_id } });
  return row && row.profile_status !== 'DELETED' && { kind: 'user', row, role: row.role };
}

// Second step: the code from the email. 5 tries per code, 10 minutes. Returns a session, or throws.
export async function verifyLoginCode(challengeId, code, ctx = {}) {
  const invalid = () => badRequest('That code is not right or has expired. Please sign in again.');
  const c = await prisma.loginChallenge.findUnique({ where: { id: challengeId } });
  if (!c || c.used || c.expires_at < new Date() || c.attempts >= CODE_TRIES) throw invalid();
  // Count the try first, so tries sent at the same moment cannot get past the limit.
  const counted = await prisma.loginChallenge.updateMany({ where: { id: c.id, used: false, attempts: { lt: CODE_TRIES } }, data: { attempts: { increment: 1 } } });
  if (!counted.count) throw invalid();
  if (!(await comparePassword(String(code), c.code_hash))) {
    const err = badRequest(c.attempts + 1 >= CODE_TRIES ? 'Too many wrong codes. Please sign in again.' : 'That code is not right. Please check the email and try again.');
    err.challengeUser = c.user_id;
    throw err;
  }
  const done = await prisma.loginChallenge.updateMany({ where: { id: c.id, used: false }, data: { used: true } });
  if (!done.count) throw invalid();
  const acc = await challengeAccount(c);
  if (!acc || !acc.row.can_sign_in) throw invalid();
  const session = await startSession(acc);
  const when = new Date(Date.now() + 5.5 * 3_600_000).toISOString().replace('T', ' ').slice(0, 16);
  sendNewSignInEmail({ to: acc.row.email, name: acc.row.name, when: `${when} (India time)`, device: ctx.device });
  return session;
}

// A new code for the same sign-in (at most 3 emails per sign-in).
export async function resendLoginCode(challengeId) {
  const c = await prisma.loginChallenge.findUnique({ where: { id: challengeId } });
  if (!c || c.used || c.expires_at < new Date()) throw badRequest('This sign-in has expired. Please sign in again.');
  if (c.sends >= CODE_SENDS) throw badRequest('No more codes can be sent for this sign-in. Please sign in again.');
  const acc = await challengeAccount(c);
  if (!acc) throw badRequest('This sign-in has expired. Please sign in again.');
  const code = String(crypto.randomInt(100000, 1000000));
  await prisma.loginChallenge.update({
    where: { id: c.id },
    data: { code_hash: await hashWithRounds(code, 10), attempts: 0, sends: { increment: 1 }, expires_at: new Date(Date.now() + CODE_MINUTES * 60_000) },
  });
  sendLoginCodeEmail({ to: acc.row.email, name: acc.row.name, code });
  return { message: 'A new code has been sent.' };
}

// "Sign out of all devices": every sign-in made before now stops working, this one included.
export async function signOutEverywhere(reqUser, token) {
  await table(reqUser.role === 'SPOC' ? 'spoc' : 'user').update({ where: { id: reqUser.id }, data: { sessions_valid_after: new Date() } });
  await blacklistToken(token, reqUser.exp);
}

// Stores the token's hash so it stops working at once. Always safe to call twice.
export async function blacklistToken(token, exp) {
  const expires_at = exp ? new Date(exp * 1000) : new Date(Date.now() + DAY_MS);
  await prisma.tokenBlacklist.upsert({
    where: { token_hash: hashToken(token) },
    create: { token_hash: hashToken(token), expires_at },
    update: {},
  });
}

export async function logout(token, exp, userId) {
  await blacklistToken(token, exp);
  // Remove the member's WordPress bridge sessions (SPOC ids are not in users).
  await prisma.wpBridgeSession.deleteMany({ where: { user_id: userId } });
}

// ---- change password ----------------------------------------------------------

export async function changePassword(reqUser, token, currentPassword, newPassword) {
  const isSpoc = reqUser.role === 'SPOC';
  const account = isSpoc
    ? await prisma.spoc.findUnique({ where: { id: reqUser.id } })
    : await prisma.user.findUnique({ where: { id: reqUser.id } });
  if (!account?.password_hash) throw notFound('Account not found');

  if (!(await comparePassword(currentPassword, account.password_hash))) {
    throw unauthorized('Current password is incorrect');
  }
  if (await comparePassword(newPassword, account.password_hash)) {
    throw badRequest('New password must differ from your current password.');
  }

  const weak = weakPasswordReason(newPassword, { email: account.email, name: account.name });
  if (weak) throw badRequest(weak);
  const password_hash = await hashPassword(newPassword);
  // Every other device is signed out; the new session below starts after this moment.
  const data = { password_hash, is_first_login: false, sessions_valid_after: new Date(), failed_logins: 0, locked_until: null };
  const updated = isSpoc
    ? await prisma.spoc.update({
        where: { id: account.id },
        data: { ...data, pending_temp_password: null },
      })
    : await prisma.user.update({
        where: { id: account.id },
        data: { ...data, pending_temp_password: null },
      });

  // A member's very first password change: leave a welcome note for the top of the Overview page.
  if (!isSpoc && account.is_first_login) {
    notifyUser(account.id, 'Welcome to ILC', 'Your account is ready. Explore the portal.', 'welcome');
  }

  await blacklistToken(token, reqUser.exp);
  if (!account.is_first_login && account.email) sendPasswordChangedEmail({ to: account.email, name: account.name });
  const payload = isSpoc ? spocTokenPayload(updated) : memberTokenPayload(updated);
  return sessionFor(payload, updated);
}

// ---- OTP reset (members only) ---------------------------------------------------

export async function requestOtp(email) {
  const user = await prisma.user.findUnique({
    where: { email },
    include: { spoc: { select: SPOC_CONTACT_SELECT } },
  });
  if (!user || user.profile_status === 'DELETED') return null; // caller gives the same reply either way

  const otp = String(crypto.randomInt(100000, 1000000));
  const token_hash = await hashWithRounds(otp, BCRYPT_ROUNDS);

  await prisma.$transaction([
    prisma.passwordReset.deleteMany({ where: { user_id: user.id, used: false } }),
    prisma.passwordReset.create({
      data: {
        user_id: user.id,
        token_hash,
        expires_at: new Date(Date.now() + OTP_MINUTES * 60 * 1000),
      },
    }),
  ]);

  sendOtpEmail({ to: user.email, name: user.name, otp, spoc: user.spoc }); // fire and forget
  return user.id;
}

export async function verifyOtp(email, otp, newPassword) {
  const user = await prisma.user.findUnique({ where: { email } });
  const invalid = () => badRequest('Invalid or expired OTP');
  if (!user || user.profile_status === 'DELETED') throw invalid();

  const reset = await prisma.passwordReset.findFirst({
    where: { user_id: user.id, used: false, expires_at: { gt: new Date() } },
    orderBy: { created_at: 'desc' },
  });
  if (!reset || !(await comparePassword(otp, reset.token_hash))) {
    const err = invalid();
    err.userId = user.id; // lets the route write an OTP_FAILED audit row
    throw err;
  }

  const weak = weakPasswordReason(newPassword, { email: user.email, name: user.name });
  if (weak) throw badRequest(weak);
  const password_hash = await hashPassword(newPassword);
  const [updated] = await prisma.$transaction([
    prisma.user.update({
      where: { id: user.id },
      data: { password_hash, is_first_login: false, pending_temp_password: null, sessions_valid_after: new Date(), failed_logins: 0, locked_until: null },
    }),
    prisma.passwordReset.update({ where: { id: reset.id }, data: { used: true } }),
  ]);

  sendPasswordChangedEmail({ to: user.email, name: user.name });
  return sessionFor(memberTokenPayload(updated), updated);
}

// ---- profile of the logged-in account --------------------------------------------

export async function getMe(reqUser) {
  if (reqUser.role === 'SPOC') {
    const s = await prisma.spoc.findUnique({ where: { id: reqUser.id } });
    if (!s) throw notFound('Account not found');
    return {
      id: s.id,
      email: s.email,
      name: s.name,
      title: s.title,
      initials: null,
      role: 'SPOC',
      photo_url: s.photo_url,
      phone: s.phone,
      is_first_login: s.is_first_login,
      profile_status: 'APPROVED',
      created_at: s.created_at,
      spoc: null,
      permissions: effectivePermissions('SPOC', s.permission_overrides),
    };
  }

  const u = await prisma.user.findUnique({ where: { id: reqUser.id }, include: { spoc: true, industry: industrySelect } });
  if (!u || u.profile_status === 'DELETED') throw notFound('Account not found');

  return {
    id: u.id,
    email: u.email,
    name: u.name,
    title: u.title,
    initials: u.initials,
    role: u.role,
    photo_url: u.photo_url,
    is_first_login: u.is_first_login,
    profile_status: u.profile_status,
    created_at: u.created_at,
    bio: u.bio,
    organisation: u.organisation,
    linkedin_url: u.linkedin_url,
    phone: u.phone,
    whatsapp_enabled: u.whatsapp_enabled,
    membership_start: dateOnly(u.membership_start),
    membership_end: dateOnly(u.membership_end),
    permissions: effectivePermissions(u.role, u.permission_overrides),
    industry_id: u.industry_id,
    industry: u.industry ?? null,
    spoc: u.spoc
      ? {
          id: u.spoc.id,
          name: u.spoc.name,
          title: u.spoc.title,
          email: u.spoc.email,
          phone: u.spoc.phone,
          photo_url: u.spoc.photo_url,
        }
      : null,
  };
}

// ---- renewal request --------------------------------------------------------------

export async function requestRenewal(reqUser) {
  const member = await prisma.user.findUnique({
    where: { id: reqUser.id },
    include: { spoc: true },
  });
  if (!member) throw notFound('Account not found');

  const admins = await prisma.user.findMany({
    where: { role: { in: ['ADMIN', 'SUPER_ADMIN'] }, profile_status: { not: 'DELETED' } },
    select: { email: true },
  });
  const to = admins.map((a) => a.email).join(',');
  // If the member has no SPOC there is simply no one to copy.
  sendRenewalRequestEmail({ to, cc: member.spoc?.email, memberName: member.name });
}

// ---- own profile ----------------------------------------------------------------------------------

// Members and admins can edit all profile fields. A SPOC can edit only name, title, phone and photo.
export async function updateProfile(reqUser, data) {
  const isSpoc = reqUser.role === 'SPOC';
  const current = isSpoc
    ? await prisma.spoc.findUnique({ where: { id: reqUser.id } })
    : await prisma.user.findUnique({ where: { id: reqUser.id } });
  if (!current) throw notFound('Account not found');

  const patch = {};
  for (const key of isSpoc
    ? ['title', 'phone']
    : ['title', 'phone', 'organisation', 'bio', 'linkedin_url']) {
    if (data[key] !== undefined) patch[key] = data[key];
  }
  if (data.name) {
    patch.name = data.name;
    if (!isSpoc) patch.initials = computeInitials(data.name); // initials follow the name
  }
  if (data.industry_id !== undefined) {
    if (isSpoc || current.role !== 'CEO') throw badRequest('Industry is for members.');
    await assertIndustry(data.industry_id);
    patch.industry_id = data.industry_id;
  }
  if (data.whatsapp_enabled !== undefined) {
    if (isSpoc || current.role !== 'CEO') throw badRequest('WhatsApp notices are for members.');
    patch.whatsapp_enabled = data.whatsapp_enabled;
  }
  const newPhoto = await resolvePhoto(data.photo);
  if (newPhoto !== undefined) patch.photo_url = newPhoto;

  if (isSpoc) await prisma.spoc.update({ where: { id: current.id }, data: patch });
  else await prisma.user.update({ where: { id: current.id }, data: patch });

  if (newPhoto !== undefined) await deleteByUrl(current.photo_url); // old file goes after the update succeeded
  return getMe(reqUser);
}
