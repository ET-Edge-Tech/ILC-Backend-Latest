import { prisma } from '../../lib/db.js';
import { notFound } from '../../lib/errors.js';
import { approveUser, rejectUser, updateMembership } from '../users/users.service.js';

// What a SPOC may do for THEIR OWN members. Every function first checks that the member belongs to the SPOC; a
// member that belongs to someone else (or does not exist) is "not found", so a SPOC cannot tell the difference.
// The actual approve / reject / date changes reuse the Admin code, which logs a SPOC as a SPOC.

async function ownMember(spoc, id) {
  const member = await prisma.user.findFirst({
    where: { id, role: 'CEO', spoc_id: spoc.id, profile_status: { not: 'DELETED' } },
    select: { id: true },
  });
  if (!member) throw notFound('Member not found');
}

// The SPOC's own members who have submitted their profile and wait for a decision.
export async function listReview(spoc) {
  const rows = await prisma.user.findMany({
    where: { role: 'CEO', spoc_id: spoc.id, profile_status: 'SUBMITTED' },
    select: { id: true, name: true, title: true, organisation: true, initials: true, photo_url: true, updated_at: true },
    orderBy: { updated_at: 'asc' },
    take: 200,
  });
  return { members: rows };
}

export async function approve(spoc, req, id) {
  await ownMember(spoc, id);
  await approveUser(spoc, req, id);
  return { message: 'Member approved' };
}

export async function reject(spoc, req, id) {
  await ownMember(spoc, id);
  await rejectUser(spoc, req, id);
  return { message: 'Member sent back for changes' };
}

export async function setMembership(spoc, req, id, dates) {
  await ownMember(spoc, id);
  await updateMembership(spoc, req, id, dates);
  return { message: 'Membership dates updated' };
}
