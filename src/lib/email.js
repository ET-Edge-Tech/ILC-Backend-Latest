import nodemailer from 'nodemailer';
import { env, isProd } from './env.js';

const LOGO_URL =
  'https://www.indialeadershipcouncil.com/wp-content/uploads/2026/10/ILC-Logo_CC-04-1-scaled.png';

// Colours from the design guide.
const PURPLE = '#360e4a';
const INK = '#2a0b38';
const DARK = '#1a0525';
const GOLD = '#b9870f';
const FONT = 'Arial,Helvetica,sans-serif';

let transporter;
function getTransporter() {
  transporter ??= nodemailer.createTransport({
    host: env.SMTP_HOST,
    port: env.SMTP_PORT,
    secure: env.SMTP_PORT === 465,
    auth: { user: env.SMTP_USER, pass: env.SMTP_PASS },
  });
  return transporter;
}

export const esc = (s) =>
  String(s).replace(
    /[&<>"']/g,
    (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c],
  );

// "Santosh Kumar Rao" -> "Santosh". Every email greets by first name.
export const firstName = (name) => String(name ?? '').trim().split(/\s+/)[0] || 'there';

// "18:30" -> "6:30 PM"
export function clock12(hhmm) {
  if (!hhmm) return '';
  const [h, m] = hhmm.split(':').map(Number);
  return `${h % 12 === 0 ? 12 : h % 12}:${String(m).padStart(2, '0')} ${h >= 12 ? 'PM' : 'AM'}`;
}

// "Friday, 05 December 2026" for a YYYY-MM-DD date.
const longDate = (d) =>
  new Date(`${d}T00:00:00Z`).toLocaleDateString('en-GB', {
    weekday: 'long',
    day: '2-digit',
    month: 'long',
    year: 'numeric',
    timeZone: 'UTC',
  });

// ---- layout ------------------------------------------------------------------------------------------

// The "Your relationship manager" box at the bottom of every email to a member.
// `spoc` is { name, title, email, phone } or null (then nothing is shown).
function spocBlock(spoc) {
  if (!spoc) return '';
  const line = (label, value, href) =>
    value
      ? `<tr><td style="padding:2px 12px 2px 0;color:#888;font-size:12px">${label}</td><td style="font-size:13px"><a href="${esc(href)}" style="color:${PURPLE};text-decoration:none">${esc(value)}</a></td></tr>`
      : '';
  // Built from tables with padding on the cells (not on divs), because desktop Outlook ignores padding and margins on divs.
  return `<tr><td style="padding:0 32px 28px;font-family:${FONT}">
      <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" bgcolor="#fcfbfa" style="width:100%;background:#fcfbfa;border:1px solid #eee;border-left:3px solid ${GOLD}"><tr><td style="padding:16px 18px;font-family:${FONT}">
      <div style="font-size:10px;letter-spacing:2px;text-transform:uppercase;color:${GOLD};font-weight:bold;margin-bottom:6px">Your relationship manager</div>
      <div style="font-family:Georgia,serif;font-size:18px;color:${PURPLE}">${esc(spoc.name)}</div>
      ${spoc.title ? `<div style="font-size:12px;color:#777;margin-bottom:6px">${esc(spoc.title)}</div>` : ''}
      <table role="presentation" cellpadding="0" cellspacing="0" border="0" style="margin-top:6px">${line('Email', spoc.email, `mailto:${spoc.email}`)}${line('Phone', spoc.phone, `tel:${String(spoc.phone ?? '').replace(/[^\d+]/g, '')}`)}</table>
      </td></tr></table>
    </td></tr>`;
}

// One wrapper for every email: hidden preview line, logo, gold rule, title, body,
// the SPOC box (member emails only) and a footer.
export function wrapEmail(title, bodyHtml, { spoc = null, preheader = '' } = {}) {
  const preview = preheader
    ? `<div style="display:none;max-height:0;overflow:hidden;opacity:0;color:transparent">${esc(preheader)}</div>`
    : '';
  // The whole email is tables (colours as attributes and padding on cells), the one layout desktop Outlook draws
  // correctly. Gmail, Apple Mail and phones show it the same way.
  return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" bgcolor="#f4f1ee" style="width:100%;background:#f4f1ee"><tr><td align="center" style="padding:24px 12px;font-family:${FONT}">${preview}
  <table role="presentation" width="560" align="center" cellpadding="0" cellspacing="0" border="0" bgcolor="#ffffff" style="width:560px;max-width:100%;background:#fff;border:1px solid #e8e4e0">
    <tr><td align="center" bgcolor="${DARK}" style="background:${DARK};padding:22px"><img src="${LOGO_URL}" alt="India Leadership Council" width="150" style="display:block;margin:0 auto;width:150px;max-width:150px;height:auto;border:0"/></td></tr>
    <tr><td height="3" bgcolor="${GOLD}" style="height:3px;line-height:3px;font-size:1px;background:${GOLD}"></td></tr>
    <tr><td style="padding:32px 32px 20px;font-family:${FONT};color:${INK};font-size:15px;line-height:1.6">
      <h2 style="margin:0 0 18px;font-family:Georgia,serif;font-weight:normal;font-size:26px;line-height:1.25;color:${PURPLE}">${esc(title)}</h2>
      ${bodyHtml}
    </td></tr>
    ${spocBlock(spoc)}
    <tr><td align="center" bgcolor="#fcfbfa" style="padding:18px 24px;font-family:${FONT};text-align:center;font-size:11px;line-height:1.6;color:#999;border-top:1px solid #eee;background:#fcfbfa">
      India Leadership Council &middot; An invite-only community of CEOs<br/>&copy; ${new Date().getFullYear()} India Leadership Council
    </td></tr>
  </table></td></tr></table>`;
}

const p = (html) => `<p style="margin:0 0 14px">${html}</p>`;
const hello = (name) => p(`Hello ${esc(firstName(name))},`);

// A button desktop Outlook can draw: the colour and the padding sit on the table cell, not on the link.
const button = (href, text) =>
  `<table role="presentation" align="center" cellpadding="0" cellspacing="0" border="0" style="margin:26px auto"><tr><td align="center" bgcolor="${PURPLE}" style="background:${PURPLE};border-radius:8px;padding:14px 30px"><a href="${esc(href)}" style="font-family:${FONT};color:#ffffff;text-decoration:none;font-weight:bold;font-size:14px;letter-spacing:1px">${esc(text)}</a></td></tr></table>`;

// A small numbered list for "what happens next".
const steps = (items) =>
  `<table role="presentation" cellpadding="0" cellspacing="0" border="0" style="margin:6px 0 14px">${items
    .map(
      (t, i) =>
        `<tr><td width="24" height="24" align="center" valign="middle" bgcolor="${GOLD}" style="width:24px;height:24px;text-align:center;border-radius:12px;background:${GOLD};color:#ffffff;font-size:12px;font-weight:bold">${i + 1}</td><td width="12" style="width:12px"></td><td valign="middle" style="padding:6px 0">${t}</td></tr>`,
    )
    .join('')}</table>`;

// ---- plain-text copy ---------------------------------------------------------------------------------

// Every email also goes out as plain text, made from its HTML: links become "text (address)".
export function htmlToText(html) {
  return String(html)
    .replace(/<div style="display:none[^>]*>.*?<\/div>/gs, '')
    .replace(/<a [^>]*href="([^"]+)"[^>]*>(.*?)<\/a>/gs, (_m, href, text) => {
      const label = text.replace(/<[^>]+>/g, '').trim();
      const url = href.replace(/^mailto:|^tel:/, '');
      return label === url || href.startsWith('mailto:') || href.startsWith('tel:')
        ? label
        : `${label} (${url})`;
    })
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|h2|tr|div|table)>/gi, '\n')
    .replace(/<\/td>/gi, '  ')
    .replace(/<[^>]+>/g, '')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&middot;/g, '-')
    .replace(/&copy;/g, '(c)')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

// ---- sending -----------------------------------------------------------------------------------------

// Who an email really goes to.
//   Production: exactly who it was addressed to.
//   Development, default: only ADMIN_NOTIFY_EMAIL (subject marked [DEV]), so a test can never reach a real person.
//   Development with DEV_SEND_TO_REAL_RECIPIENTS=true: to the real people, with a copy to ADMIN_NOTIFY_EMAIL.
//   Addresses ending in ".invalid" (the demo accounts) can never receive mail, so those always go to the admin.
const addressList = (value) =>
  String(value ?? '')
    .split(',')
    .map((a) => a.trim())
    .filter(Boolean);
const deliverable = (a) => !/\.invalid$/i.test(a.split('@').pop() ?? '');

export function chooseRecipients({ to, cc }) {
  if (isProd) return { to, cc, bcc: undefined, marked: false };
  if (!env.DEV_SEND_TO_REAL_RECIPIENTS) return { to: env.ADMIN_NOTIFY_EMAIL, cc: undefined, bcc: undefined, marked: true };
  const real = addressList(to).filter(deliverable);
  if (real.length === 0) return { to: env.ADMIN_NOTIFY_EMAIL, cc: undefined, bcc: undefined, marked: true };
  const realCc = addressList(cc).filter(deliverable);
  return {
    to: real.join(', '),
    cc: realCc.length ? realCc.join(', ') : undefined,
    bcc: real.includes(env.ADMIN_NOTIFY_EMAIL) ? undefined : env.ADMIN_NOTIFY_EMAIL,
    marked: false,
  };
}

// Sends one email. Failures are logged (by subject only), not thrown.
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// A temporary refusal from the mail server (code 4xx, for example "too many messages, try later")
// is retried after a short wait. Anything else fails at once.
const RETRY_WAITS_MS = [4000, 15000];

// `ics` (optional) is calendar-file text attached so Outlook and Apple Calendar offer "Add to calendar".
export async function sendEmail({ to, cc, subject, html, ics }) {
  const who = chooseRecipients({ to, cc });
  for (let attempt = 0; ; attempt += 1) {
    try {
      await getTransporter().sendMail({
        from: `"${env.SMTP_FROM_NAME}" <${env.SMTP_FROM_EMAIL}>`,
        to: who.to,
        cc: who.cc,
        bcc: who.bcc,
        subject: who.marked ? `[DEV] ${subject}` : subject,
        html,
        text: htmlToText(html),
        icalEvent: ics ? { method: 'PUBLISH', content: ics } : undefined,
      });
      return true;
    } catch (err) {
      const temporary = err.responseCode >= 400 && err.responseCode < 500;
      if (temporary && attempt < RETRY_WAITS_MS.length) {
        await sleep(RETRY_WAITS_MS[attempt]);
        continue;
      }
      console.error('Email failed:', subject, err.message);
      return false;
    }
  }
}

// ---- to members (each ends with the SPOC box) -------------------------------------------------------

export function sendOtpEmail({ to, name, otp, spoc }) {
  const html = wrapEmail(
    'Your password reset code',
    `${hello(name)}
     ${p('Use this code to reset your password. It is valid for 10 minutes.')}
     <p style="font-size:34px;letter-spacing:8px;font-weight:bold;color:${PURPLE};text-align:center;margin:26px 0">${esc(otp)}</p>
     <p style="color:#777;font-size:13px;margin:0">If you did not ask for this, you can safely ignore this email. Your password has not changed.</p>`,
    { spoc, preheader: 'Your 6-digit code is inside. It works for 10 minutes.' },
  );
  return sendEmail({ to, subject: 'Your ILC password reset code', html });
}

// Welcome email with the login details and what happens next.
// `role` picks the wording: a member (CEO) completes a profile form; staff (Admin, Super Admin) and relationship
// managers (SPOC) do not, and they have no relationship-manager box.
const STAFF_LABEL = { ADMIN: 'an Admin', SUPER_ADMIN: 'a Super Admin', SPOC: 'a Relationship Manager' };
export function sendWelcomeEmail({ to, name, tempPassword, spoc, role = 'CEO' }) {
  if (role !== 'CEO') {
    const html = wrapEmail(
      'Welcome to the ILC Portal',
      `${hello(name)}
       ${p(`You have been added to the India Leadership Council portal as ${STAFF_LABEL[role] ?? 'a team member'}. Here are your sign-in details.`)}
       <table role="presentation" cellpadding="6" cellspacing="0" border="0" style="margin:8px 0 18px;font-size:14px;background:#fcfbfa;border:1px solid #eee;border-radius:8px;padding:6px 14px">
         <tr><td style="padding:5px 14px 5px 0;color:#777">Email</td><td><b>${esc(to)}</b></td></tr>
         <tr><td style="padding:5px 14px 5px 0;color:#777">Temporary password</td><td><b>${esc(tempPassword)}</b></td></tr>
       </table>
       ${p('<b>What happens next</b>')}
       ${steps(['Sign in and choose a new password of your own.', 'Your tools are ready straight away. There is no profile form to fill in.'])}
       ${button(env.FRONTEND_URL, 'Sign in')}`,
      { preheader: 'Your ILC portal account is ready. Sign in to get started.' },
    );
    return sendEmail({ to, subject: 'Welcome to the ILC Portal', html });
  }
  const html = wrapEmail(
    'Welcome to the ILC Member Portal',
    `${hello(name)}
     ${p('Your place in the India Leadership Council is ready. Here are your sign-in details.')}
     <table role="presentation" cellpadding="6" cellspacing="0" border="0" style="margin:8px 0 18px;font-size:14px;background:#fcfbfa;border:1px solid #eee;border-radius:8px;padding:6px 14px">
       <tr><td style="padding:5px 14px 5px 0;color:#777">Email</td><td><b>${esc(to)}</b></td></tr>
       <tr><td style="padding:5px 14px 5px 0;color:#777">Temporary password</td><td><b>${esc(tempPassword)}</b></td></tr>
     </table>
     ${p('<b>What happens next</b>')}
     ${steps([
       'Sign in and choose a new password of your own.',
       'Complete your short member profile form.',
       'Our team reviews it, and you get full access once approved.',
     ])}
     ${button(env.FRONTEND_URL, 'Sign in')}`,
    { spoc, preheader: 'Your ILC portal account is ready. Sign in to get started.' },
  );
  return sendEmail({ to, cc: spoc?.email, subject: 'Welcome to the ILC Member Portal', html });
}

export function sendApprovalEmail({ to, name, spoc }) {
  const html = wrapEmail(
    'Your profile is approved',
    `${hello(name)}
     ${p('Welcome to the council. Your profile is approved and you now have full access to the member portal.')}
     ${p('<b>You can now</b>')}
     ${steps([
       'Book your place at upcoming ILC events.',
       'Meet other members in The Council and send them a message.',
       'Read the Knowledge library and the latest announcements.',
     ])}
     ${button(env.FRONTEND_URL, 'Open the portal')}`,
    { spoc, preheader: 'You now have full access to the ILC member portal.' },
  );
  return sendEmail({ to, cc: spoc?.email, subject: 'Your ILC profile is approved', html });
}

export function sendRejectionEmail({ to, name, spoc }) {
  const html = wrapEmail(
    'Your profile needs changes',
    `${hello(name)}
     ${p('Thank you for submitting your profile. We could not approve it just yet.')}
     ${p('Please sign in, review your details and submit again. Your relationship manager is happy to help if you have any questions.')}
     ${button(env.FRONTEND_URL, 'Sign in')}`,
    { spoc, preheader: 'A few details need another look before we can approve.' },
  );
  return sendEmail({ to, cc: spoc?.email, subject: 'Your ILC profile needs changes', html });
}

// Tells a member who their new relationship manager is. The SPOC box carries the contact details.
export function sendSpocChangeEmail({ to, name, spoc }) {
  const html = wrapEmail(
    'Meet your relationship manager',
    `${hello(name)}
     ${p(`<b>${esc(spoc.name)}</b> is now your dedicated relationship manager at ILC. Reach out any time for events, introductions or anything you need. Their details are below.`)}`,
    { spoc, preheader: `${spoc.name} is now your dedicated ILC relationship manager.` },
  );
  return sendEmail({ to, subject: 'Your ILC relationship manager', html });
}

// ---- events ------------------------------------------------------------------------------------------

const pad = (n) => String(n).padStart(2, '0');
const addDays = (ymd, n) =>
  new Date(Date.parse(`${ymd}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);

// Event times are India time. Returns the start and end as YYYYMMDDTHHMMSSZ (UTC), or whole-day dates.
function calendarTimes(event) {
  if (!event.time) {
    return { allDay: true, start: event.date.replaceAll('-', ''), end: addDays(event.date, 1).replaceAll('-', '') };
  }
  const startMs = Date.parse(`${event.date}T${event.time}:00Z`) - 5.5 * 3_600_000;
  const fmt = (ms) => {
    const d = new Date(ms);
    return `${d.getUTCFullYear()}${pad(d.getUTCMonth() + 1)}${pad(d.getUTCDate())}T${pad(d.getUTCHours())}${pad(d.getUTCMinutes())}00Z`;
  };
  const endMs = event.end_time && event.end_time > event.time ? Date.parse(`${event.date}T${event.end_time}:00Z`) - 5.5 * 3_600_000 : startMs + 2 * 3_600_000;
  return { allDay: false, start: fmt(startMs), end: fmt(endMs) };
}

export function googleCalendarLink(event) {
  const t = calendarTimes(event);
  const q = new URLSearchParams({
    action: 'TEMPLATE',
    text: event.title,
    dates: `${t.start}/${t.end}`,
    details: `India Leadership Council event.\n${env.FRONTEND_URL}/events/${event.id}`,
  });
  if (event.location) q.set('location', event.location);
  return `https://calendar.google.com/calendar/render?${q.toString()}`;
}

const icsText = (s) => String(s).replace(/\\/g, '\\\\').replace(/;/g, '\\;').replace(/,/g, '\\,').replace(/\r?\n/g, '\\n');

// A calendar file for Outlook and Apple Calendar.
export function buildIcs(event) {
  const t = calendarTimes(event);
  const stamp = new Date().toISOString().replace(/[-:]/g, '').slice(0, 15) + 'Z';
  const when = t.allDay
    ? [`DTSTART;VALUE=DATE:${t.start}`, `DTEND;VALUE=DATE:${t.end}`]
    : [`DTSTART:${t.start}`, `DTEND:${t.end}`];
  return [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//India Leadership Council//Member Portal//EN',
    'METHOD:PUBLISH',
    'BEGIN:VEVENT',
    `UID:${event.id}@indialeadershipcouncil`,
    `DTSTAMP:${stamp}`,
    ...when,
    `SUMMARY:${icsText(event.title)}`,
    ...(event.location ? [`LOCATION:${icsText(event.location)}`] : []),
    `DESCRIPTION:${icsText(`${env.FRONTEND_URL}/events/${event.id}`)}`,
    'END:VEVENT',
    'END:VCALENDAR',
  ].join('\r\n');
}

function eventDetails(event) {
  const row = (label, value) =>
    value
      ? `<tr><td style="padding:5px 16px 5px 0;color:#777;vertical-align:top">${label}</td><td style="padding:5px 0">${value}</td></tr>`
      : '';
  const where = event.location
    ? `<b>${esc(event.location)}</b><br/><a href="https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(event.location)}" style="color:${PURPLE};font-size:12px">View on map</a>`
    : '';
  return `<table role="presentation" cellpadding="6" cellspacing="0" border="0" width="100%" style="margin:10px 0 6px;font-size:14px;width:100%;background:#fcfbfa;border:1px solid #eee;border-radius:8px;padding:8px 16px">
    ${row('Event', `<b>${esc(event.title)}</b>`)}${row('Date', `<b>${esc(longDate(event.date))}</b>`)}${row('Time', event.time ? `<b>${esc(clock12(event.time))}</b> (India time)` : '')}${row('Where', where)}
  </table>
  <p style="margin:6px 0 0;font-size:13px"><a href="${esc(googleCalendarLink(event))}" style="color:${PURPLE};font-weight:bold">Add to Google Calendar</a></p>`;
}

const eventButton = (event) => button(`${env.FRONTEND_URL}/events/${event.id}`, 'View event');

// event: { id, title, date: 'YYYY-MM-DD', time: 'HH:MM'|null, location }
export function sendBookingConfirmationEmail({ to, name, event, spoc }) {
  const html = wrapEmail(
    'Your spot is confirmed',
    `${hello(name)}
     ${p('You are confirmed for the event below. We look forward to seeing you there.')}
     ${eventDetails(event)}${eventButton(event)}`,
    { spoc, preheader: `You are confirmed for ${event.title}.` },
  );
  return sendEmail({ to, cc: spoc?.email, subject: `Confirmed: ${event.title}`, html, ics: buildIcs(event) });
}

export function sendEventReminderEmail({ to, name, event, spoc }) {
  const html = wrapEmail(
    'See you tomorrow',
    `${hello(name)}
     ${p('A quick reminder that you are attending this event tomorrow.')}
     ${eventDetails(event)}${eventButton(event)}`,
    { spoc, preheader: `${event.title} is tomorrow.` },
  );
  return sendEmail({ to, subject: `Tomorrow: ${event.title}`, html });
}

// ---- membership --------------------------------------------------------------------------------------

// Sent once at 30 days and once at 7 days before the end date.
export function sendMembershipEndingEmail({ to, name, endDate, days, spoc }) {
  const html = wrapEmail(
    'Your membership ends soon',
    `${hello(name)}
     ${p(`Your ILC membership ends on <b>${esc(longDate(endDate))}</b>, which is ${days} days from now.`)}
     ${p('To keep your place in the council without a break, please speak to your relationship manager about renewing. Their details are below.')}
     ${button(env.FRONTEND_URL, 'Open the portal')}`,
    { spoc, preheader: `Your membership ends in ${days} days.` },
  );
  return sendEmail({ to, subject: `Your ILC membership ends in ${days} days`, html });
}

export function sendMembershipRenewedEmail({ to, name, endDate, spoc }) {
  const html = wrapEmail(
    'Your membership is renewed',
    `${hello(name)}
     ${p(`Thank you for staying with the council. Your membership now runs until <b>${esc(longDate(endDate))}</b>.`)}
     ${button(env.FRONTEND_URL, 'Open the portal')}`,
    { spoc, preheader: 'Your ILC membership has been renewed.' },
  );
  return sendEmail({ to, cc: spoc?.email, subject: 'Your ILC membership is renewed', html });
}

// ---- broadcast ---------------------------------------------------------------------------------------

// Turns plain text into paragraphs: a blank line starts a new paragraph, a single line break stays a line break.
// Everything is escaped first, so nothing typed can become HTML.
const toParagraphs = (text) =>
  String(text)
    .split(/\n{2,}/)
    .map((para) => p(esc(para.trim()).replace(/\n/g, '<br>')))
    .join('');

// The HTML of one broadcast email: greeting by first name, the message, then the member's own SPOC box.
export function buildBroadcastHtml({ name, subject, message, spoc }) {
  return wrapEmail(subject, `${hello(name)}${toParagraphs(message)}`, {
    spoc,
    preheader: String(message).replace(/\s+/g, ' ').slice(0, 110),
  });
}

export function sendBroadcastEmail({ to, name, subject, message, spoc }) {
  return sendEmail({ to, subject, html: buildBroadcastHtml({ name, subject, message, spoc }) });
}

// A member pressed "I'm interested" on an ET Edge event: tells their relationship manager to get in touch.
// event: { id, title, date: 'YYYY-MM-DD', location, external_url }
export function sendEtEdgeInterestEmail({ to, name, memberName, event }) {
  const row = (label, value) =>
    value ? `<tr><td style="padding:5px 16px 5px 0;color:#777;vertical-align:top">${label}</td><td style="padding:5px 0">${value}</td></tr>` : '';
  const html = wrapEmail(
    'A member is interested',
    `${hello(name)}
     ${p(`<b>${esc(memberName)}</b> would like to attend an ET Edge event. Please get in touch with them to take it forward.`)}
     <table role="presentation" cellpadding="6" cellspacing="0" border="0" width="100%" style="margin:10px 0 6px;font-size:14px;width:100%;background:#fcfbfa;border:1px solid #eee;border-radius:8px;padding:8px 16px">
       ${row('Event', `<b>${esc(event.title)}</b>`)}${row('Date', `<b>${esc(longDate(event.date))}</b>`)}${row('Where', event.location ? `<b>${esc(event.location)}</b>` : '')}${row('Website', event.external_url ? `<a href="${esc(event.external_url)}" style="color:${PURPLE}">${esc(event.external_url)}</a>` : '')}
     </table>
     ${button(`${env.FRONTEND_URL}/spoc/et-edge`, 'Open my requests')}`,
    { preheader: `${memberName} is interested in ${event.title}.` },
  );
  return sendEmail({ to, subject: `ET Edge: ${memberName} is interested in ${event.title}`, html });
}

// ---- to staff (no SPOC box) --------------------------------------------------------------------------

export function sendRenewalRequestEmail({ to, cc, memberName }) {
  const html = wrapEmail(
    'Membership renewal request',
    `${p(`<b>${esc(memberName)}</b> has asked to renew their ILC membership.`)}
     ${p('Please review the member in the portal and extend the membership date.')}
     ${button(`${env.FRONTEND_URL}/admin/members`, 'Open members')}`,
    { preheader: `${memberName} has asked to renew.` },
  );
  return sendEmail({ to, cc, subject: `Renewal request: ${memberName}`, html });
}

// ---- security emails ---------------------------------------------------------------------------------------------

const ifNotYou = p('If this was not you, reply to this email or contact the ILC team straight away, and change your password.');

// Staff 2-step sign-in: the code that comes after the password.
export function sendLoginCodeEmail({ to, name, code }) {
  const html = wrapEmail(
    'Your sign-in code',
    `${hello(name)}
     ${p('Use this code to finish signing in to the ILC portal. It works for 10 minutes.')}
     <p style="font-size:34px;letter-spacing:8px;font-weight:bold;color:${PURPLE};text-align:center;margin:26px 0">${esc(code)}</p>
     <p style="color:#777;font-size:13px;margin:0">Someone (we hope you) has just entered your password. If it was not you, change your password now.</p>`,
    { preheader: 'Your 6-digit sign-in code is inside. It works for 10 minutes.' },
  );
  return sendEmail({ to, subject: 'Your ILC sign-in code', html });
}

export function sendPasswordChangedEmail({ to, name }) {
  const html = wrapEmail(
    'Your password was changed',
    `${hello(name)}
     ${p('The password for your ILC portal account was just changed, and every other device was signed out.')}
     ${ifNotYou}`,
    { preheader: 'Your ILC password was just changed.' },
  );
  return sendEmail({ to, subject: 'Your ILC password was changed', html });
}

export function sendNewSignInEmail({ to, name, when, device }) {
  const html = wrapEmail(
    'New sign-in to your account',
    `${hello(name)}
     ${p(`Your ILC staff account was signed in to on ${esc(when)}${device ? ` (${esc(device)})` : ''}.`)}
     ${ifNotYou}`,
    { preheader: 'A new sign-in to your ILC staff account.' },
  );
  return sendEmail({ to, subject: 'New sign-in to your ILC account', html });
}

export function sendAccountLockedEmail({ to, name, minutes }) {
  const html = wrapEmail(
    'Your account is locked for a while',
    `${hello(name)}
     ${p(`Someone typed a wrong password for your ILC portal account many times, so it is locked for ${esc(String(minutes))} minutes. After that you can sign in as normal.`)}
     ${p('If this was not you, someone may be guessing your password. Use "Forgot password" to set a new one.')}`,
    { preheader: 'Too many wrong passwords: your account is locked for a short time.' },
  );
  return sendEmail({ to, subject: 'Your ILC account is locked for a while', html });
}

export function sendSecurityAlertEmail({ to, title, message }) {
  const html = wrapEmail(`Security alert: ${title}`, `${p(esc(message))}${p('Open the portal, Audit Logs, Security, for the details.')}`, {
    preheader: `Security alert: ${title}`,
  });
  return sendEmail({ to, subject: `ILC security alert: ${title}`, html });
}
