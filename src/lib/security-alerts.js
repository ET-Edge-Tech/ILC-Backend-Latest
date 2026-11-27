import { prisma } from './db.js';
import { sendSecurityAlertEmail } from './email.js';

// Security alerts for the Super Admins: a bell notice for each, and an email. Never throws (an alert must not break
// the action that raised it). The message never holds passwords, codes or other personal details: names of staff
// accounts and ids at most.
export async function notifySecurity(title, message) {
  try {
    const supers = await prisma.user.findMany({
      where: { role: 'SUPER_ADMIN', profile_status: { not: 'DELETED' }, can_sign_in: true },
      select: { id: true, email: true },
    });
    if (supers.length === 0) return;
    await prisma.notification.createMany({ data: supers.map((s) => ({ user_id: s.id, title: `Security: ${title}`, message: message.slice(0, 300), type: 'security' })) });
    for (const s of supers) sendSecurityAlertEmail({ to: s.email, title, message });
  } catch (err) {
    console.error('Security alert failed:', err.message);
  }
}

// ---- many failed sign-ins from one network address ----------------------------------------------------------

const WINDOW_MS = 15 * 60 * 1000;
export const IP_ALERT_AT = 20; // failed sign-ins from one address within 15 minutes
const ALERT_GAP_MS = 60 * 60 * 1000; // at most one alert per address per hour
const failures = new Map(); // ip -> [timestamps]
const alerted = new Map(); // ip -> last alert time

// Shows only the first half of an address in alerts (enough to recognise it, not to track a person).
export const maskIp = (ip) => {
  const s = String(ip ?? '').replace(/^::ffff:/, '');
  if (s.includes('.')) return `${s.split('.').slice(0, 2).join('.')}.x.x`;
  return `${s.split(':').slice(0, 3).join(':')}:…`;
};

export function recordFailedSignIn(ip, now = Date.now()) {
  if (!ip) return false;
  const list = (failures.get(ip) ?? []).filter((t) => now - t < WINDOW_MS);
  list.push(now);
  failures.set(ip, list);
  if (failures.size > 10_000) failures.delete(failures.keys().next().value); // never grows without limit
  if (list.length >= IP_ALERT_AT && now - (alerted.get(ip) ?? 0) > ALERT_GAP_MS) {
    alerted.set(ip, now);
    notifySecurity('Many failed sign-ins', `${list.length} failed sign-ins in 15 minutes from network address ${maskIp(ip)}. Someone may be guessing passwords.`);
    return true;
  }
  return false;
}

export const forgetFailedSignIns = () => {
  failures.clear();
  alerted.clear();
};
