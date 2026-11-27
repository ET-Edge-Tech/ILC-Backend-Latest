import sanitizeHtml from 'sanitize-html';
import { prisma } from '../../lib/db.js';
import { env } from '../../lib/env.js';

// Reads business articles from ET Insights and CIO&Leader (public WordPress pages) and keeps the last six months.
// Only articles in the "Industry" categories are kept; "Brands Speak" and "Press Release" are left out.
// The article text is cleaned of anything unsafe (scripts, forms, hidden code) before it is saved.

const KEEP_DAYS = 183;
const EXCLUDED = new Set(['brands speak', 'press release']);
const NOT_A_THEME = new Set(['industry', 'trending', 'featured insights', 'uncategorized', 'onboarding', 'resources', 'in focus']);
const MAX_PAGES = 20;
const PER_PAGE = 50;

let running = false;

const NAMED = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', hellip: '…', ndash: '–', mdash: '—', lsquo: '‘', rsquo: '’', ldquo: '“', rdquo: '”' };
// "Auto &amp; Transportation" and "&#8217;" become plain characters.
export function decodeEntities(text) {
  return String(text ?? '').replace(/&(?:#(\d+)|#x([0-9a-f]+)|([a-z]+));/gi, (whole, dec, hex, name) => {
    if (dec || hex) {
      const code = dec ? Number(dec) : parseInt(hex, 16);
      return code > 0 && code < 0x110000 ? String.fromCodePoint(code) : '';
    }
    return NAMED[name.toLowerCase()] ?? whole;
  });
}

// All tags removed, then entities decoded: plain text.
export const plainText = (html) => decodeEntities(sanitizeHtml(String(html ?? ''), { allowedTags: [], allowedAttributes: {} })).replace(/\s+/g, ' ').trim();

export function cleanArticleHtml(html) {
  return sanitizeHtml(String(html ?? ''), {
    allowedTags: ['p', 'br', 'strong', 'b', 'em', 'i', 'u', 'ul', 'ol', 'li', 'blockquote', 'h2', 'h3', 'h4', 'a', 'img', 'figure', 'figcaption', 'table', 'thead', 'tbody', 'tr', 'th', 'td', 'hr'],
    allowedAttributes: { a: ['href', 'rel', 'target'], img: ['src', 'alt'], th: ['colspan', 'rowspan'], td: ['colspan', 'rowspan'] },
    allowedSchemes: ['https', 'http', 'mailto'],
    allowedSchemesByTag: { img: ['https'] },
    transformTags: {
      a: sanitizeHtml.simpleTransform('a', { rel: 'noopener noreferrer nofollow', target: '_blank' }),
      h1: 'h2',
      h5: 'h4',
      h6: 'h4',
    },
    exclusiveFilter: (frame) => frame.tag === 'img' && !frame.attribs.src, // a picture whose address was unsafe is dropped
    disallowedTagsMode: 'discard',
  }).trim();
}

async function getJson(path, base = env.NEWS_SOURCE_URL) {
  const res = await fetch(`${base.replace(/\/+$/, '')}${path}`, {
    headers: { 'User-Agent': 'ILC-Portal/1.0', Accept: 'application/json' },
    signal: AbortSignal.timeout(20_000),
    redirect: 'error', // never follow a redirect to somewhere else
  });
  if (!res.ok) throw new Error(`The news feed answered ${res.status}`);
  return res.json();
}

const tagCache = new Map(); // id -> { name, count }; names rarely change, so they are asked for once

// The names of the tags used by these posts.
async function loadTags(posts) {
  const wanted = [...new Set(posts.flatMap((p) => p.tags ?? []))].filter((id) => !tagCache.has(id));
  for (let i = 0; i < wanted.length; i += 100) {
    const chunk = wanted.slice(i, i + 100);
    const rows = await getJson(`/wp-json/wp/v2/tags?include=${chunk.join(',')}&per_page=100&_fields=id,name,count`);
    for (const t of rows) {
      const name = decodeEntities(t.name).trim().slice(0, 40);
      if (name.length >= 2) tagCache.set(t.id, { name, count: t.count ?? 0 });
    }
  }
  return tagCache;
}

async function loadCategories() {
  const all = [];
  for (let page = 1; page <= 5; page += 1) {
    const rows = await getJson(`/wp-json/wp/v2/categories?per_page=100&page=${page}&_fields=id,name,parent`);
    all.push(...rows);
    if (rows.length < 100) break;
  }
  return new Map(all.map((c) => [c.id, { id: c.id, name: decodeEntities(c.name), parent: c.parent }]));
}

