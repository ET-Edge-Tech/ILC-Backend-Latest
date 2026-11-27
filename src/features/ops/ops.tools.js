import { prisma } from '../../lib/db.js';
import { todayIST } from '../../lib/dates.js';
import { badRequest, notFound } from '../../lib/errors.js';
import { nextAnnual } from '../../lib/member-facts.js';
import { notifySpoc } from '../../lib/notify.js';
import { loadMember, loadMembers, record, summarise } from './ops.service.js';
import { getRules } from './ops.settings.js';

// SPOC tools (step 6a): the "My day" list, the day-before notices, and the member timeline.
// A relationship manager only ever sees their OWN members (the member list is already scoped by the actor).

const ymd = (d) => (d ? d.toISOString().slice(0, 10) : null);
const BIRTHDAY_DAYS = 7; // birthdays and anniversaries show this many days ahead
const RENEWAL_DAYS = 30; // memberships ending within this many days show up
const MIN_ALERT_TIER = 2; // red and critical signals (amber ones stay on the Alerts page)

// The order things appear in, most pressing first.
const ORDER = ['reminder', 'alert', 'etedge', 'photos', 'renewal', 'birthday', 'anniversary'];

const who = (u) => ({ id: u.id, name: u.name, initials: u.initials, photo_url: u.photo_url });

// ---- My day --------------------------------------------------------------------------------------------------

export async function myDay(actor) {
  const today = todayIST();
  const rules = await getRules();
  const [members, reminders, interests, photoCount, states] = await Promise.all([
    loadMembers(actor),
    prisma.opsReminder.findMany({
      where: { spoc_id: actor.id, remind_on: { lte: new Date(`${today}T00:00:00.000Z`) } },
      include: { user: { select: { id: true, name: true, initials: true, photo_url: true } } },
      orderBy: { remind_on: 'asc' },
      take: 100,
    }),
    prisma.etEdgeInterest.findMany({
      where: { status: 'NEW', user: { spoc_id: actor.id } },
      include: { user: { select: { id: true, name: true, initials: true, photo_url: true } }, event: { select: { title: true } } },
      orderBy: { created_at: 'asc' },
      take: 100,
    }),
    (actor.perms ?? []).includes('photos.review') ? prisma.eventPhoto.count({ where: { status: 'PENDING', user: { spoc_id: actor.id } } }) : 0,
    prisma.spocTaskState.findMany({ where: { spoc_id: actor.id } }),
  ]);

  const items = [];
  for (const r of reminders) {
    items.push({ key: `reminder:${r.id}`, type: 'reminder', title: r.text, detail: 'Your reminder', member: who(r.user), date: ymd(r.remind_on), days: 0, to: `/spoc/members/${r.user.id}` });
  }
  for (const i of interests) {
    items.push({ key: `etedge:${i.id}`, type: 'etedge', title: `${i.user.name} is interested in ${i.event.title}`, detail: 'ET Edge request: get in touch', member: who(i.user), date: ymd(i.created_at), days: 0, to: '/spoc/et-edge' });
  }
  if (photoCount > 0) {
    items.push({ key: `photos:${photoCount}`, type: 'photos', title: `${photoCount} photo${photoCount === 1 ? '' : 's'} waiting for approval`, detail: 'From your members', member: null, date: today, days: 0, to: '/spoc/photos' });
  }
  for (const u of members) {
    const s = summarise(u, today, rules);
    for (const sig of s._signals) {
      if (sig.tier >= MIN_ALERT_TIER) items.push({ key: `alert:${u.id}:${sig.code}`, type: 'alert', title: `${u.name}: ${sig.message}`, detail: sig.meta ?? '', member: who(u), date: today, days: 0, to: `/spoc/members/${u.id}` });
    }
    const renewal = u.ops?.renewal_status;
    if (s.days_to_renewal <= RENEWAL_DAYS && s.days_to_renewal >= 0 && renewal !== 'Confirmed' && renewal !== 'Declined') {
      items.push({ key: `renewal:${u.id}:${s.renewal_date}`, type: 'renewal', title: `${u.name}'s membership ends in ${s.days_to_renewal} day${s.days_to_renewal === 1 ? '' : 's'}`, detail: `Renewal: ${renewal ?? 'Not Started'}`, member: who(u), date: s.renewal_date, days: s.days_to_renewal, to: `/spoc/members/${u.id}` });
    }
    if (u.facts?.dob) {
      const b = nextAnnual(ymd(u.facts.dob).slice(5), today);
      if (b.days <= BIRTHDAY_DAYS) items.push({ key: `birthday:${u.id}:${b.year}`, type: 'birthday', title: `${u.name}'s birthday ${b.days === 0 ? 'is today' : b.days === 1 ? 'is tomorrow' : `is in ${b.days} days`}`, detail: 'A short call or message goes a long way', member: who(u), date: b.date, days: b.days, to: `/spoc/members/${u.id}` });
    }
    if (u.membership_start) {
      const a = nextAnnual(ymd(u.membership_start).slice(5), today);
      const years = a.year - Number(ymd(u.membership_start).slice(0, 4));
      if (years >= 1 && a.days <= BIRTHDAY_DAYS) items.push({ key: `anniversary:${u.id}:${a.year}`, type: 'anniversary', title: `${u.name}: ${years} year${years === 1 ? '' : 's'} with ILC ${a.days === 0 ? 'today' : a.days === 1 ? 'tomorrow' : `in ${a.days} days`}`, detail: 'ILC anniversary', member: who(u), date: a.date, days: a.days, to: `/spoc/members/${u.id}` });
    }
  }

  const state = new Map(states.map((s) => [s.task_key, s]));
  const visible = [];
  let hidden = 0;
  for (const it of items) {
    const st = state.get(it.key);
    if (st?.done_at || (st?.snoozed_until && ymd(st.snoozed_until) > today)) {
      hidden += 1;
      continue;
    }
    visible.push(it);
  }
  visible.sort((a, b) => ORDER.indexOf(a.type) - ORDER.indexOf(b.type) || a.days - b.days || String(a.member?.name ?? '').localeCompare(b.member?.name ?? ''));
  return { date: today, items: visible, hidden };
}

