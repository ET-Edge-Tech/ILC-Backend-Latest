import { z } from 'zod';
import { prisma } from '../../lib/db.js';
import { todayIST } from '../../lib/dates.js';
import { badRequest, notFound } from '../../lib/errors.js';
import { sendBroadcastEmail } from '../../lib/email.js';
import { SPOC_CONTACT_SELECT } from '../../lib/spoc-contact.js';
import { baseWhere, memberInclude, pruneResolutions, record, summarise } from './ops.service.js';
import { attachBenefits } from './ops.benefits.js';
import { getRules } from './ops.settings.js';
import { NOTE_KINDS } from './ops.schemas.js';

// SPOC tools (step 6b): group actions, introductions and the after-event list. A relationship manager only ever
// reaches their OWN members. A member outside their scope is "not found", so no one can tell whether it exists.

const MAX_GROUP = 100;
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const ymd = (d) => (d ? d.toISOString().slice(0, 10) : null);

const ids = z.array(z.string().uuid('Invalid member')).min(1, 'Pick at least one member').max(MAX_GROUP, `Pick at most ${MAX_GROUP} members`);
const unique = (list) => [...new Set(list)];

export const groupMessageSchema = z.object({
  member_ids: ids,
  subject: z.string().trim().min(1, 'Add a subject').max(100, 'Keep the subject to 100 characters'),
  message: z.string().trim().min(1, 'Write a message').max(1000, 'Keep the message to 1000 characters'),
});
export const groupLogSchema = z.object({
  member_ids: ids,
  kind: z.enum(NOTE_KINDS),
  note: z.string().trim().min(1, 'Write a short note').max(300, 'Keep the note to 300 characters'),
  occurred_on: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/, 'Use the date format YYYY-MM-DD')
    .optional(),
});
export const groupExportSchema = z.object({ member_ids: ids });
export const introSchema = z.object({
  member_a: z.string().uuid('Invalid member'),
  member_b: z.string().uuid('Invalid member'),
  note: z
    .union([z.string().trim().max(300, 'Keep the note to 300 characters'), z.null()])
    .optional()
    .transform((v) => v || null),
});

// The caller's own members from a list of ids. Any id outside their scope makes the whole request "not found".
async function scoped(actor, wanted) {
  const list = unique(wanted);
  const rows = await prisma.user.findMany({
    where: { ...baseWhere(actor), id: { in: list } },
    include: { ...memberInclude, spoc: { select: SPOC_CONTACT_SELECT } },
  });
  if (rows.length !== list.length) throw notFound('One of the members was not found');
  return attachBenefits(rows);
}

// ---- one message to several members -----------------------------------------------------------------------------

// A bell notice for each member straight away; the emails follow in the background, one by one (mail servers limit bursts).
export async function groupMessage(actor, req, { member_ids, subject, message }) {
  const members = await scoped(actor, member_ids);
  await prisma.notification.createMany({
    data: members.map((m) => ({ user_id: m.id, title: subject.slice(0, 150), message: message.length > 160 ? `${message.slice(0, 160)}…` : message, type: 'spoc' })),
  });
  (async () => {
    let sent = 0;
    for (const m of members) {
      if (await sendBroadcastEmail({ to: m.email, name: m.name, subject, message, spoc: m.spoc })) sent += 1;
      await sleep(400);
    }
    console.log(`Group message: ${sent} of ${members.length} emails sent`); // counts only
  })().catch((err) => console.error('Group message failed:', err.message));
  record(req, actor, 'OPS_GROUP_MESSAGE', { count: members.length });
  return { message: `Sent to ${members.length} member${members.length === 1 ? '' : 's'}`, count: members.length };
}

// ---- one touchpoint for several members -------------------------------------------------------------------------

// The same note for each member, in ONE transaction (all or nothing). Moves each member's last touchpoint forward.
export async function groupLog(actor, req, { member_ids, kind, note, occurred_on }) {
  const members = await scoped(actor, member_ids);
  const today = todayIST();
  const date = occurred_on ?? today;
  if (Number.isNaN(Date.parse(`${date}T00:00:00Z`)) || new Date(`${date}T00:00:00Z`).toISOString().slice(0, 10) !== date) throw badRequest('Enter a valid date');
  if (date > today) throw badRequest('The date cannot be in the future.');
  const when = new Date(`${date}T00:00:00.000Z`);
  await prisma.$transaction(async (tx) => {
    for (const m of members) {
      await tx.opsNote.create({ data: { user_id: m.id, kind, note, occurred_on: when, author_name: actor.name ?? 'Staff', created_by: actor.id } });
      const last = ymd(m.ops?.last_touchpoint_date) ?? ymd(m.membership_start) ?? todayIST(m.created_at);
      if (date > last) await tx.memberOps.upsert({ where: { user_id: m.id }, create: { user_id: m.id, last_touchpoint_date: when }, update: { last_touchpoint_date: when } });
    }
  });
  for (const m of members) await pruneResolutions(actor, m.id);
  record(req, actor, 'OPS_GROUP_LOGGED', { count: members.length, kind });
  return { message: `Logged for ${members.length} member${members.length === 1 ? '' : 's'}`, count: members.length };
}

