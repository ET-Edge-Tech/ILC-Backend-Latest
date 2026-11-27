import { prisma } from '../../lib/db.js';
import { audit } from '../../lib/audit.js';
import { sendApprovalEmail } from '../../lib/email.js';
import { env } from '../../lib/env.js';
import { AppError, badRequest, notFound } from '../../lib/errors.js';
import { notifyAdmins, notifyUser } from '../../lib/notify.js';
import { SPOC_CONTACT_SELECT } from '../../lib/spoc-contact.js';
import { whatsappNotify } from '../../lib/whatsapp-notify.js';
import { firstNameOf } from '../../lib/whatsapp.js';
import { extractFacts, saveFacts } from '../../lib/member-facts.js';
import { gfRequest } from './gf.client.js';
import { isApplicable } from './gf.conditions.js';

// Never shown to members: layout-only, spam-protection and hidden fields.
const SKIPPED_TYPES = new Set(['html', 'captcha', 'hidden', 'page']);

const isShown = (f) =>
  !SKIPPED_TYPES.has(f.type) && (f.visibility === undefined || f.visibility === 'visible');

// Staff sometimes add a first drop-down option that only says "Select" or "Choose...".
// That is a prompt, not an answer, so it is removed (no choice then means "not answered").
const PLACEHOLDER_CHOICE = /^\W*(please\s+)?(select|choose)(\s+one|\s+an?\s+option)?\W*$/i;

function publicChoices(f) {
  if (!Array.isArray(f.choices)) return null;
  const choices =
    f.type === 'select'
      ? f.choices.filter((c) => !PLACEHOLDER_CHOICE.test(c.text || ''))
      : f.choices;
  return choices.map((c) => ({ text: c.text, value: c.value || c.text }));
}

function toPublicField(f) {
  return {
    id: f.id,
    label: f.label,
    type: f.type,
    isRequired: Boolean(f.isRequired),
    description: f.description || '',
    placeholder: f.placeholder || '',
    dateFormat: f.dateFormat || null,
    choices: publicChoices(f),
    conditionalLogic:
      f.conditionalLogic && Array.isArray(f.conditionalLogic.rules)
        ? {
            actionType: f.conditionalLogic.actionType,
            logicType: f.conditionalLogic.logicType,
            rules: f.conditionalLogic.rules.map((r) => ({
              fieldId: String(r.fieldId),
              operator: r.operator,
              value: r.value,
            })),
          }
        : null,
  };
}

// Reads the live questions from WordPress. Returns { raw, fields } where `raw` keeps the
// extra details (checkbox input ids) that only the server needs.
export async function loadForm() {
  const { status, data } = await gfRequest('GET', `/wp-json/gf/v2/forms/${env.GF_FORM_ID}`);
  if (status !== 200 || !data || !Array.isArray(data.fields)) {
    throw new AppError(502, 'The form could not be loaded. Please try again.');
  }
  const raw = data.fields.filter(isShown);
  return { raw, fields: raw.map(toPublicField) };
}

export async function getForm() {
  const { fields } = await loadForm();
  return { fields };
}

// ---- drafts (saved progress) ---------------------------------------------------------------

export async function getDraft(userId) {
  const draft = await prisma.gfDraftProgress.findUnique({ where: { user_id: userId } });
  return { draft: draft ? { values: draft.values, completed_step: draft.completed_step } : null };
}

// Safe to call again and again: it replaces the one draft row.
export async function saveDraft(userId, { values, completedStep }) {
  await prisma.gfDraftProgress.upsert({
    where: { user_id: userId },
    create: { user_id: userId, values, completed_step: completedStep },
    update: { values, completed_step: completedStep },
  });
}

export async function deleteDraft(userId) {
  await prisma.gfDraftProgress.deleteMany({ where: { user_id: userId } });
}

// ---- checking answers and building the Gravity Forms entry ---------------------------------

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const PHONE = /^[0-9+\-().\s]{5,25}$/;

