import { prisma } from '../../lib/db.js';
import { acceptedCountForMember } from '../meetings/meetings.service.js';
import { audit } from '../../lib/audit.js';
import { assertIndustry } from '../../lib/industry.js';
import { badRequest, notFound } from '../../lib/errors.js';
import { todayIST } from '../../lib/dates.js';
import { notifySpoc } from '../../lib/notify.js';
import { cleanTag, tagKey } from '../../lib/tags.js';
import {
  JOURNEY,
  checkpointStatuses,
  computeSignals,
  daysBetween,
  journeyMonth,
  riskOf,
} from './ops.rules.js';
import { getRules } from './ops.settings.js';
import { attachBenefits, membershipYear } from './ops.benefits.js';

// SPOC Operations. A SPOC only ever works with THEIR OWN members (spoc_id from the token); an Admin works with
// everyone. A member outside the caller's scope is reported as "not found", never "forbidden", so a SPOC cannot
// learn that another SPOC's member exists.

const ymd = (d) => (d ? d.toISOString().slice(0, 10) : null);
const addYear = (s) => {
  const d = new Date(`${s}T00:00:00Z`);
  d.setUTCFullYear(d.getUTCFullYear() + 1);
  return d.toISOString().slice(0, 10);
};

export const memberInclude = {
  ops: true,
  facts: true,
  interests: { select: { tag: true } },
  industry: { select: { id: true, name: true } },
  ops_resolutions: { select: { signal_code: true } },
  spoc: { select: { id: true, name: true } },
};

const scopeOf = (actor) => (actor.role === 'SPOC' ? { spoc_id: actor.id } : {});
export const baseWhere = (actor) => ({ role: 'CEO', profile_status: 'APPROVED', ...scopeOf(actor) });

// Who is acting, for the audit log. A SPOC has no row in users, so the SPOC id goes in the details instead.
export function record(req, actor, action, details) {
  if (actor.role === 'SPOC') audit(req, null, action, { ...details, spoc_id: actor.id });
  else audit(req, actor.id, action, details);
}

// The facts the rules need, for one member.
function factsOf(u) {
  const join = ymd(u.membership_start) ?? todayIST(u.created_at);
  const o = u.ops;
  return {
    joinDate: join,
    lastTouchpointDate: ymd(o?.last_touchpoint_date) ?? join,
    consecutiveMissed: o?.consecutive_missed ?? 0,
    videoStatus: o?.video_status ?? 'Not Started',
    articleStatus: o?.article_status ?? 'Not Started',
    renewalStatus: o?.renewal_status ?? 'Not Started',
    wishlistCaptured: o?.wishlist_captured ?? false,
    firstIntroMade: o?.first_intro_made ?? false,
    midYearCheckinDone: o?.mid_year_checkin_done ?? false,
    bookEntrySubmitted: o?.book_entry_submitted ?? false,
    anniversaryAcknowledged: o?.anniversary_acknowledged ?? false,
    // Benefits still owed this membership year (left out: video and article, which have their own alert), and how far
    // into that year we are. Only set when the member was loaded through loadMembers / loadMember.
    benefitsOwed: u._benefits?.owed_signal ?? 0,
    yearDay: daysBetween(membershipYear(join, todayIST()).start, todayIST()),
  };
}

// Signals still open: the ones that fire now, minus the ones someone resolved.
function openSignals(u, today, rules) {
  const resolved = new Set(u.ops_resolutions.map((r) => r.signal_code));
  return computeSignals(factsOf(u), today, rules).filter((s) => !resolved.has(s.code));
}

export function summarise(u, today, rules) {
  const facts = factsOf(u);
  const signals = openSignals(u, today, rules);
  const month = journeyMonth(daysBetween(facts.joinDate, today));
  const renewal = ymd(u.membership_end) ?? addYear(facts.joinDate);
  return {
    id: u.id,
    name: u.name,
    title: u.title,
    organisation: u.organisation,
    initials: u.initials,
    photo_url: u.photo_url,
    industry: u.industry ?? null,
    city: u.ops?.city ?? u.facts?.city ?? null,
    birth_month: u.facts?.dob ? Number(ymd(u.facts.dob).slice(5, 7)) : null,
    interests: (u.interests ?? []).map((i) => i.tag),
    tier: u.ops?.tier ?? 'Metro Full',
    spoc: u.spoc,
    join_date: facts.joinDate,
    renewal_date: renewal,
    days_to_renewal: daysBetween(today, renewal),
    journey_month: month,
    journey_title: JOURNEY[month - 1].title,
    last_touchpoint_date: facts.lastTouchpointDate,
    risk: riskOf(signals),
    signal_count: signals.length,
    benefits_owed: u._benefits?.owed ?? 0,
    _signals: signals,
  };
}

