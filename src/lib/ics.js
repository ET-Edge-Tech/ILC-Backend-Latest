import { env } from './env.js';

// Builds calendar files (.ics) for the personal calendar link. Event times are India time (UTC+5:30).
// Never put private text (meeting notes) in here: the link is a secret address, not a sign-in.

const IST_MS = 5.5 * 3_600_000;
const pad = (n) => String(n).padStart(2, '0');

// "2026-12-05" + "10:30" (India time) -> the real moment as milliseconds.
export const istToMs = (ymd, hhmm) => Date.parse(`${ymd}T${hhmm}:00Z`) - IST_MS;

// Milliseconds -> YYYYMMDDTHHMMSSZ (UTC).
export function fmtUtc(ms) {
  const d = new Date(ms);
  return `${d.getUTCFullYear()}${pad(d.getUTCMonth() + 1)}${pad(d.getUTCDate())}T${pad(d.getUTCHours())}${pad(d.getUTCMinutes())}${pad(d.getUTCSeconds())}Z`;
}

const addDays = (ymd, n) => new Date(Date.parse(`${ymd}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);

export const icsText = (s) =>
  String(s ?? '')
    .replace(/\\/g, '\\\\')
    .replace(/;/g, '\\;')
    .replace(/,/g, '\\,')
    .replace(/\r?\n/g, '\\n');

// Lines longer than 75 bytes must be folded (continued on the next line after a space).
export function foldLine(line) {
  if (Buffer.byteLength(line) <= 75) return line;
  const parts = [];
  let current = '';
  for (const ch of line) {
    const limit = parts.length === 0 ? 75 : 74;
    if (Buffer.byteLength(current + ch) > limit) {
      parts.push(current);
      current = ch;
    } else current += ch;
  }
  parts.push(current);
  return parts.join('\r\n ');
}

// One ILC event the member is attending. { id, title, date 'YYYY-MM-DD', time 'HH:MM'|null, end_time 'HH:MM'|null, location, updated_at }
export function eventEntry(e) {
  const when = e.time
    ? [
        `DTSTART:${fmtUtc(istToMs(e.date, e.time))}`,
        `DTEND:${fmtUtc(e.end_time && e.end_time > e.time ? istToMs(e.date, e.end_time) : istToMs(e.date, e.time) + 2 * 3_600_000)}`,
      ]
    : [`DTSTART;VALUE=DATE:${e.date.replaceAll('-', '')}`, `DTEND;VALUE=DATE:${addDays(e.date, 1).replaceAll('-', '')}`];
  return {
    uid: `event-${e.id}@indialeadershipcouncil`,
    modified: e.updated_at,
    lines: [
      ...when,
      `SUMMARY:${icsText(e.title)}`,
      ...(e.location ? [`LOCATION:${icsText(e.location)}`] : []),
      `DESCRIPTION:${icsText(`India Leadership Council event.\n${env.FRONTEND_URL}/events/${e.id}`)}`,
    ],
  };
}

// One accepted 15-minute meeting. { id, event_id, event_title, with_name, start (Date), place, updated_at }
export function meetingEntry(m) {
  const startMs = m.start.getTime();
  return {
    uid: `meeting-${m.id}@indialeadershipcouncil`,
    modified: m.updated_at,
    lines: [
      `DTSTART:${fmtUtc(startMs)}`,
      `DTEND:${fmtUtc(startMs + 15 * 60_000)}`,
      `SUMMARY:${icsText(`ILC meeting with ${m.with_name}`)}`,
      `LOCATION:${icsText(m.place)}`,
      `DESCRIPTION:${icsText(`15-minute meeting at ${m.event_title}.\n${env.FRONTEND_URL}/events/${m.event_id}`)}`,
    ],
  };
}

// A whole calendar. Calendar apps re-read the link about once an hour, so changes appear by themselves.
export function buildFeed(entries, name = 'My ILC events') {
  const lines = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//India Leadership Council//Member Portal//EN',
    'CALSCALE:GREGORIAN',
    'METHOD:PUBLISH',
    `X-WR-CALNAME:${icsText(name)}`,
    'X-WR-TIMEZONE:Asia/Kolkata',
    'REFRESH-INTERVAL;VALUE=DURATION:PT1H',
    'X-PUBLISHED-TTL:PT1H',
  ];
  for (const e of entries) {
    lines.push(
      'BEGIN:VEVENT',
      `UID:${e.uid}`,
      `DTSTAMP:${fmtUtc((e.modified ?? new Date()).getTime())}`,
      `LAST-MODIFIED:${fmtUtc((e.modified ?? new Date()).getTime())}`,
      ...e.lines,
      'END:VEVENT',
    );
  }
  lines.push('END:VCALENDAR');
  return lines.map(foldLine).join('\r\n') + '\r\n';
}