// ---- export ------------------------------------------------------------------------------------------------------

// A spreadsheet cell that starts with = + - @ could run as a formula when opened, so it gets a leading apostrophe.
const cell = (v) => {
  const s = String(v ?? '');
  const safe = /^[=+\-@\t\r]/.test(s) ? `'${s}` : s;
  return `"${safe.replace(/"/g, '""')}"`;
};

export async function groupExport(actor, req, { member_ids }) {
  const members = await scoped(actor, member_ids);
  const today = todayIST();
  const rules = await getRules();
  const head = ['Name', 'Title', 'Organisation', 'Email', 'Phone', 'Industry', 'City', 'Tier', 'Health', 'Renewal date', 'Last touchpoint', 'Interests'];
  const rows = members.map((m) => {
    const s = summarise(m, today, rules);
    return [m.name, m.title, m.organisation, m.email, m.phone, s.industry?.name, s.city, s.tier, s.risk, s.renewal_date, s.last_touchpoint_date, s.interests.join('; ')];
  });
  record(req, actor, 'OPS_GROUP_EXPORTED', { count: members.length });
  return `${[head, ...rows].map((r) => r.map(cell).join(',')).join('\r\n')}\r\n`;
}

// ---- introduce two members ---------------------------------------------------------------------------------------

// Tells both members about each other (bell notice and email), ticks "first introduction made" for both, and logs it in
// both members' notes. One transaction for the records; the messages follow.
export async function introduce(actor, req, { member_a, member_b, note }) {
  if (member_a === member_b) throw badRequest('Pick two different members');
  const [a, b] = await scoped(actor, [member_a, member_b]);
  const [first, second] = a.id === member_a ? [a, b] : [b, a];
  const today = todayIST();
  const when = new Date(`${today}T00:00:00.000Z`);
  await prisma.$transaction(async (tx) => {
    for (const [m, other] of [[first, second], [second, first]]) {
      await tx.opsNote.create({ data: { user_id: m.id, kind: 'Message', note: `Introduced to ${other.name}`, occurred_on: when, author_name: actor.name ?? 'Staff', created_by: actor.id } });
      await tx.memberOps.upsert({ where: { user_id: m.id }, create: { user_id: m.id, first_intro_made: true, last_touchpoint_date: when }, update: { first_intro_made: true, last_touchpoint_date: when } });
    }
  });
  for (const m of [first, second]) await pruneResolutions(actor, m.id);

  const about = (o) => [o.title, o.organisation].filter(Boolean).join(', ');
  for (const [m, other] of [[first, second], [second, first]]) {
    const text = `Your relationship manager would like to introduce you to ${other.name}${about(other) ? ` (${about(other)})` : ''}. You can find them in The Council and say hello.${note ? `\n\n${note}` : ''}`;
    await prisma.notification.create({ data: { user_id: m.id, title: 'An introduction', message: text.slice(0, 300), type: 'spoc' } }).catch((err) => console.error('Introduction notice failed:', err.message));
    sendBroadcastEmail({ to: m.email, name: m.name, subject: `Meet ${other.name}`, message: text, spoc: m.spoc });
  }
  record(req, actor, 'OPS_INTRODUCTION', { member_a: first.id, member_b: second.id });
  return { message: `${first.name} and ${second.name} have been introduced` };
}

// ---- after an event ---------------------------------------------------------------------------------------------

// Your members, grouped by what they told us about one ILC event that has taken place: said yes, said no, did not answer.
export async function afterEvent(actor, eventId) {
  const event = await prisma.event.findUnique({ where: { id: eventId }, select: { id: true, title: true, date: true, kind: true } });
  if (!event || event.kind !== 'ILC') throw notFound('Event not found');
  if (ymd(event.date) > todayIST()) throw badRequest('This event has not taken place yet.');
  const members = await prisma.user.findMany({ where: baseWhere(actor), select: { id: true, name: true, title: true, organisation: true, initials: true, photo_url: true }, orderBy: { name: 'asc' }, take: 2000 });
  const [booked, declined] = await Promise.all([
    prisma.booking.findMany({ where: { event_id: eventId }, select: { user_id: true } }),
    prisma.rsvpNo.findMany({ where: { event_id: eventId }, select: { user_id: true } }),
  ]);
  const yes = new Set(booked.map((x) => x.user_id));
  const no = new Set(declined.map((x) => x.user_id));
  return {
    event: { id: event.id, title: event.title, date: ymd(event.date) },
    attended: members.filter((m) => yes.has(m.id)),
    declined: members.filter((m) => no.has(m.id) && !yes.has(m.id)),
    no_answer: members.filter((m) => !yes.has(m.id) && !no.has(m.id)),
  };
}