export const publicMember = ({ _signals, ...m }) => m;
const RISK_ORDER = { Red: 0, Amber: 1, Green: 2 };

export async function loadMembers(actor) {
  const users = await prisma.user.findMany({
    where: baseWhere(actor),
    include: memberInclude,
    orderBy: { name: 'asc' },
    take: 2000,
  });
  return attachBenefits(users);
}

export async function loadMember(actor, id) {
  const u = await prisma.user.findFirst({ where: { id, ...baseWhere(actor) }, include: memberInclude });
  if (!u) throw notFound('Member not found');
  await attachBenefits([u]);
  return u;
}

// ---- reading ------------------------------------------------------------------------------------------------

export async function listMembers(actor) {
  const today = todayIST();
  const rules = await getRules();
  const rows = (await loadMembers(actor)).map((u) => publicMember(summarise(u, today, rules)));
  rows.sort((a, b) => RISK_ORDER[a.risk] - RISK_ORDER[b.risk] || a.name.localeCompare(b.name));
  return { members: rows };
}

// Every open signal across the caller's members, worst first.
export async function listSignals(actor) {
  const today = todayIST();
  const rules = await getRules();
  const signals = [];
  for (const u of await loadMembers(actor)) {
    for (const s of summarise(u, today, rules)._signals)
      signals.push({ ...s, member_id: u.id, member_name: u.name });
  }
  signals.sort((a, b) => b.tier - a.tier || a.member_name.localeCompare(b.member_name));
  return { signals };
}

export async function getSummary(actor) {
  const today = todayIST();
  const rules = await getRules();
  const counts = { Green: 0, Amber: 0, Red: 0 };
  const signals = [];
  const members = await loadMembers(actor);
  for (const u of members) {
    const s = summarise(u, today, rules);
    counts[s.risk] += 1;
    for (const sig of s._signals) signals.push({ ...sig, member_id: u.id, member_name: u.name });
  }
  signals.sort((a, b) => b.tier - a.tier || a.member_name.localeCompare(b.member_name));
  return { total: members.length, counts, open_signals: signals.length, top_signals: signals.slice(0, 5) };
}

// Each member's 12-month roadmap position and checkpoint status, Red members first.
export async function getJourney(actor) {
  const today = todayIST();
  const rules = await getRules();
  const loaded = await loadMembers(actor);
  const items = await prisma.opsPlanItem.findMany({
    where: { user_id: { in: loaded.map((u) => u.id) } },
    orderBy: [{ due_on: 'asc' }, { created_at: 'asc' }],
  });
  const byMember = new Map();
  for (const it of items) {
    if (!byMember.has(it.user_id)) byMember.set(it.user_id, []);
    byMember.get(it.user_id).push(planItemOut(it, today));
  }
  const members = loaded.map((u) => {
    const s = summarise(u, today, rules);
    return {
      ...publicMember(s),
      checkpoints: checkpointStatuses(factsOf(u), today, rules),
      plan_items: byMember.get(u.id) ?? [],
    };
  });
  members.sort((a, b) => RISK_ORDER[a.risk] - RISK_ORDER[b.risk] || a.name.localeCompare(b.name));
  return { months: JOURNEY, members };
}

// ---- the year plan, edited by hand ----------------------------------------------------------------------

const MAX_PLAN_ITEMS = 40;

function planItemOut(it, today = todayIST()) {
  const due = ymd(it.due_on);
  return { id: it.id, due_on: due, text: it.text, done: it.done, status: it.done ? 'done' : due < today ? 'overdue' : 'upcoming' };
}

