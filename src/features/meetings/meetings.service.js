import { prisma } from '../../lib/db.js';
import { audit } from '../../lib/audit.js';
import { fromDbDate, fromDbTime, todayIST } from '../../lib/dates.js';
import { badRequest, conflict, forbidden, notFound } from '../../lib/errors.js';
import { istToMs } from '../../lib/ics.js';
import { notifyUser } from '../../lib/notify.js';
import { whatsappNotify } from '../../lib/whatsapp-notify.js';
import { clockText, firstNameOf, longDate } from '../../lib/whatsapp.js';
import { postAutoMessage } from '../chat/chat.service.js';

// 15-minute meetings between two members who both said Yes to the same ILC event.
// A meeting holds one row per person in meeting_slots. That table has a unique key on (person, event, time),
// so two requests for the same time cannot both succeed, even if they arrive in the same moment.

export const SLOT_MINUTES = 15;
const ACTIVE = ['PENDING', 'ACCEPTED'];
const IST_MS = 5.5 * 3_600_000;

const person = { id: true, name: true, title: true, photo_url: true, initials: true, organisation: true };

// ---- slots ---------------------------------------------------------------------------------------------

const toMin = (hhmm) => Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3, 5));
const toHHMM = (min) => `${String(Math.floor(min / 60)).padStart(2, '0')}:${String(min % 60).padStart(2, '0')}`;

// Every 15-minute slot of the event, from its start to its end, except those that overlap a session on the agenda
// (members are in the session then, not free to meet). Empty when meetings are off.
export function slotList(event) {
  if (!event.meetings_enabled || !event.time || !event.end_time) return [];
  const date = fromDbDate(event.date);
  const from = toMin(fromDbTime(event.time));
  const to = toMin(fromDbTime(event.end_time));
  const sessions = (Array.isArray(event.agenda) ? event.agenda : []).map((a) => [toMin(a.start), toMin(a.end)]);
  const busy = (t) => sessions.some(([s, e]) => t < e && t + SLOT_MINUTES > s);
  const out = [];
  for (let t = from; t + SLOT_MINUTES <= to; t += SLOT_MINUTES) {
    if (busy(t)) continue;
    const time = toHHMM(t);
    out.push({ time, start: new Date(istToMs(date, time)) });
  }
  return out;
}

const istParts = (d) => {
  const iso = new Date(d.getTime() + IST_MS).toISOString();
  return { date: iso.slice(0, 10), time: iso.slice(11, 16) };
};

// ---- shared checks -----------------------------------------------------------------------------------

async function meetingEvent(eventId) {
  const event = await prisma.event.findUnique({ where: { id: eventId } });
  if (!event) throw notFound('Event not found');
  if (event.kind !== 'ILC' || !event.meetings_enabled) throw badRequest('Meetings are not open for this event');
  if (fromDbDate(event.date) < todayIST()) throw badRequest('This event has already taken place');
  return event;
}

const isBooked = async (eventId, userId) => Boolean(await prisma.booking.findUnique({ where: { event_id_user_id: { event_id: eventId, user_id: userId } }, select: { id: true } }));

async function requireBooked(eventId, userId, message) {
  if (!(await isBooked(eventId, userId))) throw forbidden(message);
}

async function heldTimes(eventId, userIds) {
  const rows = await prisma.meetingSlot.findMany({ where: { event_id: eventId, user_id: { in: userIds } }, select: { slot_start: true } });
  return new Set(rows.map((r) => r.slot_start.getTime()));
}

// ---- reading -----------------------------------------------------------------------------------------

