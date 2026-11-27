import { prisma } from '../../lib/db.js';
import { userIdOf } from '../../lib/actor.js';
import { audit } from '../../lib/audit.js';
import {
  fromDbDate,
  fromDbTime,
  toDbDate,
  toDbTime,
  todayIST,
  tomorrowIST,
} from '../../lib/dates.js';
import { sendBookingConfirmationEmail, sendEventReminderEmail } from '../../lib/email.js';
import { badRequest, notFound } from '../../lib/errors.js';
import { notifyAdmins, notifyUser } from '../../lib/notify.js';
import { newTags, notifyTipMatches } from '../../lib/tips.js';
import { interestsForEvent } from './events.interest.js';
import { cancelForMember, countsForEvent, reconcileEvent } from '../meetings/meetings.service.js';
import { claimFile, deleteFileByUrl, deleteFilesFor, publicFileUrl, setFileEntity } from '../../lib/uploads.js';
import { SPOC_CONTACT_SELECT } from '../../lib/spoc-contact.js';
import { whatsappNotify } from '../../lib/whatsapp-notify.js';
import { firstNameOf, whenText } from '../../lib/whatsapp.js';

// Events have no seat limit: everyone who says yes is confirmed. Only Admins see who is attending.
const ADMIN_ROLES = ['ADMIN', 'SUPER_ADMIN'];
const isAdmin = (user) => ADMIN_ROLES.includes(user.role);

function toEvent(e) {
  return {
    id: e.id,
    title: e.title,
    date: fromDbDate(e.date),
    time: fromDbTime(e.time),
    location: e.location,
    description: e.description,
    kind: e.kind,
    external_url: e.external_url,
    end_time: fromDbTime(e.end_time),
    meetings_enabled: e.meetings_enabled,
    meeting_places: e.meeting_places ?? [],
    agenda: Array.isArray(e.agenda) ? e.agenda : [],
    image_url: e.image_url,
    tags: e.tags ?? [],
    created_at: e.created_at,
  };
}

// The email wants plain text dates and times.
const emailEvent = (e) => ({
  id: e.id,
  title: e.title,
  date: fromDbDate(e.date),
  time: fromDbTime(e.time),
  end_time: fromDbTime(e.end_time),
  location: e.location,
});

// Adds "what is my own state" flags. The attending count is for Admins only.
async function withState(events, user) {
  const ids = events.map((e) => e.id);
  if (ids.length === 0) return [];
  const [counts, interestedCounts, myInterests, mine, declined] = await Promise.all([
    isAdmin(user)
      ? prisma.booking.groupBy({ by: ['event_id'], where: { event_id: { in: ids } }, _count: { _all: true } })
      : Promise.resolve([]),
    isAdmin(user)
      ? prisma.etEdgeInterest.groupBy({ by: ['event_id'], where: { event_id: { in: ids } }, _count: { _all: true } })
      : Promise.resolve([]),
    prisma.etEdgeInterest.findMany({ where: { user_id: user.id, event_id: { in: ids } }, select: { event_id: true, status: true } }),
    prisma.booking.findMany({
      where: { user_id: user.id, event_id: { in: ids } },
      select: { event_id: true },
    }),
    prisma.rsvpNo.findMany({
      where: { user_id: user.id, event_id: { in: ids } },
      select: { event_id: true },
    }),
  ]);
  const bookedSet = new Set(mine.map((b) => b.event_id));
  const declinedSet = new Set(declined.map((d) => d.event_id));
  const interestOf = new Map(myInterests.map((i) => [i.event_id, i.status]));
  return events.map((e) => ({
    ...toEvent(e),
    ...(isAdmin(user)
      ? e.kind === 'ET_EDGE'
        ? { interested_count: interestedCounts.find((c) => c.event_id === e.id)?._count._all ?? 0 }
        : { booking_count: counts.find((c) => c.event_id === e.id)?._count._all ?? 0 }
      : {}),
    is_booked: bookedSet.has(e.id),
    is_rsvp_no: declinedSet.has(e.id),
    is_interested: interestOf.has(e.id),
    interest_status: interestOf.get(e.id) ?? null,
  }));
}

// ---- reading ---------------------------------------------------------------------------------------