export async function addPlanItem(actor, req, id, { due_on, text }) {
  await loadMember(actor, id); // 404 for a member outside the caller's scope
  const row = await prisma.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`plan:${id}`}))`;
    if ((await tx.opsPlanItem.count({ where: { user_id: id } })) >= MAX_PLAN_ITEMS) throw badRequest(`At most ${MAX_PLAN_ITEMS} plan items per member.`);
    return tx.opsPlanItem.create({ data: { user_id: id, due_on: new Date(`${due_on}T00:00:00.000Z`), text, created_by: actor.id } });
  });
  record(req, actor, 'OPS_PLAN_ITEM_ADDED', { target_id: id, item_id: row.id });
  return { item: planItemOut(row) };
}

export async function updatePlanItem(actor, req, id, itemId, patch) {
  await loadMember(actor, id);
  const data = { ...patch, ...(patch.due_on && { due_on: new Date(`${patch.due_on}T00:00:00.000Z`) }) };
  const { count } = await prisma.opsPlanItem.updateMany({ where: { id: itemId, user_id: id }, data });
  if (!count) throw notFound('Plan item not found');
  record(req, actor, 'OPS_PLAN_ITEM_UPDATED', { target_id: id, item_id: itemId, fields: Object.keys(patch) });
  return { item: planItemOut(await prisma.opsPlanItem.findUnique({ where: { id: itemId } })) };
}

export async function removePlanItem(actor, req, id, itemId) {
  await loadMember(actor, id);
  const { count } = await prisma.opsPlanItem.deleteMany({ where: { id: itemId, user_id: id } });
  if (!count) throw notFound('Plan item not found');
  record(req, actor, 'OPS_PLAN_ITEM_REMOVED', { target_id: id, item_id: itemId });
  return { message: 'Removed' };
}

const SIGNAL_TYPES = ['renewal', 'silence', 'noshow', 'media', 'journey', 'benefits'];

// The Leadership Dashboard: health across all members, open signals by type, and each SPOC's portfolio.
// Admin routes only (the route is not mounted for SPOCs).
export async function getDashboard(actor) {
  const today = todayIST();
  const rules = await getRules();
  const counts = { Green: 0, Amber: 0, Red: 0 };
  const byType = Object.fromEntries(SIGNAL_TYPES.map((t) => [t, 0]));
  const bySpoc = new Map();
  const members = await loadMembers(actor);
  for (const u of members) {
    const s = summarise(u, today, rules);
    counts[s.risk] += 1;
    for (const sig of s._signals) byType[sig.type] += 1;
    const key = u.spoc?.id ?? 'unassigned';
    if (!bySpoc.has(key))
      bySpoc.set(key, { spoc_id: u.spoc?.id ?? null, spoc_name: u.spoc?.name ?? 'Unassigned', total: 0, Green: 0, Amber: 0, Red: 0 });
    const row = bySpoc.get(key);
    row.total += 1;
    row[s.risk] += 1;
  }
  const portfolio = [...bySpoc.values()].sort(
    (a, b) => (a.spoc_id === null) - (b.spoc_id === null) || a.spoc_name.localeCompare(b.spoc_name),
  );
  return { total: members.length, counts, by_type: byType, portfolio };
}

export async function getMember(actor, id) {
  const u = await loadMember(actor, id);
  const today = todayIST();
  const s = summarise(u, today, await getRules());
  const o = u.ops;
  const notes = await prisma.opsNote.findMany({
    where: { user_id: id },
    orderBy: [{ occurred_on: 'desc' }, { created_at: 'desc' }],
    take: 20,
  });
  const interests = await prisma.memberInterest.findMany({
    where: { user_id: id },
    orderBy: { created_at: 'asc' },
    select: { id: true, tag: true },
  });
  // A relationship manager sees their own reminders. An Admin sees every open reminder about this member (read only),
  // with the name of the relationship manager who set it. Members never see any.
  const reminders = await prisma.opsReminder.findMany({
    where: { user_id: id, notified_at: null, ...(actor.role === 'SPOC' && { spoc_id: actor.id }) },
    orderBy: { remind_on: 'asc' },
  });
  const spocNames =
    actor.role === 'SPOC'
      ? new Map()
      : new Map((await prisma.spoc.findMany({ where: { id: { in: [...new Set(reminders.map((r) => r.spoc_id))] } }, select: { id: true, name: true } })).map((x) => [x.id, x.name]));
  return {
    meetings_accepted: await acceptedCountForMember(id), // how many member meetings are set up: a number only, never who or what was said
    interests,
    reminders: reminders.map((r) => ({ id: r.id, remind_on: ymd(r.remind_on), text: r.text, ...(actor.role !== 'SPOC' && { by: spocNames.get(r.spoc_id) ?? null }) })),
    notes: notes.map((n) => ({
      id: n.id,
      kind: n.kind,
      note: n.note,
      occurred_on: ymd(n.occurred_on),
      author_name: n.author_name,
    })),
    member: {
      ...publicMember(s),
      email: u.email,
      phone: u.phone,
      membership_start: ymd(u.membership_start),
      membership_end: ymd(u.membership_end),
      facts: { dob: ymd(u.facts?.dob), diet: u.facts?.diet ?? null, restrictions: u.facts?.restrictions ?? null, city: u.facts?.city ?? null },
    },
    signals: s._signals,
    journey: JOURNEY[s.journey_month - 1],
    tracker: {
      consecutive_missed: o?.consecutive_missed ?? 0,
      video_status: o?.video_status ?? 'Not Started',
      article_status: o?.article_status ?? 'Not Started',
      book_status: o?.book_status ?? 'Not Started',
      renewal_status: o?.renewal_status ?? 'Not Started',
      wishlist_captured: o?.wishlist_captured ?? false,
      first_intro_made: o?.first_intro_made ?? false,
      mid_year_checkin_done: o?.mid_year_checkin_done ?? false,
      book_entry_submitted: o?.book_entry_submitted ?? false,
      anniversary_acknowledged: o?.anniversary_acknowledged ?? false,
    },
  };
}

// What a MEMBER may see about their own year: the month they are in, what is happening, and how their video, article
// and book are going. Nothing from the relationship manager's working notes: no risk colour, no signals, no notes.
export async function getMyJourney(user) {
  const u = await prisma.user.findFirst({
    where: { id: user.id, role: 'CEO', profile_status: 'APPROVED' },
    include: memberInclude,
  });
  if (!u) return { journey: null };
  const today = todayIST();
  const facts = factsOf(u);
  const month = journeyMonth(daysBetween(facts.joinDate, today));
  const renewal = ymd(u.membership_end) ?? addYear(facts.joinDate);
  const next = month < 12 ? JOURNEY[month] : null;
  const o = u.ops;
  return {
    journey: {
      month,
      title: JOURNEY[month - 1].title,
      touchpoint: JOURNEY[month - 1].touchpoint,
      next: next ? { month: next.month, title: next.title, touchpoint: next.touchpoint } : null,
      join_date: facts.joinDate,
      renewal_date: renewal,
      days_to_renewal: daysBetween(today, renewal),
      entitlements: [
        { key: 'video', label: 'Video interview', status: o?.video_status ?? 'Not Started' },
        { key: 'article', label: 'Authored article', status: o?.article_status ?? 'Not Started' },
        { key: 'book', label: 'Coffee table book', status: o?.book_status ?? 'Not Started' },
      ],
    },
  };
}

// ---- writing ------------------------------------------------------------------------------------------------

// After any change, forget "resolved" marks for signals that no longer fire, so that if the same problem
// comes back later it shows up again instead of staying hidden.
export async function pruneResolutions(actor, id) {
  const u = await loadMember(actor, id);
  const firing = computeSignals(factsOf(u), todayIST(), await getRules()).map((s) => s.code);
  await prisma.opsSignalResolution.deleteMany({
    where: { user_id: id, signal_code: { notIn: firing } },
  });
}

async function save(actor, req, id, data, action, details) {
  await loadMember(actor, id); // 404 for a member outside the caller's scope, before anything is written
  await prisma.memberOps.upsert({ where: { user_id: id }, create: { user_id: id, ...data }, update: data });
  await pruneResolutions(actor, id);
  record(req, actor, action, { target_id: id, ...details });
  return getMember(actor, id);
}

export async function updateMember(actor, req, id, patch) {
  // The industry lives on the member, the rest on the tracker. Each part is saved only if it was sent.
  const { industry_id, ...tracker } = patch;
  if (industry_id !== undefined) {
    await loadMember(actor, id); // 404 for a member outside the caller's scope
    await assertIndustry(industry_id);
    await prisma.user.update({ where: { id }, data: { industry_id } });
    record(req, actor, 'OPS_INDUSTRY_SET', { target_id: id });
    if (Object.keys(tracker).length === 0) return getMember(actor, id);
  }
  const data = { ...tracker };
  if (tracker.last_touchpoint_date) {
    if (tracker.last_touchpoint_date > todayIST())
      throw badRequest('The last touchpoint cannot be in the future.');
    data.last_touchpoint_date = new Date(`${tracker.last_touchpoint_date}T00:00:00.000Z`);
  }
  return save(actor, req, id, data, 'OPS_UPDATED', { fields: Object.keys(tracker) });
}

export function logTouchpoint(actor, req, id) {
  return save(actor, req, id, { last_touchpoint_date: new Date(`${todayIST()}T00:00:00.000Z`) }, 'OPS_TOUCHPOINT_LOGGED', {});
}

// Attended clears the "missed in a row" count; missed adds one.
export async function recordAttendance(actor, req, id, result) {
  const u = await loadMember(actor, id);
  const missed = result === 'attended' ? 0 : Math.min(99, (u.ops?.consecutive_missed ?? 0) + 1);
  return save(actor, req, id, { consecutive_missed: missed }, 'OPS_ATTENDANCE_RECORDED', { result });
}

// ---- notes ---------------------------------------------------------------------------------------------------

// Adds a log entry. If it is more recent than the last touchpoint, it also moves the touchpoint forward.
// The note text is never written to the audit log: only the ids and the kind.
export async function addNote(actor, req, id, { kind, note, occurred_on }) {
  const u = await loadMember(actor, id);
  const today = todayIST();
  const date = occurred_on ?? today;
  if (date > today) throw badRequest('The date cannot be in the future.');
  const created = await prisma.$transaction(async (tx) => {
    const row = await tx.opsNote.create({
      data: {
        user_id: id,
        kind,
        note,
        occurred_on: new Date(`${date}T00:00:00.000Z`),
        author_name: actor.name ?? 'Staff',
        created_by: actor.id,
      },
    });
    if (date > factsOf(u).lastTouchpointDate) {
      const when = new Date(`${date}T00:00:00.000Z`);
      await tx.memberOps.upsert({
        where: { user_id: id },
        create: { user_id: id, last_touchpoint_date: when },
        update: { last_touchpoint_date: when },
      });
    }
    return row;
  });
  await pruneResolutions(actor, id);
  record(req, actor, 'OPS_NOTE_ADDED', { target_id: id, note_id: created.id, kind });
  return getMember(actor, id);
}

export async function deleteNote(actor, req, id, noteId) {
  await loadMember(actor, id);
  const { count } = await prisma.opsNote.deleteMany({ where: { id: noteId, user_id: id } });
  if (count === 0) throw notFound('Note not found');
  record(req, actor, 'OPS_NOTE_DELETED', { target_id: id, note_id: noteId });
  return getMember(actor, id);
}

// ---- daily digest --------------------------------------------------------------------------------------------

// One bell notice per SPOC per day when they have open signals (called by the 9:15 job). A SPOC with nothing
// open gets nothing, and running it twice in a day never sends a second notice.
export async function sendSpocDigests(now = new Date()) {
  await sendDueReminders(now);
  const dayStart = new Date(`${todayIST(now)}T00:00:00.000+05:30`);
  const spocs = await prisma.spoc.findMany({ select: { id: true, name: true } });
  let sent = 0;
  for (const spoc of spocs) {
    const { counts, open_signals } = await getSummary({ role: 'SPOC', id: spoc.id });
    if (open_signals === 0) continue;
    const already = await prisma.notification.count({
      where: { spoc_id: spoc.id, type: 'ops', created_at: { gte: dayStart } },
    });
    if (already) continue;
    await prisma.notification.create({
      data: {
        spoc_id: spoc.id,
        type: 'ops',
        title: 'Signals need your attention',
        message: `You have ${open_signals} open signal${open_signals === 1 ? '' : 's'}. ${counts.Red} member${counts.Red === 1 ? ' is' : 's are'} red.`,
      },
    });
    sent += 1;
  }
  console.log(`SPOC digests: ${sent} sent`); // counts only
  return { sent };
}

// Marks one open signal as handled. It only works for a signal that is open right now.
export async function resolveSignal(actor, req, id, code) {
  const u = await loadMember(actor, id);
  if (!openSignals(u, todayIST(), await getRules()).some((s) => s.code === code))
    throw badRequest('That signal is not open for this member.');
  await prisma.opsSignalResolution.upsert({
    where: { user_id_signal_code: { user_id: id, signal_code: code } },
    create: { user_id: id, signal_code: code, resolved_by: actor.id },
    update: { resolved_by: actor.id, resolved_at: new Date() },
  });
  record(req, actor, 'OPS_SIGNAL_RESOLVED', { target_id: id, code });
  return getMember(actor, id);
}


// ---- interests and reminders ---------------------------------------------------------------------------------
// What a member likes (golf, F1 ...). Private to Admins and the member's relationship manager.

const MAX_INTERESTS = 20;
const MAX_OPEN_REMINDERS = 20;

export async function addInterest(actor, req, id, { tag }) {
  await loadMember(actor, id);
  const clean = cleanTag(tag);
  const key = tagKey(tag);
  // One request at a time per member (a lock held until the end of the transaction), so the limit of 20 holds
  // even when several requests arrive at the same moment.
  const row = await prisma.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`interest:${id}`}))`;
    const exists = await tx.memberInterest.findUnique({ where: { user_id_tag_key: { user_id: id, tag_key: key } } });
    if (exists) return null;
    if ((await tx.memberInterest.count({ where: { user_id: id } })) >= MAX_INTERESTS)
      throw badRequest(`A member can have at most ${MAX_INTERESTS} interests.`);
    return tx.memberInterest.create({ data: { user_id: id, tag: clean, tag_key: key, created_by: actor.id } });
  });
  if (row) record(req, actor, 'OPS_INTEREST_ADDED', { target_id: id, interest_id: row.id }); // the tag text is not logged
  return getMember(actor, id);
}

