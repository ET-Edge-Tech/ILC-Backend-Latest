// Clears the LOCAL portal and fills it with a complete, realistic set of test data on the owner's work email
// (nimesh.gujari+N@timesgroup.com). The login guide that goes with it: docs/ILC_Test_Logins.md.
//
// SAFETY
//   - Never runs in production.
//   - KEEPS: the owner's Super Admin login (rxckxng@gmail.com), the industries list, Ops Settings and the benefits list.
//   - DELETES everything else in the local database: every other account and SPOC, events, bookings, meetings, chat,
//     notes, notifications, Knowledge, Glimpses, magazines, news (read again from the feed afterwards), the activity log
//     and the stored files of those (from the development file store too).
//   - Creating these accounts sends NO emails and NO WhatsApp messages.
//
// Run from the backend folder:
//   node scripts/demo-reset.mjs          (look only)
//   node scripts/demo-reset.mjs --yes    (clear and refill)
import { isProd, env } from '../src/lib/env.js';
if (isProd) {
  console.error('Refusing to run: this script must never run in production.');
  process.exit(1);
}
import crypto from 'node:crypto';
import { spawnSync } from 'node:child_process';
import bcrypt from 'bcryptjs';
import { PDFDocument, StandardFonts, rgb } from 'pdf-lib';
import { DeleteObjectCommand, PutObjectCommand } from '@aws-sdk/client-s3';
import { prisma } from '../src/lib/db.js';
import { todayIST } from '../src/lib/dates.js';
import { ensureDesignations } from '../src/lib/designations.js';
import { KEY_PREFIX, keyFromPublicUrl, s3Client } from '../src/lib/s3.js';
import { listBenefitTypes } from '../src/features/ops/ops.benefits.js';

const KEEP_EMAIL = 'rxckxng@gmail.com'; // the owner's Super Admin: never touched
const PASSWORD = 'IlcTest@2026!';
const TEMP_PASSWORD = 'IlcTemp@2026!'; // +6 only: a brand-new member who must choose a password
const PHONE_A = '9136668654';
const PHONE_B = '8468942811';
const PHONE_C = '8104308101';
const mail = (n) => `nimesh.gujari+${n}@timesgroup.com`;
const img = (id, w = 1200) => `https://images.unsplash.com/photo-${id}?w=${w}&q=80`;

const base = new Date(`${todayIST()}T00:00:00.000Z`);
const day = (n) => new Date(base.getTime() + n * 86_400_000);
const clock = (hhmm) => new Date(`1970-01-01T${hhmm}:00.000Z`);
const istMoment = (dayOffset, hhmm) => new Date(day(dayOffset).getTime() + (Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3))) * 60_000 - 5.5 * 3_600_000);
const initials = (name) => name.split(' ').map((p) => p[0]).join('').slice(0, 2).toUpperCase();

// ---- look first -------------------------------------------------------------------------------------------------
const keep = await prisma.user.findUnique({ where: { email: KEEP_EMAIL }, select: { id: true, role: true } });
if (!keep || keep.role !== 'SUPER_ADMIN') {
  console.error(`Stopped: the Super Admin ${KEEP_EMAIL} was not found. Nothing was changed.`);
  process.exit(1);
}
const counts = {
  accounts: await prisma.user.count({ where: { NOT: { id: keep.id } } }),
  spocs: await prisma.spoc.count(),
  events: await prisma.event.count(),
  news: await prisma.newsArticle.count(),
  files: await prisma.fileUpload.count(),
};
console.log('Clear and refill the LOCAL portal');
console.log(`  Kept: ${KEEP_EMAIL} (Super Admin), industries, Ops Settings, the benefits list.`);
console.log(`  Would delete: ${counts.accounts} other accounts, ${counts.spocs} SPOCs, ${counts.events} events, ${counts.news} news articles, ${counts.files} stored files, and everything linked to them.`);
if (!process.argv.includes('--yes')) {
  console.log('\nNothing was changed. Add --yes to clear and refill.');
  await prisma.$disconnect();
  process.exit(0);
}

// ---- 1. remove stored files of the old data (development file store) -----------------------------------------------
const useS3 = env.STORAGE_DRIVER === 's3';
async function removeKey(key) {
  if (!useS3 || !key?.startsWith(KEY_PREFIX)) return;
  try {
    await s3Client.send(new DeleteObjectCommand({ Bucket: env.AWS_S3_BUCKET, Key: key }));
  } catch {
    /* already gone */
  }
}
const oldKeys = new Set((await prisma.fileUpload.findMany({ select: { key: true } })).map((f) => f.key));
for (const row of [...(await prisma.user.findMany({ where: { NOT: { id: keep.id } }, select: { photo_url: true } })), ...(await prisma.spoc.findMany({ select: { photo_url: true } }))]) {
  const k = row.photo_url && keyFromPublicUrl(row.photo_url);
  if (k) oldKeys.add(k);
}
for (const k of oldKeys) await removeKey(k);
console.log(`\nRemoved ${oldKeys.size} old stored files.`);

