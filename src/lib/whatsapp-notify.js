import { prisma } from './db.js';
import { sendWhatsApp } from './whatsapp.js';

// The one door every WhatsApp notice goes through. It decides IF a member gets a WhatsApp, then sends it and records
// the result (never the phone number or the text). It never throws: a WhatsApp problem must not break the thing that
// triggered it. Bell notices and emails are unaffected.
//
// A member gets WhatsApp when: their account is approved and active, they have not switched WhatsApp off in Profile,
// they have a phone number that works, and the per-template limit allows it. There are no quiet hours.

// At most one notice of this kind per member in this many hours. Chat can be busy, so it is limited.
const LIMIT_HOURS = { new_message: 3 };

const record = (user_id, template, result) =>
  prisma.whatsappSend.create({ data: { user_id, template, result } }).catch((err) => console.error('WhatsApp record failed:', err.message));

// `link` (optional) is the end of the button address, e.g. "events/<id>". Without it the template's own page is used.
export async function whatsappNotify(userId, template, values, link) {
  try {
    const u = await prisma.user.findUnique({
      where: { id: userId },
      select: { phone: true, whatsapp_enabled: true, profile_status: true, can_sign_in: true, role: true },
    });
    if (!u || u.role !== 'CEO' || u.profile_status !== 'APPROVED' || !u.can_sign_in) return { sent: false, reason: 'not_eligible' };
    if (!u.whatsapp_enabled) return { sent: false, reason: 'switched_off' }; // the member's choice: nothing is recorded
    if (!u.phone) return { sent: false, reason: 'no_phone' };

    const hours = LIMIT_HOURS[template];
    if (hours) {
      const recent = await prisma.whatsappSend.count({
        where: { user_id: userId, template, result: 'sent', created_at: { gte: new Date(Date.now() - hours * 3_600_000) } },
      });
      if (recent > 0) {
        await record(userId, template, 'limited');
        return { sent: false, reason: 'limited' };
      }
    }

    const r = await sendWhatsApp({ to: u.phone, template, values, link });
    await record(userId, template, r.sent ? 'sent' : r.reason);
    return r;
  } catch (err) {
    console.error('WhatsApp notice failed:', err.message);
    return { sent: false, reason: 'error' };
  }
}