const sameOrigin = (url, base = env.NEWS_SOURCE_URL) => {
  try {
    return new URL(url).origin === new URL(base).origin;
  } catch {
    return false;
  }
};

// One WordPress post -> the row we keep (or null when it should be skipped).
export function toRow(post, cats, industryParentId, industries, tagMap = new Map()) {
  const catList = (post.categories ?? []).map((id) => cats.get(id)).filter(Boolean);
  if (catList.some((c) => EXCLUDED.has(c.name.toLowerCase()))) return null;
  if (!sameOrigin(post.link)) return null;
  const industryCats = catList.filter((c) => c.parent === industryParentId);
  if (industryCats.length === 0) return null;
  const names = industryCats.map((c) => c.name);
  const lower = new Set(names.map((n) => n.toLowerCase()));
  const industry_ids = industries.filter((i) => i.et_categories.some((c) => lower.has(c.toLowerCase()))).map((i) => i.id);
  // Topics: the article's other categories first, then its tags (most used on the site first).
  const fromCats = catList.filter((c) => c.parent !== industryParentId && !NOT_A_THEME.has(c.name.toLowerCase())).map((c) => c.name);
  const fromTags = (post.tags ?? []).map((id) => tagMap.get(id)).filter(Boolean).sort((a, b) => b.count - a.count).map((t) => t.name);
  const themes = [];
  for (const name of [...fromCats, ...fromTags]) if (!themes.some((x) => x.toLowerCase() === name.toLowerCase())) themes.push(name);
  themes.length = Math.min(themes.length, 8);
  const html = cleanArticleHtml(post.content?.rendered);
  const text = plainText(html);
  const excerpt = plainText(post.excerpt?.rendered).slice(0, 500) || text.slice(0, 300) || null;
  const media = post._embedded?.['wp:featuredmedia']?.[0]?.source_url;
  const image_url = typeof media === 'string' && media.startsWith('https://') ? media : null;
  const words = (text || excerpt || '').split(/\s+/).filter(Boolean).length;
  return {
    wp_id: post.id,
    title: plainText(post.title?.rendered).slice(0, 300) || 'Untitled',
    excerpt,
    content_html: html || null,
    image_url,
    source_url: post.link,
    published_at: new Date(`${post.date_gmt}Z`),
    modified_at: new Date(`${post.modified_gmt ?? post.date_gmt}Z`),
    industry_ids,
    industry_names: names,
    themes,
    reading_minutes: Math.max(1, Math.ceil(words / 200)),
  };
}

// Reads new and changed articles from every news site. Safe to run twice at once: the second call does nothing.
// One site failing never stops the other.
export async function syncNews() {
  if (running) return { skipped: true, fetched: 0, saved: 0, removed: 0 };
  running = true;
  try {
    let et = { fetched: 0, saved: 0 };
    let cio = { fetched: 0, saved: 0 };
    let failed = null;
    try {
      et = await syncEtInsights();
    } catch (err) {
      failed = err;
      console.error('ET Insights read failed:', err.message);
    }
    if (env.CIO_SOURCE_URL) {
      try {
        cio = await syncCioAndLeader();
      } catch (err) {
        failed = failed ?? err;
        console.error('CIO&Leader read failed:', err.message);
      }
    }
    if (failed && et.fetched + cio.fetched === 0) throw failed;
    // Older than six months: removed, unless a member saved it or commented on it.
    const cutoff = new Date(Date.now() - KEEP_DAYS * 86_400_000);
    const removed = await prisma.newsArticle.deleteMany({ where: { published_at: { lt: cutoff }, saves: { none: {} }, comments: { none: {} } } });
    const fetched = et.fetched + cio.fetched;
    const saved = et.saved + cio.saved;
    console.log(`News sync: ${fetched} read, ${saved} kept (CIO&Leader ${cio.saved}), ${removed.count} removed`); // counts only
    return { skipped: false, fetched, saved, removed: removed.count, cio_saved: cio.saved };
  } finally {
    running = false;
  }
}

