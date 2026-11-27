import { prisma } from '../../lib/db.js';
import { env } from '../../lib/env.js';
import { badRequest, notFound } from '../../lib/errors.js';
import { gfRequest } from './gf.client.js';
import { isApplicable } from './gf.conditions.js';
import { extractFacts, saveFacts } from '../../lib/member-facts.js';
import { checkSingleValue, loadForm } from './gf.service.js';

// How far each member has got with the onboarding form. One helper serves the Admin page and the
// SPOC route (the old app copied this code three times).
//
// Where a member's answers come from, in this order:
//   1. their WordPress entry (after they submitted)
//   2. the portal's own saved copy (form_data: bulk-loaded or edited by an admin)
//   3. their unfinished draft (they are part-way through)
// A question only counts when it applies, using the form's OWN conditional rules.

const memberSelect = {
  id: true,
  name: true,
  email: true,
  title: true,
  organisation: true,
  initials: true,
  photo_url: true,
  profile_status: true,
  gf_entry_id: true,
  form_data: true,
  answer_edits: true,
  spoc_id: true,
  created_at: true,
};

const isBlank = (v) => (Array.isArray(v) ? v.length === 0 : String(v ?? '').trim() === '');

// ---- reading entries from WordPress ------------------------------------------------------------------------

// Reads many entries in a few bulk requests. Anything the bulk read misses is fetched one by one (a few at most).
async function fetchEntries(ids) {
  const wanted = new Set(ids);
  const found = new Map();
  if (wanted.size === 0) return found;

  const pageSize = 100;
  for (let page = 1; page <= 30 && found.size < wanted.size; page += 1) {
    const { status, data } = await gfRequest(
      'GET',
      `/wp-json/gf/v2/entries?form_ids=${env.GF_FORM_ID}&paging[page_size]=${pageSize}&paging[current_page]=${page}`,
    );
    if (status !== 200 || !Array.isArray(data?.entries)) break;
    for (const e of data.entries) if (wanted.has(Number(e.id))) found.set(Number(e.id), e);
    if (page * pageSize >= (data.total_count ?? 0)) break;
  }

  const missing = [...wanted].filter((id) => !found.has(id)).slice(0, 25);
  for (const id of missing) {
    const { status, data } = await gfRequest('GET', `/wp-json/gf/v2/entries/${id}`);
    if (status === 200 && data) found.set(id, data);
  }
  return found;
}

// A WordPress entry as { fieldId: "text" | ["ticked", "values"] }. Checkbox answers live in sub-keys like "93.2".
function valuesFromEntry(fields, entry) {
  const values = {};
  for (const f of fields) {
    if (f.type === 'section') continue;
    const key = String(f.id);
    if (f.type === 'checkbox') {
      const ticked = Object.keys(entry)
        .filter((k) => k.startsWith(`${key}.`) && String(entry[k] ?? '').trim() !== '')
        .sort((a, b) => Number(a.split('.')[1]) - Number(b.split('.')[1]))
        .map((k) => String(entry[k]));
      if (ticked.length) values[key] = ticked;
      else if (String(entry[key] ?? '').trim() !== '') values[key] = [String(entry[key])];
    } else if (String(entry[key] ?? '').trim() !== '') {
      values[key] = String(entry[key]).trim();
    }
  }
  return values;
}

// ---- counting -----------------------------------------------------------------------------------------------

function measure(fields, values, editedKeys = new Set()) {
  const applicable = fields.filter((f) => f.type !== 'section' && isApplicable(f, values));
  const details = applicable.map((f) => {
    const value = values[String(f.id)];
    const isFilled = !isBlank(value);
    return {
      id: f.id,
      label: f.label,
      type: f.type,
      isRequired: f.isRequired,
      value: isFilled ? (Array.isArray(value) ? value.join(', ') : String(value)) : '',
      // The raw answer, so the edit screen can pre-fill checkboxes and drop-downs exactly.
      raw: isFilled ? value : Array.isArray(value) ? [] : '',
      isFilled,
      edited: editedKeys.has(String(f.id)),
    };
  });
  const filled = details.filter((d) => d.isFilled).length;
  const required = details.filter((d) => d.isRequired);
  return {
    total: details.length,
    filled,
    required_total: required.length,
    required_filled: required.filter((d) => d.isFilled).length,
    percent: details.length ? Math.round((filled / details.length) * 100) : 0,
    details,
  };
}

