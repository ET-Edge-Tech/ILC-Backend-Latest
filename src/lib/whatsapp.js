import { env } from './env.js';

// WhatsApp notices through Interakt. The portal asks Interakt to send one pre-approved template message through the
// ILC number. Nothing here ever logs a phone number, a name or message text: only the template name and the result.
//
// While testing, WHATSAPP_TEST_ONLY_NUMBER limits every send to that one number. A message to any other number is
// refused here, before anything leaves the server.

// The templates created in Interakt (see docs/ILC_WhatsApp_Templates.md). `values` is how many {{ }} parts each body has.
// Every version 2 template has the ILC logo as its header picture and one link button whose address ends in `link`
// (the page of the portal it opens; a notice can give its own, e.g. one event).
export const TEMPLATES = {
  // {{1}} first name, {{2}} who wrote, {{3}} their company
  new_message: { name: 'ilc_msg_v2_ai', values: 3, link: 'council' },
  // {{1}} first name, {{2}} event, {{3}} when, {{4}} place
  event_reminder: { name: 'ilc_event_reminder_v2', values: 4, link: 'events' },
  event_confirmed: { name: 'ilc_event_confirmed_v2', values: 4, link: 'events' },
  // {{1}} first name, {{2}} who asks, {{3}} event, {{4}} time, {{5}} place
  meeting_request: { name: 'ilc_meeting_request_v2', values: 5, link: 'meetings' },
  // {{1}} first name, {{2}} who, {{3}} accepted / declined / suggested another time, {{4}} time, {{5}} place
  meeting_update: { name: 'ilc_meeting_update_v2', values: 5, link: 'meetings' },
  // {{1}} first name, {{2}} who, {{3}} place
  meeting_reminder: { name: 'ilc_meeting_reminder_v2', values: 3, link: 'meetings' },
  profile_approved: { name: 'ilc_welcome_v2', values: 1, link: 'dashboard' }, // {{1}} first name
  // {{1}} first name, {{2}} end date, {{3}} days left, {{4}} relationship manager
  membership_reminder: { name: 'ilc_renewal_v2', values: 4, link: 'profile' },
  announcement: { name: 'ilc_announcement_v2', values: 2, link: 'dashboard' }, // {{1}} first name, {{2}} subject
};

// "Santosh Kumar Rao" -> "Santosh".
export const firstNameOf = (name) => String(name ?? '').trim().split(/\s+/)[0] || 'there';

const time12 = (hhmm) => {
  if (!hhmm) return '';
  const [h, m] = hhmm.split(':').map(Number);
  return `${h % 12 === 0 ? 12 : h % 12}:${String(m).padStart(2, '0')} ${h >= 12 ? 'PM' : 'AM'}`;
};

// "Friday, 5 December, 7:00 PM" (or just the date when the event has no time).
export function whenText(ymd, hhmm) {
  const d = new Date(`${ymd}T00:00:00Z`);
  const part = (o) => d.toLocaleDateString('en-GB', { ...o, timeZone: 'UTC' });
  const day = `${part({ weekday: 'long' })}, ${part({ day: 'numeric' })} ${part({ month: 'long' })}`;
  return hhmm ? `${day}, ${time12(hhmm)}` : day;
}
export const clockText = time12;

// "2026-12-31" -> "31 December 2026".
export const longDate = (ymd) => new Date(`${ymd}T00:00:00Z`).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' });

// "98765 43210", "+91 98765 43210", "09876543210" -> { countryCode: '+91', phone: '9876543210' } (Indian numbers), or null.
export function normalisePhone(raw) {
  const digits = String(raw ?? '').replace(/\D/g, '');
  let local = null;
  if (digits.length === 10) local = digits;
  else if (digits.length === 11 && digits.startsWith('0')) local = digits.slice(1);
  else if (digits.length === 12 && digits.startsWith('91')) local = digits.slice(2);
  else if (digits.length === 13 && digits.startsWith('091')) local = digits.slice(3);
  return local && /^[6-9]\d{9}$/.test(local) ? { countryCode: '+91', phone: local } : null;
}