const addDays = (ymdText, n) => new Date(Date.parse(`${ymdText}T00:00:00Z`) + n * 86_400_000);

// Hide an item for 1, 3 or 7 days. It comes back by itself.
export async function snooze(actor, req, key, days) {
  const until = addDays(todayIST(), days);
  await prisma.spocTaskState.upsert({
    where: { spoc_id_task_key: { spoc_id: actor.id, task_key: key } },
    create: { spoc_id: actor.id, task_key: key, snoozed_until: until },
    update: { snoozed_until: until, done_at: null },
  });
  record(req, actor, 'SPOC_TASK_SNOOZED', { days });
  return { message: 'Snoozed' };
}

// Done: gone for good. A reminder is also removed from the member's page; the other kinds fall away by themselves.
export async function done(actor, req, key) {
  if (key.startsWith('reminder:')) {
    const id = key.slice('reminder:'.length);
    if (!/^[0-9a-f-]{36}$/i.test(id)) throw badRequest('Invalid item');
    const gone = await prisma.opsReminder.deleteMany({ where: { id, spoc_id: actor.id } });
    if (!gone.count) throw notFound('Item not found');
  } else {
    await prisma.spocTaskState.upsert({
      where: { spoc_id_task_key: { spoc_id: actor.id, task_key: key } },
      create: { spoc_id: actor.id, task_key: key, done_at: new Date() },
      update: { done_at: new Date(), snoozed_until: null },
    });
  }
  record(req, actor, 'SPOC_TASK_DONE', {});
  return { message: 'Done' };
}

// ---- the day before ------------------------------------------------------------------------------------------

// Called by the morning job: one bell notice per SPOC listing tomorrow's birthdays and ILC anniversaries.
// It never sends a second notice on the same day.
export async function sendDayBeforeNotices(now = new Date()) {
  const today = todayIST(now);
  const dayStart = new Date(`${today}T00:00:00.000+05:30`);
  const spocs = await prisma.spoc.findMany({ where: { can_sign_in: true }, select: { id: true } });
  let sent = 0;
  for (const spoc of spocs) {
    const members = await loadMembers({ role: 'SPOC', id: spoc.id });
    const lines = [];
    for (const u of members) {
      if (u.facts?.dob && nextAnnual(ymd(u.facts.dob).slice(5), today).days === 1) lines.push(`${u.name}: birthday`);
      if (u.membership_start) {
        const a = nextAnnual(ymd(u.membership_start).slice(5), today);
        if (a.days === 1 && a.year - Number(ymd(u.membership_start).slice(0, 4)) >= 1) lines.push(`${u.name}: ILC anniversary`);
      }
    }
    if (lines.length === 0) continue;
    const already = await prisma.notification.count({ where: { spoc_id: spoc.id, title: 'Tomorrow', created_at: { gte: dayStart } } });
    if (already) continue;
    await notifySpoc(spoc.id, 'Tomorrow', lines.slice(0, 8).join(' · '), 'tip');
    sent += 1;
  }
  console.log(`Day-before notices: ${sent} sent`); // counts only
  return { sent };
}