// ---- 2. clear the database (one transaction) --------------------------------------------------------------------
await prisma.$transaction(
  async (tx) => {
    for (const m of [
      'meetingSlot', 'meeting', 'booking', 'rsvpNo', 'etEdgeInterest', 'eventPhoto', 'glimpseBookmark', 'glimpse', 'event',
      'memberMessage', 'notification', 'announcement', 'resource', 'magazineProgress', 'magazine', 'newsComment', 'newsSave',
      'newsArticle', 'opsNote', 'opsReminder', 'opsPlanItem', 'benefitUse', 'memberInterest', 'memberOps', 'memberFacts',
      'opsSignalResolution', 'spocTaskState', 'gfDraftProgress', 'wpBridgeSession', 'passwordReset', 'loginChallenge',
      'tokenBlacklist', 'whatsappSend', 'auditLog', 'fileUpload', 'designation',
    ]) {
      await tx[m].deleteMany({});
    }
    await tx.user.deleteMany({ where: { NOT: { id: keep.id } } });
    await tx.spoc.deleteMany({});
    await tx.systemSettings.updateMany({ data: { news_synced_at: null } }); // the news is read again in full
  },
  { timeout: 120_000 },
);
console.log('Cleared the database (your Super Admin, industries and settings kept).');

// ---- 3. pictures, the magazine PDF and two member photos ---------------------------------------------------------
async function fetchBytes(url) {
  const res = await fetch(url, { signal: AbortSignal.timeout(30_000) });
  if (!res.ok) throw new Error(`Could not download a picture (${res.status})`);
  return Buffer.from(await res.arrayBuffer());
}
async function store(folder, ext, bytes, contentType) {
  const key = `${KEY_PREFIX}${folder}/${crypto.randomUUID()}.${ext}`;
  if (useS3) await s3Client.send(new PutObjectCommand({ Bucket: env.AWS_S3_BUCKET, Key: key, Body: bytes, ContentType: contentType, ContentLength: bytes.length }));
  return key;
}

