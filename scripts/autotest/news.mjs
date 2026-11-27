// Tests for step 7: business news from ET Insights. The tests start a tiny FAKE copy of the feed on port 4012,
// so the real website is never touched. Covers reading the feed, cleaning the text, "For you" order, save, comments.
import http from 'node:http';
import { CIO_THEME, cleanArticleHtml, decodeEntities, plainText, syncNews, toCioRow } from '../../src/features/news/news.sync.js';
import { readEventPage, readSummitLinks } from '../../src/features/events/etedge.import.js';

export async function runNews(h) {
  const { get, post, put, del, t, group, fail, eq, truthy, status, bad, prisma, tokens, admin, makeMember, login } = h;

  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  const eventually = async (fn, what) => {
    for (let i = 0; i < 25; i += 1) {
      if (await fn()) return;
      await wait(100);
    }
    fail(`never happened: ${what}`);
  };
  const iso = (daysAgo) => new Date(Date.now() - daysAgo * 86_400_000).toISOString().slice(0, 19);
  const ORIGIN = 'http://127.0.0.1:4012';

  // ---- the fake feed -----------------------------------------------------------------------------------------
  const cats = [
    { id: 40, name: 'Industry', parent: 0 },
    { id: 554, name: 'BFSI', parent: 40 },
    { id: 172, name: 'Healthcare', parent: 40 },
    { id: 334, name: 'Energy', parent: 40 },
    { id: 102, name: 'Brands Speak', parent: 0 },
    { id: 9425, name: 'Press Release', parent: 0 },
    { id: 24, name: 'Technology', parent: 0 },
    { id: 6135, name: 'Artificial Intelligence', parent: 24 },
    { id: 53, name: 'Featured Insights', parent: 0 },
    { id: 9977, name: 'Trending', parent: 0 },
  ];
  const evil = '<p onclick="steal()">Hello <b>world</b></p><script>alert(1)</script><style>body{display:none}</style><iframe src="https://evil.example"></iframe>'
    + '<a href="javascript:alert(1)">bad</a><a href="https://good.example/x">good</a><img src="http://insecure.example/a.png"><img src="https://ok.example/a.png" onerror="x()" alt="fine">'
    + '<svg onload="x()"></svg><form action="/x"><input name="a"></form><h1>Big</h1>';
  const fp = (id, over) => ({
    id,
    date_gmt: iso(3),
    modified_gmt: iso(3),
    link: `${ORIGIN}/industry/post-${id}/`,
    title: { rendered: `Post ${id}` },
    excerpt: { rendered: '<p>A short summary.</p>' },
    content: { rendered: '<p>Some text of the article.</p>' },
    categories: [554],
    _embedded: { 'wp:featuredmedia': [{ source_url: `https://img.example/${id}.jpg` }] },
    ...over,
  });
  const posts = [
    fp(1, { title: { rendered: 'Banks &amp; &#8220;rates&#8221;' }, categories: [554, 6135, 9977], tags: [902, 901, 903, 999], content: { rendered: evil }, date_gmt: iso(1), modified_gmt: iso(1) }),
    fp(2, { title: { rendered: 'Healthcare costs' }, categories: [172], date_gmt: iso(2), modified_gmt: iso(2) }),
    fp(3, { title: { rendered: 'Energy demand climbs' }, categories: [334], date_gmt: iso(4), modified_gmt: iso(4) }),
    fp(4, { title: { rendered: 'Sponsored' }, categories: [334, 102] }),
    fp(5, { title: { rendered: 'Release' }, categories: [554, 9425] }),
    fp(6, { title: { rendered: 'Not an industry' }, categories: [24, 6135] }),
    fp(7, { title: { rendered: 'Too old' }, categories: [554], date_gmt: iso(250), modified_gmt: iso(250) }),
    fp(8, { title: { rendered: 'Foreign' }, categories: [554], link: 'https://elsewhere.example/post-8/' }),
  ];
  const seen = [];
  let broken = false;
  const server = http.createServer((req, res) => {
    const url = new URL(req.url, ORIGIN);
    seen.push(url.pathname + url.search);
    if (broken) {
      res.writeHead(500).end('nope');
      return;
    }
    res.setHeader('Content-Type', 'application/json');
    const page = Number(url.searchParams.get('page') ?? 1);
    if (url.pathname === '/wp-json/wp/v2/tags') res.end(JSON.stringify([{ id: 901, name: 'RBI', count: 50 }, { id: 902, name: 'repo &amp; rate', count: 2 }, { id: 903, name: 'x', count: 9 }]));
    else if (url.pathname === '/wp-json/wp/v2/categories') res.end(JSON.stringify(page === 1 ? cats : []));
    else if (url.pathname === '/wp-json/wp/v2/posts') res.end(JSON.stringify(page === 1 ? posts : []));
    else res.writeHead(404).end('{}');
  });
  await new Promise((r) => server.listen(4012, '127.0.0.1', r));

  const byWp = (id) => prisma.newsArticle.findUnique({ where: { source_wp_id: { source: 'etinsights', wp_id: id } } });
  const people = {};

  try {
    group('35. Business news (ET Insights)');
    await t('NW-01 [clean] unsafe text is stripped; entities are decoded; plain text and reading time work', async () => {
      const out = cleanArticleHtml(evil);
      for (const bad1 of ['<script', 'onclick', 'onerror', 'onload', '<style', '<iframe', 'javascript:', '<form', '<input', '<svg', 'http://insecure', '<h1']) truthy(!out.includes(bad1), `still has ${bad1}`);
      for (const good of ['<b>world</b>', 'https://good.example/x', 'rel="noopener noreferrer nofollow"', 'target="_blank"', 'src="https://ok.example/a.png"', '<h2>Big</h2>']) truthy(out.includes(good), `lost ${good}`);
      eq(cleanArticleHtml('<img src="data:image/png;base64,AAAA">'), '', 'data pictures are removed');
      eq(cleanArticleHtml(''), '');
      eq(decodeEntities('Auto &amp; Transportation &#8217;s &#x41; &nope; &#0;'), 'Auto & Transportation ’s A &nope; ');
      eq(plainText('<p>Hello&nbsp;<b>there</b> &amp; you</p>'), 'Hello there & you');
    });

    await t('NW-02 [read the feed] only Industry articles are kept; Brands Speak, Press Release, other sites and old posts are left out', async () => {
      bad(await post_('/news/admin/sync', {}, tokens.kavita), [403]);
      bad(await post_('/news/admin/sync', {}, tokens.spoca), [403]);
      bad(await post_('/news/admin/sync', {}), [401]);
      const r = await post_('/news/admin/sync', {}, admin);
      status(r, 200);
      eq([r.body.skipped, r.body.saved], [false, 4], 'posts 1, 2, 3 and the old one are read; the old one is then removed');
      truthy(await byWp(1), 'post 1');
      truthy(await byWp(2), 'post 2');
      truthy(await byWp(3), 'post 3');
      for (const id of [4, 5, 6, 8]) eq(await byWp(id), null, `post ${id} is not kept`);
      eq(await byWp(7), null, 'a post older than six months is removed');
      const first = seen.find((s) => s.startsWith('/wp-json/wp/v2/posts'));
      truthy(first.includes('categories=554%2C172%2C334') && first.includes('categories_exclude=102%2C9425'), 'asks only for Industry categories and leaves two out');
      truthy(!first.includes('modified_after'), 'the first read is a full one');
    });

    await t('NW-03 [one article] title, summary, picture, industry, topics, reading time and the cleaned text are stored', async () => {
      const a = await byWp(1);
      eq(a.title, 'Banks & “rates”');
      eq(a.excerpt, 'A short summary.');
      eq(a.image_url, 'https://img.example/1.jpg');
      eq(a.industry_names, ['BFSI']);
      eq(a.themes, ['Artificial Intelligence', 'RBI', 'repo & rate'], 'categories first, then tags by use; Trending and the Industry group are not topics; one-letter tags are dropped');
      eq(a.source_url, `${ORIGIN}/industry/post-1/`);
      truthy(a.reading_minutes >= 1, 'reading time');
      truthy(!/<script|onclick|javascript:/.test(a.content_html), 'the saved text is clean');
      const bfsi = await prisma.industry.findFirst({ where: { name: 'BFSI' } });
      eq(a.industry_ids, [bfsi.id], 'mapped to the portal industry');
    });

    await t('NW-04 [again] a second read asks only for changes; two reads at once do not clash; a broken feed is a plain message', async () => {
      seen.length = 0;
      const r = await post_('/news/admin/sync', {}, admin);
      status(r, 200);
      truthy(seen.find((s) => s.startsWith('/wp-json/wp/v2/posts')).includes('modified_after='), 'asks only for changes');
      eq(await prisma.newsArticle.count(), 3, 'nothing was doubled');
      const both = await Promise.all([syncNews(), syncNews()]);
      eq(both.filter((x) => x.skipped).length, 1, 'one of two simultaneous reads is skipped');
      broken = true;
      const failed = await post_('/news/admin/sync', {}, admin);
      bad(failed, [502]);
      eq(await prisma.newsArticle.count(), 3, 'articles are kept when the feed is down');
      broken = false;
      const st = await get('/news/admin/status', admin);
      status(st, 200);
      eq([st.body.full_text, st.body.articles], [true, 3]);
      truthy(st.body.synced_at, 'last read time');
      bad(await get('/news/admin/status', tokens.kavita), [403]);
    });

    await t('NW-05 [old but saved] an article older than six months stays while a member has saved or commented on it', async () => {
      const k = await prisma.user.findFirst({ where: { email: 'kavita@autotest.invalid' } });
      const mk = (wp_id, extra) => prisma.newsArticle.create({ data: { wp_id, title: `Old ${wp_id}`, source_url: `${ORIGIN}/o${wp_id}`, published_at: new Date(Date.now() - 300 * 86_400_000), modified_at: new Date(), ...extra } });
      const keepSaved = await mk(9001, {});
      const keepComment = await mk(9002, {});
      await mk(9003, {});
      await prisma.newsSave.create({ data: { article_id: keepSaved.id, user_id: k.id } });
      await prisma.newsComment.create({ data: { article_id: keepComment.id, user_id: k.id, body: 'old thoughts' } });
      await post_('/news/admin/sync', {}, admin);
      truthy(await byWp(9001), 'saved one stays');
      truthy(await byWp(9002), 'commented one stays');
      eq(await byWp(9003), null, 'the rest are removed');
      await prisma.newsArticle.deleteMany({ where: { wp_id: { in: [9001, 9002] } } });
    });

    group('36. News: For you, save, comments');
    await t('NW-06 [setup] a reader in BFSI who likes Energy', async () => {
      const m = await makeMember(admin, 'newsreader');
      const bfsi = await prisma.industry.findFirst({ where: { name: 'BFSI' } });
      await prisma.user.update({ where: { id: m.id }, data: { is_first_login: false, profile_status: 'APPROVED', industry_id: bfsi.id } });
      await prisma.memberInterest.create({ data: { user_id: m.id, tag: 'Energy', tag_key: 'energy' } });
      people.reader = { ...m, token: await login(m.email), bfsi };
    });

    await t('NW-07 [for you] interests first, then my industry, then related industries, then the rest; each says why', async () => {
      const r = await get('/news', people.reader.token);
      status(r, 200);
      const titles = r.body.articles.map((a) => a.title);
      eq(titles[0], 'Energy demand climbs', 'matches an interest');
      eq(r.body.articles[0].reason, 'interest');
      eq(r.body.articles[0].why, 'Energy');
      eq(titles[1], 'Banks & “rates”', 'my own industry next');
      eq(r.body.articles[1].reason, 'industry');
      eq(r.body.total, 3);
      truthy(!JSON.stringify(r.body).includes('content_html'), 'the list carries no full text');
      for (const a of r.body.articles) truthy('saved' in a && 'comment_count' in a && 'reading_minutes' in a, 'card fields');
      const own = await get('/news?filter=industry', people.reader.token);
      eq(own.body.articles.map((a) => a.title), ['Banks & “rates”']);
      const related = await get('/news?filter=related', people.reader.token);
      const rel = new Set((await prisma.industry.findUnique({ where: { id: people.reader.bfsi.id } })).related_ids);
      const healthcare = await prisma.industry.findFirst({ where: { name: 'Healthcare' } });
      eq(related.body.articles.some((a) => a.title === 'Healthcare costs'), rel.has(healthcare.id), 'related follows the industry setting');
      const all = await get('/news?filter=all', people.reader.token);
      eq(all.body.articles.map((a) => a.title), ['Banks & “rates”', 'Healthcare costs', 'Energy demand climbs'], 'newest first');
      eq((await get('/news?filter=theme&theme=artificial%20intelligence', people.reader.token)).body.articles.map((a) => a.title), ['Banks & “rates”']);
      eq((await get('/news?filter=theme&theme=Nothing', people.reader.token)).body.total, 0);
      for (const q of ['filter=nope', 'filter=theme', 'page=0', 'page=51', 'page=x']) bad(await get(`/news?${q}`, people.reader.token), [400]);
      status(await get('/news', admin), 200);
      status(await get('/news', tokens.spoca), 200);
      bad(await get('/news'), [401]);
      const themes = await get('/news/themes', people.reader.token);
      status(themes, 200);
      eq(themes.body.themes, [{ name: 'Artificial Intelligence', count: 1 }, { name: 'RBI', count: 1 }, { name: 'repo & rate', count: 1 }]);
    });

    await t('NW-08 [read] the article opens in full; with full text switched off only the summary and a link remain', async () => {
      const a = await byWp(1);
      const r = await get(`/news/${a.id}`, people.reader.token);
      status(r, 200);
      truthy(r.body.article.content_html.includes('<b>world</b>'), 'full text');
      eq(r.body.article.full_text, true);
      eq(r.body.article.source_url, `${ORIGIN}/industry/post-1/`);
      bad(await put('/news/admin/settings', { full_text: false }, tokens.kavita), [403]);
      bad(await put('/news/admin/settings', { full_text: 'no' }, admin), [400]);
      bad(await put('/news/admin/settings', {}, admin), [400]);
      status(await put('/news/admin/settings', { full_text: false }, admin), 200);
      const short = await get(`/news/${a.id}`, people.reader.token);
      eq([short.body.article.content_html, short.body.article.full_text], [null, false]);
      truthy(short.body.article.excerpt && short.body.article.source_url, 'summary and link remain');
      status(await put('/news/admin/settings', { full_text: true }, admin), 200);
      bad(await get('/news/11111111-1111-4111-8111-111111111111', people.reader.token), [404]);
      bad(await get('/news/nope', people.reader.token), [400]);
      bad(await get(`/news/${a.id}`), [401]);
    });

    await t('NW-09 [save] members save and unsave; the Saved list shows them; staff cannot save', async () => {
      const a = await byWp(2);
      status(await post_(`/news/${a.id}/save`, {}, people.reader.token), 200);
      status(await post_(`/news/${a.id}/save`, {}, people.reader.token), 200); // twice is fine
      eq(await prisma.newsSave.count({ where: { article_id: a.id, user_id: people.reader.id } }), 1);
      eq((await get('/news?filter=saved', people.reader.token)).body.articles.map((x) => x.title), ['Healthcare costs']);
      eq((await get(`/news/${a.id}`, people.reader.token)).body.article.saved, true);
      eq((await get('/news?filter=saved', tokens.kavita)).body.total, 0, 'saves are personal');
      bad(await post_(`/news/${a.id}/save`, {}, admin), [403]);
      bad(await post_('/news/11111111-1111-4111-8111-111111111111/save', {}, people.reader.token), [404]);
      status(await del(`/news/${a.id}/save`, people.reader.token), 200);
      eq((await get('/news?filter=saved', people.reader.token)).body.total, 0);
    });

    await t('NW-10 [comments] nobody can add a comment; older ones can be read and removed; no text in the log', async () => {
      const a = await byWp(1);
      for (const tok of [people.reader.token, tokens.kavita, admin]) bad(await post_(`/news/${a.id}/comments`, { body: 'x' }, tok), [404]);
      bad(await post_(`/news/${a.id}/comments`, { body: 'x' }), [401, 404]);
      const old1 = await prisma.newsComment.create({ data: { article_id: a.id, user_id: people.reader.id, body: 'SECRET-COMMENT-TEXT' } });
      const old2 = await prisma.newsComment.create({ data: { article_id: a.id, user_id: (await prisma.user.findFirst({ where: { email: { contains: 'kavita' } }, select: { id: true } })).id, body: 'I agree' } });
      const seen = await get(`/news/${a.id}/comments`, tokens.arjun);
      status(seen, 200);
      eq(seen.body.comments.length, 2);
      truthy(!JSON.stringify(seen.body).includes('@autotest'), 'no email addresses');
      status(await del(`/news/comments/${old1.id}`, people.reader.token), 200); // the writer removes their own
      bad(await del(`/news/comments/${old2.id}`, people.reader.token), [403]); // not theirs
      status(await del(`/news/comments/${old2.id}`, admin), 200); // an Admin removes any
      bad(await del('/news/comments/nope', admin), [400]);
      await eventually(async () => (await prisma.auditLog.count({ where: { action: 'NEWS_COMMENT_DELETED' } })) >= 2, 'removals are logged');
      const logs = await prisma.auditLog.findMany({ where: { action: { startsWith: 'NEWS_COMMENT' } } });
      truthy(!JSON.stringify(logs).includes('SECRET-COMMENT-TEXT'), 'the comment text is not in the audit log');
    });

    await t('NW-11 [CIO&Leader] its articles get the CIO&Leader category, come first in the filters, and can be filtered', async () => {
      const SITE = 'https://www.cioandleader.com';
      const raw = { id: 1, date_gmt: iso(2), modified_gmt: iso(2), link: `${SITE}/a-1/`, title: { rendered: 'CIOs &amp; AI' }, excerpt: { rendered: '<p>Short</p>' }, content: { rendered: '<p>Body</p><script>x</script>' } };
      const row = toCioRow(raw, SITE);
      eq([row.source, row.wp_id, row.title, row.themes, row.industry_ids, row.content_html], ['cioandleader', 1, 'CIOs & AI', [CIO_THEME], [], '<p>Body</p>']);
      eq(toCioRow({ ...raw, link: 'https://elsewhere.example/x/' }, SITE), null, 'a post from another site is skipped');
      eq(toCioRow(raw, null), null, 'nothing is read when the site is switched off');
      // The same post number as ET Insights post 1: both are kept, as separate articles.
      const { source: _s, ...rest } = row;
      await prisma.newsArticle.create({ data: { ...rest, source: 'cioandleader' } });
      truthy(await byWp(1), 'the ET Insights article 1 is still there');
      const themes = (await get('/news/themes', people.reader.token)).body.themes;
      eq(themes[0], { name: CIO_THEME, count: 1 }, 'CIO&Leader is the first filter');
      eq((await get(`/news?filter=theme&theme=${encodeURIComponent(CIO_THEME)}`, people.reader.token)).body.articles.map((a) => a.title), ['CIOs & AI']);
      const st = await get('/news/admin/status', admin);
      eq(st.body.sources.cioandleader, 1);
      eq(st.body.sources.etinsights, st.body.articles - 1);
      await prisma.newsArticle.deleteMany({ where: { source: 'cioandleader' } });
    });

    await t('NW-12 [ET Edge summits] the date, time and place are read from an ET Edge event page', async () => {
      const page = (s) => `<html><script>var Date=1;</script><div>Date</div><span>${s}</span></html>`;
      eq(readEventPage(page('Date Dec 18 2026 Time 10:00 am - 6:05 pm Labels Summit Location Mumbai Category Summits')), {
        date: '2026-12-18',
        time: new Date('1970-01-01T10:00:00.000Z'),
        end_time: new Date('1970-01-01T18:05:00.000Z'),
        location: 'Mumbai',
      });
      eq(readEventPage(page('Date Jan 5 - 6 2027 Time 12:30 pm Location New Delhi Organizer ET Edge')), { date: '2027-01-05', time: new Date('1970-01-01T12:30:00.000Z'), end_time: null, location: 'New Delhi' });
      eq(readEventPage(page('Date Nov 27 2026 Location Aamby Valley, Lonavala Other Locations Location Name Category Summits')).location, 'Aamby Valley, Lonavala');
      eq(readEventPage(page('No date here')), null);
      const links = readSummitLinks(`
        <a class="x" data-event-id="12604" aria-label="BFSI" href="https://et-edge.com/conferences/bfsi-leadership/">a</a>
        <a data-event-id="12604" href="https://et-edge.com/other/">again</a>
        <a data-event-id="10058" href="https://gcc-insights.et-edge.com/summit/2026-bangalore-dec/?a=1&amp;b=2">b</a>
        <a data-event-id="7" href="javascript:alert(1)">bad</a>
        <a data-event-id="8" href="http://insecure.example/">bad</a>`);
      eq(Object.fromEntries(links), {
        12604: 'https://et-edge.com/conferences/bfsi-leadership/',
        10058: 'https://gcc-insights.et-edge.com/summit/2026-bangalore-dec/?a=1&b=2',
      }, 'each summit gets its own website; unsafe links are left out');
    });
  } finally {
    await new Promise((r) => server.close(r));
  }

  function post_(path, body, token) {
    return post(path, body, token);
  }
}
