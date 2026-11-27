import { prisma } from '../../lib/db.js';
import { audit } from '../../lib/audit.js';
import { fromDbDate } from '../../lib/dates.js';
import { notFound } from '../../lib/errors.js';

// The catering list for one ILC event: what the members who said Yes eat, and what they must avoid.
// An Admin sees every attending member; a relationship manager only their own. The answers come from the onboarding form.

const cell = (v) => {
  const s = String(v ?? '');
  const safe = /^[=+\-@\t\r]/.test(s) ? `'${s}` : s; // a cell that starts like a formula is made plain text
  return `"${safe.replace(/"/g, '""')}"`;
};

export async function cateringList(actor, req, eventId, { csv = false } = {}) {
  const event = await prisma.event.findUnique({ where: { id: eventId }, select: { id: true, title: true, date: true, kind: true } });
  if (!event || event.kind !== 'ILC') throw notFound('Event not found');
  const bookings = await prisma.booking.findMany({
    where: { event_id: eventId, user: { profile_status: { not: 'DELETED' }, ...(actor.role === 'SPOC' ? { spoc_id: actor.id } : {}) } },
    include: { user: { select: { id: true, name: true, facts: { select: { diet: true, restrictions: true } }, spoc: { select: { name: true } } } } },
    take: 2000,
  });
  const members = bookings
    .map((b) => ({ id: b.user.id, name: b.user.name, diet: b.user.facts?.diet ?? null, restrictions: b.user.facts?.restrictions ?? null, spoc: b.user.spoc?.name ?? null }))
    .sort((a, b) => Boolean(b.restrictions) - Boolean(a.restrictions) || a.name.localeCompare(b.name));
  const counts = new Map();
  for (const m of members) counts.set(m.diet ?? 'Not answered', (counts.get(m.diet ?? 'Not answered') ?? 0) + 1);
  const summary = [...counts].map(([diet, count]) => ({ diet, count })).sort((a, b) => b.count - a.count || a.diet.localeCompare(b.diet));
  audit(req, actor.id, 'CATERING_VIEWED', { event_id: eventId, count: members.length });

  if (!csv) return { event: { id: event.id, title: event.title, date: fromDbDate(event.date) }, total: members.length, summary, members };
  const head = ['Name', 'Food preference', 'Allergies and restrictions', ...(actor.role === 'SPOC' ? [] : ['Relationship manager'])];
  const rows = members.map((m) => [m.name, m.diet ?? '', m.restrictions ?? '', ...(actor.role === 'SPOC' ? [] : [m.spoc ?? ''])]);
  return `${[head, ...rows].map((r) => r.map(cell).join(',')).join('\r\n')}\r\n`;
}
