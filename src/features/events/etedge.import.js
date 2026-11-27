import { prisma } from '../../lib/db.js';
import { env } from '../../lib/env.js';
import { decodeEntities, plainText } from '../news/news.sync.js';

// Brings ET Edge's upcoming large-scale meetings ("Summits" on et-edge.com) into Events as ET Edge events.
// Members can say they are interested; the event's own page is the link. Each summit is added once (source_key
// "etedge:<id>"); when ET Edge changes the date, time, place or poster, the portal copy follows. Past ones are skipped.
// Reads the public website only. Nothing is ever deleted here.

const SUMMITS_CATEGORY = 29; // "Summits" on et-edge.com (the large-scale meetings page)
const LOOK_AT = 30; // the newest summits checked each time
const MONTHS = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12 };

let running = false;

const base = () => env.ETEDGE_SOURCE_URL.replace(/\/+$/, '');
const sameSite = (url) => {
  try {
    return new URL(url).origin === new URL(base()).origin;
  } catch {
    return false;
  }
};

async function get(url, json) {
  const res = await fetch(url, {
    headers: { 'User-Agent': 'ILC-Portal/1.0', Accept: json ? 'application/json' : 'text/html' },
    signal: AbortSignal.timeout(20_000),
    redirect: 'error',
  });
  if (!res.ok) throw new Error(`ET Edge answered ${res.status}`);
  return json ? res.json() : res.text();
}

const toClock = (text) => {
  const m = /^(\d{1,2}):(\d{2})\s*(am|pm)$/i.exec(text ?? '');
  if (!m) return null;
  let h = Number(m[1]) % 12;
  if (m[3].toLowerCase() === 'pm') h += 12;
  return new Date(`1970-01-01T${String(h).padStart(2, '0')}:${m[2]}:00.000Z`);
};

// The event page shows: "Date Dec 18 2026 Time 10:00 am - 6:05 pm Labels Summit Location Mumbai Category Summits".
export function readEventPage(html) {
  const text = plainText(String(html ?? '').replace(/<script[\s\S]*?<\/script>|<style[\s\S]*?<\/style>/gi, ' ').replace(/<[^>]+>/g, ' '));
  const d = /\bDate\s+([A-Z][a-z]{2})[a-z]*\s+(\d{1,2})(?:\s*-\s*(?:[A-Z][a-z]{2}[a-z]*\s+)?\d{1,2})?,?\s+(\d{4})/.exec(text);
  if (!d || !MONTHS[d[1].toLowerCase()]) return null;
  const date = `${d[3]}-${String(MONTHS[d[1].toLowerCase()]).padStart(2, '0')}-${d[2].padStart(2, '0')}`;
  const t = /\bTime\s+(\d{1,2}:\d{2}\s*[ap]m)(?:\s*-\s*(\d{1,2}:\d{2}\s*[ap]m))?/i.exec(text);
  const loc = /\bLocation\s+(.{2,80}?)\s+(?:Other Locations|Location Name|Category|Organizer|Labels|Share this)/.exec(text);
  return { date, time: toClock(t?.[1]), end_time: toClock(t?.[2]), location: loc ? loc[1].trim() : null };
}

// The Large Scale Meetings page links each summit to its own website (e.g. et-edge.com/conferences/bfsi-leadership/).
// Returns a map: ET Edge event number -> that website. Only https addresses are kept.
export function readSummitLinks(html) {
  const links = new Map();
  for (const m of String(html ?? '').matchAll(/<a\b[^>]*\bdata-event-id="(\d+)"[^>]*\bhref="([^"]+)"/g)) {
    const id = Number(m[1]);
    const url = decodeEntities(m[2]).trim();
    if (links.has(id) || !/^https:\/\/[^\s"'<>]+$/.test(url)) continue;
    try {
      links.set(id, new URL(url).toString());
    } catch {
      // not a real address: skipped
    }
  }
  return links;
}

export async function importEtEdgeSummits() {
  if (!env.ETEDGE_SOURCE_URL || running) return { skipped: true, added: 0, updated: 0 };
  running = true;
  try {
    const q = new URLSearchParams({ mec_category: String(SUMMITS_CATEGORY), per_page: String(LOOK_AT), orderby: 'date', order: 'desc', _embed: 'wp:featuredmedia' });
    const posts = await get(`${base()}/wp-json/wp/v2/mec-events?${q.toString()}`, true);
    const today = new Date().toISOString().slice(0, 10);
    let links = new Map();
    try {
      links = readSummitLinks(await get(`${base()}/large-scale-meetings/`, false));
    } catch (err) {
      console.error('ET Edge summit websites could not be read:', err.message); // the event pages are used instead
    }
    const owner = await prisma.user.findFirst({ where: { role: 'SUPER_ADMIN' }, orderBy: { created_at: 'asc' }, select: { id: true } });
    let added = 0;
    let updated = 0;
    for (const post of posts) {
      if (!sameSite(post.link)) continue;
      let info;
      try {
        info = readEventPage(await get(post.link, false));
      } catch (err) {
        console.error(`ET Edge summit ${post.id} could not be read:`, err.message);
        continue;
      }
      if (!info || info.date < today) continue; // no date found, or already over
      const title = decodeEntities(plainText(post.title?.rendered)).replace(/\s+/g, ' ').trim().slice(0, 200);
      if (!title) continue;
      const media = post._embedded?.['wp:featuredmedia']?.[0]?.source_url;
      const image_url = typeof media === 'string' && media.startsWith('https://') ? media : null;
      const excerpt = plainText(post.excerpt?.rendered).slice(0, 1500);
      const fields = {
        title,
        date: new Date(`${info.date}T00:00:00.000Z`),
        time: info.time,
        end_time: info.end_time,
        location: info.location,
        ...(image_url && { image_url }),
        external_url: links.get(post.id) ?? post.link, // the summit's own website, else its ET Edge page
      };
      const source_key = `etedge:${post.id}`;
      const existing = await prisma.event.findUnique({ where: { source_key }, select: { id: true } });
      if (existing) {
        await prisma.event.update({ where: { id: existing.id }, data: fields });
        updated += 1;
      } else {
        const description = excerpt || 'An ET Edge large-scale meeting. Let us know you are interested and your relationship manager will help you take part.';
        await prisma.event.create({ data: { ...fields, description, kind: 'ET_EDGE', source_key, created_by: owner?.id ?? null } });
        added += 1;
      }
    }
    console.log(`ET Edge summits: ${added} added, ${updated} updated`); // counts only
    return { skipped: false, added, updated };
  } finally {
    running = false;
  }
}
