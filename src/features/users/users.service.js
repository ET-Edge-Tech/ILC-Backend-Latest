import { prisma } from '../../lib/db.js';
import { audit } from '../../lib/audit.js';
import { AppError, badRequest, conflict, forbidden, notFound } from '../../lib/errors.js';
import { endSessions } from '../../lib/socket.js';
import { assertIndustry } from '../../lib/industry.js';
import { computeInitials } from '../../lib/initials.js';
import { toDbDate, todayIST } from '../../lib/dates.js';
import { ensureDesignations, ensureDesignationsQuietly } from '../../lib/designations.js';
import { getRules } from '../ops/ops.settings.js';
import { deleteFileById, deleteFilesFor } from '../../lib/uploads.js';
import { generateTempPassword } from '../../lib/passwords.js';
import { SPOC_CONTACT_SELECT } from '../../lib/spoc-contact.js';
import { whatsappNotify } from '../../lib/whatsapp-notify.js';
import { firstNameOf, longDate } from '../../lib/whatsapp.js';
import { deleteByUrl, resolvePhoto } from '../../lib/s3.js';
import { notifyAdmins, notifySpoc, notifyUser } from '../../lib/notify.js';
import { notifySecurity } from '../../lib/security-alerts.js';
import {
  sendApprovalEmail,
  sendMembershipEndingEmail,
  sendMembershipRenewedEmail,
  sendRejectionEmail,
  sendSpocChangeEmail,
  sendWelcomeEmail,
} from '../../lib/email.js';
import { hashWithRounds } from '../../lib/password-pool.js';

const BCRYPT_ROUNDS = 10;
const dateOnly = (d) => (d ? d.toISOString().slice(0, 10) : null);

// Fields the admin screens may see. Never password_hash or pending_temp_password.
const publicSelect = {
  id: true,
  email: true,
  name: true,
  title: true,
  initials: true,
  role: true,
  profile_status: true,
  is_first_login: true,
  photo_url: true,
  phone: true,
  organisation: true,
  bio: true,
  linkedin_url: true,
  membership_start: true,
  membership_end: true,
  invite_status: true,
  gf_entry_id: true,
  spoc_id: true,
  industry_id: true,
  industry: { select: { id: true, name: true } },
  can_sign_in: true,
  created_at: true,
  spoc: { select: { id: true, name: true, title: true, email: true, phone: true } },
};

function toPublic(u) {
  return {
    ...u,
    membership_start: dateOnly(u.membership_start),
    membership_end: dateOnly(u.membership_end),
  };
}

async function getOrThrow(id, include) {
  const user = await prisma.user.findUnique({ where: { id }, ...(include ? { include } : {}) });
  if (!user || user.profile_status === 'DELETED') throw notFound('Member not found');
  return user;
}

// ---- reading -------------------------------------------------------------------------------

// An Admin may not see Super Admin accounts at all.
export async function assertVisibleTo(actor, id) {
  const target = await prisma.user.findUnique({ where: { id }, select: { role: true } });
  if (target?.role === 'SUPER_ADMIN' && actor.role !== 'SUPER_ADMIN') throw notFound('Member not found');
}

export async function listUsers(actor, { search, status, role }) {
  const where = {
    profile_status: status ?? { not: 'DELETED' },
    // An Admin never gets a Super Admin back, even by asking for that role.
    ...(actor.role === 'SUPER_ADMIN' ? role && { role } : role === 'SUPER_ADMIN' ? { role: 'SUPER_ADMIN', NOT: { role: 'SUPER_ADMIN' } } : { role: role ?? { not: 'SUPER_ADMIN' } }),
    ...(search && {
      OR: ['name', 'email', 'organisation', 'title'].map((f) => ({
        [f]: { contains: search, mode: 'insensitive' },
      })),
    }),
  };
  const users = await prisma.user.findMany({
    where,
    select: publicSelect,
    orderBy: { created_at: 'desc' },
    take: 1000,
  });
  return users.map(toPublic);
}

