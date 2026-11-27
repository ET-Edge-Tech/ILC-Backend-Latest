// Demo data for manual testing, with dates counted from TODAY.
//
// SAFETY (it used to wipe things people had added while testing):
//   - By default it only REPORTS what it would do. Nothing changes until you add --yes.
//   - It only ever removes demo rows: accounts ending in @ilc-demo.invalid, and the demo events, resources, photos and
//     announcements by their exact demo titles. Your own members, events, content and Super Admin are never touched.
//   - A demo row that someone has EDITED (a poster or photo added, an event changed) is protected. If any are found
//     the script stops and lists them. Add --include-edited only if you really want them replaced.
//   - Your Operations settings are never reset, unless you add --reset-ops-settings.
//
// Run from the backend folder:
//   node scripts/demo-data.mjs                 (look only)
//   node scripts/demo-data.mjs --yes           (create the demo data)
//
// The full guide, with every account and test case, is in docs/ILC_Manual_Test_Guide.md.
import { isProd } from '../src/lib/env.js';
if (isProd) {
  console.error('Refusing to run: this script changes or deletes data and must never run in production.');
  process.exit(1);
}
import bcrypt from 'bcryptjs';
import { prisma } from '../src/lib/db.js';
import { ensureDesignations } from '../src/lib/designations.js';
import { sendSpocDigests } from '../src/features/ops/ops.service.js';
import { todayIST } from '../src/lib/dates.js';

const PASSWORD = 'Demo@2026x'; // every demo account
const TEMP_PASSWORD = 'Temp@2026x'; // Pat Pending only (a brand-new member who must choose a password)
const PHONE = '9136668654'; // the test phone number: every demo person uses it
const DOMAIN = 'ilc-demo.invalid';

// ---- dates: whole days from today (India time) -----------------------------------------------------------------
const base = new Date(`${todayIST()}T00:00:00.000Z`);
const day = (n) => new Date(base.getTime() + n * 86_400_000);
const clock = (hhmm) => new Date(`1970-01-01T${hhmm}:00.000Z`);

const hash = await bcrypt.hash(PASSWORD, 10);
const tempHash = await bcrypt.hash(TEMP_PASSWORD, 10);

// ---- clear the earlier demo data ---------------------------------------------------------------------------------
const EVENT_TITLES = ['Leadership Dinner', 'Strategy Roundtable', 'Annual Summit', 'Welcome Mixer', 'Founders Breakfast'];
const RESOURCE_TITLES = [
  'Building a Resilient Supply Chain',
  'ILC Year in Review',
  'CEO Conversations: Leadership at Scale',
  'Founders on Growth (Podcast)',
  'Board Governance Checklist',
];
const ANNOUNCEMENT_TITLES = ['Welcome to the new ILC portal', 'Annual Summit: save the date', 'Old notice (hidden from members)'];

const flags = new Set(process.argv.slice(2));
const APPLY = flags.has('--yes');

// What exists now that belongs to the demo set, and which of it someone has changed.
const demoUsers = await prisma.user.count({ where: { email: { endsWith: `@${DOMAIN}` } } });
const demoSpocs = await prisma.spoc.count({ where: { email: { endsWith: `@${DOMAIN}` } } });
const demoEvents = await prisma.event.findMany({ where: { title: { in: EVENT_TITLES } }, select: { title: true, image_url: true, created_at: true, updated_at: true } });
const demoResources = await prisma.resource.findMany({ where: { title: { in: RESOURCE_TITLES } }, select: { title: true, image_url: true, file_id: true } });
const demoPhotos = await prisma.glimpse.findMany({ where: { caption: { startsWith: 'Demo photo' } }, select: { caption: true, photo_url: true } });
const demoPeople = await prisma.user.findMany({ where: { email: { endsWith: `@${DOMAIN}` }, photo_url: { not: null } }, select: { name: true } });

const edited = [
  ...demoEvents.filter((e) => e.image_url || e.updated_at.getTime() - e.created_at.getTime() > 2000).map((e) => `event "${e.title}"`),
  ...demoResources.filter((r) => r.image_url || r.file_id).map((r) => `Knowledge item "${r.title}"`),
  ...demoPhotos.filter((g) => !g.photo_url.startsWith('https://picsum.photos/')).map((g) => `photo "${g.caption}"`),
  ...demoPeople.map((u) => `a demo member's profile photo (${u.name})`),
];
const others = {
  members: await prisma.user.count({ where: { role: 'CEO', email: { not: { endsWith: `@${DOMAIN}` } }, profile_status: { not: 'DELETED' } } }),
  events: await prisma.event.count({ where: { title: { notIn: EVENT_TITLES } } }),
};