// Who I can ask: everyone else attending who has not hidden themselves. Also my own state.
export async function attendees(user, eventId) {
  const event = await meetingEvent(eventId);
  await requireBooked(eventId, user.id, 'Say Yes to this event first to meet other members.');
  const [rows, mine, me] = await Promise.all([
    prisma.booking.findMany({
      where: { event_id: eventId, user_id: { not: user.id }, user: { meetings_hidden: false, profile_status: { not: 'DELETED' }, can_sign_in: true } },
      orderBy: { booked_at: 'asc' },
      include: { user: { select: person } },
    }),
    prisma.meeting.findMany({
      where: { event_id: eventId, status: { in: ACTIVE }, OR: [{ requester_id: user.id }, { recipient_id: user.id }] },
      select: { requester_id: true, recipient_id: true, status: true },
    }),
    prisma.user.findUnique({ where: { id: user.id }, select: { meetings_hidden: true } }),
  ]);
  const withStatus = new Map();
  for (const m of mine) withStatus.set(m.requester_id === user.id ? m.recipient_id : m.requester_id, m.status);
  return {
    hidden: me?.meetings_hidden ?? false,
    places: event.meeting_places ?? [],
    slot_minutes: SLOT_MINUTES,
    attendees: rows.map((b) => ({ ...b.user, meeting_status: withStatus.get(b.user.id) ?? null })),
  };
}

// Times free for both of us.
export async function freeSlots(user, eventId, otherId) {
  const event = await meetingEvent(eventId);
  if (otherId === user.id) throw badRequest('Pick another member');
  await requireBooked(eventId, user.id, 'Say Yes to this event first to meet other members.');
  await requireOther(eventId, otherId);
  const held = await heldTimes(eventId, [user.id, otherId]);
  const now = Date.now();
  return {
    places: event.meeting_places ?? [],
    slots: slotList(event)
      .filter((s) => s.start.getTime() > now && !held.has(s.start.getTime()))
      .map((s) => ({ time: s.time })),
  };
}

async function requireOther(eventId, otherId) {
  const other = await prisma.user.findUnique({ where: { id: otherId }, select: { name: true, meetings_hidden: true, profile_status: true, can_sign_in: true, role: true } });
  if (!other || other.role !== 'CEO' || other.profile_status === 'DELETED' || !other.can_sign_in) throw notFound('Member not found');
  if (!(await isBooked(eventId, otherId)) || other.meetings_hidden) throw badRequest('This member is not taking meeting requests for this event');
  return other;
}

function shape(m, userId) {
  const mine = m.requester_id === userId;
  const { date, time } = istParts(m.slot_start);
  const future = m.slot_start.getTime() > Date.now();
  return {
    id: m.id,
    event: { id: m.event.id, title: m.event.title, date: fromDbDate(m.event.date) },
    other: mine ? m.recipient : m.requester,
    i_asked: mine,
    date,
    time,
    place: m.place,
    note: m.note,
    status: m.status,
    created_at: m.created_at,
    can_respond: m.status === 'PENDING' && !mine && future,
    can_cancel: ACTIVE.includes(m.status) && future,
  };
}

const include = { event: { select: { id: true, title: true, date: true } }, requester: { select: person }, recipient: { select: person } };

// My meetings, soonest first.
export async function myMeetings(user) {
  const [rows, me] = await Promise.all([
    prisma.meeting.findMany({
      where: { OR: [{ requester_id: user.id }, { recipient_id: user.id }], slot_start: { gte: new Date(Date.now() - 30 * 86_400_000) } },
      orderBy: { slot_start: 'asc' },
      take: 300,
      include,
    }),
    prisma.user.findUnique({ where: { id: user.id }, select: { meetings_hidden: true } }),
  ]);
  return { hidden: me?.meetings_hidden ?? false, meetings: rows.map((m) => shape(m, user.id)) };
}

export async function setHidden(user, req, hidden) {
  await prisma.user.update({ where: { id: user.id }, data: { meetings_hidden: hidden } });
  audit(req, user.id, hidden ? 'MEETINGS_HIDDEN' : 'MEETINGS_SHOWN', {});
  return { hidden };
}

// ---- writing -----------------------------------------------------------------------------------------

const slotRows = (meeting) => [meeting.requester_id, meeting.recipient_id].map((user_id) => ({ meeting_id: meeting.id, event_id: meeting.event_id, user_id, slot_start: meeting.slot_start }));