// ---- member timeline -----------------------------------------------------------------------------------------

// Everything about one member in one place, newest first. Never chat messages.
export async function timeline(actor, id) {
  const u = await loadMember(actor, id);
  const [bookings, declines, interests, notes] = await Promise.all([
    prisma.booking.findMany({ where: { user_id: id }, include: { event: { select: { id: true, title: true, date: true } } }, take: 100 }),
    prisma.rsvpNo.findMany({ where: { user_id: id }, include: { event: { select: { id: true, title: true, date: true } } }, take: 100 }),
    prisma.etEdgeInterest.findMany({ where: { user_id: id }, include: { event: { select: { title: true } } }, take: 100 }),
    prisma.opsNote.findMany({ where: { user_id: id }, orderBy: { occurred_on: 'desc' }, take: 100 }),
  ]);
  const today = todayIST();
  const entries = [];
  if (u.membership_start) entries.push({ date: ymd(u.membership_start), kind: 'joined', title: 'Joined ILC' });
  for (const b of bookings) {
    const date = ymd(b.event.date);
    entries.push({ date, kind: 'event', title: date < today ? `Was booked for ${b.event.title}` : `Booked for ${b.event.title}`, event_id: b.event.id });
  }
  for (const d of declines) entries.push({ date: ymd(d.event.date), kind: 'event_no', title: `Said no to ${d.event.title}`, event_id: d.event.id });
  for (const i of interests) entries.push({ date: ymd(i.created_at), kind: 'etedge', title: `Interested in ${i.event.title} (${i.status.toLowerCase()})` });
  for (const n of notes) entries.push({ date: ymd(n.occurred_on), kind: 'note', title: n.kind, detail: n.note, by: n.author_name });
  for (const t of u.interests) entries.push({ date: null, kind: 'interest', title: `Likes ${t.tag}` });
  entries.sort((a, b) => String(b.date ?? '').localeCompare(String(a.date ?? '')));

  const s = summarise(u, today, await getRules());
  const upcoming = [];
  if (u.facts?.dob) upcoming.push({ kind: 'birthday', ...nextAnnual(ymd(u.facts.dob).slice(5), today) });
  upcoming.push({ kind: 'renewal', date: s.renewal_date, days: s.days_to_renewal });
  return {
    member: {
      id: u.id,
      name: u.name,
      industry: u.industry?.name ?? null,
      city: u.ops?.city ?? u.facts?.city ?? null,
      tier: u.ops?.tier ?? 'Metro Full',
      joined: ymd(u.membership_start),
      born: ymd(u.facts?.dob),
      diet: u.facts?.diet ?? null,
      restrictions: u.facts?.restrictions ?? null,
    },
    upcoming: upcoming.map(({ kind, date, days }) => ({ kind, date, days })),
    entries,
  };
}

// ---- the calendar ------------------------------------------------------------------------------------------------