export async function listEvents(user, { when }) {
  const today = toDbDate(todayIST());
  const where =
    when === 'upcoming' ? { date: { gte: today } } : when === 'past' ? { date: { lt: today } } : {};
  const events = await prisma.event.findMany({
    where,
    orderBy:
      when === 'past' ? [{ date: 'desc' }, { time: 'desc' }] : [{ date: 'asc' }, { time: 'asc' }],
    take: 200,
  });
  return withState(events, user);
}

const attendeeSelect = {
  id: true,
  name: true,
  title: true,
  photo_url: true,
  initials: true,
  organisation: true,
};

export async function getEvent(user, id) {
  const event = await prisma.event.findUnique({ where: { id } });
  if (!event) throw notFound('Event not found');
  const [item] = await withState([event], user);
  // Members and relationship managers never see who is attending: the list is only sent to Admins.
  if (!isAdmin(user)) return { event: item };
  const meetings = event.meetings_enabled ? await countsForEvent(id) : null; // counts only, never who or what was said
  if (event.kind === 'ET_EDGE') return { event: item, interested: await interestsForEvent(id) };
  const bookings = await prisma.booking.findMany({
    where: { event_id: id },
    orderBy: { booked_at: 'asc' },
    include: { user: { select: attendeeSelect } },
  });
  return { event: item, meetings, attendees: bookings.map((b) => ({ ...b.user, booked_at: b.booked_at })) };
}

// ---- admin writing -------------------------------------------------------------------------------

const dataFrom = (d) => ({
  kind: d.kind,
  external_url: d.external_url,
  title: d.title,
  date: toDbDate(d.date),
  time: toDbTime(d.time),
  location: d.location,
  description: d.description,
  end_time: toDbTime(d.end_time),
  meetings_enabled: d.meetings_enabled,
  meeting_places: d.meeting_places,
  agenda: d.agenda,
  image_url: d.image_url,
  tags: d.tags,
});

export async function createEvent(actor, req, data) {
  const image = data.image_file_id
    ? await claimFile(actor, data.image_file_id, { kinds: ['image'], entityType: 'event' })
    : null;
  const event = await prisma.event.create({
    data: { ...dataFrom(data), ...(image ? { image_url: publicFileUrl(image) } : {}), created_by: userIdOf(actor) },
  });
  if (image) await setFileEntity(image.id, event.id);
  audit(req, actor.id, 'EVENT_CREATED', { event_id: event.id });
  await notifyTipMatches({ what: 'event', title: event.title, tags: event.tags, when: fromDbDate(event.date) });
  return toEvent(event);
}

export async function updateEvent(actor, req, id, data) {
  const current = await prisma.event.findUnique({ where: { id }, select: { id: true, image_url: true, tags: true } });
  if (!current) throw notFound('Event not found');
  const image = data.image_file_id
    ? await claimFile(actor, data.image_file_id, { kinds: ['image'], entityType: 'event', entityId: id })
    : null;
  const imageUrl = image ? publicFileUrl(image) : data.image_url;
  const event = await prisma.event.update({ where: { id }, data: { ...dataFrom(data), image_url: imageUrl } });
  if (current.image_url && current.image_url !== imageUrl) await deleteFileByUrl(current.image_url); // the replaced picture
  await reconcileEvent(event); // meetings that no longer fit the new times end, and both people are told
  audit(req, actor.id, 'EVENT_UPDATED', { event_id: id });
  await notifyTipMatches({ what: 'event', title: event.title, tags: newTags(current.tags, event.tags), when: fromDbDate(event.date) });
  return toEvent(event);
}

export async function deleteEvent(actor, req, id) {
  const found = await prisma.event.findUnique({ where: { id }, select: { id: true, image_url: true } });
  if (!found) throw notFound('Event not found');
  const pending = await prisma.eventPhoto.findMany({ where: { event_id: id }, select: { id: true } });
  await prisma.event.delete({ where: { id } }); // bookings, declines and photo records go with it (database cascade)
  await deleteFilesFor('event_photo', pending.map((p) => p.id)); // and the private photo files
  await deleteFileByUrl(found.image_url);
  audit(req, actor.id, 'EVENT_DELETED', { event_id: id });
  return { message: 'Event deleted' };
}

// ---- booking ---------------------------------------------------------------------------------------

