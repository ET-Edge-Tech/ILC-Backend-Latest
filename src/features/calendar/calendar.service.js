import { randomBytes } from 'node:crypto';
import { prisma } from '../../lib/db.js';
import { audit } from '../../lib/audit.js';
import { fromDbDate, fromDbTime } from '../../lib/dates.js';
import { buildFeed, eventEntry, meetingEntry } from '../../lib/ics.js';

const newToken = () => randomBytes(24).toString('hex'); // 192 bits: cannot be guessed

function linkFor(token, baseUrl) {
  const https = `${baseUrl}/api/calendar/${token}.ics`;
  return { url: https, webcal: https.replace(/^https?:/, 'webcal:') };
}

// The member's personal link. Created the first time it is asked for.
export async function getLink(user, baseUrl) {
  let { calendar_token: token } = await prisma.user.findUnique({ where: { id: user.id }, select: { calendar_token: true } });
  if (!token) {
    token = newToken();
    await prisma.user.update({ where: { id: user.id }, data: { calendar_token: token } });
  }
  return linkFor(token, baseUrl);
}

// A new link: the old one stops working at once (use if it was shared by mistake).
export async function resetLink(user, req, baseUrl) {
  const token = newToken();
  await prisma.user.update({ where: { id: user.id }, data: { calendar_token: token } });
  audit(req, user.id, 'CALENDAR_LINK_RESET', {});
  return linkFor(token, baseUrl);
}

// The calendar file for one link: ILC events the member is attending, and meetings they accepted. No notes.
export async function feedFor(token) {
  if (!/^[0-9a-f]{48}$/.test(token)) return null;
  const user = await prisma.user.findUnique({
    where: { calendar_token: token },
    select: { id: true, role: true, can_sign_in: true, profile_status: true },
  });
  if (!user || user.role !== 'CEO' || !user.can_sign_in || user.profile_status === 'DELETED') return null;

  const since = new Date(Date.now() - 60 * 86_400_000);
  const [bookings, meetings] = await Promise.all([
    prisma.booking.findMany({
      where: { user_id: user.id, event: { kind: 'ILC', date: { gte: since } } },
      include: { event: true },
    }),
    prisma.meeting.findMany({
      where: { status: 'ACCEPTED', slot_start: { gte: since }, OR: [{ requester_id: user.id }, { recipient_id: user.id }] },
      include: {
        event: { select: { id: true, title: true } },
        requester: { select: { id: true, name: true } },
        recipient: { select: { id: true, name: true } },
      },
    }),
  ]);
  const entries = [
    ...bookings.map(({ event: e }) =>
      eventEntry({
        id: e.id,
        title: e.title,
        date: fromDbDate(e.date),
        time: fromDbTime(e.time),
        end_time: fromDbTime(e.end_time),
        location: e.location,
        updated_at: e.updated_at,
      }),
    ),
    ...meetings.map((m) =>
      meetingEntry({
        id: m.id,
        event_id: m.event.id,
        event_title: m.event.title,
        with_name: m.requester_id === user.id ? m.recipient.name : m.requester.name,
        start: m.slot_start,
        place: m.place,
        updated_at: m.updated_at,
      }),
    ),
  ];
  return buildFeed(entries);
}