// One member, for the admin's member page. (Super Admins are hidden from Admins by the route's guard.)
export async function getUser(id) {
  const user = await prisma.user.findUnique({ where: { id }, select: publicSelect });
  if (!user) throw notFound('Member not found');
  return toPublic(user);
}

export async function getStats() {
  const today = toDbDate(todayIST());
  const in30 = new Date(today.getTime() + 30 * 86_400_000);
  const live = { role: 'CEO', profile_status: { not: 'DELETED' } };
  const [total, pending, approved, pending_form, expiring_30, expired, upcoming_events] =
    await Promise.all([
      prisma.user.count({ where: live }),
      prisma.user.count({ where: { role: 'CEO', profile_status: 'SUBMITTED' } }),
      prisma.user.count({ where: { role: 'CEO', profile_status: 'APPROVED' } }),
      prisma.user.count({ where: { role: 'CEO', profile_status: 'PENDING' } }),
      // Memberships ending within the next 30 days (renewals to chase), and ones that already ended.
      prisma.user.count({ where: { ...live, membership_end: { gte: today, lte: in30 } } }),
      prisma.user.count({ where: { ...live, membership_end: { lt: today } } }),
      prisma.event.count({ where: { date: { gte: today } } }),
    ]);
  return { total, pending, approved, pending_form, expiring_30, expired, upcoming_events };
}

// ---- creating ---------------------------------------------------------------------------------

export async function createUser(actor, req, input) {
  if (input.role === 'SUPER_ADMIN' && actor.role !== 'SUPER_ADMIN') throw forbidden('Only a Super Admin can create a Super Admin');
  // An Admin is staff: no company, relationship manager, membership dates or profile form. Drop anything sent for those.
  const isMember = input.role === 'CEO';
  const data = isMember
    ? input
    : { ...input, organisation: null, bio: null, industry_id: null, spoc_id: null, membership_start: null, membership_end: null };
  const email = data.email;
  await assertIndustry(data.industry_id);
  if (await prisma.user.findUnique({ where: { email }, select: { id: true } })) {
    throw conflict('A user with this email already exists');
  }
  if (
    data.spoc_id &&
    !(await prisma.spoc.findUnique({ where: { id: data.spoc_id }, select: { id: true } }))
  ) {
    throw badRequest('The selected SPOC no longer exists');
  }

  const tempPassword = generateTempPassword();
  const photo_url = (await resolvePhoto(data.photo)) ?? null;
  const user = await prisma.user
    .create({
      data: {
        email,
        photo_url,
        password_hash: await hashWithRounds(tempPassword, BCRYPT_ROUNDS),
        name: data.name,
        title: data.title,
        initials: computeInitials(data.name),
        role: data.role,
        profile_status: isMember ? 'PENDING' : 'APPROVED', // staff have no profile form to fill in
        phone: data.phone,
        organisation: data.organisation,
        industry_id: data.industry_id ?? null,
        bio: data.bio,
        spoc_id: data.spoc_id,
        membership_start: data.membership_start,
        membership_end: data.membership_end,
      },
      select: publicSelect,
    })
    .catch(async (err) => {
      await deleteByUrl(photo_url); // do not leave an orphan file behind
      throw err;
    });

  await ensureDesignationsQuietly([data.title]);
  // Fire and forget: a mail failure must never block the response.
  sendWelcomeEmail({ to: user.email, name: user.name, tempPassword, spoc: user.spoc, role: user.role });
  notifyAdmins(isMember ? 'New member created' : 'New admin created', `${user.name} was added to the portal.`, 'general');
  if (user.spoc?.id) notifySpoc(user.spoc.id, 'New member assigned', `${user.name} was assigned to you.`, 'spoc');
  audit(req, actor.id, 'USER_CREATED', { target_id: user.id, role: user.role });
  if (user.role === 'SUPER_ADMIN') notifySecurity('New Super Admin', `${user.name} was made a Super Admin. Super Admins can do everything, including changing access.`);
  return toPublic(user);
}