console.log('Demo data check');
console.log(`  Demo rows that would be replaced: ${demoUsers} members/admins, ${demoSpocs} SPOCs, ${demoEvents.length} events, ${demoResources.length} Knowledge items, ${demoPhotos.length} photos`);
console.log(`  Your own rows that will NOT be touched: ${others.members} members, ${others.events} events (plus everything else that is not demo)`);
if (edited.length) {
  console.log(`  ${edited.length} demo row(s) have been EDITED and are protected:`);
  for (const e of edited) console.log(`    - ${e}`);
}
if (!APPLY) {
  console.log('\nNothing was changed. Add --yes to create the demo data.');
  await prisma.$disconnect();
  process.exit(0);
}
if (edited.length && !flags.has('--include-edited')) {
  console.log('\nStopped: nothing was changed, so your edits are safe. Add --include-edited to replace them anyway.');
  await prisma.$disconnect();
  process.exit(1);
}

// ---- clear the earlier demo data (demo rows only) ---------------------------------------------------------------
await prisma.user.deleteMany({ where: { email: { endsWith: `@${DOMAIN}` } } });
await prisma.spoc.deleteMany({ where: { email: { endsWith: `@${DOMAIN}` } } });
await prisma.event.deleteMany({ where: { title: { in: EVENT_TITLES } } });
await prisma.resource.deleteMany({ where: { title: { in: RESOURCE_TITLES } } });
await prisma.announcement.deleteMany({ where: { title: { in: ANNOUNCEMENT_TITLES } } });
await prisma.glimpse.deleteMany({ where: { caption: { startsWith: 'Demo photo' } } });
// Your Operations settings stay as they are, unless you ask for them to be reset.
await prisma.systemSettings.upsert({
  where: { id: true },
  create: { id: true },
  update: flags.has('--reset-ops-settings') ? { ops_rules: null, bulk_upload_hold_emails: true } : {},
});

// ---- people ---------------------------------------------------------------------------------------------------------
const initials = (name) => name.split(' ').map((p) => p[0]).join('').slice(0, 2).toUpperCase();

const spocs = {};
for (const [key, name] of [['edelbert', 'Edelbert Taites'], ['ananya', 'Ananya Rao'], ['karan', 'Karan Verma']]) {
  spocs[key] = await prisma.spoc.create({
    data: { name, title: 'Relationship Manager', email: `${key}@${DOMAIN}`, phone: PHONE, password_hash: hash, is_first_login: false },
  });
}

const admin = await prisma.user.create({
  data: { email: `admin@${DOMAIN}`, password_hash: hash, name: 'Aisha Admin', initials: 'AA', title: 'ILC Administrator', role: 'ADMIN', profile_status: 'APPROVED', is_first_login: false, phone: PHONE },
});

// A member: p = { key, name, org, title, spoc, start, end, status, ... }
async function member(p) {
  return prisma.user.create({
    data: {
      email: `${p.key}@${DOMAIN}`,
      password_hash: p.temp ? tempHash : hash,
      name: p.name,
      initials: initials(p.name),
      title: p.title,
      organisation: p.org,
      phone: PHONE,
      bio: p.bio ?? null,
      role: 'CEO',
      profile_status: p.status ?? 'APPROVED',
      is_first_login: p.temp ?? false,
      spoc_id: p.spoc ? spocs[p.spoc].id : null,
      membership_start: p.start === undefined ? null : day(p.start),
      membership_end: p.end === undefined ? null : day(p.end),
      form_data: p.form_data ?? undefined,
    },
  });
}