export async function removeInterest(actor, req, id, interestId) {
  await loadMember(actor, id);
  const { count } = await prisma.memberInterest.deleteMany({ where: { id: interestId, user_id: id } });
  if (!count) throw notFound('Interest not found');
  record(req, actor, 'OPS_INTEREST_REMOVED', { target_id: id, interest_id: interestId });
  return getMember(actor, id);
}

// Tags already used for any member, to suggest while typing.
export async function listInterestTags() {
  const rows = await prisma.memberInterest.findMany({ distinct: ['tag_key'], select: { tag: true }, orderBy: { tag: 'asc' }, take: 60 });
  return { tags: rows.map((r) => r.tag) };
}

export async function addReminder(actor, req, id, { remind_on, text }) {
  await loadMember(actor, id);
  if (remind_on < todayIST()) throw badRequest('Pick today or a later date.');
  // One request at a time per member and SPOC, so the limit holds even when requests arrive together.
  const row = await prisma.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`reminder:${id}:${actor.id}`}))`;
    const open = await tx.opsReminder.count({ where: { user_id: id, spoc_id: actor.id, notified_at: null } });
    if (open >= MAX_OPEN_REMINDERS) throw badRequest(`At most ${MAX_OPEN_REMINDERS} open reminders per member.`);
    return tx.opsReminder.create({
      data: { user_id: id, spoc_id: actor.id, remind_on: new Date(`${remind_on}T00:00:00.000Z`), text },
    });
  });
  record(req, actor, 'OPS_REMINDER_ADDED', { target_id: id, reminder_id: row.id });
  return getMember(actor, id);
}

export async function removeReminder(actor, req, id, reminderId) {
  await loadMember(actor, id);
  const { count } = await prisma.opsReminder.deleteMany({ where: { id: reminderId, user_id: id, spoc_id: actor.id } });
  if (!count) throw notFound('Reminder not found');
  record(req, actor, 'OPS_REMINDER_REMOVED', { target_id: id, reminder_id: reminderId });
  return getMember(actor, id);
}

// Runs with the morning job: every reminder due today (or missed earlier) becomes one bell notice for its SPOC.
export async function sendDueReminders(now = new Date()) {
  const today = new Date(`${todayIST(now)}T00:00:00.000Z`);
  const due = await prisma.opsReminder.findMany({
    where: { remind_on: { lte: today }, notified_at: null },
    include: { user: { select: { name: true } } },
    take: 500,
  });
  let sent = 0;
  for (const r of due) {
    // Claim it first, so two runs at the same moment cannot both send it.
    const claimed = await prisma.opsReminder.updateMany({ where: { id: r.id, notified_at: null }, data: { notified_at: new Date() } });
    if (!claimed.count) continue;
    await notifySpoc(r.spoc_id, `Reminder: ${r.user.name}`, r.text, 'tip');
    sent += 1;
  }
  console.log(`Reminders: ${sent} sent`); // counts only
  return { sent };
}