// Bulk upload: all rows are created in ONE transaction. Duplicate emails are skipped and listed.
export async function bulkCreate(actor, req, rows) {
  const settings = await prisma.systemSettings.findUnique({ where: { id: true } });
  const hold = settings?.bulk_upload_hold_emails ?? true;

  const emails = [...new Set(rows.map((r) => r.email))];
  const existing = await prisma.user.findMany({
    where: { email: { in: emails } },
    select: { email: true },
  });
  const taken = new Set(existing.map((u) => u.email));

  const spocEmails = [...new Set(rows.map((r) => r.spoc_email).filter(Boolean))];
  const spocs = await prisma.spoc.findMany({
    where: { email: { in: spocEmails } },
    select: { id: true, ...SPOC_CONTACT_SELECT },
  });
  const spocByEmail = new Map(spocs.map((s) => [s.email, s]));

  const skipped = [];
  const seen = new Set();
  const toCreate = [];
  for (const row of rows) {
    if (taken.has(row.email) || seen.has(row.email)) {
      skipped.push(row.email);
      continue;
    }
    seen.add(row.email);
    toCreate.push(row);
  }

  // Hash first (slow), so the database transaction itself stays short.
  const prepared = [];
  for (const row of toCreate) {
    const tempPassword = generateTempPassword();
    prepared.push({
      row,
      tempPassword,
      data: {
        email: row.email,
        password_hash: await hashWithRounds(tempPassword, BCRYPT_ROUNDS),
        name: row.name,
        title: row.title,
        initials: computeInitials(row.name),
        role: row.role,
        phone: row.phone,
        spoc_id: row.role === 'CEO' ? (spocByEmail.get(row.spoc_email)?.id ?? null) : null,
        profile_status: row.role === 'CEO' ? 'PENDING' : 'APPROVED', // staff have no profile form
        invite_status: hold ? 'pending' : 'sent',
        pending_temp_password: hold ? tempPassword : null,
      },
    });
  }

  if (prepared.length) {
    try {
      await prisma.$transaction(
        async (tx) => {
          await tx.user.createMany({ data: prepared.map((p) => p.data) });
          await ensureDesignations(
            tx,
            prepared.map((p) => p.row.title),
          );
        },
        { timeout: 30_000 },
      );
    } catch (err) {
      console.error('Bulk upload rolled back:', err.message);
      if (err.code === 'P2002') throw conflict('Some of these members were just added by someone else. Please try again.');
      throw new AppError(500, 'Bulk upload failed. All changes were rolled back.');
    }
  }

  if (!hold) {
    // Send after the commit, one by one, without waiting for the response.
    (async () => {
      for (const p of prepared) {
        await sendWelcomeEmail({
          to: p.row.email,
          name: p.row.name,
          tempPassword: p.tempPassword,
          spoc: p.row.role === 'CEO' ? (spocByEmail.get(p.row.spoc_email) ?? null) : null,
          role: p.row.role,
        });
      }
    })();
  }

  if (prepared.length) {
    notifyAdmins(
      'Bulk upload completed',
      `${prepared.length} members were added by bulk upload.`,
      'general',
    );
  }
  audit(req, actor.id, 'BULK_UPLOAD', {
    created: prepared.length,
    skipped: skipped.length,
    held: hold,
  });
  return { created: prepared.length, skipped, emailsHeld: hold && prepared.length > 0 };
}

// ---- editing ----------------------------------------------------------------------------------

export async function updateUser(actor, req, id, data) {
  const current = await getOrThrow(id);
  const patch = {};
  const newPhoto = await resolvePhoto(data.photo); // undefined = leave as is, null = remove, string = new URL
  if (newPhoto !== undefined) patch.photo_url = newPhoto;
  for (const key of ['title', 'phone', 'organisation', 'bio'])
    if (data[key] !== undefined) patch[key] = data[key];
  if (data.industry_id !== undefined) {
    await assertIndustry(data.industry_id);
    patch.industry_id = data.industry_id;
  }
  if (data.name) {
    patch.name = data.name;
    patch.initials = computeInitials(data.name);
  }
  const user = await prisma.user.update({ where: { id }, data: patch, select: publicSelect });
  if (newPhoto !== undefined) await deleteByUrl(current.photo_url); // old file goes after the update succeeded
  if (patch.title) await ensureDesignationsQuietly([patch.title]);
  audit(req, actor.id, 'USER_UPDATED', { target_id: id });
  return toPublic(user);
}