function startFor(event, time) {
  const slot = slotList(event).find((s) => s.time === time);
  if (!slot) throw badRequest('That time is not one of the meeting slots');
  if (slot.start.getTime() <= Date.now()) throw badRequest('That time has already passed');
  return slot.start;
}

const takenMessage = 'That time was just taken. Please pick another time.';

export async function request(user, req, eventId, { with: otherId, time, place, note }) {
  const event = await meetingEvent(eventId);
  if (otherId === user.id) throw badRequest('Pick another member');
  await requireBooked(eventId, user.id, 'Say Yes to this event first to meet other members.');
  const other = await requireOther(eventId, otherId);
  const me = await prisma.user.findUnique({ where: { id: user.id }, select: { meetings_hidden: true, name: true } });
  if (me?.meetings_hidden) throw badRequest('You are hidden from meeting requests. Turn that off to ask others.');
  const slot_start = startFor(event, time);

  const already = await prisma.meeting.findFirst({
    where: {
      event_id: eventId,
      status: { in: ACTIVE },
      OR: [
        { requester_id: user.id, recipient_id: otherId },
        { requester_id: otherId, recipient_id: user.id },
      ],
    },
    select: { id: true },
  });
  if (already) throw conflict('You already have a meeting with this member at this event. Cancel it first to book another.');

  let meeting;
  try {
    meeting = await prisma.$transaction(async (tx) => {
      const created = await tx.meeting.create({ data: { event_id: eventId, requester_id: user.id, recipient_id: otherId, slot_start, place, note } });
      await tx.meetingSlot.createMany({ data: slotRows(created) });
      return created;
    });
  } catch (err) {
    if (err.code === 'P2002') throw conflict(takenMessage);
    throw err;
  }
  audit(req, user.id, 'MEETING_REQUESTED', { meeting_id: meeting.id, event_id: eventId });
  const at = istParts(slot_start);
  notifyUser(otherId, 'Meeting request', `${me.name} would like to meet at ${event.title}, ${at.time} (${place}).`, 'meeting');
  whatsappNotify(otherId, 'meeting_request', [firstNameOf(other.name), me.name, event.title, clockText(at.time), place], 'meetings'); // the button opens My Schedule, where it is answered
  // Also in the other member's Inbox, as a message from the person asking.
  postAutoMessage(
    user.id,
    otherId,
    `Meeting request: I would like to meet you at ${event.title} on ${longDate(at.date)}, ${clockText(at.time)}, at ${place}.${note ? ` Note: ${note}` : ''} Please accept or decline it under My Schedule.`,
  );
  return { meeting: shape({ ...meeting, event, requester: { id: user.id, name: me.name }, recipient: { id: otherId } }, user.id) };
}

async function load(id) {
  const m = await prisma.meeting.findUnique({ where: { id }, include });
  if (!m) throw notFound('Meeting not found');
  return m;
}

const isParty = (m, userId) => m.requester_id === userId || m.recipient_id === userId;
const otherOf = (m, userId) => (m.requester_id === userId ? m.recipient : m.requester);

export async function accept(user, req, id) {
  const m = await load(id);
  if (m.recipient_id !== user.id) throw notFound('Meeting not found');
  if (m.slot_start.getTime() <= Date.now()) throw badRequest('That time has already passed');
  const done = await prisma.meeting.updateMany({ where: { id, status: 'PENDING' }, data: { status: 'ACCEPTED', responded_at: new Date() } });
  if (done.count === 0) throw conflict('This request was already answered or cancelled.');
  audit(req, user.id, 'MEETING_ACCEPTED', { meeting_id: id, event_id: m.event_id });
  const at = istParts(m.slot_start);
  notifyUser(m.requester_id, 'Meeting accepted', `${m.recipient.name} accepted: ${at.time} at ${m.place} (${m.event.title}).`, 'meeting');
  whatsappNotify(m.requester_id, 'meeting_update', [firstNameOf(m.requester.name), m.recipient.name, 'accepted', clockText(at.time), m.place]);
  return { message: 'Meeting accepted' };
}