const u = {};
const roster = [
  // Edelbert's members
  { key: 'arjun', name: 'Arjun Mehta', org: 'Meridian Steel', title: 'Managing Director', spoc: 'edelbert', start: -305, end: 60, bio: 'Third-generation steel manufacturer.' },
  { key: 'kavita', name: 'Kavita Rao', org: 'Northbridge Analytics', title: 'Founder & CEO', spoc: 'edelbert', start: -40, end: 325, bio: 'Builds analytics products for banks.' },
  { key: 'sanjay', name: 'Sanjay Iyer', org: 'Iyer Precision', title: 'Chairman', spoc: 'edelbert', start: -100, end: 265 },
  { key: 'neha', name: 'Neha Kapoor', org: 'Kapoor Retail', title: 'CEO', spoc: 'edelbert', start: -80, end: 285 },
  { key: 'vikram', name: 'Vikram Singh', org: 'Singh Infrastructure', title: 'Founder', spoc: 'edelbert', start: -10, end: 355 },
  { key: 'wanda', name: 'Wanda Waiting', org: 'Waiting Co', title: 'Founder', spoc: 'edelbert', status: 'SUBMITTED' },
  { key: 'pat', name: 'Pat Pending', org: 'Pending Industries', title: 'Managing Director', spoc: 'edelbert', status: 'PENDING', temp: true },
  // Ananya's members
  { key: 'priya', name: 'Priya Desai', org: 'Desai Pharmaceuticals', title: 'Executive Director', spoc: 'ananya', start: -180, end: 185 },
  { key: 'rohit', name: 'Rohit Sharma', org: 'Sharma Logistics', title: 'Managing Director', spoc: 'ananya', start: -360, end: 5 },
  { key: 'meera', name: 'Meera Nair', org: 'Nair Textiles', title: 'CEO', spoc: 'ananya', start: -345, end: 20 },
  { key: 'divya', name: 'Divya Menon', org: 'Menon Realty', title: 'Chairperson', spoc: 'ananya', start: -250, end: 115 },
  { key: 'eddie', name: 'Eddie Expired', org: 'Expired Ltd', title: 'Director', spoc: 'ananya', start: -366, end: -1 },
  { key: 'dina', name: 'Dina Draft', org: 'Draft Dynamics', title: 'Co-Founder', spoc: 'ananya', status: 'PENDING' },
  {
    key: 'larry', name: 'Larry Local', org: 'Local Ventures', title: 'Partner', spoc: 'ananya', start: -60, end: 305,
    form_data: { 50: 'Larry Local', 64: 'Local Ventures', 80: 'Partner', 81: 'Kolkata', 99: `larry@${DOMAIN}`, 100: PHONE, 62: '1979-05-20' },
  },
  // No relationship manager
  { key: 'uma', name: 'Uma Unassigned', org: 'Unassigned Group', title: 'President', start: -50, end: 315 },
  // Switched off by an Admin (cannot sign in)
  { key: 'gone', name: 'Gone Guy', org: 'Gone Corp', title: 'Director', spoc: 'edelbert', status: 'DELETED', start: -200, end: 165 },
];
for (const p of roster) u[p.key] = await member(p);

// ---- Operations: what each relationship manager has tracked --------------------------------------------------
const ops = (key, o) => prisma.memberOps.create({ data: { user_id: u[key].id, ...o } });
await ops('arjun', { city: 'Mumbai', tier: 'Metro Full', last_touchpoint_date: day(-40), consecutive_missed: 1, article_status: 'Scheduled', wishlist_captured: true, first_intro_made: true, mid_year_checkin_done: true });
await ops('kavita', { city: 'Bengaluru', tier: 'Metro Full', last_touchpoint_date: day(-5), video_status: 'Scheduled', wishlist_captured: true });
await ops('sanjay', { city: 'Pune', tier: 'Tier 2', last_touchpoint_date: day(-10), wishlist_captured: true });
await ops('neha', { city: 'Delhi', tier: 'Limited Access', last_touchpoint_date: day(-25), consecutive_missed: 2, wishlist_captured: true });
await ops('priya', { city: 'Mumbai', tier: 'Metro Full', last_touchpoint_date: day(-8), wishlist_captured: true, first_intro_made: true });
await ops('rohit', { city: 'Chennai', tier: 'Tier 2', last_touchpoint_date: day(-15), renewal_status: 'In Conversation', wishlist_captured: true, first_intro_made: true });
await ops('meera', { city: 'Hyderabad', tier: 'Tier 2', last_touchpoint_date: day(-12), video_status: 'Published', article_status: 'Published', wishlist_captured: true, first_intro_made: true, mid_year_checkin_done: true, book_entry_submitted: true });
await ops('divya', { city: 'Jaipur', tier: 'Tier 2', last_touchpoint_date: day(-45), wishlist_captured: true, first_intro_made: true, mid_year_checkin_done: true });