// "Your membership is renewed" email, with the member's own SPOC copied. Not awaited by callers.
async function emailRenewed(id, newEnd) {
  const m = await prisma.user.findUnique({
    where: { id },
    include: { spoc: { select: SPOC_CONTACT_SELECT } },
  });
  if (!m || m.role !== 'CEO') return;
  sendMembershipRenewedEmail({
    to: m.email,
    name: m.name,
    endDate: dateOnly(newEnd),
    spoc: m.spoc,
  });
}

export async function updateMembership(actor, req, id, { membership_start, membership_end }) {
  const before = await getOrThrow(id);
  const user = await prisma.user.update({
    where: { id },
    data: { membership_start, membership_end },
    select: publicSelect,
  });
  logAs(req, actor, 'MEMBERSHIP_UPDATED', { target_id: id });
  // Only a later end date counts as a renewal.
  if (membership_end && (!before.membership_end || membership_end > before.membership_end))
    emailRenewed(id, membership_end);
  return toPublic(user);
}

// ---- daily membership reminders (called by the 9 AM job) --------------------------------------------

// Emails every approved member whose membership ends in exactly one of the reminder days (30 and 7 unless an
// Admin changed them in Ops Settings). Because it matches the exact day, each member gets each reminder once;
// a renewed member no longer matches.
export async function sendMembershipReminders(now = new Date()) {
  let sent = 0;
  let failed = 0;
  const { membership_reminder_days: reminderDays } = await getRules();
  for (const days of reminderDays) {
    const target = toDbDate(
      new Date(toDbDate(todayIST(now)).getTime() + days * 86_400_000).toISOString().slice(0, 10),
    );
    const members = await prisma.user.findMany({
      where: { role: 'CEO', profile_status: 'APPROVED', membership_end: target },
      include: { spoc: { select: SPOC_CONTACT_SELECT } },
    });
    for (const m of members) {
      await new Promise((resolve) => setTimeout(resolve, 400)); // gentle pace: mail servers limit bursts
      try {
        const ok = await sendMembershipEndingEmail({
          to: m.email,
          name: m.name,
          endDate: dateOnly(m.membership_end),
          days,
          spoc: m.spoc,
        });
        if (ok) sent += 1;
        else failed += 1;
      } catch {
        failed += 1;
      }
      // The same reminder on WhatsApp, for members who have it on. A WhatsApp problem never affects the email.
      await whatsappNotify(m.id, 'membership_reminder', [firstNameOf(m.name), longDate(dateOnly(m.membership_end)), String(days), m.spoc?.name || 'your relationship manager']);
    }
  }
  console.log(`Membership reminders: ${sent} sent, ${failed} failed`); // counts only, no personal data
  return { sent, failed };
}

// "Extend by 1 Year": counts from the current end date, or from today if that has already passed.
export async function extendOneYear(actor, req, id) {
  const current = await getOrThrow(id);
  const today = new Date(`${new Date().toISOString().slice(0, 10)}T00:00:00.000Z`);
  const base =
    current.membership_end && current.membership_end > today ? current.membership_end : today;
  const next = new Date(base);
  next.setUTCFullYear(next.getUTCFullYear() + 1);

  const user = await prisma.user.update({
    where: { id },
    data: {
      membership_end: next,
      ...(current.membership_start ? {} : { membership_start: today }),
    },
    select: publicSelect,
  });
  notifyUser(
    id,
    'Membership extended',
    'Your ILC membership has been extended by one year.',
    'general',
  );
  emailRenewed(id, next);
  audit(req, actor.id, 'MEMBERSHIP_EXTENDED', { target_id: id });
  return toPublic(user);
}

