import { prisma } from '../../lib/db.js';
import { CIO_THEME } from './news.sync.js';
import { audit } from '../../lib/audit.js';
import { forbidden, notFound } from '../../lib/errors.js';
import { aiEnabled } from '../../lib/ai.js';

// Business news inside the portal. Members read, save and comment; Admins can remove comments.
// "For you" puts the articles a member is most likely to care about first:
//   1. matching one of their interests   2. in their own industry   3. in an industry that affects theirs   4. the rest.

const KEEP_DAYS = 183;
const PAGE_SIZE = 20;
const CANDIDATES = 400;

const listSelect = {
  id: true,
  title: true,
  excerpt: true,
  image_url: true,
  published_at: true,
  industry_ids: true,
  industry_names: true,
  themes: true,
  reading_minutes: true,
  ai_summary: true,
  ai_tags: true,
};

// AI summaries are shown only while the Admin's AI switch is on.
const aiShown = async () => (await prisma.systemSettings.upsert({ where: { id: true }, create: { id: true }, update: {} })).news_ai_enabled;

const since = () => new Date(Date.now() - KEEP_DAYS * 86_400_000);
const person = { id: true, name: true, title: true, organisation: true, initials: true, photo_url: true };

// What we know about the reader: their industry, the industries that affect it, and what they like.
async function profileOf(userId) {
  const u = await prisma.user.findUnique({
    where: { id: userId },
    select: { industry: { select: { id: true, related_ids: true } }, interests: { select: { tag_key: true, tag: true } } },
  });
  return { industryId: u?.industry?.id ?? null, related: new Set(u?.industry?.related_ids ?? []), interests: u?.interests ?? [] };
}

// 0 interest, 1 own industry, 2 related industry, 3 the rest. `why` says which interest matched.
function bucketOf(a, profile) {
  const hay = `${a.title} ${a.themes.join(' ')} ${(a.ai_tags ?? []).join(' ')}`.toLowerCase();
  const hit = profile.interests.find((i) => i.tag_key && hay.includes(i.tag_key));
  if (hit) return { bucket: 0, reason: 'interest', why: hit.tag };
  if (profile.industryId && a.industry_ids.includes(profile.industryId)) return { bucket: 1, reason: 'industry', why: null };
  if (a.industry_ids.some((id) => profile.related.has(id))) return { bucket: 2, reason: 'related', why: null };
  return { bucket: 3, reason: null, why: null };
}

export async function listArticles(user, { filter, theme, page }) {
  const profile = await profileOf(user.id);
  const [rows, mySaves] = await Promise.all([
    prisma.newsArticle.findMany({ where: { published_at: { gte: since() } }, orderBy: { published_at: 'desc' }, take: CANDIDATES, select: listSelect }),
    prisma.newsSave.findMany({ where: { user_id: user.id }, select: { article_id: true, created_at: true } }),
  ]);
  const saved = new Map(mySaves.map((s) => [s.article_id, s.created_at]));
  let items = rows.map((a) => ({ ...a, ...bucketOf(a, profile) }));

  if (filter === 'industry') items = items.filter((a) => a.bucket <= 1 && a.reason === 'industry');
  else if (filter === 'related') items = items.filter((a) => a.reason === 'related');
  else if (filter === 'saved') items = items.filter((a) => saved.has(a.id)).sort((a, b) => saved.get(b.id) - saved.get(a.id));
  else if (filter === 'theme') items = items.filter((a) => a.themes.some((t) => t.toLowerCase() === theme.toLowerCase()));
  else if (filter === 'foryou') items.sort((a, b) => a.bucket - b.bucket || b.published_at - a.published_at);

  const total = items.length;
  const slice = items.slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE);
  const counts = await prisma.newsComment.groupBy({ by: ['article_id'], where: { article_id: { in: slice.map((a) => a.id) } }, _count: { _all: true } });
  const commentCount = new Map(counts.map((c) => [c.article_id, c._count._all]));
  const showAi = await aiShown();
  return {
    articles: slice.map(({ industry_ids: _ids, bucket: _bucket, ai_summary, ...a }) => ({ ...a, ai_summary: showAi ? ai_summary : null, saved: saved.has(a.id), comment_count: commentCount.get(a.id) ?? 0 })),
    total,
    page,
    has_more: page * PAGE_SIZE < total,
  };
}

// The most used topics in the last six months, for the filter pills.
export async function listThemes() {
  // CIO&Leader is its own category and always comes first; the other topics come from ET Insights.
  const [rows, cio] = await Promise.all([
    prisma.newsArticle.findMany({ where: { source: 'etinsights', published_at: { gte: since() } }, select: { themes: true }, orderBy: { published_at: 'desc' }, take: 1000 }),
    prisma.newsArticle.count({ where: { source: 'cioandleader', published_at: { gte: since() } } }),
  ]);
  const counts = new Map();
  for (const r of rows) for (const t of r.themes) if (t !== CIO_THEME) counts.set(t, (counts.get(t) ?? 0) + 1);
  const top = [...counts].map(([name, count]) => ({ name, count })).sort((a, b) => b.count - a.count || a.name.localeCompare(b.name));
  return [...(cio ? [{ name: CIO_THEME, count: cio }] : []), ...top].slice(0, 12);
}

