import { z } from 'zod';
import { prisma } from '../../lib/db.js';
import { badRequest, notFound } from '../../lib/errors.js';
import { todayIST } from '../../lib/dates.js';
import { TIERS } from './ops.rules.js';

// The benefits tracker ("entitlement tracker"): which membership benefits a member has used this membership year,
// and which are still owed. An Admin sets the list and how many of each a tier gets per year. Some benefits are
// counted by the portal itself (`auto`); the rest are marked by the relationship manager, one use at a time.

export const AUTO_KINDS = ['events', 'intros', 'video', 'article', 'book'];

// The list a new portal starts with. An Admin changes it in Ops Settings.
const DEFAULT_BENEFITS = [
  { name: 'ILC events', auto: 'events', per_tier: { 'Metro Full': 12, 'Tier 2': 8, 'Limited Access': 4 } },
  { name: 'Introductions to fellow CEOs', auto: 'intros', per_tier: { 'Metro Full': 4, 'Tier 2': 3, 'Limited Access': 2 } },
  { name: 'Video interview', auto: 'video', per_tier: { 'Metro Full': 1, 'Tier 2': 1, 'Limited Access': 0 } },
  { name: 'Authored article', auto: 'article', per_tier: { 'Metro Full': 1, 'Tier 2': 1, 'Limited Access': 0 } },
  { name: 'Coffee table book entry', auto: 'book', per_tier: { 'Metro Full': 1, 'Tier 2': 1, 'Limited Access': 1 } },
  { name: 'Summit pass', auto: null, per_tier: { 'Metro Full': 1, 'Tier 2': 1, 'Limited Access': 1 } },
];

const ymd = (d) => (d ? d.toISOString().slice(0, 10) : null);
const toDate = (s) => new Date(`${s}T00:00:00.000Z`);

// The same day N years later (29 Feb becomes 28 Feb).
function plusYears(s, n) {
  const [y, m, d] = s.split('-').map(Number);
  const year = y + n;
  const last = new Date(Date.UTC(year, m, 0)).getUTCDate();
  return `${year}-${String(m).padStart(2, '0')}-${String(Math.min(d, last)).padStart(2, '0')}`;
}
const dayBefore = (s) => new Date(Date.parse(`${s}T00:00:00Z`) - 86_400_000).toISOString().slice(0, 10);

// The membership year that contains `today`, counted from the join date: { start, end } (both included).
export function membershipYear(joinDate, today) {
  let k = 0;
  while (plusYears(joinDate, k + 1) <= today && k < 100) k += 1;
  const start = plusYears(joinDate, k);
  return { start, end: dayBefore(plusYears(joinDate, k + 1)) };
}

const joinOf = (u) => ymd(u.membership_start) ?? todayIST(u.created_at);