export async function assignSpoc(actor, req, id, spocId) {
  const member = await getOrThrow(id);
  const spoc = spocId ? await prisma.spoc.findUnique({ where: { id: spocId } }) : null;
  if (spocId && !spoc) throw notFound('SPOC not found');

  const user = await prisma.user.update({
    where: { id },
    data: { spoc_id: spocId },
    select: publicSelect,
  });
  if (spoc) {
    sendSpocChangeEmail({ to: member.email, name: member.name, spoc });
    notifyUser(
      id,
      'Your relationship manager',
      `${spoc.name} is now your relationship manager.`,
      'spoc',
    );
    notifyAdmins('SPOC assigned', `${spoc.name} was assigned to ${member.name}.`, 'spoc');
    notifySpoc(spoc.id, 'New member assigned', `${member.name} was assigned to you.`, 'spoc');
  }
  audit(req, actor.id, 'SPOC_ASSIGNED', { target_id: id, spoc_id: spocId });
  return toPublic(user);
}

// ---- approval ---------------------------------------------------------------------------------

// Audit row for an action that an Admin or a SPOC may take. A SPOC has no row in users, so the SPOC's id goes in
// the details and the user column stays empty (otherwise the log would point at a person who does not exist).
function logAs(req, actor, action, details) {
  if (actor.role === 'SPOC') audit(req, null, action, { ...details, spoc_id: actor.id });
  else audit(req, actor.id, action, details);
}

async function approveOne(actor, req, member) {
  await prisma.user.update({ where: { id: member.id }, data: { profile_status: 'APPROVED' } });
  const spoc = member.spoc_id
    ? await prisma.spoc.findUnique({ where: { id: member.spoc_id } })
    : null;
  sendApprovalEmail({ to: member.email, name: member.name, spoc });
  notifyUser(
    member.id,
    'Profile approved',
    'Your profile has been approved. Welcome to ILC.',
    'approval',
  );
  logAs(req, actor, 'USER_APPROVED', { target_id: member.id });
}

export async function approveUser(actor, req, id) {
  const member = await getOrThrow(id);
  if (member.profile_status !== 'SUBMITTED')
    throw badRequest('Only submitted profiles can be approved');
  await approveOne(actor, req, member);
  notifyAdmins('Member approved', `${member.name} was approved.`, 'approval');
}

// Approve many at once. Anything not in SUBMITTED state is skipped, not an error.
export async function approveMany(actor, req, ids) {
  const members = await prisma.user.findMany({
    where: { id: { in: ids }, profile_status: 'SUBMITTED' },
  });
  for (const member of members) await approveOne(actor, req, member);
  if (members.length)
    notifyAdmins('Members approved', `${members.length} members were approved.`, 'approval');
  return { approved: members.length, skipped: ids.length - members.length };
}

export async function rejectUser(actor, req, id) {
  const member = await getOrThrow(id);
  if (member.profile_status !== 'SUBMITTED')
    throw badRequest('Only submitted profiles can be rejected');
  await prisma.user.update({ where: { id }, data: { profile_status: 'PENDING' } });
  const spoc = member.spoc_id
    ? await prisma.spoc.findUnique({ where: { id: member.spoc_id } })
    : null;
  sendRejectionEmail({ to: member.email, name: member.name, spoc });
  notifyUser(
    id,
    'Profile needs changes',
    'Please review your profile and submit it again.',
    'general',
  );
  logAs(req, actor, 'USER_REJECTED', { target_id: id });
}

// Testing helper from the old app: forces a pending member into the review queue.
export async function markSubmitted(actor, req, id) {
  const member = await getOrThrow(id);
  if (member.role !== 'CEO') throw badRequest('Only members can be marked as submitted');
  await prisma.user.update({ where: { id }, data: { profile_status: 'SUBMITTED' } });
  audit(req, actor.id, 'USER_MARKED_SUBMITTED', { target_id: id });
}