function validDate(s) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  const d = new Date(`${s}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s;
}

// Checks a one-answer field (everything except checkboxes). `list` holds the trimmed, non-empty answers.
// Returns the single value, or throws a plain-words error. Used by both submit and the Admin edit.
export function checkSingleValue(field, list) {
  if (list.length > 1) throw badRequest(`Please give one answer for: ${field.label}`);
  const value = list[0];

  if (
    (field.type === 'select' || field.type === 'radio') &&
    !(field.choices ?? []).some((c) => c.value === value)
  ) {
    throw badRequest(`"${field.label}" has an option that does not exist.`);
  }
  if (field.type === 'email' && !EMAIL.test(value))
    throw badRequest(`Enter a valid email for: ${field.label}`);
  if (field.type === 'phone' && !PHONE.test(value))
    throw badRequest(`Enter a valid phone number for: ${field.label}`);
  if (field.type === 'date' && !validDate(value))
    throw badRequest(`Enter a valid date for: ${field.label}`);
  if (field.type !== 'textarea' && value.length > 500)
    throw badRequest(`Your answer is too long for: ${field.label}`);
  return value;
}

// Turns the member's answers into the flat { fieldId: value } payload Gravity Forms expects.
// Every answer is checked here: the browser checks are only for convenience.
export function buildEntryPayload(raw, fields, values) {
  const payload = {};
  raw.forEach((rawField, i) => {
    const field = fields[i];
    if (field.type === 'section') return;
    if (!isApplicable(field, values)) return; // follow-up fields that are not shown are ignored

    const key = String(field.id);
    const given = values[key];
    const list = (Array.isArray(given) ? given : given === undefined || given === '' ? [] : [given])
      .map((v) => String(v).trim())
      .filter(Boolean);

    if (list.length === 0) {
      if (field.isRequired) throw badRequest(`Please answer: ${field.label}`);
      return;
    }

    if (field.type === 'checkbox') {
      const choices = field.choices ?? [];
      for (const value of list) {
        const index = choices.findIndex((c) => c.value === value);
        const input = rawField.inputs?.[index];
        if (index === -1 || !input)
          throw badRequest(`"${field.label}" has an option that does not exist.`);
        payload[String(input.id)] = value; // one entry per ticked box, e.g. "93.2"
      }
      return;
    }

    payload[key] = checkSingleValue(field, list);
  });
  return payload;
}

// ---- submit ---------------------------------------------------------------------------------------

// Sends the answers to WordPress, then (in ONE transaction) saves the entry id, approves the member
// and removes the draft. The member is approved automatically (decision for this rebuild).
export async function submit(user, req, values) {
  const member = await prisma.user.findUnique({
    where: { id: user.id },
    include: { spoc: { select: SPOC_CONTACT_SELECT } },
  });
  if (!member || member.role !== 'CEO')
    throw badRequest('Only members fill in the onboarding form.');
  if (member.profile_status !== 'PENDING')
    throw badRequest('Your profile has already been submitted.');

  const { raw, fields } = await loadForm();
  const payload = buildEntryPayload(raw, fields, values);

  const { status, data } = await gfRequest(
    'POST',
    `/wp-json/gf/v2/forms/${env.GF_FORM_ID}/entries`,
    {
      ...payload,
      form_id: Number(env.GF_FORM_ID),
    },
  );
  if ((status !== 200 && status !== 201) || !data?.id) {
    throw new AppError(502, 'Form submission failed. Please try again.');
  }
  const entryId = Number(data.id);

  try {
    await prisma.$transaction([
      prisma.user.update({
        where: { id: member.id },
        data: { profile_status: 'APPROVED', gf_entry_id: entryId },
      }),
      prisma.gfDraftProgress.deleteMany({ where: { user_id: member.id } }),
    ]);
  } catch (err) {
    // The entry exists in WordPress but we could not record it. Log the ids so it can be fixed by hand.
    console.error(
      `Onboarding save failed after WordPress accepted entry ${entryId} for user ${member.id}:`,
      err.message,
    );
    throw new AppError(
      500,
      'Your answers were received, but saving your approval failed. Please contact support.',
    );
  }

  await saveFacts(member.id, extractFacts(fields, values)); // birthday, diet and city, for the SPOC tools

  // Fire and forget: mail or bell problems must never undo a successful submit.
  sendApprovalEmail({ to: member.email, name: member.name, spoc: member.spoc });
  notifyUser(
    member.id,
    'Profile approved',
    'Thank you for completing your profile. Welcome to ILC.',
    'approval',
  );
  whatsappNotify(member.id, 'profile_approved', [firstNameOf(member.name)]);
  notifyAdmins(
    'New member approved',
    `${member.name} completed the onboarding form and was approved automatically.`,
    'approval',
  );
  audit(req, member.id, 'PROFILE_SUBMITTED_AUTO_APPROVED', { gf_entry_id: entryId });
  return { message: 'Profile submitted and approved successfully', entryId };
}

// ---- admin: read one answer sheet ---------------------------------------------------------------

export async function getEntry(entryId) {
  const { status, data } = await gfRequest('GET', `/wp-json/gf/v2/entries/${entryId}`);
  if (status === 404) throw notFound('Entry not found');
  if (status !== 200 || !data)
    throw new AppError(502, 'The entry could not be loaded. Please try again.');
  return { entry: data };
}