// Works out one member's values and state from everything we know about them.
function summarise(fields, member, entry, draft) {
  const formData = member.form_data && typeof member.form_data === 'object' ? member.form_data : {};
  const hasLocalCopy = Object.keys(formData).length > 0;
  const submitted = Boolean(member.gf_entry_id) || hasLocalCopy;
  const state = submitted ? 'submitted' : draft ? 'in_progress' : 'not_started';

  let values = {};
  if (entry) values = valuesFromEntry(fields, entry);
  // The portal's own saved copy fills in anything WordPress does not have.
  for (const [k, v] of Object.entries(formData))
    if (isBlank(values[k]) && !isBlank(v)) values[k] = v;
  if (!submitted && draft) values = { ...draft.values };

  // Answers an Admin corrected win over everything else (even a cleared answer stays cleared).
  const edits =
    submitted && member.answer_edits && typeof member.answer_edits === 'object'
      ? member.answer_edits
      : {};
  for (const [k, v] of Object.entries(edits)) values[k] = v;

  const m = measure(fields, values, new Set(Object.keys(edits)));
  const { form_data: _formData, answer_edits: _edits, ...person } = member;
  return {
    person,
    state,
    values,
    entry: entry ? { id: Number(entry.id), date_created: entry.date_created ?? null } : null,
    measured: m,
  };
}

// ---- public functions ----------------------------------------------------------------------------------------

// One row per member (no answers). `where` limits which members: all, or only one SPOC's.
export async function listProgress(where = {}) {
  const { fields } = await loadForm();
  const members = await prisma.user.findMany({
    where: { role: 'CEO', profile_status: { not: 'DELETED' }, ...where },
    select: memberSelect,
    orderBy: { created_at: 'desc' },
  });
  const [entries, drafts] = await Promise.all([
    fetchEntries(members.map((m) => m.gf_entry_id).filter(Boolean)),
    prisma.gfDraftProgress.findMany({ where: { user_id: { in: members.map((m) => m.id) } } }),
  ]);
  const draftBy = new Map(drafts.map((d) => [d.user_id, d]));

  const progress = members.map((m) => {
    const s = summarise(fields, m, entries.get(m.gf_entry_id), draftBy.get(m.id));
    const { details: _details, ...counts } = s.measured;
    return {
      ...s.person,
      state: s.state,
      entry: s.entry,
      progress_percent: counts.percent,
      filled_fields: counts.filled,
      total_fields: counts.total,
      required_filled: counts.required_filled,
      required_fields: counts.required_total,
    };
  });
  return { progress };
}

// One member's full answer sheet (admin only). Sections are kept so the screen can group the questions.
export async function getAnswerSheet(userId) {
  const { fields } = await loadForm();
  const member = await prisma.user.findFirst({
    where: { id: userId, role: 'CEO', profile_status: { not: 'DELETED' } },
    select: memberSelect,
  });
  if (!member) throw notFound('Member not found');
  const [entries, draft] = await Promise.all([
    fetchEntries(member.gf_entry_id ? [member.gf_entry_id] : []),
    prisma.gfDraftProgress.findUnique({ where: { user_id: userId } }),
  ]);
  const s = summarise(fields, member, entries.get(member.gf_entry_id), draft);

  // Put the section headings back between the answers, so the sheet reads like the form.
  const byId = new Map(s.measured.details.map((d) => [d.id, d]));
  const sheet = [];
  for (const f of fields) {
    if (f.type === 'section') sheet.push({ id: f.id, type: 'section', label: f.label });
    else if (byId.has(f.id)) sheet.push(byId.get(f.id));
  }
  const { details: _details, ...counts } = s.measured;
  return {
    member: s.person,
    state: s.state,
    entry: s.entry,
    summary: {
      progress_percent: counts.percent,
      filled: counts.filled,
      total: counts.total,
      required_filled: counts.required_filled,
      required_total: counts.required_total,
    },
    answers: sheet,
    // For the Edit screen: every question (with choices and follow-up rules) and the answers as they stand.
    editor: { fields: fields.filter((f) => f.type !== 'section'), values: s.values },
  };
}