await prisma.opsNote.createMany({
  data: [
    { user_id: u.arjun.id, kind: 'Call', note: 'Spoke about the Coffee Table Book. He will send the photo shortlist next week.', occurred_on: day(-40), author_name: 'Edelbert Taites', created_by: spocs.edelbert.id },
    { user_id: u.arjun.id, kind: 'Meeting', note: 'Met at the Welcome Mixer. Interested in a speaking slot at the Summit.', occurred_on: day(-55), author_name: 'Edelbert Taites', created_by: spocs.edelbert.id },
    { user_id: u.divya.id, kind: 'Email', note: 'Sent the Summit invitation. No reply yet.', occurred_on: day(-45), author_name: 'Ananya Rao', created_by: spocs.ananya.id },
  ],
});

// ---- Onboarding form: a saved draft for Dina --------------------------------------------------------------------
await prisma.gfDraftProgress.create({
  data: { user_id: u.dina.id, completed_step: 1, values: { 50: 'Dina Draft', 64: 'Draft Dynamics', 80: 'Co-Founder', 81: 'Ahmedabad' } },
});

// ---- Events and bookings ------------------------------------------------------------------------------------
const ev = {};
for (const e of [
  { title: 'Leadership Dinner', date: day(10), time: clock('18:30'), location: 'Taj Mahal Palace, Mumbai', description: 'An evening with ten fellow CEOs. Used to test attendees (Admin only) and calendar buttons.' },
  { title: 'Strategy Roundtable', date: day(25), time: clock('10:00'), location: 'The Leela, New Delhi', end_time: clock('12:00'), meetings_enabled: true, meeting_places: ['Lounge', 'Garden'], description: 'A closed-door session. Say Yes in the portal, then book 15-minute meetings with other members.' },
  { title: 'Annual Summit', date: day(60), time: null, location: 'Goa', description: 'Our flagship two-day summit. No start time (all-day event).' },
  { title: 'Welcome Mixer', date: day(-20), time: clock('19:00'), location: 'Mumbai', description: 'A past event, so it shows under "Past".' },
  { title: 'Founders Breakfast', date: day(1), time: clock('08:30'), location: 'Bengaluru', description: 'Tomorrow. Kavita is confirmed, so the 9:00 reminder email goes to her.' },
]) ev[e.title] = await prisma.event.create({ data: { ...e, created_by: admin.id } });

const book = (event, key, status = 'CONFIRMED', ago = 0) =>
  prisma.booking.create({ data: { event_id: ev[event].id, user_id: u[key].id, status, booked_at: new Date(Date.now() - ago * 3_600_000) } });
await book('Leadership Dinner', 'arjun', 'CONFIRMED', 5);
await book('Leadership Dinner', 'kavita', 'CONFIRMED', 4);
await book('Leadership Dinner', 'sanjay', 'CONFIRMED', 3);
await book('Leadership Dinner', 'neha', 'CONFIRMED', 2);
await prisma.rsvpNo.create({ data: { event_id: ev['Leadership Dinner'].id, user_id: u.priya.id } });
await book('Welcome Mixer', 'kavita');
await book('Welcome Mixer', 'priya');
await book('Founders Breakfast', 'kavita');

// ---- Knowledge, photos, announcements -------------------------------------------------------------------------------
await prisma.resource.createMany({
  data: [
    { title: 'Building a Resilient Supply Chain', category: 'Article', description: 'Five lessons from CEOs who rebuilt their supply chains after the pandemic.', link: 'https://example.com/articles/resilient-supply-chain' },
    { title: 'ILC Year in Review', category: 'Report', description: 'What the council did, learned and achieved this year.', file_url: 'https://example.com/files/ilc-year-in-review.pdf' },
    { title: 'CEO Conversations: Leadership at Scale', category: 'Video', description: 'Plays inside the page (the first YouTube link becomes the featured video).', link: 'https://www.youtube.com/watch?v=jNQXAC9IVRw' },
    { title: 'Founders on Growth (Podcast)', category: 'Podcast', description: 'Three founders on the year they doubled their company.', link: 'https://example.com/podcast/founders-on-growth' },
    { title: 'Board Governance Checklist', category: 'Report', description: 'A one-page checklist for your next board meeting.', file_url: 'https://example.com/files/board-governance.pdf', link: 'https://example.com/governance' },
  ],
});

