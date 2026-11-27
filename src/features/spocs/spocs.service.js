import { z } from 'zod';
import { prisma } from '../../lib/db.js';
import { audit } from '../../lib/audit.js';
import { AppError, conflict, notFound } from '../../lib/errors.js';
import { endSessions } from '../../lib/socket.js';
import { generateTempPassword } from '../../lib/passwords.js';
import { sendWelcomeEmail } from '../../lib/email.js';
import { deleteByUrl, resolvePhoto } from '../../lib/s3.js';
import { photoField } from '../users/users.schemas.js';
import { hashWithRounds } from '../../lib/password-pool.js';

export const createSpocSchema = z.object({
  name: z.string().trim().min(1, 'Name is required').max(200),
  // The email is the SPOC's login, so it is required here (the old app allowed none).
  email: z.string().trim().toLowerCase().max(254, 'Email is too long').email('Enter a valid email address'),
  title: z
    .string()
    .trim()
    .max(200)
    .optional()
    .transform((v) => v || null),
  phone: z
    .string()
    .trim()
    .max(40)
    .optional()
    .transform((v) => v || null),
  photo: photoField,
});

const optionalText = (max) =>
  z
    .union([z.string().trim().max(max), z.null()])
    .optional()
    .transform((v) => v || null);

export const bulkSpocsSchema = z.object({
  spocs: z
    .array(
      z.object({
        name: z.string().trim().min(1, 'Name is required').max(200),
        email: z.string().trim().toLowerCase().max(254, 'Email is too long').email('Enter a valid email address'),
        title: optionalText(200),
        phone: optionalText(40),
      }),
    )
    .min(1, 'Add at least one row')
    .max(200, 'Upload at most 200 rows at a time'),
});

export const handoverSchema = z.object({ to_spoc_id: z.string().uuid('Pick a relationship manager') });
export const spocIdParam = z.object({ id: z.string().uuid('Invalid id') });

const publicSelect = {
  id: true,
  name: true,
  title: true,
  email: true,
  phone: true,
  photo_url: true,
  is_first_login: true,
  created_at: true,
};

export async function listSpocs() {
  const spocs = await prisma.spoc.findMany({
    select: { ...publicSelect, _count: { select: { users: true } } },
    orderBy: { name: 'asc' },
  });
  return spocs.map(({ _count, ...s }) => ({ ...s, member_count: _count.users }));
}

// Moves ALL of one SPOC's members (and that SPOC's open reminders about them) to another SPOC, in one step.
// Members and both SPOCs get a bell notice; no emails are sent for a handover.
export async function handover(actor, req, fromId, toId) {
  if (fromId === toId) throw new AppError(400, 'Pick a different relationship manager to hand over to');
  const [from, to] = await Promise.all([
    prisma.spoc.findUnique({ where: { id: fromId }, select: { id: true, name: true } }),
    prisma.spoc.findUnique({ where: { id: toId }, select: { id: true, name: true, can_sign_in: true } }),
  ]);
  if (!from || !to) throw notFound('SPOC not found');
  const moved = await prisma.$transaction(async (tx) => {
    const members = await tx.user.findMany({ where: { spoc_id: fromId }, select: { id: true } });
    const ids = members.map((m) => m.id);
    if (ids.length === 0) return ids;
    await tx.user.updateMany({ where: { id: { in: ids } }, data: { spoc_id: toId } });
    await tx.opsReminder.updateMany({ where: { spoc_id: fromId, user_id: { in: ids } }, data: { spoc_id: toId } });
    await tx.notification.createMany({
      data: ids.map((id) => ({ user_id: id, title: 'Your relationship manager', message: `${to.name} is now your relationship manager.`, type: 'spoc' })),
    });
    return ids;
  });
  if (moved.length > 0) {
    await prisma.notification.createMany({
      data: [
        { spoc_id: toId, title: 'Members handed over to you', message: `${moved.length} member${moved.length === 1 ? '' : 's'} from ${from.name} are now yours.`, type: 'spoc' },
        { spoc_id: fromId, title: 'Members handed over', message: `Your ${moved.length} member${moved.length === 1 ? ' was' : 's were'} handed over to ${to.name}.`, type: 'spoc' },
      ],
    });
  }
  audit(req, actor.id, 'SPOC_HANDOVER', { from_spoc_id: fromId, to_spoc_id: toId, count: moved.length });
  return { message: moved.length ? `${moved.length} member${moved.length === 1 ? '' : 's'} moved to ${to.name}` : 'That relationship manager has no members to move', count: moved.length };
}

