// One-time fill: brings the 2026 sessions from the ILC website ("ILC Initiatives 2026" page) into the portal as past
// events, and each session's photo gallery into Glimpses. Pictures are linked to the website (not copied).
//
// SAFETY
//   - Never runs in production.
//   - Only ADDS: events and Glimpses photos. Running it again skips what is already there (same title and date, or
//     the same picture), so nothing is duplicated. Nothing is deleted or changed.
//   - Reads the public website only; nothing is sent anywhere. No emails, no WhatsApp.
//
// Run from the backend folder:
//   node scripts/import-website-2026.mjs          (look only: lists what it found)
//   node scripts/import-website-2026.mjs --yes    (add them)
import { isProd } from '../src/lib/env.js';
if (isProd) {
  console.error('Refusing to run: this script must never run in production.');
  process.exit(1);
}
import { prisma } from '../src/lib/db.js';

const SITE = 'https://www.indialeadershipcouncil.com';
const PAGE_ID = 7336; // "ILC Initiatives 2026"
const CATEGORY = 'ILC Initiatives 2026';
const MONTHS = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12 };
const CITIES = { bengaluru: 'Bengaluru', bangalore: 'Bengaluru', mumbai: 'Mumbai', delhi: 'New Delhi', 'new delhi': 'New Delhi', gurugram: 'Gurugram', kerelam: 'Kerala', kerala: 'Kerala', pune: 'Pune', chennai: 'Chennai', hyderabad: 'Hyderabad', kolkata: 'Kolkata' };

const decode = (s) =>
  String(s)
    .replace(/&#8211;|&#8212;/g, '-')
    .replace(/&#8216;|&#8217;/g, "'")
    .replace(/&#8220;|&#8221;/g, '"')
    .replace(/&amp;/g, '&')
    .replace(/&nbsp;|&#160;/g, ' ')
    .replace(/&gt;/g, '>')
    .replace(/&lt;/g, '<')
    .replace(/&#038;/g, '&')
    .replace(/[\u200b\u00a0]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

// ---- read the page ----------------------------------------------------------------------------------------------
const res = await fetch(`${SITE}/wp-json/wp/v2/pages/${PAGE_ID}?_fields=content`, { signal: AbortSignal.timeout(30_000) });
if (!res.ok) throw new Error(`The website did not answer (${res.status})`);
const html = (await res.json()).content.rendered.replace(/<script[\s\S]*?<\/script>|<style[\s\S]*?<\/style>/g, '');

// The page as a list: pictures and pieces of text, in order.
const tokens = [];
for (const m of html.matchAll(/<img[^>]+src="([^"]+)"[^>]*>|>([^<]+)(?=<)/g)) {
  if (m[1]) tokens.push({ img: m[1].replace(/-\d+x\d+(\.\w+)$/, '$1') });
  else {
    const t = decode(m[2]);
    if (t) tokens.push({ text: t });
  }
}

// Each in-person session: [poster] [description...] [gallery pictures...] [title] [speaker...] [city] [date].
const sessions = [];
for (let i = 0; i < tokens.length; i += 1) {
  if (!tokens[i].img || !tokens[i + 1]?.text) continue;
  const poster = tokens[i].img;
  let j = i + 1;
  const desc = [];
  while (tokens[j]?.text) desc.push(tokens[j++].text);
  const gallery = [];
  while (tokens[j]?.img) gallery.push(tokens[j++].img);
  if (gallery.length === 0) continue; // virtual sessions: a poster and text only, no title or date
  const tail = [];
  while (tokens[j]?.text) tail.push(tokens[j++].text);
  const joined = tail.join(' ');
  const d = /(\d{1,2})(?:\s*-\s*\d{1,2})?\s*(?:st|nd|rd|th)?\s*(Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)[a-z]*\.?,?\s*(\d{4})/i.exec(joined);
  if (!d || !tail[0]) continue;
  const date = `${d[3]}-${String(MONTHS[d[2].slice(0, 3).toLowerCase()]).padStart(2, '0')}-${String(d[1]).padStart(2, '0')}`;
  const title = tail[0].split(' | ')[0].replace(/\bcaptial\b/i, 'capital').trim(); // fixes a typo on the website
  const cityToken = tail.find((t) => CITIES[t.toLowerCase()]);
  const speaker = tail
    .slice(1)
    .filter((t) => t !== cityToken && !/^\d{1,2}$/.test(t) && !/^(st|nd|rd|th)$/i.test(t) && !d[0].includes(t) && !/\d{4}$/.test(t))
    .join(' · ')
    .replace(/^ILC CEO Confluence\s+Retreat \| Recharge \| Reconnect\s+/, '')
    .trim();
  sessions.push({ title, date, city: cityToken ? CITIES[cityToken.toLowerCase()] : null, speaker, description: desc.join('\n\n'), poster, gallery });
  i = j - 1;
}

console.log(`Found ${sessions.length} sessions on the ILC Initiatives 2026 page:`);
for (const s of sessions) console.log(`  ${s.date}  ${s.title}${s.city ? ` (${s.city})` : ''}: ${s.gallery.length} photos`);

if (!process.argv.includes('--yes')) {
  console.log('\nNothing was changed. Add --yes to add them to the portal.');
  await prisma.$disconnect();
  process.exit(0);
}

// ---- add them -------------------------------------------------------------------------------------------------------
const owner = await prisma.user.findFirst({ where: { role: 'SUPER_ADMIN' }, orderBy: { created_at: 'asc' }, select: { id: true } });
let events = 0;
let photos = 0;
let skipped = 0;
for (const s of sessions) {
  const day = new Date(`${s.date}T00:00:00.000Z`);
  const existing = await prisma.event.findFirst({ where: { title: s.title, date: day }, select: { id: true } });
  if (existing) skipped += 1;
  else {
    const description = `${s.description}${s.speaker ? `\n\nWith: ${s.speaker}` : ''}`.slice(0, 5000);
    await prisma.event.create({ data: { title: s.title.slice(0, 200), date: day, location: s.city, description, image_url: s.poster, kind: 'ILC', created_by: owner?.id ?? null } });
    events += 1;
  }
  const have = new Set((await prisma.glimpse.findMany({ where: { photo_url: { in: s.gallery } }, select: { photo_url: true } })).map((g) => g.photo_url));
  const fresh = s.gallery.filter((url) => !have.has(url));
  if (fresh.length) {
    await prisma.glimpse.createMany({
      data: fresh.map((url) => ({ photo_url: url, caption: s.title.slice(0, 200), event_name: s.title.slice(0, 200), category: CATEGORY, created_by: owner?.id ?? null })),
    });
    photos += fresh.length;
  }
}
console.log(`\nDone: ${events} events and ${photos} Glimpses photos added${skipped ? ` (${skipped} events were already there)` : ''}.`);
await prisma.$disconnect();
