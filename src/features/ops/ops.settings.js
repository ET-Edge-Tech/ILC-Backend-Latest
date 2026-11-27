import { z } from 'zod';
import { prisma } from '../../lib/db.js';
import { audit } from '../../lib/audit.js';
import { DEFAULT_RULES } from './ops.rules.js';

// The Operations rules an Admin can change (Ops Settings page). Stored as one JSON value on the single
// system_settings row. If nothing is stored, or the stored value is unreadable, the standard numbers are used,
// so a bad value can never stop the portal from working.

const days = (max = 730) => z.number({ invalid_type_error: 'Enter a whole number' }).int('Enter a whole number').min(1, 'Must be at least 1').max(max, `Must be ${max} or less`);
const hhmm = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Use a time such as 09:30');

export const rulesSchema = z
  .object({
    silence_amber_days: days(365),
    silence_red_days: days(365),
    noshow_count: z.number().int('Enter a whole number').min(1, 'Must be at least 1').max(20, 'Must be 20 or less'),
    renewal_amber_day: days(),
    renewal_red_day: days(),
    renewal_critical_day: days(),
    media_day: days(),
    checkpoint_days: z
      .object({ wishlist: days(), intro: days(), midyear: days(), book: days(), anniversary: days() })
      .strict(),
    membership_reminder_days: z.array(days(365)).min(1, 'Add at least one reminder day').max(4, 'At most 4 reminder days'),
    job_times: z.object({ event_reminders: hhmm, spoc_digest: hhmm, membership_reminders: hhmm }).strict(),
  })
  .strict()
  .superRefine((r, ctx) => {
    const bad = (path, message) => ctx.addIssue({ code: 'custom', path, message });
    if (r.silence_amber_days >= r.silence_red_days)
      bad(['silence_red_days'], 'The Red silence days must be more than the Amber days');
    if (r.renewal_amber_day >= r.renewal_red_day)
      bad(['renewal_red_day'], 'The Red renewal day must come after the Amber day');
    if (r.renewal_red_day >= r.renewal_critical_day)
      bad(['renewal_critical_day'], 'The Critical renewal day must come after the Red day');
    if (new Set(r.membership_reminder_days).size !== r.membership_reminder_days.length)
      bad(['membership_reminder_days'], 'Each reminder day can only be listed once');
  })
  .transform((r) => ({ ...r, membership_reminder_days: [...r.membership_reminder_days].sort((a, b) => b - a) }));

// ---- reading (cached for a short time, so the rules are not read from the database on every request) -------------

let cache = null;
const CACHE_MS = 30_000;
export const invalidateRulesCache = () => {
  cache = null;
};

const merge = (stored) => ({
  ...DEFAULT_RULES,
  ...stored,
  checkpoint_days: { ...DEFAULT_RULES.checkpoint_days, ...stored?.checkpoint_days },
  job_times: { ...DEFAULT_RULES.job_times, ...stored?.job_times },
});

async function readRules() {
  const row = await prisma.systemSettings.findUnique({ where: { id: true }, select: { ops_rules: true } });
  if (!row?.ops_rules) return { rules: DEFAULT_RULES, isDefault: true };
  const parsed = rulesSchema.safeParse(merge(row.ops_rules));
  if (!parsed.success) {
    console.error('Stored ops rules are not valid; using the standard numbers.');
    return { rules: DEFAULT_RULES, isDefault: true };
  }
  return { rules: parsed.data, isDefault: false };
}

export async function getRules() {
  if (!cache || Date.now() - cache.at > CACHE_MS) cache = { at: Date.now(), ...(await readRules()) };
  return cache.rules;
}

export async function getSettings() {
  invalidateRulesCache();
  await getRules();
  return { rules: cache.rules, defaults: DEFAULT_RULES, is_default: cache.isDefault };
}

// ---- writing -----------------------------------------------------------------------------------------------------

// Names of the settings that differ, for the audit log: "silence_red_days", "checkpoint_days.book" ...
function changedPaths(before, after) {
  const out = [];
  for (const key of Object.keys(after)) {
    const a = after[key];
    const b = before[key];
    if (a && typeof a === 'object' && !Array.isArray(a)) {
      for (const sub of Object.keys(a)) if (a[sub] !== b?.[sub]) out.push(`${key}.${sub}`);
    } else if (JSON.stringify(a) !== JSON.stringify(b)) out.push(key);
  }
  return out;
}

export async function saveSettings(actor, req, rules) {
  const before = (await getSettings()).rules;
  const changed = changedPaths(before, rules);
  if (changed.length) {
    await prisma.systemSettings.upsert({
      where: { id: true },
      create: { id: true, ops_rules: rules },
      update: { ops_rules: rules },
    });
    invalidateRulesCache();
    audit(req, actor.id, 'OPS_SETTINGS_UPDATED', { fields: changed });
  }
  return { ...(await getSettings()), changed };
}

export async function resetSettings(actor, req) {
  await prisma.systemSettings.upsert({
    where: { id: true },
    create: { id: true },
    update: { ops_rules: null },
  });
  invalidateRulesCache();
  audit(req, actor.id, 'OPS_SETTINGS_RESET', {});
  return getSettings();
}
