// Creates the owner's own test accounts (gujarinimesh+4 … +14 @gmail.com) and a few test events, so every role and
// flow can be tested by hand. The guide that goes with it: docs/ILC_My_Test_Plan.md.
//
// SAFETY
//   - Never runs in production.
//   - It only touches the accounts listed below (by exact email) and events whose title starts with "Test: ".
//     Running it again deletes and re-creates exactly those, so anything you did with them is reset.
//   - Creating accounts here sends NO emails and NO WhatsApp messages.
//
// Run from the backend folder:
//   node scripts/my-test-accounts.mjs          (look only)
//   node scripts/my-test-accounts.mjs --yes    (create them)
import { isProd } from '../src/lib/env.js';
if (isProd) {
  console.error('Refusing to run: this script must never run in production.');
  process.exit(1);
}
import bcrypt from 'bcryptjs';
import { prisma } from '../src/lib/db.js';
import { todayIST } from '../src/lib/dates.js';
import { ensureDesignations } from '../src/lib/designations.js';
import { listBenefitTypes } from '../src/features/ops/ops.benefits.js';

const PASSWORD = 'IlcTest@2026!'; // every account below (written in docs/ILC_My_Test_Plan.md)
const TEMP_PASSWORD = 'IlcTemp@2026!'; // Sneha only: a brand-new member who must choose her own password
const PHONE_A = '9136668654';
const PHONE_B = '8468942811';
const PHONE_C = '8104308101';
const mail = (n) => `gujarinimesh+${n}@gmail.com`;
const EVENT_PREFIX = 'Test: ';
// Free stock photos (Unsplash), only for test data. Real events use pictures uploaded by an Admin.
const img = (id) => `https://images.unsplash.com/photo-${id}?w=1200&q=80`;

const base = new Date(`${todayIST()}T00:00:00.000Z`);
const day = (n) => new Date(base.getTime() + n * 86_400_000);
const clock = (hhmm) => new Date(`1970-01-01T${hhmm}:00.000Z`);
const initials = (name) => name.split(' ').map((p) => p[0]).join('').slice(0, 2).toUpperCase();

const USER_EMAILS = [4, 5, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18].map(mail);
const SPOC_EMAILS = [6, 7].map(mail);

const found = {
  users: await prisma.user.count({ where: { email: { in: USER_EMAILS } } }),
  spocs: await prisma.spoc.count({ where: { email: { in: SPOC_EMAILS } } }),
  events: await prisma.event.count({ where: { title: { startsWith: EVENT_PREFIX } } }),
  resources: await prisma.resource.count({ where: { title: { startsWith: EVENT_PREFIX } } }),
  glimpses: await prisma.glimpse.count({ where: { event_name: { startsWith: EVENT_PREFIX } } }),
};
console.log('My test accounts');
console.log(`  Already there (would be replaced): ${found.users} accounts, ${found.spocs} relationship managers, ${found.events} "Test:" events, ${found.resources} "Test:" Knowledge items, ${found.glimpses} "Test:" Glimpses photos`);
console.log('  Nothing else in the database is touched.');
if (!process.argv.includes('--yes')) {
  console.log('\nNothing was changed. Add --yes to create them.');
  await prisma.$disconnect();
  process.exit(0);
}

const hash = await bcrypt.hash(PASSWORD, 10);
const tempHash = await bcrypt.hash(TEMP_PASSWORD, 10);