// Ends a waiting or accepted meeting and frees the time for both people.
async function end(id, userId, status, expectedStatus) {
  return prisma.$transaction(async (tx) => {
    const done = await tx.meeting.updateMany({
      where: { id, status: expectedStatus ?? { in: ACTIVE } },
      data: { status, responded_at: new Date() },
    });
    if (done.count === 0) return false;
    await tx.meetingSlot.deleteMany({ where: { meeting_id: id } });
    return true;
  });
}

export async function decline(user, req, id) {
  const m = await load(id);
  if (m.recipient_id !== user.id) throw notFound('Meeting not found');
  if (!(await end(id, user.id, 'DECLINED', 'PENDING'))) throw conflict('This request was already answered or cancelled.');
  audit(req, user.id, 'MEETING_DECLINED', { meeting_id: id, event_id: m.event_id });
  notifyUser(m.requester_id, 'Meeting declined', `${m.recipient.name} cannot meet at ${istParts(m.slot_start).time} (${m.event.title}).`, 'meeting');
  const declinedAt = istParts(m.slot_start).time;
  whatsappNotify(m.requester_id, 'meeting_update', [firstNameOf(m.requester.name), m.recipient.name, 'declined', clockText(declinedAt), m.place]);
  return { message: 'Meeting declined' };
}

export async function cancel(user, req, id) {
  const m = await load(id);
  if (!isParty(m, user.id)) throw notFound('Meeting not found');
  if (m.slot_start.getTime() <= Date.now()) throw badRequest('That meeting has already started');
  if (!(await end(id, user.id, 'CANCELLED'))) throw conflict('This meeting is already finished or cancelled.');
  audit(req, user.id, 'MEETING_CANCELLED', { meeting_id: id, event_id: m.event_id });
  const other = otherOf(m, user.id);
  const me = m.requester_id === user.id ? m.requester : m.recipient;
  notifyUser(other.id, 'Meeting cancelled', `${me.name} cancelled the meeting at ${istParts(m.slot_start).time} (${m.event.title}).`, 'meeting');
  return { message: 'Meeting cancelled' };
}

// "Another time": the request is closed and a new one goes back to the person who asked, for them to accept or decline.
export async function counter(user, req, id, { time, place, note }) {
  const m = await load(id);
  if (m.recipient_id !== user.id) throw notFound('Meeting not found');
  const event = await meetingEvent(m.event_id);
  await requireBooked(m.event_id, user.id, 'You are not attending this event.');
  await requireBooked(m.event_id, m.requester_id, 'That member is no longer attending this event.');
  const slot_start = startFor(event, time);

  let fresh;
  try {
    fresh = await prisma.$transaction(async (tx) => {
      const closed = await tx.meeting.updateMany({ where: { id, status: 'PENDING' }, data: { status: 'RESCHEDULED', responded_at: new Date() } });
      if (closed.count === 0) return null;
      await tx.meetingSlot.deleteMany({ where: { meeting_id: id } }); // free the old time first (the new one may be the same)
      const created = await tx.meeting.create({
        data: { event_id: m.event_id, requester_id: user.id, recipient_id: m.requester_id, slot_start, place: place || m.place, note: note ?? null },
      });
      await tx.meetingSlot.createMany({ data: slotRows(created) });
      await tx.meeting.update({ where: { id }, data: { replaced_by: created.id } });
      return created;
    });
  } catch (err) {
    if (err.code === 'P2002') throw conflict(takenMessage);
    throw err;
  }
  if (!fresh) throw conflict('This request was already answered or cancelled.');
  audit(req, user.id, 'MEETING_COUNTERED', { meeting_id: id, new_meeting_id: fresh.id, event_id: m.event_id });
  notifyUser(m.requester_id, 'Another time suggested', `${m.recipient.name} suggests ${time} at ${fresh.place} (${m.event.title}).`, 'meeting');
  whatsappNotify(m.requester_id, 'meeting_update', [firstNameOf(m.requester.name), m.recipient.name, 'answered with another time', clockText(time), fresh.place]);
  postAutoMessage(
    user.id,
    m.requester_id,
    `Another time for our meeting at ${m.event.title}: ${longDate(istParts(slot_start).date)}, ${clockText(time)}, at ${fresh.place}.${note ? ` Note: ${note}` : ''} Please accept or decline it under My Schedule.`,
  );
  return { message: 'Another time suggested', meeting_id: fresh.id };
}