// ---- Admin edit ---------------------------------------------------------------------------------------------

const asAnswerList = (given) =>
  (Array.isArray(given) ? given : given === undefined || given === null || given === '' ? [] : [given])
    .map((v) => String(v).trim())
    .filter(Boolean);

// Saves answers an Admin corrected. They live in the portal only (WordPress is never changed) and win over
// the member's own entry. `answers` is { fieldId: "text" | ["ticked", "values"] }; an empty value clears an answer.
// Returns the changed question ids (ids only, for the audit log) and the fresh answer sheet.
export async function editAnswers(userId, answers) {
  const { fields } = await loadForm();
  const member = await prisma.user.findFirst({
    where: { id: userId, role: 'CEO', profile_status: { not: 'DELETED' } },
    select: memberSelect,
  });
  if (!member) throw notFound('Member not found');
  const entries = await fetchEntries(member.gf_entry_id ? [member.gf_entry_id] : []);
  const current = summarise(fields, member, entries.get(member.gf_entry_id), null);
  if (current.state !== 'submitted')
    throw badRequest('This member has not submitted the form yet, so there is nothing to edit.');

  const byId = new Map(fields.filter((f) => f.type !== 'section').map((f) => [String(f.id), f]));
  const merged = { ...current.values };
  const clean = {};

  for (const [key, given] of Object.entries(answers)) {
    const field = byId.get(key);
    if (!field) throw badRequest('One of the questions does not exist on the form.');
    const list = asAnswerList(given);
    if (field.type === 'checkbox') {
      const allowed = new Set((field.choices ?? []).map((c) => c.value));
      if (list.some((v) => !allowed.has(v)))
        throw badRequest(`"${field.label}" has an option that does not exist.`);
      clean[key] = list;
    } else {
      clean[key] = list.length ? checkSingleValue(field, list) : '';
    }
    merged[key] = clean[key];
  }

  const changed = [];
  for (const [key, value] of Object.entries(clean)) {
    const field = byId.get(key);
    // A follow-up question that does not apply (after these changes) is ignored.
    if (!isApplicable(field, merged)) {
      delete clean[key];
      continue;
    }
    if (field.isRequired && isBlank(value)) throw badRequest(`Please answer: ${field.label}`);
    changed.push(key);
  }
  if (changed.length === 0) throw badRequest('There is nothing to save.');

  const existing =
    member.answer_edits && typeof member.answer_edits === 'object' ? member.answer_edits : {};
  await prisma.user.update({
    where: { id: userId },
    data: { answer_edits: { ...existing, ...clean } },
  });
  await saveFacts(userId, extractFacts(fields, merged)); // keep the copied facts in step with the correction
  return { changed, sheet: await getAnswerSheet(userId) };
}

// ---- copy a few answers into the portal -------------------------------------------------------------------

// Reads every member's answers (WordPress entry, saved copy and Admin corrections, as everywhere else) and copies
// date of birth, diet, allergies and city into the portal. Only those four answers are kept. Returns counts only.
export async function refreshMemberFacts() {
  const { fields } = await loadForm();
  const members = await prisma.user.findMany({
    where: { role: 'CEO', profile_status: { not: 'DELETED' } },
    select: memberSelect,
    take: 5000,
  });
  const entries = await fetchEntries(members.map((m) => m.gf_entry_id).filter(Boolean));
  let updated = 0;
  let skipped = 0;
  for (const m of members) {
    const s = summarise(fields, m, entries.get(m.gf_entry_id), null);
    if (s.state !== 'submitted') {
      skipped += 1;
      continue;
    }
    await saveFacts(m.id, extractFacts(fields, s.values));
    updated += 1;
  }
  return { updated, skipped };
}
