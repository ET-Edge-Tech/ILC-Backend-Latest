// Sends ONE test WhatsApp to the test number only. It takes no phone number: it always uses WHATSAPP_TEST_ONLY_NUMBER
// from .env and refuses to run without it.
// Run: node scripts/whatsapp-test.mjs ilc_msg_v2      (or any template name or key; run it with no name to see the list)
import 'dotenv/config';
import { env } from '../src/lib/env.js';
import { sendWhatsApp, TEMPLATES } from '../src/lib/whatsapp.js';

// Realistic sample words, so a test message reads like a real one. The people and companies are made up.
const SAMPLES = {
  new_message: ['Rahul', 'Priya Mehta', 'Mehta Industries'],
  event_reminder: ['Rahul', 'Leadership Dinner', 'Friday, 5 December, 7:00 PM', 'The Leela, Mumbai'],
  event_confirmed: ['Rahul', 'Leadership Dinner', 'Friday, 5 December, 7:00 PM', 'The Leela, Mumbai'],
  meeting_request: ['Rahul', 'Priya Mehta', 'Strategy Roundtable', '11:15 AM', 'Lounge'],
  meeting_update: ['Rahul', 'Priya Mehta', 'accepted', '11:15 AM', 'Lounge'],
  meeting_reminder: ['Rahul', 'Priya Mehta', 'Lounge'],
  profile_approved: ['Rahul'],
  membership_reminder: ['Rahul', '31 December 2026', '30', 'Anita Rao'],
  announcement: ['Rahul', 'Annual Summit dates announced'],
};

const wanted = process.argv[2] ?? '';
const key = Object.keys(TEMPLATES).find((k) => TEMPLATES[k].name === wanted || TEMPLATES[k].name === `${wanted}_ai` || k === wanted);
if (!key) {
  console.log(`Choose one of: ${Object.values(TEMPLATES).map((t) => t.name).join(', ')}`);
  process.exit(1);
}
if (!env.WHATSAPP_TEST_ONLY_NUMBER) {
  console.log('Refusing to run: WHATSAPP_TEST_ONLY_NUMBER is not set in backend/.env.');
  process.exit(1);
}
if (!env.INTERAKT_API_KEY) {
  console.log('Refusing to run: INTERAKT_API_KEY is not set in backend/.env.');
  process.exit(1);
}

const r = await sendWhatsApp({ to: env.WHATSAPP_TEST_ONLY_NUMBER, template: key, values: SAMPLES[key] });
console.log(r.sent ? `Sent ${TEMPLATES[key].name} to the test number. Check the phone.` : `Not sent: ${r.reason}${r.status ? ` (Interakt answered ${r.status}${r.detail ? `: ${r.detail}` : ''})` : ''}`);
process.exit(r.sent ? 0 : 1);
