import { prisma } from '../../lib/db.js';
import { audit } from '../../lib/audit.js';
import { sendBroadcastEmail } from '../../lib/email.js';
import { AppError, badRequest } from '../../lib/errors.js';
import { notifyUser } from '../../lib/notify.js';
import { SPOC_CONTACT_SELECT } from '../../lib/spoc-contact.js';
import { whatsappNotify } from '../../lib/whatsapp-notify.js';
import { firstNameOf } from '../../lib/whatsapp.js';

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// Only one broadcast runs at a time, so two admins cannot send over each other and trip mail limits.
let running = false;

// Sends the emails one by one in the background. Mail servers limit bursts, so there is a short pause
// between emails (the sender also retries temporary refusals). Logs counts only, never text or names.
async function runBroadcast(actor, req, recipients, { subject, message }) {
  let sent = 0;
  const failedNames = [];
  try {
    for (const r of recipients) {
      const ok = await sendBroadcastEmail({
        to: r.email,
        name: r.name,
        subject,
        message,
        spoc: r.spoc,
      });
      if (ok) sent += 1;
      else failedNames.push(r.name);
      // The subject only (never the message) on WhatsApp, for members who have it on. It does not count as an email failure.
      await whatsappNotify(r.id, 'announcement', [firstNameOf(r.name), subject]);
      await sleep(400);
    }
  } finally {
    running = false;
  }
  const failed = recipients.length - sent;
  const names =
    failedNames.slice(0, 10).join(', ') +
    (failedNames.length > 10 ? ` and ${failedNames.length - 10} more` : '');
  await notifyUser(
    actor.id,
    'Broadcast finished',
    `${sent} sent, ${failed} failed.${failed ? ` Not delivered to: ${names}.` : ''}`,
    'general',
  );
  audit(req, actor.id, 'BROADCAST_FINISHED', { total: recipients.length, sent, failed });
}

export async function sendBroadcast(actor, req, { subject, message, userIds, test }) {
  if (test) {
    const me = await prisma.user.findUnique({ where: { id: actor.id } });
    const ok = await sendBroadcastEmail({
      to: me.email,
      name: me.name,
      subject,
      message,
      spoc: null,
    });
    if (!ok) throw new AppError(502, 'The test email could not be sent. Please try again.');
    audit(req, actor.id, 'BROADCAST_TEST_SENT');
    return { message: 'A test email is on its way to you.', test: true };
  }

  if (running)
    throw new AppError(409, 'A broadcast is still being sent. Please wait until it finishes.');

  const users = await prisma.user.findMany({
    where: { role: 'CEO', profile_status: 'APPROVED', ...(userIds && { id: { in: userIds } }) },
    select: { id: true, name: true, email: true, spoc: { select: SPOC_CONTACT_SELECT } },
    orderBy: { name: 'asc' },
  });
  if (users.length === 0) throw badRequest('No approved members to send to');
  const recipients = users.map((u) => ({ id: u.id, name: u.name, email: u.email, spoc: u.spoc }));

  running = true;
  audit(req, actor.id, 'BROADCAST_STARTED', { total: recipients.length, to_all: !userIds });

  // Everyone gets a bell notification straight away; the emails follow in the background.
  await prisma.notification.createMany({
    data: recipients.map((r) => ({
      user_id: r.id,
      title: subject.slice(0, 150),
      message: message.length > 160 ? `${message.slice(0, 160)}…` : message,
      type: 'broadcast', // so the Overview can show it as a message from ILC
    })),
  });

  // Not awaited: the admin gets an answer at once and a bell notice when it is done.
  runBroadcast(actor, req, recipients, { subject, message }).catch((err) => {
    running = false;
    console.error('Broadcast failed:', err.message);
  });

  return {
    message: `Sending to ${recipients.length} member${recipients.length === 1 ? '' : 's'}. You will get a notification when it finishes.`,
    total: recipients.length,
  };
}
