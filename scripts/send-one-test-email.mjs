// Sends ONE real email through the real mail server, to the admin inbox only (subject marked [DEV]).
import 'dotenv/config';
process.env.NODE_ENV = 'development';
process.env.DEV_SEND_TO_REAL_RECIPIENTS = 'false';
const mail = await import('../src/lib/email.js');
const ok = await mail.sendBookingConfirmationEmail({
  to: 'someone@example.com', name: 'Asha Rao',
  event: { id: '11111111-1111-4111-8111-111111111111', title: 'Leadership Dinner (email test)', date: '2026-12-10', time: '18:30', location: 'Mumbai' },
  spoc: { name: 'Rahul Mehta', title: 'Relationship Manager', email: 'rahul.mehta@example.com', phone: '9136668654' },
});
console.log(ok ? 'Real send: accepted by the mail server (check the admin inbox for a [DEV] email with a calendar file)' : 'Real send: FAILED');
process.exit(ok ? 0 : 1);
