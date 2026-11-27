import { prisma } from '../../lib/db.js';
import { audit } from '../../lib/audit.js';
import { fromDbDate, todayIST } from '../../lib/dates.js';
import { sendEtEdgeInterestEmail } from '../../lib/email.js';
import { badRequest, notFound } from '../../lib/errors.js';
import { notifyAdmins, notifySpoc, notifyUser } from '../../lib/notify.js';

// ET Edge events are not booked inside the portal. A member says "I'm interested"; their relationship manager
// (and the Admins) are told, follow it up, and mark it Contacted, then Done.

const eventBrief = { select: { id: true, title: true, date: true, location: true, external_url: true, kind: true } };
const personSelect = { id: true, name: true, title: true, organisation: true, photo_url: true, initials: true, phone: true, spoc_id: true };

const shape = (i) => ({
  id: i.id,
  status: i.status,
  created_at: i.created_at,
  updated_at: i.updated_at,
  event: { id: i.event.id, title: i.event.title, date: fromDbDate(i.event.date), location: i.event.location, external_url: i.event.external_url },
  member: { id: i.user.id, name: i.user.name, title: i.user.title, organisation: i.user.organisation, photo_url: i.user.photo_url, initials: i.user.initials, phone: i.user.phone },
});

async function etEdgeEvent(eventId) {
  const event = await prisma.event.findUnique({ where: { id: eventId } });
  if (!event) throw notFound('Event not found');
  if (event.kind !== 'ET_EDGE') throw badRequest('This is an ILC event. Use "Yes, I\'ll attend" instead.');
  return event;
}

// "I'm interested". Pressing it twice changes nothing and does not notify again.
export async function showInterest(user, req, eventId) {
  const event = await etEdgeEvent(eventId);
  if (fromDbDate(event.date) < todayIST()) throw badRequest('This event has already taken place');
  const exists = await prisma.etEdgeInterest.findUnique({ where: { event_id_user_id: { event_id: eventId, user_id: user.id } } });
  if (exists) return { message: 'Your interest was already sent', status: exists.status };

  let row;
  try {
    row = await prisma.etEdgeInterest.create({ data: { event_id: eventId, user_id: user.id } });
  } catch (err) {
    if (err.code === 'P2002') return { message: 'Your interest was already sent', status: 'NEW' }; // two taps at the same moment
    throw err;
  }
  const member = await prisma.user.findUnique({ where: { id: user.id }, include: { spoc: { select: { id: true, name: true, email: true } } } });
  audit(req, user.id, 'ET_EDGE_INTEREST_ADDED', { event_id: eventId, interest_id: row.id });

  // After the save, without making the member wait: bell, email and a note to the Admins.
  const when = fromDbDate(event.date);
  notifyUser(user.id, 'Interest sent', member.spoc ? `${member.spoc.name} will get in touch about ${event.title}.` : `The ILC team will get in touch about ${event.title}.`, 'event');
  notifyAdmins('ET Edge interest', `${member.name} is interested in ${event.title} (${when}).`, 'event');
  if (member.spoc) {
    notifySpoc(member.spoc.id, 'ET Edge interest', `${member.name} is interested in ${event.title} (${when}). Please get in touch.`, 'spoc');
    if (member.spoc.email) sendEtEdgeInterestEmail({ to: member.spoc.email, name: member.spoc.name, memberName: member.name, event: { id: event.id, title: event.title, date: when, location: event.location, external_url: event.external_url } });
  }
  return { message: 'Interest sent', status: 'NEW' };
}

// "Not interested any more". Removes the request, whatever its status.
export async function withdrawInterest(user, req, eventId) {
  await etEdgeEvent(eventId);
  const { count } = await prisma.etEdgeInterest.deleteMany({ where: { event_id: eventId, user_id: user.id } });
  if (count) audit(req, user.id, 'ET_EDGE_INTEREST_REMOVED', { event_id: eventId });
  return { message: 'Interest removed' };
}

// A relationship manager sees requests from their own members. Anyone else with access (Admins) sees all.
const scopeOf = (actor) => (actor.role === 'SPOC' ? { user: { spoc_id: actor.id } } : {});

export async function listInterests(actor, { status } = {}) {
  const rows = await prisma.etEdgeInterest.findMany({
    where: { ...(status && { status }), user: { profile_status: { not: 'DELETED' }, ...(actor.role === 'SPOC' && { spoc_id: actor.id }) } },
    include: { event: eventBrief, user: { select: personSelect } },
    orderBy: [{ status: 'asc' }, { created_at: 'desc' }],
    take: 500,
  });
  return rows.map(shape);
}

export async function setInterestStatus(actor, req, id, status) {
  const row = await prisma.etEdgeInterest.findFirst({ where: { id, ...scopeOf(actor) }, include: { user: { select: { id: true } } } });
  if (!row) throw notFound('Request not found');
  const updated = await prisma.etEdgeInterest.update({ where: { id }, data: { status, handled_by: actor.id }, include: { event: eventBrief, user: { select: personSelect } } });
  audit(req, actor.id, 'ET_EDGE_INTEREST_STATUS', { interest_id: id, status });
  return shape(updated);
}

// For one event's detail page (Admins): who is interested and where each stands.
export async function interestsForEvent(eventId) {
  const rows = await prisma.etEdgeInterest.findMany({
    where: { event_id: eventId, user: { profile_status: { not: 'DELETED' } } },
    include: { event: eventBrief, user: { select: personSelect } },
    orderBy: { created_at: 'asc' },
  });
  return rows.map(shape);
}