// WhatsApp refuses new lines, tabs and long runs of spaces inside a value, and very long values.
export const cleanValue = (v) => String(v ?? '').replace(/[\r\n\t]+/g, ' ').replace(/ {2,}/g, ' ').trim().slice(0, 200) || '-';

// Sends one template. Returns { sent: true } or { sent: false, reason }. It never throws for a delivery problem,
// so a WhatsApp failure can never break the thing that triggered it (an email and a bell notice still go out).
// The end of a button address: letters, digits, "/", "-" and "_" only, so a value can never change where the button goes.
const linkOk = (s) => typeof s === 'string' && /^[A-Za-z0-9/_-]{1,100}$/.test(s);

// Templates found to have a fixed (static) button address, so no button value is sent for them.
const staticButton = new Set();
export const forgetStaticButtons = () => staticButton.clear(); // for the automatic tests

// One call to Interakt. Returns { sent: true, id } or { sent: false, reason }.
async function post(number, name, { bodyValues, headerLogo, link }) {
  try {
    const res = await fetch(`${env.INTERAKT_BASE_URL.replace(/\/+$/, '')}/v1/public/message/`, {
      method: 'POST',
      headers: { Authorization: `Basic ${env.INTERAKT_API_KEY}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        countryCode: number.countryCode,
        phoneNumber: number.phone,
        type: 'Template',
        template: {
          name,
          languageCode: 'en',
          ...(headerLogo && { headerValues: [env.WHATSAPP_LOGO_URL] }),
          bodyValues: bodyValues.map(cleanValue),
          ...(link && { buttonValues: { 0: [link] } }),
        },
      }),
      signal: AbortSignal.timeout(15_000),
      redirect: 'error',
    });
    const body = await res.json().catch(() => ({}));
    if (!res.ok || body.result === false) {
      console.error(`WhatsApp not sent (${name}): Interakt answered ${res.status}`);
      // `detail` is Interakt's own short reason. It is returned to the caller (the test script prints it) but never logged.
      return { sent: false, reason: 'rejected', status: res.status, detail: String(body.message ?? '').slice(0, 300) };
    }
    return { sent: true, id: body.id ?? null };
  } catch (err) {
    console.error(`WhatsApp not sent (${name}): ${err.name}`);
    return { sent: false, reason: 'unreachable' };
  }
}

// Sends one template. Returns { sent: true } or { sent: false, reason }. It never throws for a delivery problem,
// so a WhatsApp failure can never break the thing that triggered it (an email and a bell notice still go out).
// `link` (optional) is the end of the button address for this message, e.g. "events/<id>" or "meetings".
export async function sendWhatsApp({ to, template, values, link }) {
  const spec = TEMPLATES[template];
  if (!spec) throw new Error('Unknown WhatsApp template');
  if (!Array.isArray(values) || values.length !== spec.values) throw new Error('Wrong number of values for this template');
  if (link !== undefined && !linkOk(link)) throw new Error('Bad button link');
  if (!env.INTERAKT_API_KEY) return { sent: false, reason: 'not_configured' };
  const number = normalisePhone(to);
  if (!number) return { sent: false, reason: 'bad_number' };
  if (env.WHATSAPP_TEST_ONLY_NUMBER && number.phone !== env.WHATSAPP_TEST_ONLY_NUMBER) return { sent: false, reason: 'test_mode' };

  const wantLink = staticButton.has(spec.name) ? undefined : (link ?? spec.link);
  const r = await post(number, spec.name, { bodyValues: values, headerLogo: true, link: wantLink });
  // The template was made with a fixed button address (no variable): Interakt says it expects 0 button values.
  // Remember that and send it again without one; the button then opens the address it was created with.
  if (!r.sent && wantLink && r.reason === 'rejected' && /expected number of params \(0\)/.test(r.detail ?? '')) {
    staticButton.add(spec.name);
    return post(number, spec.name, { bodyValues: values, headerLogo: true });
  }
  return r;
}