// ---- when an event or a member changes -------------------------------------------------------------------

async function cancelMany(meetings, why) {
  for (const m of meetings) {
    const ended = await end(m.id, null, 'CANCELLED').catch(() => false);
    if (!ended) continue;
    for (const [who, other] of [[m.requester_id, m.recipient], [m.recipient_id, m.requester]]) {
      notifyUser(who, 'Meeting cancelled', `Your meeting with ${other.name} (${istParts(m.slot_start).time}) was cancelled: ${why}.`, 'meeting');
    }
  }
}

// After an event is edited: cancel every waiting/accepted meeting that no longer fits (meetings turned off, or the slot is outside the new window).
export async function reconcileEvent(event) {
  const active = await prisma.meeting.findMany({ where: { event_id: event.id, status: { in: ACTIVE } }, include });
  if (active.length === 0) return 0;
  const valid = new Set(slotList(event).map((s) => s.start.getTime()));
  const gone = active.filter((m) => !valid.has(m.slot_start.getTime()));
  await cancelMany(gone, 'the event schedule changed');
  return gone.length;
}

// A member changes to "No": their meetings at that event end.
export async function cancelForMember(eventId, userId) {
  const active = await prisma.meeting.findMany({
    where: { event_id: eventId, status: { in: ACTIVE }, OR: [{ requester_id: userId }, { recipient_id: userId }] },
    include,
  });
  await cancelMany(active, 'one of you is no longer attending');
}

// ---- counts for Admin and relationship managers (never names or notes) ---------------------------------------

export async function countsForEvent(eventId) {
  const groups = await prisma.meeting.groupBy({ by: ['status'], where: { event_id: eventId }, _count: { _all: true } });
  const n = (s) => groups.find((g) => g.status === s)?._count._all ?? 0;
  return { accepted: n('ACCEPTED'), pending: n('PENDING'), total: groups.reduce((a, g) => a + g._count._all, 0) };
}

export async function acceptedCountForMember(userId) {
  return prisma.meeting.count({ where: { status: 'ACCEPTED', OR: [{ requester_id: userId }, { recipient_id: userId }] } });
}

// ---- reminder, run every minute ------------------------------------------------------------------------

// Accepted meetings starting within 15 minutes get one bell notice each (claimed first, so a double tick sends once).
export async function sendMeetingReminders(now = new Date()) {
  const due = await prisma.meeting.findMany({
    where: { status: 'ACCEPTED', reminded_at: null, slot_start: { gt: now, lte: new Date(now.getTime() + SLOT_MINUTES * 60_000) } },
    include,
  });
  let sent = 0;
  for (const m of due) {
    const claimed = await prisma.meeting.updateMany({ where: { id: m.id, reminded_at: null }, data: { reminded_at: now } });
    if (claimed.count === 0) continue;
    const time = istParts(m.slot_start).time;
    notifyUser(m.requester_id, 'Meeting soon', `${time} with ${m.recipient.name} at ${m.place}.`, 'meeting');
    notifyUser(m.recipient_id, 'Meeting soon', `${time} with ${m.requester.name} at ${m.place}.`, 'meeting');
    // The button opens the event, where the meeting and the place are shown.
    whatsappNotify(m.requester_id, 'meeting_reminder', [firstNameOf(m.requester.name), m.recipient.name, m.place], `events/${m.event_id}`);
    whatsappNotify(m.recipient_id, 'meeting_reminder', [firstNameOf(m.recipient.name), m.requester.name, m.place], `events/${m.event_id}`);
    sent += 1;
  }
  return { sent };
}
