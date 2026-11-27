import { prisma } from './db.js';
import { env } from './env.js';
import { esc, sendEmail, wrapEmail } from './email.js';

// In-app notification for one member. Never throws (a failed bell entry must not break the request).
export function notifyUser(userId, title, message, type = 'general') {
  return prisma.notification
    .create({ data: { user_id: userId, title, message, type } })
    .catch((err) => console.error('Notification failed:', err.message));
}

// In-app notification for one SPOC (SPOCs are not in the users table, so they have their own owner column).
export function notifySpoc(spocId, title, message, type = 'general') {
  return prisma.notification
    .create({ data: { spoc_id: spocId, title, message, type } })
    .catch((err) => console.error('SPOC notification failed:', err.message));
}

// In-app notification for every Admin and Super Admin, plus one email to ADMIN_NOTIFY_EMAIL.
export async function notifyAdmins(title, message, type = 'general') {
  try {
    const admins = await prisma.user.findMany({
      where: { role: { in: ['ADMIN', 'SUPER_ADMIN'] }, profile_status: { not: 'DELETED' } },
      select: { id: true },
    });
    if (admins.length) {
      await prisma.notification.createMany({
        data: admins.map((a) => ({ user_id: a.id, title, message, type })),
      });
    }
    sendEmail({
      to: env.ADMIN_NOTIFY_EMAIL,
      subject: title,
      html: wrapEmail(title, `<p>${esc(message)}</p>`),
    });
  } catch (err) {
    console.error('Admin notification failed:', err.message);
  }
}
