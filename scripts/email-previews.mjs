// Builds every email the portal can send and saves each one as an HTML page, WITHOUT sending anything.
// Run: node scripts/email-previews.mjs      (pages appear in docs/email-previews)
import 'dotenv/config';
import fs from 'node:fs';
import path from 'node:path';
import nodemailer from 'nodemailer';

const out = path.resolve('..', 'docs', 'email-previews');
fs.mkdirSync(out, { recursive: true });
const saved = [];

// Catch each message instead of sending it.
nodemailer.createTransport = () => ({
  sendMail: async (m) => {
    const n = String(saved.length + 1).padStart(2, '0');
    const slug = m.subject.replace(/^\[DEV\] /, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40);
    const file = `${n}-${slug}.html`;
    fs.writeFileSync(path.join(out, file), m.html);
    if (m.icalEvent) fs.writeFileSync(path.join(out, `${n}-${slug}.ics`), m.icalEvent.content);
    saved.push({ file, subject: m.subject, plain: m.text.length, ics: Boolean(m.icalEvent) });
  },
});

const mail = await import('../src/lib/email.js');
const spoc = { name: 'Rahul Mehta', title: 'Relationship Manager', email: 'rahul.mehta@example.com', phone: '9136668654' };
const to = 'asha.rao@example.com';
const event = { id: '11111111-1111-4111-8111-111111111111', title: 'Leadership Dinner', date: '2026-12-10', time: '18:30', location: 'Taj Mahal Palace, Mumbai' };

await mail.sendWelcomeEmail({ to, name: 'Asha Rao', tempPassword: 'Sample@Pass1', spoc });
await mail.sendOtpEmail({ to, name: 'Asha Rao', otp: '482913', spoc });
await mail.sendApprovalEmail({ to, name: 'Asha Rao', spoc });
await mail.sendRejectionEmail({ to, name: 'Asha Rao', spoc });
await mail.sendSpocChangeEmail({ to, name: 'Asha Rao', spoc });
await mail.sendBookingConfirmationEmail({ to, name: 'Asha Rao', event, spoc });
await mail.sendEventReminderEmail({ to, name: 'Asha Rao', event, spoc });
await mail.sendMembershipEndingEmail({ to, name: 'Asha Rao', endDate: '2026-12-31', days: 30, spoc });
await mail.sendMembershipRenewedEmail({ to, name: 'Asha Rao', endDate: '2027-12-31', spoc });
await mail.sendBroadcastEmail({ to, name: 'Asha Rao', subject: 'A note from the council', message: 'Dear members,\n\nThank you for a wonderful year.\nSee you at the dinner.\n\n<b>this is not bold</b>', spoc });
await mail.sendRenewalRequestEmail({ to: 'admin@example.com', memberName: 'Asha Rao' });
await mail.sendEtEdgeInterestEmail({ to: 'rahul.mehta@example.com', name: 'Rahul Mehta', memberName: 'Asha Rao', event: { id: event.id, title: 'ET Edge Supply Chain Summit', date: '2026-12-18', location: 'Mumbai', external_url: 'https://et-edge.com/events/supply-chain-summit' } });
// A hostile name must not become HTML:
await mail.sendWelcomeEmail({ to, name: '<img src=x onerror=alert(1)> Evil', tempPassword: '"><script>alert(1)</script>', spoc: { ...spoc, name: '<b>Bold Spoc</b>' } });

fs.writeFileSync(path.join(out, 'index.html'), `<!doctype html><meta charset="utf-8"><title>ILC email previews</title><body style="font-family:Arial;max-width:640px;margin:24px auto"><h2>ILC email previews</h2><p>Sample data only. Nothing was sent.</p><ol>${saved.map((s) => `<li><a href="${s.file}">${s.subject.replace(/</g, '&lt;')}</a>${s.ics ? ' (with calendar file)' : ''}</li>`).join('')}</ol>`);
console.log(JSON.stringify(saved, null, 1));