export async function getArticle(user, id) {
  const a = await prisma.newsArticle.findUnique({ where: { id } });
  if (!a) throw notFound('Article not found');
  const [settings, saved, comments] = await Promise.all([
    prisma.systemSettings.upsert({ where: { id: true }, create: { id: true }, update: {} }),
    prisma.newsSave.findUnique({ where: { article_id_user_id: { article_id: id, user_id: user.id } }, select: { id: true } }),
    prisma.newsComment.count({ where: { article_id: id } }),
  ]);
  const profile = await profileOf(user.id);
  return {
    article: {
      id: a.id,
      title: a.title,
      excerpt: a.excerpt,
      content_html: settings.news_full_text ? a.content_html : null, // summary only when an Admin has switched full text off
      full_text: settings.news_full_text,
      image_url: a.image_url,
      source_url: a.source_url,
      published_at: a.published_at,
      industry_names: a.industry_names,
      themes: a.themes,
      reading_minutes: a.reading_minutes,
      ai_summary: settings.news_ai_enabled ? a.ai_summary : null,
      ai_tags: a.ai_tags,
      reason: bucketOf(a, profile).reason,
      saved: Boolean(saved),
      comment_count: comments,
    },
  };
}

async function requireArticle(id) {
  if (!(await prisma.newsArticle.findUnique({ where: { id }, select: { id: true } }))) throw notFound('Article not found');
}

export async function save(user, id) {
  await requireArticle(id);
  await prisma.newsSave.createMany({ data: [{ article_id: id, user_id: user.id }], skipDuplicates: true });
  return { saved: true };
}

export async function unsave(user, id) {
  await prisma.newsSave.deleteMany({ where: { article_id: id, user_id: user.id } });
  return { saved: false };
}

// ---- comments -------------------------------------------------------------------------------------------------------

const shapeComment = (c, user) => ({
  id: c.id,
  body: c.body,
  created_at: c.created_at,
  author: c.user,
  mine: c.user.id === user.id,
  can_delete: c.user.id === user.id || (user.perms ?? []).includes('content.manage'),
});

export async function listComments(user, id) {
  await requireArticle(id);
  const rows = await prisma.newsComment.findMany({ where: { article_id: id }, orderBy: { created_at: 'asc' }, take: 500, include: { user: { select: person } } });
  return { comments: rows.map((c) => shapeComment(c, user)) };
}

// The writer can remove their own comment; an Admin with content access can remove any.
export async function deleteComment(user, req, commentId) {
  const c = await prisma.newsComment.findUnique({ where: { id: commentId }, select: { id: true, user_id: true, article_id: true } });
  if (!c) throw notFound('Comment not found');
  if (c.user_id !== user.id && !(user.perms ?? []).includes('content.manage')) throw forbidden();
  await prisma.newsComment.delete({ where: { id: commentId } });
  audit(req, user.id, 'NEWS_COMMENT_DELETED', { article_id: c.article_id, comment_id: commentId, by_writer: c.user_id === user.id });
  return { message: 'Comment removed' };
}

// ---- Admin -------------------------------------------------------------------------------------------------------------

export async function adminStatus() {
  const [settings, count, summarised, cio] = await Promise.all([
    prisma.systemSettings.upsert({ where: { id: true }, create: { id: true }, update: {} }),
    prisma.newsArticle.count(),
    prisma.newsArticle.count({ where: { ai_summary: { not: null } } }),
    prisma.newsArticle.count({ where: { source: 'cioandleader' } }),
  ]);
  return {
    full_text: settings.news_full_text,
    synced_at: settings.news_synced_at,
    articles: count,
    sources: { etinsights: count - cio, cioandleader: cio },
    cio_synced_at: settings.news_cio_synced_at,
    ai_enabled: settings.news_ai_enabled,
    ai_configured: aiEnabled(), // a key is set on the server (the key itself is never sent)
    ai_summarised: summarised,
  };
}

// The Admin's news switches. Only the ones sent are changed.
export async function setNewsSettings(actor, req, { full_text, ai_enabled }) {
  const data = { ...(full_text !== undefined && { news_full_text: full_text }), ...(ai_enabled !== undefined && { news_ai_enabled: ai_enabled }) };
  await prisma.systemSettings.upsert({ where: { id: true }, create: { id: true, ...data }, update: data });
  audit(req, actor.id, 'NEWS_SETTINGS_CHANGED', { full_text, ai_enabled });
  return adminStatus();
}