// An 8-page issue of the ILC magazine, made here (original text; pictures from free stock photos).
async function buildMagazine() {
  const doc = await PDFDocument.create();
  const serif = await doc.embedFont(StandardFonts.TimesRoman);
  const serifBold = await doc.embedFont(StandardFonts.TimesRomanBold);
  const sans = await doc.embedFont(StandardFonts.Helvetica);
  const sansBold = await doc.embedFont(StandardFonts.HelveticaBold);
  const PURPLE = rgb(0.21, 0.05, 0.29);
  const GOLD = rgb(0.93, 0.64, 0);
  const W = 595;
  const H = 842;
  const picture = async (id) => {
    try {
      return await doc.embedJpg(await fetchBytes(`https://images.unsplash.com/photo-${id}?w=1000&q=75&fm=jpg`));
    } catch {
      return null;
    }
  };
  const wrap = (text, font, size, width) => {
    const lines = [];
    for (const para of text.split('\n')) {
      let line = '';
      for (const word of para.split(' ')) {
        const t = line ? `${line} ${word}` : word;
        if (font.widthOfTextAtSize(t, size) > width) {
          lines.push(line);
          line = word;
        } else line = t;
      }
      lines.push(line, '');
    }
    return lines;
  };
  const page = (n) => {
    const p = doc.addPage([W, H]);
    p.drawRectangle({ x: 0, y: H - 6, width: W, height: 6, color: GOLD });
    p.drawText('ILC QUARTERLY  ·  WINTER 2026', { x: 40, y: H - 30, size: 8, font: sansBold, color: PURPLE });
    p.drawText(String(n), { x: W - 50, y: 24, size: 9, font: sans, color: rgb(0.4, 0.4, 0.4) });
    return p;
  };
  const article = async (n, kicker, title, body, picId) => {
    const p = page(n);
    p.drawText(kicker.toUpperCase(), { x: 40, y: H - 70, size: 9, font: sansBold, color: GOLD });
    let y = H - 105;
    for (const l of wrap(title, serifBold, 26, W - 80)) {
      if (!l) continue;
      p.drawText(l, { x: 40, y, size: 26, font: serifBold, color: PURPLE });
      y -= 30;
    }
    const pic = picId ? await picture(picId) : null;
    if (pic) {
      const h = (pic.height / pic.width) * (W - 80);
      p.drawImage(pic, { x: 40, y: y - Math.min(h, 230) - 6, width: W - 80, height: Math.min(h, 230) });
      y -= Math.min(h, 230) + 24;
    }
    for (const l of wrap(body, serif, 11.5, W - 80)) {
      if (y < 50) break;
      if (l) p.drawText(l, { x: 40, y, size: 11.5, font: serif, color: rgb(0.15, 0.15, 0.15) });
      y -= l ? 16 : 8;
    }
  };

  // Cover
  const cover = doc.addPage([W, H]);
  cover.drawRectangle({ x: 0, y: 0, width: W, height: H, color: PURPLE });
  const coverPic = await picture('1507679799987-c73779587ccf');
  if (coverPic) cover.drawImage(coverPic, { x: 0, y: 160, width: W, height: 520 });
  cover.drawRectangle({ x: 0, y: 690, width: W, height: 152, color: PURPLE });
  cover.drawText('ILC QUARTERLY', { x: 40, y: 770, size: 44, font: serifBold, color: rgb(1, 1, 1) });
  cover.drawText('INDIA LEADERSHIP COUNCIL  ·  WINTER 2026', { x: 42, y: 742, size: 10, font: sansBold, color: GOLD });
  cover.drawText('India Inc. 2030', { x: 40, y: 110, size: 30, font: serifBold, color: rgb(1, 1, 1) });
  cover.drawText('What 40 CEOs told us about the next five years', { x: 40, y: 86, size: 13, font: serif, color: GOLD });
  cover.drawText('Also inside: AI in the boardroom  ·  The Annual Summit in pictures  ·  Member spotlight', { x: 40, y: 50, size: 9.5, font: sans, color: rgb(1, 1, 1) });

  // Contents
  const toc = page(2);
  toc.drawText('In this issue', { x: 40, y: H - 90, size: 28, font: serifBold, color: PURPLE });
  [
    ['3', "From the editor's desk"],
    ['4', 'India Inc. 2030: the CEO outlook'],
    ['5', 'In conversation: building for the long term'],
    ['6', 'AI in the boardroom: five questions to ask'],
    ['7', 'The Annual Summit 2026 in pictures'],
    ['8', 'Member spotlight and what is coming up'],
  ].forEach(([n, t], i) => {
    toc.drawText(n, { x: 40, y: H - 150 - i * 34, size: 20, font: serifBold, color: GOLD });
    toc.drawText(t, { x: 80, y: H - 147 - i * 34, size: 14, font: serif, color: rgb(0.15, 0.15, 0.15) });
  });

  await article(3, "From the editor's desk", 'A year of conversations that mattered', "Dear members,\nThis has been the busiest year in the Council's history. Over twelve months we met in Mumbai, Delhi and Bengaluru, hosted our largest Annual Summit, and made more than two hundred introductions between members.\nIn this issue we share what forty of you told us about the next five years, a candid conversation on building companies that last, and a practical guide to bringing AI into the boardroom.\nThank you for the time, ideas and generosity you bring to every gathering. We look forward to seeing you at the Leadership Dinner and on the course at our Golf Day.\nWarm regards,\nThe ILC team", null);
  await article(4, 'Cover story', 'India Inc. 2030: the CEO outlook', "We asked forty member CEOs where they expect growth, risk and opportunity between now and 2030. Three themes stood out.\nFirst, manufacturing confidence is back. Two thirds plan to expand capacity in India, and almost half expect exports to grow faster than the domestic market.\nSecond, talent is the constraint everyone names. Leaders are investing earlier in skilling, and in keeping senior people through ownership and purpose rather than pay alone.\nThird, technology spending is shifting from pilots to scale. Members expect AI to change how decisions are made, not only how work is done, and are asking their boards for clearer guardrails.\nThe full survey results are in the Knowledge section of the portal.", '1460925895917-afdab827c52f');
  await article(5, 'In conversation', 'Building for the long term', 'In a wide-ranging conversation at our Strategy Roundtable, members discussed what it takes to build a company that outlasts its founders.\n"The decisions that matter most are the ones you make when nothing is urgent," said one member. Others spoke about succession planning starting a decade early, about boards that challenge rather than approve, and about the discipline of saying no to good opportunities.\nThe group agreed on one simple habit: an annual day away from operations, spent only on the next ten years.', '1542744173-8e7e53415bb0');
  await article(6, 'Technology', 'AI in the boardroom: five questions to ask', '1. Which decisions will AI inform, and which must stay with people?\n2. What data are we allowed to use, and who checks it?\n3. How will we know if a model is wrong, and how quickly?\n4. What does our customer expect us to disclose?\n5. Who on the board owns this topic, and how often do we review it?\nOur Fireside Chat in Bengaluru will take these questions further with leaders who have already scaled AI across large organisations.', '1677442136019-21780ecad995');
  await article(7, 'Gallery', 'The Annual Summit 2026 in pictures', 'More than three hundred leaders joined us in Mumbai for a day of keynotes, panels and conversations. Highlights included a session on India\'s manufacturing future, a candid panel on family businesses, and an evening of music and networking.\nMore photographs from the day are in the Glimpses section of the portal.', '1505373877841-8d25f7d46678');
  await article(8, 'Member spotlight', 'Three questions for a member', 'What is the best advice you received early in your career?\n"Hire people who disagree with you, and then listen to them."\nWhat are you reading?\n"Histories of companies that no longer exist. They teach more than success stories."\nWhat do you value most about the Council?\n"The honesty. Nobody here is selling anything."\nComing up: the ILC Leadership Dinner, the Strategy Roundtable, our Fireside Chat in Bengaluru and the ILC Golf Day. Book your place in the Events section of the portal.', '1515169067868-5387ec356754');
  return Buffer.from(await doc.save());
}