// ---- deleting ---------------------------------------------------------------------------------

// Admin accounts can only be removed by a Super Admin, and nobody can remove themselves.
function assertCanDelete(actor, target) {
  if (actor.id === target.id) throw forbidden('You cannot delete your own account');
  if (target.role !== 'CEO' && actor.role !== 'SUPER_ADMIN') {
    throw forbidden('Only a Super Admin can delete an admin account');
  }
}

// Soft delete: the account is switched off and the email is freed for reuse. History is kept.
export async function softDelete(actor, req, id) {
  const target = await getOrThrow(id);
  assertCanDelete(actor, target);
  await prisma.$transaction([
    prisma.user.update({
      where: { id },
      data: {
        profile_status: 'DELETED',
        email: `deleted_${Date.now()}_${target.email}`,
        pending_temp_password: null,
      },
    }),
    prisma.wpBridgeSession.deleteMany({ where: { user_id: id } }),
    prisma.passwordReset.deleteMany({ where: { user_id: id } }),
  ]);
  endSessions(id);
  audit(req, actor.id, 'USER_SOFT_DELETED', { target_id: id });
  return { message: `${target.name} deactivated` };
}

// Hard delete: permanent. The caller must type the member's name.
export async function hardDelete(actor, req, id, confirmName) {
  const target = await prisma.user.findUnique({ where: { id } });
  if (!target) throw notFound('Member not found');
  assertCanDelete(actor, target);
  if (confirmName.trim().toLowerCase() !== target.name.trim().toLowerCase()) {
    throw badRequest('The name you typed does not match this member');
  }
  // Files attached to this person's conversations go with them (their messages are removed by the cascade).
  const attachments = await prisma.memberMessage.findMany({
    where: { OR: [{ sender_id: id }, { recipient_id: id }], attachment_file_id: { not: null } },
    select: { attachment_file_id: true },
  });
  const photos = await prisma.eventPhoto.findMany({ where: { user_id: id }, select: { id: true } });
  await prisma.user.delete({ where: { id } }); // related rows go with it (database cascade)
  await deleteFilesFor('event_photo', photos.map((p) => p.id)); // the member's private photo files
  await deleteByUrl(target.photo_url);
  for (const a of attachments) await deleteFileById(a.attachment_file_id);
  endSessions(id);
  audit(req, actor.id, 'USER_HARD_DELETED', { target_id: id });
  return { message: `${target.name} permanently deleted` };
}

// ---- pending invites ----------------------------------------------------------------------------

export async function listPendingInvites() {
  return prisma.user.findMany({
    where: { invite_status: 'pending', profile_status: { not: 'DELETED' } },
    select: { id: true, email: true, name: true, title: true, role: true, created_at: true },
    orderBy: { created_at: 'asc' },
  });
}

// Sends every held welcome email. Only the ones that go out are cleared; failures stay for a retry.
export async function sendPendingInvites(actor, req) {
  const pending = await prisma.user.findMany({
    where: {
      invite_status: 'pending',
      profile_status: { not: 'DELETED' },
      pending_temp_password: { not: null },
    },
    include: { spoc: { select: SPOC_CONTACT_SELECT } },
  });
  if (!pending.length) throw badRequest('No pending invites to send');

  let sent = 0;
  for (const u of pending) {
    const ok = await sendWelcomeEmail({
      to: u.email,
      name: u.name,
      tempPassword: u.pending_temp_password,
      spoc: u.spoc,
      role: u.role,
    });
    if (ok) {
      await prisma.user.update({
        where: { id: u.id },
        data: { invite_status: 'sent', pending_temp_password: null },
      });
      sent += 1;
    }
  }
  audit(req, actor.id, 'PENDING_INVITES_SENT', { sent, failed: pending.length - sent });
  return {
    message: `${sent} of ${pending.length} invites sent`,
    sent,
    failed: pending.length - sent,
  };
}