// The active benefits, in order. The first time, the standard list is written (once, even if two requests arrive together).
export async function listBenefitTypes() {
  let rows = await prisma.benefitType.findMany({ where: { active: true }, orderBy: [{ sort: 'asc' }, { created_at: 'asc' }] });
  if (rows.length === 0 && (await prisma.benefitType.count()) === 0) {
    await prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('benefit-defaults'))`;
      if ((await tx.benefitType.count()) > 0) return;
      await tx.benefitType.createMany({ data: DEFAULT_BENEFITS.map((b, i) => ({ ...b, sort: i })) });
    });
    rows = await prisma.benefitType.findMany({ where: { active: true }, orderBy: [{ sort: 'asc' }, { created_at: 'asc' }] });
  }
  return rows.map((b) => ({ id: b.id, name: b.name, auto: b.auto, per_tier: b.per_tier ?? {} }));
}

// Benefits for many members at once (a few queries for the whole list). `users` are loaded with `ops`.
// Returns Map(userId -> { year, items, owed, owed_signal }). `owed_signal` leaves out the video and article,
// which already have their own alert.
export async function benefitsFor(users, today = todayIST()) {
  const out = new Map();
  if (users.length === 0) return out;
  const types = await listBenefitTypes();
  const years = new Map(users.map((u) => [u.id, membershipYear(joinOf(u), today)]));
  const earliest = [...years.values()].reduce((a, y) => (y.start < a ? y.start : a), today);
  const ids = users.map((u) => u.id);
  const since = toDate(earliest);

  const [bookings, intros, uses] = await Promise.all([
    types.some((t) => t.auto === 'events')
      ? prisma.booking.findMany({
          where: { user_id: { in: ids }, status: 'CONFIRMED', event: { kind: 'ILC', date: { gte: since, lte: toDate(today) } } },
          select: { user_id: true, event: { select: { date: true } } },
        })
      : [],
    types.some((t) => t.auto === 'intros')
      ? prisma.opsNote.findMany({
          where: { user_id: { in: ids }, note: { startsWith: 'Introduced to ' }, occurred_on: { gte: since } },
          select: { user_id: true, occurred_on: true },
        })
      : [],
    prisma.benefitUse.findMany({
      where: { user_id: { in: ids }, used_on: { gte: since } },
      orderBy: { used_on: 'desc' },
      select: { id: true, user_id: true, benefit_id: true, used_on: true, note: true },
    }),
  ]);

  const inYear = (userId, d) => {
    const y = years.get(userId);
    const s = ymd(d);
    return s >= y.start && s <= y.end;
  };
  const count = (rows, userId, dateOf) => rows.filter((r) => r.user_id === userId && inYear(userId, dateOf(r))).length;

  for (const u of users) {
    const tier = u.ops?.tier ?? 'Metro Full';
    const o = u.ops;
    const items = [];
    for (const t of types) {
      const allowed = Number(t.per_tier?.[tier] ?? 0);
      if (allowed <= 0) continue; // not part of this member's plan
      let used;
      let marks = [];
      if (t.auto === 'events') used = count(bookings, u.id, (r) => r.event.date);
      else if (t.auto === 'intros') used = count(intros, u.id, (r) => r.occurred_on);
      else if (t.auto === 'video') used = o?.video_status === 'Published' ? 1 : 0;
      else if (t.auto === 'article') used = o?.article_status === 'Published' ? 1 : 0;
      else if (t.auto === 'book') used = o?.book_status === 'Published' || o?.book_entry_submitted ? 1 : 0;
      else {
        marks = uses.filter((x) => x.user_id === u.id && x.benefit_id === t.id && inYear(u.id, x.used_on));
        used = marks.length;
      }
      items.push({
        id: t.id,
        name: t.name,
        auto: t.auto,
        allowed,
        used,
        owed: Math.max(0, allowed - used),
        uses: marks.map((x) => ({ id: x.id, used_on: ymd(x.used_on), note: x.note })),
      });
    }
    out.set(u.id, {
      year: years.get(u.id),
      items,
      owed: items.reduce((n, i) => n + i.owed, 0),
      owed_signal: items.filter((i) => i.auto !== 'video' && i.auto !== 'article').reduce((n, i) => n + i.owed, 0),
    });
  }
  return out;
}

// Puts the owed counts on loaded members, for the alerts and the lists (u._benefits).
export async function attachBenefits(users) {
  const map = await benefitsFor(users);
  for (const u of users) u._benefits = map.get(u.id) ?? null;
  return users;
}

// ---- marking a use ---------------------------------------------------------------------------------------------

export const useSchema = z.object({
  used_on: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/, 'Use the date format YYYY-MM-DD')
    .refine((s) => !Number.isNaN(Date.parse(`${s}T00:00:00Z`)) && new Date(`${s}T00:00:00Z`).toISOString().slice(0, 10) === s, 'Enter a valid date'),
  note: z
    .string()
    .trim()
    .max(200, 'Keep the note to 200 characters')
    .optional()
    .transform((v) => v || null),
});

export async function addUse(actor, memberId, benefitId, { used_on, note }) {
  if (used_on > todayIST()) throw badRequest('The date cannot be in the future.');
  const t = await prisma.benefitType.findFirst({ where: { id: benefitId, active: true } });
  if (!t) throw notFound('Benefit not found');
  if (t.auto) throw badRequest('The portal counts this benefit by itself.');
  return prisma.benefitUse.create({ data: { user_id: memberId, benefit_id: benefitId, used_on: toDate(used_on), note, created_by: actor.id } });
}

export async function removeUse(memberId, useId) {
  const { count } = await prisma.benefitUse.deleteMany({ where: { id: useId, user_id: memberId } });
  if (!count) throw notFound('Not found');
}

// ---- the Admin's list ----------------------------------------------------------------------------------------------

const perTier = z.object(Object.fromEntries(TIERS.map((t) => [t, z.number().int('Use whole numbers').min(0).max(99, 'At most 99 a year')])));
export const benefitListSchema = z.object({
  benefits: z
    .array(
      z.object({
        id: z.string().uuid('Invalid id').optional(),
        name: z.string().trim().min(1, 'Give each benefit a name').max(100, 'Keep a name to 100 characters'),
        auto: z.enum(AUTO_KINDS).nullable().optional().transform((v) => v ?? null),
        per_tier: perTier,
      }),
    )
    .max(30, 'At most 30 benefits')
    .superRefine((list, ctx) => {
      const autos = list.map((b) => b.auto).filter(Boolean);
      if (new Set(autos).size !== autos.length) ctx.addIssue({ code: 'custom', message: 'Each automatic count can be used once' });
      const names = list.map((b) => b.name.toLowerCase());
      if (new Set(names).size !== names.length) ctx.addIssue({ code: 'custom', message: 'Two benefits have the same name' });
    }),
});

// Saves the whole list: the order is the order given; benefits left out are switched off (their past uses stay).
export async function saveBenefitTypes(list) {
  await listBenefitTypes(); // the standard list exists before it is edited
  await prisma.$transaction(async (tx) => {
    const keep = [];
    for (const [i, b] of list.entries()) {
      const data = { name: b.name, auto: b.auto, per_tier: b.per_tier, sort: i, active: true };
      if (b.id) {
        const { count } = await tx.benefitType.updateMany({ where: { id: b.id }, data });
        if (!count) throw notFound('One of the benefits was not found');
        keep.push(b.id);
      } else {
        keep.push((await tx.benefitType.create({ data })).id);
      }
    }
    await tx.benefitType.updateMany({ where: { id: { notIn: keep }, active: true }, data: { active: false } });
  });
  return { benefits: await listBenefitTypes() };
}