// Tracker field that completes each checkpoint (the setting name in `checkpoint_days` -> member_ops column).
const CHECKPOINT_FIELDS = {
  wishlist: ['wishlist_captured', 'Wishlist conversation'],
  intro: ['first_intro_made', 'First introduction'],
  midyear: ['mid_year_checkin_done', 'Mid-year check-in'],
  book: ['book_entry_submitted', 'Coffee Table Book entry'],
  anniversary: ['anniversary_acknowledged', 'Anniversary acknowledged'],
};
const plusDays = (s, n) => new Date(Date.parse(`${s}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
const plusYear = (s) => {
  const [y, m, d] = s.split('-').map(Number);
  const last = new Date(Date.UTC(y + 1, m, 0)).getUTCDate();
  return `${y + 1}-${String(m).padStart(2, '0')}-${String(Math.min(d, last)).padStart(2, '0')}`;
};

// Everything dated in one month for the relationship manager's own members: reminders, year-plan items, journey
// checkpoints still open, renewals, birthdays (from the form), ILC anniversaries, and events their members are going to.
// month: "YYYY-MM". Names and dates only: never notes, form answers or contact details.
export async function calendar(actor, month) {
  const from = `${month}-01`;
  const lastDay = new Date(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5, 7)), 0)).getUTCDate();
  const to = `${month}-${String(lastDay).padStart(2, '0')}`;
  const inMonth = (s) => s && s >= from && s <= to;
  const range = { gte: new Date(`${from}T00:00:00.000Z`), lte: new Date(`${to}T00:00:00.000Z`) };
  const rules = await getRules();
  const members = await loadMembers(actor);
  const ids = members.map((m) => m.id);
  const byId = new Map(members.map((m) => [m.id, m]));
  const item = (date, type, title, m, to2) => ({ date, type, title, member: m ? { id: m.id, name: m.name } : null, to: to2 ?? (m ? `/spoc/members/${m.id}` : null) });
  const items = [];

  const [reminders, plan, events] = await Promise.all([
    prisma.opsReminder.findMany({ where: { spoc_id: actor.id, user_id: { in: ids }, remind_on: range }, select: { user_id: true, remind_on: true, text: true } }),
    prisma.opsPlanItem.findMany({ where: { user_id: { in: ids }, due_on: range }, select: { user_id: true, due_on: true, text: true, done: true } }),
    prisma.event.findMany({
      where: { date: range, OR: [{ bookings: { some: { user_id: { in: ids } } } }, { interests: { some: { user_id: { in: ids } } } }] },
      select: { id: true, title: true, date: true, kind: true, bookings: { where: { user_id: { in: ids } }, select: { user_id: true } }, interests: { where: { user_id: { in: ids } }, select: { user_id: true } } },
    }),
  ]);

  for (const r of reminders) items.push(item(ymd(r.remind_on), 'reminder', r.text, byId.get(r.user_id)));
  for (const p of plan) items.push({ ...item(ymd(p.due_on), 'plan', p.text, byId.get(p.user_id)), done: p.done });
  for (const e of events) {
    const n = e.kind === 'ILC' ? e.bookings.length : e.interests.length;
    const what = e.kind === 'ILC' ? `${n} of your member${n === 1 ? '' : 's'} going` : `${n} interested`;
    items.push(item(ymd(e.date), 'event', `${e.title} (${what})`, null, `/events/${e.id}`));
  }

  for (const u of members) {
    const join = ymd(u.membership_start) ?? todayIST(u.created_at);
    for (const [rule, [field, label]] of Object.entries(CHECKPOINT_FIELDS)) {
      const due = plusDays(join, rules.checkpoint_days[rule]);
      if (inMonth(due) && !u.ops?.[field]) items.push(item(due, 'checkpoint', `${label} due: ${u.name}`, u));
    }
    const renewal = ymd(u.membership_end) ?? plusYear(join);
    if (inMonth(renewal)) items.push(item(renewal, 'renewal', `${u.name}'s membership ends`, u));
    if (u.facts?.dob) {
      const md = ymd(u.facts.dob).slice(5);
      const date = md === '02-29' && lastDay === 28 ? `${month}-28` : `${month}-${md.slice(3)}`;
      if (md.slice(0, 2) === month.slice(5, 7) || (md === '02-29' && month.slice(5, 7) === '02')) items.push(item(date, 'birthday', `${u.name}'s birthday`, u));
    }
    if (u.membership_start) {
      const start = ymd(u.membership_start);
      const years = Number(month.slice(0, 4)) - Number(start.slice(0, 4));
      if (years >= 1 && start.slice(5, 7) === month.slice(5, 7)) {
        const day = Math.min(Number(start.slice(8, 10)), lastDay);
        items.push(item(`${month}-${String(day).padStart(2, '0')}`, 'anniversary', `${u.name}: ${years} year${years === 1 ? '' : 's'} with ILC`, u));
      }
    }
  }

  items.sort((a, b) => a.date.localeCompare(b.date) || a.type.localeCompare(b.type));
  return { month, from, to, items };
}