const photo = (n, caption, category, event_name) => ({
  photo_url: `https://picsum.photos/seed/ilcdemo${n}/800/800`,
  caption: `Demo photo: ${caption}`,
  category,
  event_name,
});
const glimpses = [];
for (const g of [
  photo(1, 'Opening keynote', 'Annual Summit', 'Annual Summit'),
  photo(2, 'Panel on growth', 'Annual Summit', 'Annual Summit'),
  photo(3, 'Table for twelve', 'Dinners', 'Leadership Dinner'),
  photo(4, 'After the toast', 'Dinners', 'Leadership Dinner'),
  photo(5, 'New members meet', 'General', 'Welcome Mixer'),
  photo(6, 'Group photo', 'General', null),
]) glimpses.push(await prisma.glimpse.create({ data: { ...g, created_by: admin.id } }));
await prisma.glimpseBookmark.createMany({ data: [{ user_id: u.kavita.id, glimpse_id: glimpses[0].id }, { user_id: u.kavita.id, glimpse_id: glimpses[2].id }] });

await prisma.announcement.createMany({
  data: [
    { title: 'Welcome to the new ILC portal', content: 'We have launched the new member portal. Explore events, the Council and Knowledge, and tell your relationship manager what you think.', type: 'General', created_by: admin.id },
    { title: 'Annual Summit: save the date', content: 'The Annual Summit is in Goa. Details and booking open soon.', type: 'Event', created_by: admin.id },
    { title: 'Old notice (hidden from members)', content: 'This announcement was removed (soft-deleted), so nobody should see it in the portal. It only exists in the database.', type: 'General', is_active: false, created_by: admin.id },
  ],
});

// ---- Chat: Kavita has 3 unread messages ----------------------------------------------------------------------------
const ago = (min) => new Date(Date.now() - min * 60_000);
await prisma.memberMessage.createMany({
  data: [
    { sender_id: u.arjun.id, recipient_id: u.kavita.id, message: 'Hi Kavita, great to meet you at the Mixer.', is_read: true, created_at: ago(300) },
    { sender_id: u.kavita.id, recipient_id: u.arjun.id, message: 'Likewise Arjun! Are you coming to the Leadership Dinner?', is_read: true, created_at: ago(290) },
    { sender_id: u.arjun.id, recipient_id: u.kavita.id, message: 'Yes, I have a seat. Shall we sit together?', is_read: false, created_at: ago(120) },
    { sender_id: u.arjun.id, recipient_id: u.kavita.id, message: 'Also, I would like to hear about your analytics work.', is_read: false, created_at: ago(119) },
    { sender_id: u.sanjay.id, recipient_id: u.kavita.id, message: 'Kavita, can I introduce you to a client in Pune?', is_read: false, created_at: ago(60) },
  ],
});

// ---- Bell notifications ------------------------------------------------------------------------------------------------
await prisma.notification.createMany({
  data: [
    { user_id: u.kavita.id, title: 'Welcome to ILC', message: 'Your account is ready. Explore the portal.', type: 'welcome' },
    { user_id: u.kavita.id, title: 'Spot confirmed', message: 'You are confirmed for Founders Breakfast.', type: 'event' },
    { user_id: u.priya.id, title: 'Your relationship manager', message: 'Ananya Rao is now your relationship manager.', type: 'spoc' },
  ],
});
await prisma.notification.create({ data: { spoc_id: spocs.edelbert.id, title: 'New member assigned', message: 'Vikram Singh was assigned to you.', type: 'spoc' } });

// ---- Designation list and the daily bell notice for each SPOC ----------------------------------------------------
await ensureDesignations(prisma, roster.map((p) => p.title));
const digests = await sendSpocDigests();

console.log(`Demo data ready (dates counted from ${todayIST()}).`);
console.log(`  ${Object.keys(spocs).length} SPOCs, 1 Admin, ${roster.length} members, ${EVENT_TITLES.length} events, ${RESOURCE_TITLES.length} resources, ${glimpses.length} photos, ${ANNOUNCEMENT_TITLES.length} announcements`);
console.log(`  SPOC digests sent: ${digests.sent}`);
console.log(`  Password for every demo account: ${PASSWORD}   (Pat Pending: ${TEMP_PASSWORD})`);
await prisma.$disconnect();