let magazineKey = null;
let magazineSize = 0;
const photoKeys = [];
try {
  const pdf = await buildMagazine();
  magazineKey = await store('files', 'pdf', pdf, 'application/pdf');
  magazineSize = pdf.length;
  for (const id of ['1515169067868-5387ec356754', '1528605248644-14dd04022da1']) {
    const bytes = await fetchBytes(`https://images.unsplash.com/photo-${id}?w=1400&q=80&fm=jpg`);
    photoKeys.push({ key: await store('pending', 'jpg', bytes, 'image/jpeg'), size: bytes.length });
  }
  console.log(`Made the magazine (${Math.round(magazineSize / 1024)} KB) and two member photos${useS3 ? ', stored in the development file store' : ''}.`);
} catch (err) {
  console.warn(`Magazine or member photos skipped: ${err.message}`);
}

// ---- 4. accounts and everything else (one transaction) -------------------------------------------------------------
const hash = await bcrypt.hash(PASSWORD, 12);
const tempHash = await bcrypt.hash(TEMP_PASSWORD, 12);

await prisma.$transaction(
  async (tx) => {
    const industry = async (name) => (await tx.industry.findUnique({ where: { name } }))?.id ?? null;

    // Staff
    const admin = await tx.user.create({ data: { email: mail(1), password_hash: hash, name: 'Aarav Mehta', initials: 'AM', title: 'ILC Operations Head', role: 'ADMIN', phone: PHONE_A, profile_status: 'APPROVED', is_first_login: false } });
    const spoc = (n, name, phone) => tx.spoc.create({ data: { name, title: 'Relationship Manager', email: mail(n), phone, password_hash: hash, is_first_login: false } });
    const ananya = await spoc(2, 'Ananya Iyer', PHONE_B);
    const kabir = await spoc(3, 'Kabir Malhotra', PHONE_C);

    // Members (CEOs)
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
          linkedin_url: p.linkedin ?? null,
          role: 'CEO',
          profile_status: p.status ?? 'APPROVED',
          is_first_login: Boolean(p.temp),
          spoc_id: p.spoc?.id ?? null,
          industry_id: p.industry ? await industry(p.industry) : null,
          membership_start: p.start === undefined ? null : day(p.start),
          membership_end: p.end === undefined ? null : day(p.end),
        },
      });
    const rohan = await member(4, { name: 'Rohan Kapoor', title: 'Managing Director', org: 'Kapoor Steel & Alloys', phone: PHONE_A, spoc: ananya, industry: 'Steel & Metals', start: -120, end: 245, bio: 'Leads a third-generation steel business with plants in Maharashtra and Gujarat. Passionate about green steel and golf.' });
    const meera = await member(5, { name: 'Meera Shah', title: 'Founder & CEO', org: 'Shah Hospitality Group', phone: PHONE_B, spoc: ananya, industry: 'Travel & Leisure', start: -210, end: 155, bio: 'Built a group of boutique hotels across Goa, Udaipur and the Himalayas.' });
    await member(6, { name: 'Vikram Rao', title: 'Chief Executive Officer', org: 'Rao Precision Engineering', phone: PHONE_C, spoc: ananya, status: 'PENDING', temp: true });
    await member(7, { name: 'Neha Desai', title: 'Managing Director', org: 'Desai Pharmaceuticals', phone: PHONE_A, spoc: ananya, industry: 'Pharma', status: 'SUBMITTED' });
    const arjun = await member(8, { name: 'Arjun Nair', title: 'Chairman', org: 'Nair Logistics', phone: PHONE_B, spoc: ananya, industry: 'Logistics', start: -345, end: 20, bio: 'Runs one of South India\'s largest cold-chain networks.' });
    const priya = await member(9, { name: 'Priya Menon', title: 'Founder & CEO', org: 'Menon Foods', phone: PHONE_C, spoc: ananya, industry: 'FMCG', start: -335, end: 30, bio: 'Founded a packaged-foods brand now sold in 4,000 stores.' });
    const siddharth = await member(10, { name: 'Siddharth Jain', title: 'Chief Executive Officer', org: 'Jain Infra Projects', phone: PHONE_A, spoc: kabir, industry: 'Construction & Infrastructure', start: -60, end: 305, bio: 'Builds highways and metro corridors across North India.' });
    await member(11, { name: 'Kavya Reddy', title: 'Director', org: 'Reddy Textiles', phone: PHONE_B, spoc: kabir, industry: 'Manufacturing', start: -380, end: -15 });

    // Relationship-manager data
    await tx.memberOps.createMany({
      data: [
        { user_id: rohan.id, city: 'Mumbai', tier: 'Metro Full', last_touchpoint_date: day(-4), wishlist_captured: true, first_intro_made: true, video_status: 'Scheduled' },
        { user_id: meera.id, city: 'Goa', tier: 'Tier 2', last_touchpoint_date: day(-24), wishlist_captured: true, first_intro_made: true, mid_year_checkin_done: true, video_status: 'Published' },
        { user_id: arjun.id, city: 'Kochi', tier: 'Limited Access', last_touchpoint_date: day(-40), consecutive_missed: 2 },
        { user_id: priya.id, city: 'Bengaluru', tier: 'Metro Full', last_touchpoint_date: day(-9), wishlist_captured: true, first_intro_made: true, mid_year_checkin_done: true, book_entry_submitted: true, renewal_status: 'In Conversation', video_status: 'Published', article_status: 'In Production' },
        { user_id: siddharth.id, city: 'New Delhi', tier: 'Metro Full', last_touchpoint_date: day(-3), wishlist_captured: true },
      ],
    });
    await tx.memberInterest.createMany({
      data: [
        { user_id: rohan.id, tag: 'Golf', tag_key: 'golf', created_by: ananya.id },
        { user_id: rohan.id, tag: 'Sustainability', tag_key: 'sustainability', created_by: ananya.id },
        { user_id: meera.id, tag: 'Wine', tag_key: 'wine', created_by: ananya.id },
        { user_id: meera.id, tag: 'Travel', tag_key: 'travel', created_by: ananya.id },
        { user_id: priya.id, tag: 'Cricket', tag_key: 'cricket', created_by: ananya.id },
        { user_id: priya.id, tag: 'AI', tag_key: 'ai', created_by: ananya.id },
        { user_id: siddharth.id, tag: 'Golf', tag_key: 'golf', created_by: kabir.id },
      ],
    });
    const note = (who, by, kind, text, ago) => ({ user_id: who.id, kind, note: text, occurred_on: day(-ago), author_name: by.name, created_by: by.id });
    await tx.opsNote.createMany({
      data: [
        note(rohan, ananya, 'Call', 'Welcome call done. Keen to speak at the Annual Summit on green steel.', 100),
        note(rohan, ananya, 'Meeting', 'Coffee at the Oberoi. Wants introductions in logistics and renewable energy.', 30),
        note(rohan, ananya, 'Message', 'Introduced to Meera Shah', 25),
        note(meera, ananya, 'Message', 'Introduced to Rohan Kapoor', 25),
        note(meera, ananya, 'Email', 'Shared the Strategy Roundtable agenda.', 24),
        note(arjun, ananya, 'Email', 'No reply to two emails about renewal.', 40),
        note(priya, ananya, 'Call', 'Renewal options discussed. Will decide after the board meeting.', 9),
        note(priya, ananya, 'Message', 'Introduced to Siddharth Jain', 200),
        note(siddharth, kabir, 'Meeting', 'Onboarding meeting in Delhi. Interested in the Golf Day.', 3),
      ],
    });
    await tx.opsReminder.createMany({
      data: [
        { user_id: rohan.id, spoc_id: ananya.id, remind_on: day(0), text: 'Confirm Rohan\'s speaking slot for next year\'s Summit' },
        { user_id: arjun.id, spoc_id: ananya.id, remind_on: day(0), text: 'Call Arjun about renewal before his membership ends' },
        { user_id: priya.id, spoc_id: ananya.id, remind_on: day(3), text: 'Follow up on Priya\'s renewal decision' },
      ],
    });
    await tx.opsPlanItem.createMany({
      data: [
        { user_id: rohan.id, due_on: day(-30), text: 'Introduce Rohan to a logistics CEO', done: true, created_by: ananya.id },
        { user_id: rohan.id, due_on: day(20), text: 'Film Rohan\'s video interview', created_by: ananya.id },
        { user_id: arjun.id, due_on: day(-7), text: 'Renewal meeting with Arjun', created_by: ananya.id },
        { user_id: priya.id, due_on: day(10), text: 'Anniversary note and year-in-review for Priya', created_by: ananya.id },
      ],
    });

    // Events (each picture chosen to match the event)
    const ev = (e) => tx.event.create({ data: { ...e, created_by: admin.id } });
    const dinner = await ev({ title: 'ILC Leadership Dinner', date: day(7), time: clock('19:30'), location: 'The Taj Mahal Palace, Mumbai', image_url: img('1511795409834-ef04bbd61622'), tags: ['Fine Dining'], description: 'An evening with fellow members in the Crystal Room. A short conversation with our guest of honour, followed by dinner.\n\nDress code: business formal.' });
    const round = await ev({
      title: 'Strategy Roundtable: India 2030',
      date: day(14),
      time: clock('10:00'),
      end_time: clock('13:00'),
      location: 'Trident, Nariman Point, Mumbai',
      image_url: img('1542744173-8e7e53415bb0'),
      meetings_enabled: true,
      meeting_places: ['Harbour Lounge', 'Library', 'Terrace'],
      agenda: [
        { start: '10:00', end: '10:30', title: 'Welcome and the India 2030 survey' },
        { start: '10:45', end: '11:30', title: 'Panel: manufacturing and exports' },
        { start: '12:15', end: '12:45', title: 'Closing roundtable' },
      ],
      description: 'A closed-door morning for member CEOs on the next five years. Book 15-minute meetings with other attending members in the free time between sessions.',
    });
    const fireside = await ev({ title: 'Fireside Chat: AI in the Boardroom', date: day(21), time: clock('18:00'), end_time: clock('20:00'), location: 'ITC Gardenia, Bengaluru', image_url: img('1677442136019-21780ecad995'), tags: ['AI', 'Technology'], description: 'Two leaders who have scaled AI across large organisations, in conversation. What boards should ask, and what to avoid.' });
    const breakfast = await ev({ title: "Founders' Breakfast", date: day(1), time: clock('08:30'), location: 'The Oberoi, Mumbai', image_url: img('1495474472287-4d71bcdd2085'), description: 'An informal breakfast for founders: no agenda, good coffee, honest conversation.' });
    const golf = await ev({ title: 'ILC Golf Day', date: day(30), time: clock('07:00'), location: 'Bombay Presidency Golf Club, Mumbai', image_url: img('1535131749006-b7f58c99034b'), tags: ['Golf'], description: 'Eighteen holes, a shotgun start and lunch at the clubhouse. Players of every level are welcome.' });
    const summitEt = await ev({ title: 'ET Edge Leadership Summit 2026', kind: 'ET_EDGE', external_url: 'https://et-edge.com/', date: day(25), time: clock('09:30'), location: 'Jio World Convention Centre, Mumbai', image_url: img('1540575467063-178a50c2df87'), tags: ['Leadership'], description: 'A full-day summit by ET Edge. Tell us you are interested and your relationship manager will arrange your place.' });
    const mixer = await ev({ title: 'Welcome Mixer', date: day(-6), time: clock('19:00'), location: 'Soho House, Mumbai', image_url: img('1515169067868-5387ec356754'), description: 'Welcoming the newest members of the Council.' });
    const circle = await ev({ title: 'CEO Peer Circle: Delhi', date: day(-20), time: clock('18:30'), location: 'The Imperial, New Delhi', image_url: img('1517048676732-d65bc937f952'), description: 'A small, private circle of CEOs discussing growth and succession.' });
    const summit = await ev({ title: 'ILC Annual Summit 2026', date: day(-45), time: clock('09:30'), end_time: clock('17:30'), location: 'Grand Hyatt, Mumbai', image_url: img('1505373877841-8d25f7d46678'), description: 'Our largest gathering of the year: keynotes, panels and an evening of networking.' });
    void fireside;
    void golf;

    await tx.booking.createMany({
      data: [
        { event_id: dinner.id, user_id: rohan.id },
        { event_id: dinner.id, user_id: meera.id },
        { event_id: round.id, user_id: rohan.id },
        { event_id: round.id, user_id: meera.id },
        { event_id: round.id, user_id: priya.id },
        { event_id: breakfast.id, user_id: rohan.id },
        { event_id: mixer.id, user_id: rohan.id },
        { event_id: mixer.id, user_id: meera.id },
        { event_id: mixer.id, user_id: priya.id },
        { event_id: circle.id, user_id: rohan.id },
        { event_id: circle.id, user_id: siddharth.id },
        { event_id: summit.id, user_id: rohan.id },
        { event_id: summit.id, user_id: meera.id },
        { event_id: summit.id, user_id: arjun.id },
        { event_id: summit.id, user_id: priya.id },
        { event_id: summit.id, user_id: siddharth.id },
      ],
    });
    await tx.rsvpNo.createMany({ data: [{ event_id: mixer.id, user_id: arjun.id }, { event_id: circle.id, user_id: meera.id }] });
    await tx.etEdgeInterest.createMany({
      data: [
        { event_id: summitEt.id, user_id: rohan.id, status: 'NEW' },
        { event_id: summitEt.id, user_id: priya.id, status: 'NEW' },
        { event_id: summitEt.id, user_id: siddharth.id, status: 'CONTACTED', handled_by: kabir.id },
      ],
    });

    // A meeting request waiting for Rohan's answer (Meera asked; 11:30 is free between the sessions).
    const slot_start = istMoment(14, '11:30');
    const meeting = await tx.meeting.create({ data: { event_id: round.id, requester_id: meera.id, recipient_id: rohan.id, slot_start, place: 'Harbour Lounge', note: 'Would love to hear about your green steel plans.' } });
    await tx.meetingSlot.createMany({ data: [meera.id, rohan.id].map((user_id) => ({ meeting_id: meeting.id, event_id: round.id, user_id, slot_start })) });

    // Chat
    const ago = (min) => new Date(Date.now() - min * 60_000);
    await tx.memberMessage.createMany({
      data: [
        { sender_id: meera.id, recipient_id: rohan.id, message: 'Lovely meeting you at the Mixer, Rohan.', is_read: true, created_at: ago(600) },
        { sender_id: rohan.id, recipient_id: meera.id, message: 'Likewise, Meera. Are you coming to the Strategy Roundtable?', is_read: true, created_at: ago(590) },
        { sender_id: meera.id, recipient_id: rohan.id, message: 'Yes! I have sent you a meeting request for 11:30.', is_read: false, created_at: ago(45) },
        { sender_id: siddharth.id, recipient_id: rohan.id, message: 'Rohan, are you playing at the Golf Day? Let us make a four.', is_read: false, created_at: ago(20) },
      ],
    });

    // Knowledge
    await tx.resource.createMany({
      data: [
        { title: 'India Inc. 2030: The CEO Outlook', description: 'What forty member CEOs expect for growth, talent and technology over the next five years.', category: 'Report', link: 'https://www.indialeadershipcouncil.com/', image_url: img('1460925895917-afdab827c52f', 800), tags: ['Economic Trends'], created_by: admin.id },
        { title: 'AI in the Boardroom: A Practical Guide', description: 'Five questions every board should ask before scaling AI.', category: 'Guide', link: 'https://www.indialeadershipcouncil.com/', image_url: img('1677442136019-21780ecad995', 800), tags: ['AI'], created_by: admin.id },
        { title: 'Board Governance Checklist', description: 'A one-page checklist for founder-led and family boards.', category: 'Guide', link: 'https://www.indialeadershipcouncil.com/', image_url: img('1454165804606-c3d57bc86b40', 800), tags: ['Leadership'], created_by: admin.id },
        { title: 'Geopolitics and Indian Business', description: 'How shifting trade alliances affect supply chains and exports.', category: 'Article', link: 'https://www.indialeadershipcouncil.com/', image_url: img('1451187580459-43490279c0fa', 800), tags: ['Geopolitics'], created_by: admin.id },
        { title: 'The Energy Transition: What CEOs Must Know', description: 'Costs, timelines and opportunities in India\'s move to clean power.', category: 'Article', link: 'https://www.indialeadershipcouncil.com/', image_url: img('1473341304170-971dccb5ac1e', 800), tags: ['Sustainability'], created_by: admin.id },
        { title: 'The Future of Work in India', description: 'Hybrid teams, skilling and keeping senior talent.', category: 'Article', link: 'https://www.indialeadershipcouncil.com/', image_url: img('1504384308090-c894fdcc538d', 800), tags: ['Future of Work'], created_by: admin.id },
        { title: 'Annual Summit 2026: Keynote Highlights', description: 'Watch the best moments from the opening keynote.', category: 'Video', link: 'https://www.indialeadershipcouncil.com/', image_url: img('1475721027785-f74eccf877e2', 800), tags: ['Leadership'], created_by: admin.id },
      ],
    });
    const glimpse = (id, caption, event, category = 'Events') => ({ photo_url: img(id), caption, event_name: event, category, created_by: admin.id });
    await tx.glimpse.createMany({
      data: [
        glimpse('1505373877841-8d25f7d46678', 'The opening keynote', 'ILC Annual Summit 2026', 'Summit'),
        glimpse('1587825140708-dfaf72ae4b04', 'A full house for the afternoon session', 'ILC Annual Summit 2026', 'Summit'),
        glimpse('1560439514-4e9645039924', 'Networking between sessions', 'ILC Annual Summit 2026', 'Summit'),
        glimpse('1475721027785-f74eccf877e2', 'Ready for the member panel', 'ILC Annual Summit 2026', 'Summit'),
        glimpse('1515169067868-5387ec356754', 'New members meet the Council', 'Welcome Mixer'),
        glimpse('1414235077428-338989a2e8c0', 'Dinner after the Mixer', 'Welcome Mixer'),
        glimpse('1515187029135-18ee286d815b', 'An open conversation on succession', 'CEO Peer Circle: Delhi'),
        glimpse('1570168007204-dfb528c6958f', 'Gateway of India, before the Summit', 'ILC Annual Summit 2026', 'Mumbai'),
      ],
    });
    await tx.announcement.createMany({
      data: [
        { title: 'Thank you for a record Annual Summit', content: 'More than 300 leaders joined us in Mumbai. Photographs are now in Glimpses, and the keynote highlights are in Knowledge.', type: 'Update', created_by: admin.id },
        { title: 'ILC Golf Day: registrations open', content: 'Join us at the Bombay Presidency Golf Club. Players of every level are welcome. Book your place in Events.', type: 'Event', tags: ['Golf'], created_by: admin.id },
        { title: 'New guide: AI in the Boardroom', content: 'A practical guide with five questions every board should ask. Find it in Knowledge.', type: 'General', tags: ['AI'], created_by: admin.id },
        { title: 'Membership renewals', content: 'Members whose membership ends this quarter will hear from their relationship manager. Thank you for being part of the Council.', type: 'Important', created_by: admin.id },
      ],
    });

    // The magazine
    if (magazineKey) {
      const file = await tx.fileUpload.create({ data: { key: magazineKey, kind: 'document', is_public: false, content_type: 'application/pdf', size: magazineSize, original_name: 'ILC-Quarterly-Winter-2026.pdf', uploaded_by: admin.id, uploader_role: 'ADMIN', status: 'ATTACHED', entity_type: 'magazine', attached_at: new Date() } });
      const mag = await tx.magazine.create({ data: { title: 'ILC Quarterly: Winter 2026', issue_month: new Date(`${todayIST().slice(0, 7)}-01T00:00:00.000Z`), description: 'India Inc. 2030, AI in the boardroom, the Annual Summit in pictures and a member spotlight.', cover_url: img('1507679799987-c73779587ccf', 900), file_id: file.id, allow_download: true, published: true, created_by: admin.id } });
      await tx.fileUpload.update({ where: { id: file.id }, data: { entity_id: mag.id } });
    }
    // Two photos Rohan sent from the Welcome Mixer, waiting for his relationship manager
    for (const [i, p] of photoKeys.entries()) {
      const file = await tx.fileUpload.create({ data: { key: p.key, kind: 'event_photo', is_public: false, content_type: 'image/jpeg', size: p.size, original_name: `mixer-${i + 1}.jpg`, uploaded_by: rohan.id, uploader_role: 'CEO', status: 'ATTACHED', entity_type: 'event_photo', attached_at: new Date() } });
      const photo = await tx.eventPhoto.create({ data: { event_id: mixer.id, user_id: rohan.id, file_id: file.id } });
      await tx.fileUpload.update({ where: { id: file.id }, data: { entity_id: photo.id } });
    }

    // A welcome notice for the main member
    await tx.notification.create({ data: { user_id: rohan.id, title: 'Welcome back', message: 'The Strategy Roundtable agenda is out, and Meera has asked you for a meeting.', type: 'event' } });

    await ensureDesignations(tx, ['Managing Director', 'Founder & CEO', 'Chief Executive Officer', 'Chairman', 'Director', 'ILC Operations Head']);
    void counts;
  },
  { timeout: 120_000 },
);

