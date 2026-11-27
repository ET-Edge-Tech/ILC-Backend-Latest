import { prisma } from './db.js';

// A few answers from the onboarding form (date of birth, diet, allergies, city) are copied into the portal so that
// lists, birthdays and the catering view stay fast. WordPress remains where the member's answers live.
// Questions are found by their LABEL, so this keeps working if the form's question numbers change.

const MATCHERS = {
  dob: /date of birth|birth ?date|^dob$/i,
  diet: /^dietary preference/i,
  restrictions: /food restriction|allerg/i,
  city: /^city$/i,
};

const clip = (v, n = 300) => String(v ?? '').trim().slice(0, n) || null;
const asText = (v) => (Array.isArray(v) ? v.join(', ') : String(v ?? ''));

// "1985-03-15" (how WordPress stores dates), or day/month/year or month/day/year as the question's date format says.
export function parseDob(text, dateFormat = 'mdy') {
  const s = String(text ?? '').trim();
  let y;
  let m;
  let d;
  let hit = /^(\d{4})-(\d{2})-(\d{2})/.exec(s);
  if (hit) [, y, m, d] = hit;
  else if ((hit = /^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})$/.exec(s))) {
    const [, a, b, yr] = hit;
    y = yr;
    [m, d] = String(dateFormat).startsWith('d') ? [b, a] : [a, b];
  } else return null;
  const iso = `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
  const date = new Date(`${iso}T00:00:00Z`);
  if (Number.isNaN(date.getTime()) || date.toISOString().slice(0, 10) !== iso) return null;
  const year = Number(y);
  if (year < 1900 || iso > new Date().toISOString().slice(0, 10)) return null; // not a real birth date
  return iso;
}

// { dob, diet, restrictions, city } from the form's questions and one member's values ({ fieldId: answer }).
export function extractFacts(fields, values) {
  const out = { dob: null, diet: null, restrictions: null, city: null };
  for (const f of fields ?? []) {
    if (f.type === 'section') continue;
    const label = String(f.label ?? '').trim();
    const raw = values?.[String(f.id)];
    if (raw === undefined || raw === null) continue;
    if (MATCHERS.dob.test(label)) out.dob = parseDob(asText(raw), f.dateFormat);
    else if (MATCHERS.diet.test(label)) out.diet = clip(asText(raw));
    else if (MATCHERS.restrictions.test(label)) out.restrictions = clip(asText(raw), 500);
    else if (MATCHERS.city.test(label)) out.city = clip(asText(raw), 100);
  }
  return out;
}

// Saves the facts for one member (a blank answer clears the fact). Never throws: a failed copy must not break a submit.
export async function saveFacts(userId, facts) {
  try {
    const data = { ...facts, dob: facts.dob ? new Date(`${facts.dob}T00:00:00.000Z`) : null };
    await prisma.memberFacts.upsert({ where: { user_id: userId }, create: { user_id: userId, ...data }, update: data });
  } catch (err) {
    console.error('Saving member facts failed:', err.message);
  }
}

const isLeap = (y) => (y % 4 === 0 && y % 100 !== 0) || y % 400 === 0;
const DAY = 86_400_000;

// The next time a yearly date ("MM-DD") comes round, counted from `today` (YYYY-MM-DD). 29 Feb is kept on 28 Feb in other years.
export function nextAnnual(mmdd, today) {
  const year = Number(today.slice(0, 4));
  const at = (y) => (mmdd === '02-29' && !isLeap(y) ? `${y}-02-28` : `${y}-${mmdd}`);
  let date = at(year);
  if (date < today) date = at(year + 1);
  const days = Math.round((Date.parse(`${date}T00:00:00Z`) - Date.parse(`${today}T00:00:00Z`)) / DAY);
  return { date, days, year: Number(date.slice(0, 4)) };
}