async function upcomingEvent(eventId) {
  const event = await prisma.event.findUnique({ where: { id: eventId } });
  if (!event) throw notFound('Event not found');
  if (fromDbDate(event.date) < todayIST()) throw badRequest('This event has already taken place');
  return event;
}

// "Yes". Bookings are made inside the portal (the old external booking link and its tick-box are gone).
export async function book(user, req, eventId) {
  const event = await upcomingEvent(eventId);
  if (event.kind === 'ET_EDGE') throw badRequest('This is an ET Edge event. Press "I\'m interested" instead.');
  try {
    await prisma.$transaction([
      prisma.rsvpNo.deleteMany({ where: { event_id: eventId, user_id: user.id } }), // "No" then "Yes" re-books
      prisma.booking.create({ data: { event_id: eventId, user_id: user.id, status: 'CONFIRMED' } }),
    ]);
  } catch (err) {
    // The pair (event, member) is unique, so a second booking (even a double click) is refused and nothing changes.
    if (err.code === 'P2002') throw badRequest('You have already booked this event');
    throw err;
  }

  // After the commit, without making the member wait: log, notify, and email.
  const member = await prisma.user.findUnique({
    where: { id: user.id },
    include: { spoc: { select: SPOC_CONTACT_SELECT } },
  });
  audit(req, user.id, 'EVENT_BOOKED', { event_id: eventId });
  notifyAdmins('Event booking', `${member.name} is attending ${event.title}.`, 'event');
  notifyUser(user.id, 'You are attending', `You are confirmed for ${event.title}.`, 'event');
  sendBookingConfirmationEmail({
    to: member.email,
    name: member.name,
    event: emailEvent(event),
    spoc: member.spoc,
  });
  whatsappNotify(user.id, 'event_confirmed', [firstNameOf(member.name), event.title, whenText(fromDbDate(event.date), fromDbTime(event.time)), event.location || 'See the portal'], `events/${event.id}`);

  const [item] = await withState([event], user);
  return { message: 'Booking confirmed', status: 'CONFIRMED', event: item };
}

// "No" / "Can't attend". Removes any booking, then records the decline.
export async function rsvpNo(user, req, eventId) {
  const event = await upcomingEvent(eventId);
  if (event.kind === 'ET_EDGE') throw badRequest('This is an ET Edge event. There is nothing to decline.');
  await prisma.$transaction([
    prisma.booking.deleteMany({ where: { event_id: eventId, user_id: user.id } }),
    prisma.rsvpNo.createMany({ data: [{ event_id: eventId, user_id: user.id }], skipDuplicates: true }),
  ]);
  await cancelForMember(eventId, user.id); // their meetings at this event end
  audit(req, user.id, 'RSVP_NO', { event_id: eventId });
  return { message: 'RSVP recorded as No' };
}

// ---- daily reminders (called by the daily job) --------------------------------------------------------

// Emails every confirmed attendee of tomorrow's events, one by one. A failure is counted and never stops the rest.
export async function sendTomorrowReminders(now = new Date()) {
  const events = await prisma.event.findMany({ where: { date: toDbDate(tomorrowIST(now)) } });
  let sent = 0;
  let failed = 0;
  for (const event of events) {
    const bookings = await prisma.booking.findMany({
      where: { event_id: event.id },
      include: { user: { include: { spoc: { select: SPOC_CONTACT_SELECT } } } },
    });
    for (const b of bookings) {
      await new Promise((resolve) => setTimeout(resolve, 400)); // gentle pace: mail servers limit bursts
      try {
        const ok = await sendEventReminderEmail({
          to: b.user.email,
          name: b.user.name,
          event: emailEvent(event),
          spoc: b.user.spoc,
        });
        if (ok) sent += 1;
        else failed += 1;
      } catch {
        failed += 1;
      }
      // The same reminder on WhatsApp, for members who have it on. A WhatsApp problem never affects the email.
      await whatsappNotify(b.user.id, 'event_reminder', [firstNameOf(b.user.name), event.title, whenText(fromDbDate(event.date), fromDbTime(event.time)), event.location || 'See the portal'], `events/${event.id}`);
    }
  }
  console.log(`Event reminders: ${events.length} events, ${sent} sent, ${failed} failed`); // counts only, no personal data
  return { events: events.length, sent, failed };
}