async function syncEtInsights() {
  {
    const cats = await loadCategories();
    const parent = [...cats.values()].find((c) => c.name.toLowerCase() === 'industry' && c.parent === 0);
    if (!parent) throw new Error('The news feed has no Industry category');
    const kids = [...cats.values()].filter((c) => c.parent === parent.id).map((c) => c.id);
    const excluded = [...cats.values()].filter((c) => EXCLUDED.has(c.name.toLowerCase())).map((c) => c.id);
    const industries = await prisma.industry.findMany({ select: { id: true, et_categories: true } });
    const settings = await prisma.systemSettings.upsert({ where: { id: true }, create: { id: true }, update: {} });
    const cutoff = new Date(Date.now() - KEEP_DAYS * 86_400_000);
    const since = settings.news_synced_at ? new Date(settings.news_synced_at.getTime() - 3_600_000) : null;
    const startedAt = new Date();

    let fetched = 0;
    let saved = 0;
    for (let page = 1; page <= MAX_PAGES; page += 1) {
      const q = new URLSearchParams({
        per_page: String(PER_PAGE),
        page: String(page),
        orderby: 'date',
        order: 'desc',
        after: cutoff.toISOString().slice(0, 19),
        categories: kids.join(','),
        _embed: 'wp:featuredmedia',
      });
      if (excluded.length) q.set('categories_exclude', excluded.join(','));
      if (since) q.set('modified_after', since.toISOString().slice(0, 19));
      const posts = await getJson(`/wp-json/wp/v2/posts?${q.toString()}`);
      fetched += posts.length;
      const tagMap = await loadTags(posts);
      for (const post of posts) {
        const row = toRow(post, cats, parent.id, industries, tagMap);
        if (!row) continue;
        const { wp_id, ...data } = row;
        await prisma.newsArticle.upsert({ where: { source_wp_id: { source: 'etinsights', wp_id } }, create: { ...row, source: 'etinsights' }, update: data });
        saved += 1;
      }
      if (posts.length < PER_PAGE) break;
    }
    await prisma.systemSettings.update({ where: { id: true }, data: { news_synced_at: startedAt } });
    return { fetched, saved };
  }
}

// ---- CIO&Leader --------------------------------------------------------------------------------------------------

export const CIO_THEME = 'CIO&Leader'; // its category in News
const CIO_MAX_PAGES = 40;

// One CIO&Leader post -> the row we keep. Every article gets the "CIO&Leader" category; no industry.
export function toCioRow(post, site = env.CIO_SOURCE_URL) {
  if (!site || !sameOrigin(post.link, site)) return null;
  const html = cleanArticleHtml(post.content?.rendered);
  const text = plainText(html);
  const excerpt = plainText(post.excerpt?.rendered).slice(0, 500) || text.slice(0, 300) || null;
  const media = post._embedded?.['wp:featuredmedia']?.[0]?.source_url;
  const image_url = typeof media === 'string' && media.startsWith('https://') ? media : null;
  const words = (text || excerpt || '').split(/\s+/).filter(Boolean).length;
  return {
    source: 'cioandleader',
    wp_id: post.id,
    title: plainText(post.title?.rendered).slice(0, 300) || 'Untitled',
    excerpt,
    content_html: html || null,
    image_url,
    source_url: post.link,
    published_at: new Date(`${post.date_gmt}Z`),
    modified_at: new Date(`${post.modified_gmt ?? post.date_gmt}Z`),
    industry_ids: [],
    industry_names: [],
    themes: [CIO_THEME],
    reading_minutes: Math.max(1, Math.ceil(words / 200)),
  };
}

async function syncCioAndLeader() {
  const settings = await prisma.systemSettings.upsert({ where: { id: true }, create: { id: true }, update: {} });
  const cutoff = new Date(Date.now() - KEEP_DAYS * 86_400_000);
  const since = settings.news_cio_synced_at ? new Date(settings.news_cio_synced_at.getTime() - 3_600_000) : null;
  const startedAt = new Date();
  let fetched = 0;
  let saved = 0;
  for (let page = 1; page <= CIO_MAX_PAGES; page += 1) {
    const q = new URLSearchParams({ per_page: String(PER_PAGE), page: String(page), orderby: 'date', order: 'desc', after: cutoff.toISOString().slice(0, 19), _embed: 'wp:featuredmedia' });
    if (since) q.set('modified_after', since.toISOString().slice(0, 19));
    let posts;
    try {
      posts = await getJson(`/wp-json/wp/v2/posts?${q.toString()}`, env.CIO_SOURCE_URL);
    } catch (err) {
      if (page > 1 && /answered 400/.test(err.message)) break; // asked past the last page
      throw err;
    }
    fetched += posts.length;
    for (const post of posts) {
      const row = toCioRow(post);
      if (!row) continue;
      const { source, wp_id, ...data } = row;
      await prisma.newsArticle.upsert({ where: { source_wp_id: { source, wp_id } }, create: row, update: data });
      saved += 1;
    }
    if (posts.length < PER_PAGE) break;
  }
  await prisma.systemSettings.update({ where: { id: true }, data: { news_cio_synced_at: startedAt } });
  return { fetched, saved };
}