// Benefits marked by hand: Priya and Meera have used their Summit pass.
const summitPass = (await listBenefitTypes()).find((b) => b.name === 'Summit pass');
if (summitPass) {
  const ids = await prisma.user.findMany({ where: { email: { in: [mail(5), mail(9)] } }, select: { id: true } });
  await prisma.benefitUse.createMany({ data: ids.map((u) => ({ user_id: u.id, benefit_id: summitPass.id, used_on: day(-45), note: 'ILC Annual Summit 2026' })) });
}

await prisma.$disconnect();

// Finally the REAL events: the 2026 sessions from the ILC website replace the placeholder events above, 6 of them on
// test dates (scripts/import-website-2026.mjs, then scripts/arrange-test-events.mjs).
for (const step of ['scripts/import-website-2026.mjs', 'scripts/arrange-test-events.mjs']) {
  const r = spawnSync(process.execPath, [step, '--yes'], { stdio: 'inherit' });
  if (r.status !== 0) {
    console.error(`\n${step} did not finish. Run it yourself: node ${step} --yes`);
    process.exit(1);
  }
}
console.log('\nDone: 1 Admin, 2 relationship managers, 8 members, the 13 website events (6 on test dates), Knowledge, announcements and a magazine issue.');
console.log('Logins and what to test: docs/ILC_Test_Logins.md');