await prisma.$transaction(async (tx) => {
  // ---- clear the earlier copies (only these exact rows) ----
  await tx.event.deleteMany({ where: { title: { startsWith: EVENT_PREFIX } } });
  await tx.resource.deleteMany({ where: { title: { startsWith: EVENT_PREFIX } } });
  await tx.glimpse.deleteMany({ where: { event_name: { startsWith: EVENT_PREFIX } } });
  await tx.user.deleteMany({ where: { email: { in: USER_EMAILS } } });
  await tx.spoc.deleteMany({ where: { email: { in: SPOC_EMAILS } } });

  // ---- staff ----
  const staff = (n, name, title, role, phone) =>
    tx.user.create({ data: { email: mail(n), password_hash: hash, name, initials: initials(name), title, role, phone, profile_status: 'APPROVED', is_first_login: false } });
  const superAdmin = await staff(4, 'Nimesh Super Admin', 'Owner', 'SUPER_ADMIN', PHONE_A);
  await staff(5, 'Riya Admin', 'ILC Administrator', 'ADMIN', PHONE_B);

  const spoc = (n, name, phone) =>
    tx.spoc.create({ data: { name, title: 'Relationship Manager', email: mail(n), phone, password_hash: hash, is_first_login: false } });
  const anita = await spoc(6, 'Anita Rao', PHONE_B);
  const karan = await spoc(7, 'Karan Verma', PHONE_C);

  // ---- members ----
  const industry = async (name) => (await tx.industry.findUnique({ where: { name } }))?.id ?? null;
  const member = async (n, p) =>
    tx.user.create({
      data: {
        email: mail(n),
        password_hash: p.temp ? tempHash : hash,
        name: p.name,
        initials: initials(p.name),
        title: p.title,
        organisation: p.org,
        phone: p.phone,
        bio: p.bio ?? null,
        role: 'CEO',
        profile_status: p.status ?? 'APPROVED',
        is_first_login: Boolean(p.temp),
        spoc_id: p.spoc?.id ?? null,
        industry_id: p.industry ? await industry(p.industry) : null,
        membership_start: p.start === undefined ? null : day(p.start),
        membership_end: p.end === undefined ? null : day(p.end),
      },
    });
  const rahul = await member(8, { name: 'Rahul Kapoor', title: 'Managing Director', org: 'Kapoor Steel', phone: PHONE_A, spoc: anita, industry: 'Steel & Metals', start: -100, end: 265, bio: 'Runs a third-generation steel business.' });
  const priya = await member(9, { name: 'Priya Mehta', title: 'Founder & CEO', org: 'Mehta Industries', phone: PHONE_B, spoc: anita, industry: 'Construction & Infrastructure', start: -200, end: 165 });
  const arjun = await member(10, { name: 'Arjun Shah', title: 'Chairman', org: 'Shah Logistics', phone: PHONE_C, spoc: karan, industry: 'Energy', start: -50, end: 315 });
  await member(11, { name: 'Sneha Iyer', title: 'Director', org: 'Iyer Foods', phone: PHONE_A, spoc: anita, status: 'PENDING', temp: true });
  await member(12, { name: 'Vikram Rao', title: 'CEO', org: 'Rao Textiles', phone: PHONE_B, spoc: anita, status: 'SUBMITTED' });
  const meera = await member(13, { name: 'Meera Nair', title: 'CEO', org: 'Nair Pharma', phone: PHONE_C, spoc: anita, start: -345, end: 20 });
  await member(14, { name: 'Dev Expired', title: 'Director', org: 'Expired Ltd', phone: PHONE_A, spoc: karan, start: -366, end: -1 });
  // More of Anita's members, so every part of the SPOC workspace has something to show.
  const kabir = await member(15, { name: 'Kabir Malhotra', title: 'Managing Director', org: 'Malhotra Motors', phone: PHONE_B, spoc: anita, industry: 'Steel & Metals', start: -150, end: 215, bio: 'Second-generation auto components maker.' });
  const ananya = await member(16, { name: 'Ananya Desai', title: 'Founder', org: 'Desai Hospitality', phone: PHONE_C, spoc: anita, start: -363, end: 2 });
  const rohan = await member(17, { name: 'Rohan Gupta', title: 'CEO', org: 'Gupta Fintech', phone: PHONE_A, spoc: anita, start: -120, end: 245 });
  const isha = await member(18, { name: 'Isha Kapoor', title: 'Director', org: 'Kapoor Textiles', phone: PHONE_B, spoc: anita, start: -10, end: 355 });

  // ---- relationship-manager data ----
  await tx.memberOps.createMany({
    data: [
      { user_id: rahul.id, city: 'Mumbai', tier: 'Metro Full', last_touchpoint_date: day(-5), wishlist_captured: true },
      { user_id: priya.id, city: 'Pune', tier: 'Tier 2', last_touchpoint_date: day(-25), wishlist_captured: true, first_intro_made: true },
      { user_id: arjun.id, city: 'Delhi', tier: 'Metro Full', last_touchpoint_date: day(-3) },
      { user_id: meera.id, city: 'Kochi', tier: 'Limited Access', last_touchpoint_date: day(-40), consecutive_missed: 2 },
      { user_id: kabir.id, city: 'Mumbai', tier: 'Metro Full', last_touchpoint_date: day(-2), wishlist_captured: true, first_intro_made: true, video_status: 'Published' },
      { user_id: ananya.id, city: 'Goa', tier: 'Tier 2', last_touchpoint_date: day(-12), wishlist_captured: true, first_intro_made: true, mid_year_checkin_done: true, book_entry_submitted: true, renewal_status: 'In Conversation' },
      { user_id: rohan.id, city: 'Bengaluru', tier: 'Metro Full', last_touchpoint_date: day(-22), wishlist_captured: true, consecutive_missed: 1, article_status: 'In Production' },
      { user_id: isha.id, city: 'Surat', tier: 'Tier 2', last_touchpoint_date: day(-10) },
    ],
  });
  // Year-plan ticks on the older members.
  await tx.memberOps.update({ where: { user_id: rahul.id }, data: { wishlist_captured: true, first_intro_made: true } });
  await tx.memberOps.update({ where: { user_id: priya.id }, data: { mid_year_checkin_done: true } });
  // No birthdays or food here on purpose: those come only from the onboarding form (Sneha, +11, fills it in to test).

  await tx.memberInterest.createMany({
    data: [
      { user_id: rahul.id, tag: 'Golf', tag_key: 'golf', created_by: anita.id },
      { user_id: priya.id, tag: 'F1', tag_key: 'f1', created_by: anita.id },
      { user_id: kabir.id, tag: 'Golf', tag_key: 'golf', created_by: anita.id },
      { user_id: rohan.id, tag: 'Cricket', tag_key: 'cricket', created_by: anita.id },
      { user_id: ananya.id, tag: 'Wine', tag_key: 'wine', created_by: anita.id },
      { user_id: isha.id, tag: 'Art', tag_key: 'art', created_by: anita.id },
    ],
  });
  const note = (who, kind, text, ago) => ({ user_id: who.id, kind, note: text, occurred_on: day(-ago), author_name: anita.name, created_by: anita.id });
  await tx.opsNote.createMany({
    data: [
      note(rahul, 'Call', 'Welcome call done. Interested in speaking at the Summit.', 5),
      note(rahul, 'Meeting', 'Coffee in Lower Parel. Wants an intro to someone in logistics.', 40),
      // Introductions count towards the benefits tracker (the Introduce button writes these notes).
      note(rahul, 'Message', 'Introduced to Kabir Malhotra', 30),
      note(kabir, 'Message', 'Introduced to Rahul Kapoor', 30),
      note(ananya, 'Message', 'Introduced to Priya Mehta', 200),
      note(priya, 'Message', 'Introduced to Ananya Desai', 200),
      note(priya, 'Message', 'Sent the Roundtable agenda on WhatsApp.', 25),
      note(kabir, 'Call', 'Golf day idea: would host at his club.', 2),
      note(ananya, 'Email', 'Shared renewal options. Will decide this week.', 12),
      note(rohan, 'Call', 'Busy with a funding round. Call back after the 15th.', 22),
      note(meera, 'Email', 'No reply to two emails.', 40),
      note(isha, 'Meeting', 'Onboarding meeting. Wishlist to be captured next time.', 10),
    ],
  });
  await tx.opsReminder.createMany({
    data: [
      { user_id: rahul.id, spoc_id: anita.id, remind_on: day(0), text: 'Ask Rahul about the Summit speaking slot' },
      { user_id: ananya.id, spoc_id: anita.id, remind_on: day(0), text: 'Follow up on Ananya renewal' },
      { user_id: isha.id, spoc_id: anita.id, remind_on: day(3), text: 'Capture Isha wishlist' },
    ],
  });
  // The year plan, edited by hand: one done, some coming up, one overdue.
  await tx.opsPlanItem.createMany({
    data: [
      { user_id: rahul.id, due_on: day(-20), text: 'Introduce Rahul to a logistics CEO', done: true, created_by: anita.id },
      { user_id: rahul.id, due_on: day(30), text: 'Confirm Summit speaking slot', created_by: anita.id },
      { user_id: meera.id, due_on: day(-7), text: 'Renewal call with Meera', created_by: anita.id },
      { user_id: isha.id, due_on: day(14), text: 'First introduction for Isha', created_by: anita.id },
    ],
  });

  // ---- events ----
  const ev = async (e) => tx.event.create({ data: { ...e, title: EVENT_PREFIX + e.title, created_by: superAdmin.id } });
  const dinner = await ev({ title: 'Leadership Dinner', image_url: img('1414235077428-338989a2e8c0'), date: day(7), time: clock('19:00'), location: 'The Leela, Mumbai', description: 'A future event. Book it as a member and check the email, bell and WhatsApp.', tags: ['Golf'] });
  const round = await ev({ title: 'Strategy Roundtable', image_url: img('1540575467063-178a50c2df87'), date: day(14), time: clock('10:00'), end_time: clock('12:00'), location: 'Taj Lands End, Mumbai', meetings_enabled: true, meeting_places: ['Lounge', 'Garden'], agenda: [{ start: '10:30', end: '11:00', title: 'Keynote' }, { start: '11:30', end: '11:45', title: 'Panel' }], description: 'Rahul and Priya are booked. Use it to test 15-minute meetings between members. No meetings during the Keynote or the Panel.' });
  const mixer = await ev({ title: 'Welcome Mixer', image_url: img('1515169067868-5387ec356754'), date: day(-5), time: clock('19:00'), location: 'Bandra, Mumbai', description: 'A past event. Rahul attended: he can send photos. Use it for "After an Event".' });
  const delhi = await ev({ title: 'CEO Roundtable Delhi', image_url: img('1505373877841-8d25f7d46678'), date: day(-20), time: clock('18:30'), location: 'The Imperial, New Delhi', description: 'A past event with mixed answers, for "After an Event".' });
  const summit = await ev({ title: 'ET Edge Leadership Summit', image_url: img('1511578314322-379afb476865'), kind: 'ET_EDGE', external_url: 'https://et-edge.com/', date: day(20), time: clock('09:30'), location: 'Jio World Centre, Mumbai', description: 'An ET Edge event. Members say they are interested; the relationship manager follows up.', tags: ['Golf'] });
  const breakfast = await ev({ title: 'Founders Breakfast', image_url: img('1533777857889-4be7c70b33f7'), date: day(1), time: clock('08:30'), location: 'Bengaluru', description: 'Tomorrow. Rahul is booked, so the 9:00 reminder goes to him.' });

  await tx.booking.createMany({
    data: [
      { event_id: round.id, user_id: rahul.id },
      { event_id: round.id, user_id: priya.id },
      { event_id: mixer.id, user_id: rahul.id },
      { event_id: mixer.id, user_id: priya.id },
      { event_id: breakfast.id, user_id: rahul.id },
      { event_id: breakfast.id, user_id: kabir.id },
      { event_id: round.id, user_id: kabir.id },
      { event_id: mixer.id, user_id: kabir.id },
      { event_id: delhi.id, user_id: rahul.id },
      { event_id: delhi.id, user_id: kabir.id },
      { event_id: delhi.id, user_id: rohan.id },
    ],
  });
  await tx.rsvpNo.createMany({
    data: [
      { event_id: mixer.id, user_id: meera.id },
      { event_id: delhi.id, user_id: priya.id },
      { event_id: delhi.id, user_id: ananya.id },
    ],
  });
  await tx.etEdgeInterest.createMany({
    data: [
      { event_id: summit.id, user_id: rahul.id, status: 'NEW' },
      { event_id: summit.id, user_id: rohan.id, status: 'NEW' },
      { event_id: summit.id, user_id: kabir.id, status: 'CONTACTED', handled_by: anita.id },
    ],
  });
  void dinner;

  // ---- Knowledge: resources and Glimpses photos, with pictures ----
  await tx.resource.createMany({
    data: [
      { title: `${EVENT_PREFIX}India's family businesses: the next generation`, description: 'How second-generation leaders are changing the way family firms grow.', category: 'Report', link: 'https://example.com/report', image_url: img('1454165804606-c3d57bc86b40'), tags: ['Leadership'], created_by: superAdmin.id },
      { title: `${EVENT_PREFIX}Five habits of resilient CEOs`, description: 'A short read on decision-making under pressure.', category: 'Article', link: 'https://example.com/article', image_url: img('1556761175-5973dc0f32e7'), created_by: superAdmin.id },
      { title: `${EVENT_PREFIX}Fireside chat: scaling manufacturing`, description: 'Highlights from the Mumbai chapter session.', category: 'Video', link: 'https://example.com/video', image_url: img('1475721027785-f74eccf877e2'), created_by: superAdmin.id },
      { title: `${EVENT_PREFIX}Board governance checklist`, description: 'A one-page guide for founder-led boards.', category: 'Guide', link: 'https://example.com/guide', image_url: img('1460925895917-afdab827c52f'), created_by: superAdmin.id },
    ],
  });
  const glimpse = (id, caption, event, category = 'Events') => ({ photo_url: img(id), caption, event_name: EVENT_PREFIX + event, category, created_by: superAdmin.id });
  await tx.glimpse.createMany({
    data: [
      glimpse('1515169067868-5387ec356754', 'Members meeting over drinks', 'Welcome Mixer'),
      glimpse('1533174072545-7a4b6ad7a6c3', 'The evening in full swing', 'Welcome Mixer'),
      glimpse('1492684223066-81342ee5ff30', 'Lights up at the venue', 'Welcome Mixer'),
      glimpse('1505373877841-8d25f7d46678', 'Opening session', 'CEO Roundtable Delhi'),
      glimpse('1559136555-9303baea8ebd', 'Breakout discussion', 'CEO Roundtable Delhi'),
      glimpse('1528605248644-14dd04022da1', 'Members after the session', 'CEO Roundtable Delhi'),
      glimpse('1587825140708-dfaf72ae4b04', 'The hall before guests arrived', 'Annual Summit 2025', 'Summit'),
      glimpse('1551836022-d5d88e9218df', 'Networking at the Summit', 'Annual Summit 2025', 'Summit'),
    ],
  });

  // ---- chat: Priya has written to Rahul (one unread) ----
  const ago = (min) => new Date(Date.now() - min * 60_000);
  await tx.memberMessage.createMany({
    data: [
      { sender_id: priya.id, recipient_id: rahul.id, message: 'Hi Rahul, good to meet you at the Mixer.', is_read: true, created_at: ago(180) },
      { sender_id: rahul.id, recipient_id: priya.id, message: 'Likewise Priya. Are you coming to the Roundtable?', is_read: true, created_at: ago(170) },
      { sender_id: priya.id, recipient_id: rahul.id, message: 'Yes! Shall we book a meeting there?', is_read: false, created_at: ago(30) },
    ],
  });

  await ensureDesignations(tx, ['Managing Director', 'Founder & CEO', 'Chairman', 'Director', 'CEO']);
}, { timeout: 30_000 });

// Benefits marked by hand (the rest are counted by the portal): Kabir and Ananya have used their Summit pass.
const summit = (await listBenefitTypes()).find((b) => b.name === 'Summit pass');
if (summit) {
  const ids = await prisma.user.findMany({ where: { email: { in: [mail(15), mail(16)] } }, select: { id: true } });
  await prisma.benefitUse.createMany({ data: ids.map((u) => ({ user_id: u.id, benefit_id: summit.id, used_on: day(-40), note: 'Annual Summit' })) });
}

console.log('\nDone. 2 staff, 2 relationship managers, 11 members, 6 "Test:" events, 4 Knowledge items and 8 Glimpses photos were created.');
console.log('Passwords and the step-by-step guide: docs/ILC_My_Test_Plan.md');
await prisma.$disconnect();