export async function createSpoc(actor, req, data) {
  if (await prisma.spoc.findUnique({ where: { email: data.email }, select: { id: true } })) {
    throw conflict('A SPOC with this email already exists');
  }
  const tempPassword = generateTempPassword();
  const { photo, ...fields } = data;
  const photo_url = (await resolvePhoto(photo)) ?? null;
  const spoc = await prisma.spoc
    .create({
      data: { ...fields, photo_url, password_hash: await hashWithRounds(tempPassword, 10) },
      select: publicSelect,
    })
    .catch(async (err) => {
      await deleteByUrl(photo_url);
      throw err;
    });
  // The SPOC signs in with this email and temporary password.
  sendWelcomeEmail({ to: spoc.email, name: spoc.name, tempPassword, role: 'SPOC' });
  audit(req, actor.id, 'SPOC_CREATED', { spoc_id: spoc.id });
  return spoc;
}

// Bulk upload: all rows are saved in ONE transaction. Emails that already exist (or repeat) are skipped and listed.
export async function bulkCreateSpocs(actor, req, rows) {
  const existing = await prisma.spoc.findMany({
    where: { email: { in: [...new Set(rows.map((r) => r.email))] } },
    select: { email: true },
  });
  const taken = new Set(existing.map((s) => s.email));

  const skipped = [];
  const seen = new Set();
  const prepared = [];
  for (const row of rows) {
    if (taken.has(row.email) || seen.has(row.email)) {
      skipped.push(row.email);
      continue;
    }
    seen.add(row.email);
    // Hash first (slow), so the database transaction itself stays short.
    const tempPassword = generateTempPassword();
    prepared.push({
      row,
      tempPassword,
      data: { ...row, password_hash: await hashWithRounds(tempPassword, 10) },
    });
  }

  if (prepared.length) {
    try {
      await prisma.spoc.createMany({ data: prepared.map((p) => p.data) });
    } catch (err) {
      console.error('SPOC bulk upload failed:', err.message);
      // Someone added one of these emails a moment ago: nothing was saved, and a retry will skip it.
      if (err.code === 'P2002') throw conflict('Some of these SPOCs were just added by someone else. Please try again.');
      throw new AppError(500, 'Bulk upload failed. Nothing was saved.');
    }
    // Each SPOC gets a welcome email, sent one by one after the save, without making the admin wait.
    (async () => {
      for (const p of prepared) {
        await sendWelcomeEmail({ to: p.row.email, name: p.row.name, tempPassword: p.tempPassword, role: 'SPOC' });
      }
    })();
  }

  audit(req, actor.id, 'SPOC_BULK_UPLOAD', { created: prepared.length, skipped: skipped.length });
  return { created: prepared.length, skipped };
}

// Members are unassigned first (in the same transaction), so no member is left pointing at a deleted SPOC.
export async function deleteSpoc(actor, req, id) {
  const spoc = await prisma.spoc.findUnique({
    where: { id },
    select: { id: true, name: true, photo_url: true },
  });
  if (!spoc) throw notFound('SPOC not found');
  await prisma.$transaction([
    prisma.user.updateMany({ where: { spoc_id: id }, data: { spoc_id: null } }),
    prisma.spoc.delete({ where: { id } }),
  ]);
  await deleteByUrl(spoc.photo_url);
  endSessions(id);
  audit(req, actor.id, 'SPOC_DELETED', { spoc_id: id });
  return { message: 'SPOC deleted' };
}
