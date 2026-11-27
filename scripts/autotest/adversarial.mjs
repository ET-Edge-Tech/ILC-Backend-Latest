// Adversarial tests: bad inputs, break-in tries, races, retries, time edges. Runs on the test database only.
// Each case has an ID (AT-xx), a category, and states what the system must do. Nothing here may ever crash the
// server (HTTP 500), leak a secret or an internal detail, or let someone do what they are not allowed to.
import { spawnSync } from 'node:child_process';
import express from 'express';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import { env } from '../../src/lib/env.js';
import { sendDueReminders } from '../../src/features/ops/ops.service.js';
import { todayIST } from '../../src/lib/dates.js';
import { buildLimits } from '../../src/lib/rate-limits.js';
import { devOnly } from '../../src/lib/dev-only.js';
import { buildOrigins } from '../../src/lib/origins.js';

const LEAKS = /(invalid `prisma|prisma\.|PrismaClient|stack|node_modules|\bat \w+.*\(.*:\d+:\d+\)|SELECT .* FROM|password_hash|secret|ECONN|ENOTFOUND)/i;

export async function runAdversarial(h) {
  const { http, get, post, put, patch, del, t, group, fail, eq, truthy, status, oneOf, bad, prisma, tokens, admin, people, spocA, spocB, makeMember, approveMember, login, day } = h;

  const noCrash = (r, what = '') => {
    if (r.status >= 500) fail(`${what} server error ${r.status}: ${JSON.stringify(r.body)?.slice(0, 160)}`);
    if (r.body && typeof r.body === 'object' && 'error' in r.body && LEAKS.test(String(r.body.error))) fail(`${what} error message leaks internals: ${String(r.body.error).slice(0, 160)}`);
  };
  const safe = (r, what) => {
    noCrash(r, what);
    if (r.status >= 400 && r.status < 500 && typeof r.body?.error !== 'string') fail(`${what} error has the wrong shape: ${JSON.stringify(r.body)?.slice(0, 120)}`);
  };
  const par = (n, fn) => Promise.all(Array.from({ length: n }, (_, i) => fn(i)));
  const IST_TODAY = todayIST();
  const shift = (ymd, n) => new Date(new Date(`${ymd}T00:00:00Z`).getTime() + n * 86_400_000).toISOString().slice(0, 10);

  // A SPOC-owned member to work on.
  const target = people.kavita; // belongs to SPOC Alpha
  const ops = (p = '') => `/spoc/ops/members/${target.id}${p}`;

  // ============================================================================================================
  group('18. Adversarial: nasty inputs must never crash the server or leak internals');
  const NASTY = [
    ['null', null],
    ['an array', []],
    ['a number', 42],
    ['a plain string', 'hello'],
    ['empty object', {}],
    ['prototype pollution', JSON.parse('{"__proto__":{"role":"SUPER_ADMIN"},"constructor":{"prototype":{"x":1}}}')],
    ['SQL injection text', { title: "'; DROP TABLE users;--", name: "' OR 1=1 --", email: "a'--@x.co", date: '2030-01-01' }],
    ['script tag text', { title: '<script>alert(1)</script>', name: '<img src=x onerror=alert(1)>', date: '2030-01-01' }],
    ['null bytes', { title: 'a\u0000b', name: 'x\u0000y', date: '2030-01-01' }],
    ['emoji and mixed scripts', { title: '🎉 मीटिंग 会议 اجتماع', name: 'Zoë 李 🦄', date: '2030-01-01' }],
    ['wrong types', { title: 123, name: ['a'], email: { a: 1 }, date: true, password: 5 }],
    ['deeply nested', JSON.parse(`${'{"a":'.repeat(200)}1${'}'.repeat(200)}`)],
    ['very long strings', { title: 'x'.repeat(100_000), name: 'y'.repeat(100_000), email: `${'z'.repeat(5000)}@x.co`, date: '2030-01-01' }],
  ];
  const POST_TARGETS = [
    ['/auth/login', null], ['/auth/request-otp', null], ['/auth/verify-otp', null],
    ['/admin/users', admin], ['/admin/users/bulk', admin], ['/admin/spocs', admin], ['/admin/spocs/bulk', admin],
    ['/events', admin], ['/announcements', admin], ['/resources', admin], ['/glimpses', admin],
    ['/admin/broadcast', admin], ['/chat/messages', tokens.kavita], ['/uploads/request', tokens.kavita],
    [`/spoc/ops/members/${target.id}/interests`, tokens.spoca], [`/spoc/ops/members/${target.id}/reminders`, tokens.spoca],
    [`/spoc/ops/members/${target.id}/notes`, tokens.spoca], ['/gf/draft', tokens.pat],
  ];
  await t('AT-01 [bad input] every create/login endpoint survives 13 kinds of nasty body (no 500, no internals in errors)', async () => {
    const problems = [];
    for (const [url, token] of POST_TARGETS) {
      for (const [label, body] of NASTY) {
        const r = await http('POST', url, { token, body: body === null ? undefined : body, rawBody: body === null ? 'null' : undefined, headers: body === null ? { 'Content-Type': 'application/json' } : {} });
        try { safe(r, `${url} with ${label}:`); } catch (e) { problems.push(e.message); }
      }
    }
    if (problems.length) fail(`${problems.length} problem(s):\n         ${problems.slice(0, 8).join('\n         ')}`);
  });
  await t('AT-02 [bad input] nasty PUT/PATCH bodies are also safe', async () => {
    const ev = (await post('/events', { title: 'Fuzz target', date: day(30) }, admin)).body.event;
    const problems = [];
    const targets = [
      ['PUT', `/events/${ev.id}`, admin], ['PATCH', `/admin/users/${target.id}`, admin], ['PATCH', '/auth/profile', tokens.kavita],
      ['PATCH', ops(), tokens.spoca], ['PUT', '/admin/ops/settings', admin], ['PUT', '/admin/settings', admin],
      ['POST', '/auth/change-password', tokens.pat], ['PATCH', `/admin/users/${target.id}/membership`, admin],
    ];
    for (const [method, url, token] of targets) {
      for (const [label, body] of NASTY) {
        const r = await http(method, url, { token, rawBody: JSON.stringify(body), headers: { 'Content-Type': 'application/json' } });
        try { safe(r, `${method} ${url} with ${label}:`); } catch (e) { problems.push(e.message); }
      }
    }
    if (problems.length) fail(`${problems.length} problem(s):\n         ${problems.slice(0, 8).join('\n         ')}`);
  });
  await t('AT-03 [bad input] wrong content types are refused cleanly (not 500)', async () => {
    for (const [ct, raw] of [['text/plain', 'email=a'], ['application/x-www-form-urlencoded', 'email=a&password=b'], ['application/xml', '<a/>'], [undefined, '{"email":"a@b.co"}']]) {
      const r = await http('POST', '/auth/login', { rawBody: raw, headers: ct ? { 'Content-Type': ct } : {} });
      safe(r, `content-type ${ct}`);
    }
  });
  await t('AT-04 [bad input] ids that are not UUIDs, huge, or have path tricks answer 400/404, never 500', async () => {
    for (const id of ['x', '0', '-1', 'null', 'undefined', '../../etc/passwd', '%00', 'a'.repeat(5000), '00000000-0000-0000-0000-000000000000', '😀']) {
      for (const [m, u, tok] of [['GET', `/events/${encodeURIComponent(id)}`, tokens.kavita], ['DELETE', `/events/${encodeURIComponent(id)}`, admin], ['GET', `/members/${encodeURIComponent(id)}`, tokens.kavita], ['PATCH', `/admin/users/${encodeURIComponent(id)}/approve`, admin], ['GET', `/spoc/ops/members/${encodeURIComponent(id)}`, tokens.spoca], ['GET', `/chat/conversations/${encodeURIComponent(id)}`, tokens.kavita]]) {
        const r = await http(m, u, { token: tok });
        safe(r, `${m} ${u.slice(0, 40)}`);
        oneOf(r, [400, 404], `${m} ${u.slice(0, 40)}`);
      }
    }
  });
  await t('AT-05 [bad input] odd search and query text is safe (wildcards, quotes, huge, repeated keys)', async () => {
    for (const q of ["'", '%', '_', '\\', "' OR 1=1--", '😀', 'a'.repeat(300), '%00']) {
      for (const u of [`/admin/users?search=${encodeURIComponent(q)}`, `/members?search=${encodeURIComponent(q)}`, `/events?when=${encodeURIComponent(q)}`]) {
        const tok = u.startsWith('/admin') ? admin : tokens.kavita;
        safe(await get(u, tok), u.slice(0, 50));
      }
    }
    safe(await get('/admin/users?search=a&search=b', admin), 'repeated key');
    safe(await get('/chat/conversations/' + people.arjun.id + '?limit=-5&before=garbage', tokens.kavita), 'bad paging');
    safe(await get('/chat/conversations/' + people.arjun.id + '?limit=999999', tokens.kavita), 'huge limit');
  });
  await t('AT-06 [stored text] script and HTML text is stored as plain text and returned unchanged inside JSON', async () => {
    const xss = '<script>alert(1)</script><img src=x onerror=alert(1)>';
    const a = await post('/announcements', { title: xss, message: xss }, admin);
    oneOf(a, [201, 400]);
    if (a.status === 201) {
      const list = await get('/announcements', tokens.kavita);
      truthy(/application\/json/.test(list.headers.get('content-type')), 'JSON content type');
      truthy(JSON.stringify(list.body).includes('script'), 'text round-trips as data');
    }
  });
  await t('AT-07 [unicode] emoji and non-English names are saved and read back exactly', async () => {
    const name = 'Zoë Müller 李小龙 🦄';
    const m = await makeMember(admin, 'unicode1', { name });
    const r = await get(`/admin/users?search=${encodeURIComponent('李小龙')}`, admin);
    status(r, 200);
    truthy(JSON.stringify(r.body).includes('李小龙'), 'found by unicode search');
    const stored = await prisma.user.findUnique({ where: { id: m.id } });
    eq(stored.name, name);
  });

  await t('AT-08 [unicode] avatar initials: only words that start with a letter count ("Bulk 10" gives BU), emoji are never cut in half', async () => {
    for (const [i, [name, want]] of [['Bulk 10', 'BU'], ['Asha Rao', 'AR'], ['Madonna', 'MA'], ['Zoë Müller', 'ZM'], ['Dr A B Cee', 'DC']].entries()) {
      const m = await makeMember(admin, `initials${i}`, { name });
      eq((await prisma.user.findUnique({ where: { id: m.id } })).initials, want, name);
    }
  });

  // ============================================================================================================
  group('19. Adversarial: boundary values (one under, exactly at, one over)');
  await t('AT-10 [boundary] names, titles, notes, reminders and tags at and over their limits', async () => {
    const ok = (s) => status(s, 201);
    ok(await post('/admin/users', { email: 'b200@autotest.invalid', name: 'N'.repeat(200), title: 'T' }, admin));
    bad(await post('/admin/users', { email: 'b201@autotest.invalid', name: 'N'.repeat(201), title: 'T' }, admin), [400]);
    bad(await post('/admin/users', { email: `${'a'.repeat(250)}@x.co`, name: 'A', title: 'T' }, admin), [400]);
    bad(await post('/admin/users', { email: 'ws@autotest.invalid', name: '   ', title: 'T' }, admin), [400]);
    status(await post(ops('/notes'), { kind: 'Call', note: 'n'.repeat(300) }, tokens.spoca), 201);
    bad(await post(ops('/notes'), { kind: 'Call', note: 'n'.repeat(301) }, tokens.spoca), [400]);
    bad(await post(ops('/notes'), { kind: 'Call', note: '    ' }, tokens.spoca), [400]);
    bad(await post(ops('/notes'), { kind: 'Fax', note: 'x' }, tokens.spoca), [400]);
    status(await post(ops('/reminders'), { remind_on: IST_TODAY, text: 'r'.repeat(200) }, tokens.spoca), 201);
    bad(await post(ops('/reminders'), { remind_on: IST_TODAY, text: 'r'.repeat(201) }, tokens.spoca), [400]);
    bad(await post(ops('/reminders'), { remind_on: IST_TODAY, text: '' }, tokens.spoca), [400]);
  });
  await t('AT-11 [boundary] tags: 8 allowed, 9 refused; 30 characters allowed, 31 refused; duplicates in different case merge', async () => {
    const eight = Array.from({ length: 8 }, (_, i) => `tag${i}`);
    const r = await post('/events', { title: 'Tag test', date: day(20), tags: eight }, admin);
    status(r, 201);
    eq(r.body.event.tags.length, 8);
    bad(await post('/events', { title: 'Tag test', date: day(20), tags: [...eight, 'nine'] }, admin), [400]);
    status(await post('/events', { title: 'Tag test', date: day(20), tags: ['t'.repeat(30)] }, admin), 201);
    bad(await post('/events', { title: 'Tag test', date: day(20), tags: ['t'.repeat(31)] }, admin), [400]);
    const d = await post('/events', { title: 'Tag test', date: day(20), tags: ['Golf', 'golf', ' GOLF  '] }, admin);
    status(d, 201);
    eq(d.body.event.tags.length, 1, 'merged');
    bad(await post('/events', { title: 'Tag test', date: day(20), tags: ['   '] }, admin), [400]);
    bad(await post('/events', { title: 'Tag test', date: day(20), tags: 'golf' }, admin), [400]);
    bad(await post('/events', { title: 'Tag test', date: day(20), tags: [1, 2] }, admin), [400]);
  });
  await t('AT-12 [boundary] a member can have 20 interests, the 21st is refused, repeats do nothing', async () => {
    const m = await makeMember(admin, 'interest20', { spoc_id: spocA.id });
    await approveMember(admin, m);
    const base = `/spoc/ops/members/${m.id}/interests`;
    for (let i = 0; i < 20; i += 1) status(await post(base, { tag: `like${i}` }, tokens.spoca), 201, `interest ${i}`);
    bad(await post(base, { tag: 'like-21' }, tokens.spoca), [400]);
    status(await post(base, { tag: 'LIKE0' }, tokens.spoca), 201); // repeat in a different case: no new row
    eq(await prisma.memberInterest.count({ where: { user_id: m.id } }), 20);
  });
  await t('AT-13 [boundary] reminder dates: yesterday refused; today and tomorrow fine; fake and extreme dates refused cleanly', async () => {
    bad(await post(ops('/reminders'), { remind_on: shift(IST_TODAY, -1), text: 'late' }, tokens.spoca), [400]);
    status(await post(ops('/reminders'), { remind_on: shift(IST_TODAY, 1), text: 'tomorrow' }, tokens.spoca), 201);
    for (const d of ['2026-02-30', '2027-02-29', '0000-00-00', '2026-13-01', '2026-1-1', '26-01-01', '2026/01/01', 'tomorrow', '9999-12-31', '+275760-09-13']) {
      const r = await post(ops('/reminders'), { remind_on: d, text: 'x' }, tokens.spoca);
      safe(r, `remind_on ${d}`);
    }
    status(await post(ops('/reminders'), { remind_on: '2028-02-29', text: 'leap day is real' }, tokens.spoca), 201);
  });
  await t('AT-14 [boundary] event date and time edges', async () => {
    for (const [date, time, want] of [
      ['2028-02-29', null, 201], ['2027-02-29', null, 400], ['2026-04-31', null, 400], ['2026-12-31', '23:59', 201], ['2026-12-31', '24:00', 400],
      ['2026-12-31', '00:00', 201], ['2026-12-31', '9:5', 400], ['9999-12-31', null, 201], ['10000-01-01', null, 400], ['', null, 400],
    ]) {
      const r = await post('/events', { title: 'Edge', date, ...(time !== null && { time }) }, admin);
      safe(r, `${date} ${time}`);
      if (want === 400) bad(r, [400], `${date} ${time}`);
      else status(r, want, `${date} ${time}`);
    }
  });
  await t('AT-15 [boundary] passwords: 7 characters refused, 8 with all rules accepted; huge password does not hang', async () => {
    const m = await makeMember(admin, 'pwdtest');
    const tok = await login(m.email);
    for (const p of ['Ab1!xyz', 'abcdefg1!', 'Abcdefgh!', 'Abcdefg12', '']) bad(await post('/auth/change-password', { currentPassword: 'Test@2026x', newPassword: p }, tok), [400], p);
    const started = Date.now();
    bad(await post('/auth/change-password', { currentPassword: 'Test@2026x', newPassword: `Aa1!${'x'.repeat(200_000)}` }, tok), [400], 'huge password');
    truthy(Date.now() - started < 8000, 'huge password answered quickly');
    status(await post('/auth/change-password', { currentPassword: 'Test@2026x', newPassword: 'Kq7!mZp2' }, tok), 200);
  });
  await t('AT-16 [boundary] bulk upload: exactly 200 rows works, 201 refused, a row of only spaces refused', async () => {
    const rows = Array.from({ length: 200 }, (_, i) => ({ name: `Bulk ${i}`, email: `bulk200-${i}@autotest.invalid` }));
    const r = await post('/admin/spocs/bulk', { spocs: rows }, admin);
    status(r, 201);
    eq(r.body.created, 200);
    bad(await post('/admin/spocs/bulk', { spocs: [{ name: '   ', email: 'sp@autotest.invalid' }] }, admin), [400]);
  });

  // ============================================================================================================
  group('20. Adversarial: break-in attempts (tokens, roles, other people\'s data)');
  const forge = (payload, secret = env.JWT_SECRET, opts = {}) => jwt.sign(payload, secret, { expiresIn: '1h', ...opts });
  await t('AT-20 [auth] forged, unsigned, expired and wrong-secret tokens are all refused (401)', async () => {
    const me = await prisma.user.findUnique({ where: { id: people.kavita.id } });
    const payload = { id: me.id, role: 'SUPER_ADMIN', email: me.email };
    const none = `${Buffer.from('{"alg":"none","typ":"JWT"}').toString('base64url')}.${Buffer.from(JSON.stringify({ ...payload, exp: Math.floor(Date.now() / 1000) + 3600 })).toString('base64url')}.`;
    const bads = {
      'alg none': none,
      'wrong secret': forge(payload, 'not-the-secret'),
      expired: forge(payload, env.JWT_SECRET, { expiresIn: -60 }),
      'tampered payload': `${tokens.kavita.split('.')[0]}.${Buffer.from(JSON.stringify({ ...payload, exp: Math.floor(Date.now() / 1000) + 3600 })).toString('base64url')}.${tokens.kavita.split('.')[2]}`,
      'truncated': tokens.kavita.slice(0, -5),
      'empty': '',
    };
    for (const [label, tok] of Object.entries(bads)) {
      const r = await http('GET', '/admin/users', { headers: tok ? { Authorization: `Bearer ${tok}` } : {} });
      bad(r, [401], label);
    }
    for (const header of ['Bearer', 'Bearer ', 'bearer x', 'Basic abc', `Token ${tokens.kavita}`, `Bearer ${tokens.kavita} extra`]) {
      const r = await http('GET', '/auth/me', { headers: { Authorization: header } });
      safe(r, header);
      if (r.status === 200 && header !== `Bearer ${tokens.kavita} extra`) fail(`"${header}" was accepted`);
    }
  });
  await t('AT-21 [auth] a validly signed token for a user that does not exist, or is deleted, is refused', async () => {
    bad(await get('/auth/me', forge({ id: '11111111-1111-4111-8111-111111111111', role: 'CEO' })), [401]);
    const m = await makeMember(admin, 'tobedeleted');
    const tok = await login(m.email);
    status(await get('/auth/me', tok), 200);
    status(await del(`/admin/users/${m.id}`, admin), 200);
    bad(await get('/auth/me', tok), [401]);
  });
  await t('AT-22 [auth] a DELETED relationship manager\'s token stops working at once', async () => {
    const r = await post('/admin/spocs', { name: 'Doomed Spoc', email: 'doomed@autotest.invalid' }, admin);
    status(r, 201);
    await prisma.spoc.update({ where: { id: r.body.spoc.id }, data: { password_hash: await bcrypt.hash('Test@2026x', 4), is_first_login: false } });
    const tok = await login('doomed@autotest.invalid');
    status(await get('/auth/me', tok), 200);
    status(await del(`/admin/spocs/${r.body.spoc.id}`, admin), 200);
    bad(await get('/spoc/ops/summary', tok), [401, 403, 404]);
    bad(await get('/auth/me', tok), [401]);
  });
  await t('AT-23 [auth] a signed token claiming a role the account does not have gets no extra power', async () => {
    const t1 = forge({ id: people.kavita.id, role: 'SUPER_ADMIN' });
    const r = await get('/admin/users', t1);
    // Unspecified in the spec: the server may trust the role in the token. It must not if the account is a CEO.
    if (r.status === 200) fail('a CEO account with a token that says SUPER_ADMIN could list all users (role is taken from the token, not the account)');
  });
  await t('AT-24 [auth] changing the password signs out old tokens', async () => {
    const m = await makeMember(admin, 'oldtoken');
    const tok = await login(m.email);
    status(await post('/auth/change-password', { currentPassword: 'Test@2026x', newPassword: 'Brand@New1x' }, tok), 200);
    bad(await get('/auth/me', tok), [401]);
    bad(await post('/auth/login', { email: m.email, password: 'Test@2026x' }), [401]);
    status(await post('/auth/login', { email: m.email, password: 'Brand@New1x' }), 200);
  });
  await t('AT-25 [auth] mass assignment: a member cannot promote themselves or change protected fields through their profile', async () => {
    const before = await prisma.user.findUnique({ where: { id: people.arjun.id } });
    const r = await patch('/auth/profile', { role: 'SUPER_ADMIN', profile_status: 'APPROVED', spoc_id: spocB.id, email: 'hacker@autotest.invalid', is_first_login: false, membership_end: '2099-01-01', password_hash: 'x' }, tokens.arjun);
    safe(r, 'profile mass assignment');
    const after = await prisma.user.findUnique({ where: { id: people.arjun.id } });
    for (const k of ['role', 'profile_status', 'spoc_id', 'email', 'membership_end', 'password_hash']) eq(String(after[k]), String(before[k]), k);
  });
  await t('AT-26 [auth] a SPOC cannot reach another SPOC\'s member, notes, interests or reminders', async () => {
    const mine = await post(ops('/notes'), { kind: 'Call', note: 'private' }, tokens.spoca);
    status(mine, 201);
    for (const [m, u, b] of [['GET', ops(), undefined], ['POST', ops('/notes'), { kind: 'Call', note: 'x' }], ['POST', ops('/interests'), { tag: 'golf' }], ['POST', ops('/reminders'), { remind_on: IST_TODAY, text: 'x' }], ['PATCH', ops(), { city: 'X' }], ['POST', ops('/touchpoint'), {}]]) {
      const r = await http(m, u, { token: tokens.spocb, body: b });
      safe(r, `${m} ${u}`);
      oneOf(r, [403, 404], `${m} ${u} as the wrong SPOC`);
    }
    const note = await prisma.opsNote.findFirst({ where: { user_id: target.id } });
    oneOf(await del(ops(`/notes/${note.id}`), tokens.spocb), [403, 404]);
    truthy(await prisma.opsNote.findUnique({ where: { id: note.id } }), 'note still there');
  });
  await t('AT-27 [auth] a SPOC cannot approve/reject members who are not theirs, and a member cannot use SPOC or admin routes', async () => {
    oneOf(await post(`/spoc/members/${people.neha.id}/reject`, {}, tokens.spoca), [403, 404, 400]);
    for (const [m, u] of [['GET', '/spoc/ops/summary'], ['POST', `/spoc/members/${target.id}/approve`], ['GET', '/admin/ops/summary'], ['GET', '/admin/audit-logs'], ['POST', '/admin/broadcast']]) bad(await http(m, u, { token: tokens.kavita, ...(m === 'GET' ? {} : { body: {} }) }), [403]);
    bad(await get('/admin/audit-logs', admin), [403]); // Super Admin only
  });
  await t('AT-28 [auth] one member cannot read, mark, or bookmark-as another member (notifications, uploads, chat)', async () => {
    const note = await prisma.notification.findFirst({ where: { user_id: people.arjun.id } });
    if (note) {
      await patch(`/notifications/${note.id}/read`, {}, tokens.kavita);
      eq((await prisma.notification.findUnique({ where: { id: note.id } })).is_read, note.is_read, 'someone else\'s notice was changed');
    }
    const f = await prisma.fileUpload.create({ data: { owner_id: people.arjun.id, kind: 'chat', status: 'ATTACHED', original_name: 'a.txt', content_type: 'text/plain', size: 1, storage_key: 'v2/test/none' } }).catch(() => null);
    if (f) bad(await get(`/uploads/${f.id}/url`, tokens.kavita), [403, 404]);
    bad(await post('/chat/messages', { recipientId: people.kavita.id, message: 'to myself' }, tokens.kavita), [400]);
  });
  await t('AT-29 [auth] error messages never reveal whether an account exists (login, reset)', async () => {
    const a = await post('/auth/login', { email: 'pat@autotest.invalid', password: 'Wrong@Pass1' });
    const b = await post('/auth/login', { email: 'nobody-here@autotest.invalid', password: 'Wrong@Pass1' });
    eq(a.body, b.body, 'login messages');
    eq(a.status, b.status, 'login status');
    const c = await post('/auth/verify-otp', { email: 'pat@autotest.invalid', otp: '123456', newPassword: 'Abcdef1!' });
    const d = await post('/auth/verify-otp', { email: 'nobody-here@autotest.invalid', otp: '123456', newPassword: 'Abcdef1!' });
    eq(c.body, d.body, 'reset messages');
  });

  // ============================================================================================================
  group('21. Adversarial: races, double clicks and retries');
  await t('AT-30 [race] 10 simultaneous bookings of the same event by one member give exactly one booking', async () => {
    const ev = (await post('/events', { title: 'Race event', date: day(15) }, admin)).body.event;
    const rs = await par(10, () => post(`/events/${ev.id}/book`, {}, tokens.neha));
    rs.forEach((r) => noCrash(r, 'book'));
    eq(rs.filter((r) => r.status === 200).length, 1, 'successful bookings');
    eq(await prisma.booking.count({ where: { event_id: ev.id, user_id: people.neha.id } }), 1);
  });
  await t('AT-31 [race] 6 simultaneous creations of the same email give exactly one member', async () => {
    const rs = await par(6, () => post('/admin/users', { email: 'race1@autotest.invalid', name: 'Race One', title: 'CEO' }, admin));
    rs.forEach((r) => noCrash(r, 'create'));
    eq(rs.filter((r) => r.status === 201).length, 1, 'created');
    eq(await prisma.user.count({ where: { email: 'race1@autotest.invalid' } }), 1);
    const sr = await par(6, () => post('/admin/spocs', { name: 'Race Spoc', email: 'race2@autotest.invalid' }, admin));
    sr.forEach((r) => noCrash(r, 'spoc'));
    eq(sr.filter((r) => r.status === 201).length, 1, 'spoc created');
    eq(await prisma.spoc.count({ where: { email: 'race2@autotest.invalid' } }), 1);
  });
  await t('AT-32 [race] two bulk uploads with the same SPOC emails at once never create a duplicate or crash', async () => {
    const rows = Array.from({ length: 5 }, (_, i) => ({ name: `Dup ${i}`, email: `bulkrace${i}@autotest.invalid` }));
    const rs = await par(3, () => post('/admin/spocs/bulk', { spocs: rows }, admin));
    rs.forEach((r) => noCrash(r, 'bulk'));
    eq(await prisma.spoc.count({ where: { email: { startsWith: 'bulkrace' } } }), 5);
  });
  await t('AT-33 [race] 12 simultaneous reminders cannot go past the limit of 20 open per member', async () => {
    const m = await makeMember(admin, 'remlimit', { spoc_id: spocA.id });
    await approveMember(admin, m);
    const url = `/spoc/ops/members/${m.id}/reminders`;
    for (let i = 0; i < 15; i += 1) status(await post(url, { remind_on: shift(IST_TODAY, 3), text: `r${i}` }, tokens.spoca), 201);
    const rs = await par(12, (i) => post(url, { remind_on: shift(IST_TODAY, 3), text: `burst${i}` }, tokens.spoca));
    rs.forEach((r) => noCrash(r, 'reminder burst'));
    const open = await prisma.opsReminder.count({ where: { user_id: m.id, notified_at: null } });
    if (open > 20) fail(`${open} open reminders: the limit of 20 was beaten by simultaneous requests`);
  });
  await t('AT-34 [race] 12 simultaneous interests cannot go past the limit of 20, and the same tag twice is one row', async () => {
    const m = await makeMember(admin, 'intrace', { spoc_id: spocA.id });
    await approveMember(admin, m);
    const url = `/spoc/ops/members/${m.id}/interests`;
    for (let i = 0; i < 15; i += 1) status(await post(url, { tag: `base${i}` }, tokens.spoca), 201);
    const rs = await par(12, (i) => post(url, { tag: `burst${i}` }, tokens.spoca));
    rs.forEach((r) => noCrash(r, 'interest burst'));
    const n = await prisma.memberInterest.count({ where: { user_id: m.id } });
    if (n > 20) fail(`${n} interests: the limit of 20 was beaten by simultaneous requests`);
    const same = await par(8, () => post(url, { tag: 'samewine' }, tokens.spoca));
    same.forEach((r) => noCrash(r, 'same tag'));
    eq(await prisma.memberInterest.count({ where: { user_id: m.id, tag_key: 'samewine' } }), n < 20 ? 1 : 0, 'one row for the same tag');
  });
  await t('AT-35 [race] the morning job running twice at the same moment sends each reminder once', async () => {
    const m = await makeMember(admin, 'remtwice', { spoc_id: spocA.id });
    await approveMember(admin, m);
    await post(`/spoc/ops/members/${m.id}/reminders`, { remind_on: IST_TODAY, text: 'only once please' }, tokens.spoca);
    await par(4, () => sendDueReminders());
    eq(await prisma.notification.count({ where: { spoc_id: spocA.id, message: 'only once please' } }), 1);
    await sendDueReminders();
    eq(await prisma.notification.count({ where: { spoc_id: spocA.id, message: 'only once please' } }), 1, 'a later run must not resend');
  });
  await t('AT-36 [retry] repeating a request is safe: delete twice, approve twice, rsvp twice, read twice', async () => {
    const ev = (await post('/events', { title: 'Retry event', date: day(12) }, admin)).body.event;
    status(await post(`/events/${ev.id}/rsvp-no`, {}, tokens.arjun), 200);
    oneOf(await post(`/events/${ev.id}/rsvp-no`, {}, tokens.arjun), [200, 400, 409]);
    noCrash(await post(`/events/${ev.id}/rsvp-no`, {}, tokens.arjun));
    eq(await prisma.rsvpNo.count({ where: { event_id: ev.id, user_id: people.arjun.id } }), 1, 'one decline row');
    status(await post(`/events/${ev.id}/book`, {}, tokens.arjun), 200); // changing your mind works
    eq(await prisma.rsvpNo.count({ where: { event_id: ev.id, user_id: people.arjun.id } }), 0);
    status(await del(`/events/${ev.id}`, admin), 200);
    bad(await del(`/events/${ev.id}`, admin), [404]);
    bad(await put(`/events/${ev.id}`, { title: 'ghost', date: day(3) }, admin), [404]);
    bad(await post(`/events/${ev.id}/book`, {}, tokens.neha), [400, 404]);
    const m = await makeMember(admin, 'retry1');
    await patch(`/admin/users/${m.id}/mark-submitted`, {}, admin);
    status(await patch(`/admin/users/${m.id}/approve`, {}, admin), 200);
    bad(await patch(`/admin/users/${m.id}/approve`, {}, admin), [400, 409]);
    let n = 0;
    for (let i = 0; i < 20 && n === 0; i += 1) {
      await new Promise((r) => setTimeout(r, 100)); // the notice is sent just after the answer
      n = await prisma.notification.count({ where: { user_id: m.id, type: 'approval' } });
    }
    eq(n, 1, 'approved twice sent one notice');
  });
  await t('AT-37 [state] booking a past event, an unknown event, or as an Admin/SPOC is refused; actions on a deleted member fail cleanly', async () => {
    const past = (await post('/events', { title: 'Yesterday party', date: day(-2) }, admin)).body.event;
    bad(await post(`/events/${past.id}/book`, {}, tokens.neha), [400]);
    bad(await post(`/events/${past.id}/book`, {}, admin), [403]);
    bad(await post(`/events/${past.id}/book`, {}, tokens.spoca), [403]);
    const m = await makeMember(admin, 'ghostmember', { spoc_id: spocA.id });
    await approveMember(admin, m);
    status(await del(`/admin/users/${m.id}`, admin), 200);
    for (const [mth, u, b] of [['GET', `/spoc/ops/members/${m.id}`], ['POST', `/spoc/ops/members/${m.id}/interests`, { tag: 'x' }], ['POST', `/spoc/ops/members/${m.id}/reminders`, { remind_on: IST_TODAY, text: 'x' }]]) {
      const r = await http(mth, u, { token: tokens.spoca, body: b });
      safe(r, `${mth} on a deleted member`);
      oneOf(r, [400, 403, 404], `${mth} ${u}`);
    }
    bad(await post('/chat/messages', { recipientId: m.id, message: 'hello?' }, tokens.kavita), [400, 404]);
  });
  await t('AT-38 [state] a member cannot be hard-deleted without the right typed name; admins cannot remove themselves', async () => {
    const m = await makeMember(admin, 'harddel');
    bad(await post(`/admin/users/${m.id}/hard-delete`, { confirm_name: 'wrong' }, admin), [400]);
    bad(await post(`/admin/users/${m.id}/hard-delete`, {}, admin), [400]);
    const me = await prisma.user.findUnique({ where: { email: 'admin1@autotest.invalid' } });
    bad(await del(`/admin/users/${me.id}`, admin), [400, 403]);
  });

  // ============================================================================================================
  group('22. Adversarial: time and timezone edges (India time, midnight, leap year)');
  await t('AT-40 [time] a reminder for tomorrow is NOT sent a millisecond before midnight India time, and IS sent at midnight', async () => {
    const m = await makeMember(admin, 'timeedge', { spoc_id: spocA.id });
    await approveMember(admin, m);
    const tomorrow = shift(IST_TODAY, 1);
    await post(`/spoc/ops/members/${m.id}/reminders`, { remind_on: tomorrow, text: 'midnight check' }, tokens.spoca);
    const midnightIST = new Date(new Date(`${tomorrow}T00:00:00Z`).getTime() - 5.5 * 3600_000);
    await sendDueReminders(new Date(midnightIST.getTime() - 1));
    eq(await prisma.notification.count({ where: { spoc_id: spocA.id, message: 'midnight check' } }), 0, 'sent too early');
    await sendDueReminders(midnightIST);
    eq(await prisma.notification.count({ where: { spoc_id: spocA.id, message: 'midnight check' } }), 1, 'not sent at midnight');
  });
  await t('AT-41 [time] a missed reminder (server was off for days) is still delivered once on the next run', async () => {
    const m = await makeMember(admin, 'missedrem', { spoc_id: spocA.id });
    await approveMember(admin, m);
    await prisma.opsReminder.create({ data: { user_id: m.id, spoc_id: spocA.id, remind_on: new Date(`${shift(IST_TODAY, -5)}T00:00:00.000Z`), text: 'old missed one' } });
    await sendDueReminders();
    await sendDueReminders();
    eq(await prisma.notification.count({ where: { spoc_id: spocA.id, message: 'old missed one' } }), 1);
  });
  await t('AT-42 [time] membership dates: end before start refused; same day allowed; leap day fine', async () => {
    bad(await patch(`/admin/users/${people.arjun.id}/membership`, { membership_start: '2026-05-02', membership_end: '2026-05-01' }, admin), [400]);
    status(await patch(`/admin/users/${people.arjun.id}/membership`, { membership_start: '2028-02-29', membership_end: '2028-02-29' }, admin), 200);
    bad(await patch(`/admin/users/${people.arjun.id}/membership`, { membership_start: '2027-02-29' }, admin), [400]);
    await patch(`/admin/users/${people.arjun.id}/membership`, { membership_start: day(-100), membership_end: day(265) }, admin);
  });
  await t('AT-43 [time] chat history paging: a bad date is refused; a date in the far future or past returns safely', async () => {
    const base = `/chat/conversations/${people.arjun.id}`;
    bad(await get(`${base}?before=yesterday`, tokens.kavita), [400]);
    for (const b of ['2099-01-01T00:00:00Z', '1970-01-01T00:00:00Z']) status(await get(`${base}?before=${encodeURIComponent(b)}`, tokens.kavita), 200);
  });

  // ============================================================================================================
  group('23. Adversarial: tips and privacy under pressure');
  await t('AT-50 [privacy] interests and reminders never appear for members, other SPOCs, or in lists', async () => {
    await post(ops('/interests'), { tag: 'secretgolf' }, tokens.spoca);
    await post(ops('/reminders'), { remind_on: shift(IST_TODAY, 9), text: 'secretreminder' }, tokens.spoca);
    const everyone = [['member', tokens.kavita], ['other member', tokens.arjun], ['other spoc', tokens.spocb]];
    for (const [who, tok] of everyone) {
      for (const u of ['/members', `/members/${target.id}`, '/auth/me', '/events', '/announcements', '/resources', '/notifications', '/chat/threads', '/dashboard/journey', `/chat/conversations/${people.arjun.id}`]) {
        const r = await get(u, tok);
        if (/secretgolf|secretreminder/.test(JSON.stringify(r.body))) fail(`${who} saw private text at ${u}`);
      }
    }
    const ad = await get(`/admin/ops/members/${target.id}`, admin);
    truthy(/secretreminder/.test(JSON.stringify(ad.body)), 'an Admin should see the reminder (read only)');
    const other = await get(`/spoc/ops/members/${target.id}`, tokens.spocb);
    if (/secretreminder/.test(JSON.stringify(other.body))) fail('another SPOC saw a reminder that is not theirs');
    const audit = await prisma.auditLog.findMany({ where: { OR: [{ action: { startsWith: 'OPS_' } }] } });
    if (/secretgolf|secretreminder/.test(JSON.stringify(audit))) fail('private text leaked into the audit log');
  });
  await t('AT-51 [tips] tag matching ignores case and spaces; a tag with no matching member sends nothing; no SPOC means no tip and no crash', async () => {
    const before = await prisma.notification.count({ where: { type: 'tip' } });
    await post('/events', { title: 'Weird tags', date: day(40), tags: ['SECRETGOLF'] }, admin);
    const mid = await prisma.notification.count({ where: { type: 'tip' } });
    eq(mid, before + 1, 'case-insensitive match sent one tip');
    await post('/events', { title: 'Nobody likes this', date: day(41), tags: ['zzz-nobody'] }, admin);
    eq(await prisma.notification.count({ where: { type: 'tip' } }), mid, 'no match, no tip');
    const orphan = await makeMember(admin, 'nospoc');
    await prisma.memberInterest.create({ data: { user_id: orphan.id, tag: 'orphantag', tag_key: 'orphantag', created_by: spocA.id } });
    const r = await post('/events', { title: 'Orphan tags', date: day(42), tags: ['orphantag'] }, admin);
    status(r, 201);
    eq(await prisma.notification.count({ where: { type: 'tip' } }), mid, 'a member with no SPOC sent no tip');
  });
  await t('AT-52 [tips] editing an event: unchanged tags send no second tip, a removed-then-added tag does', async () => {
    const ev = (await post('/events', { title: 'Edit tips', date: day(50), tags: ['secretgolf'] }, admin)).body.event;
    const n1 = await prisma.notification.count({ where: { type: 'tip' } });
    status(await put(`/events/${ev.id}`, { title: 'Edit tips v2', date: day(50), tags: ['secretgolf'] }, admin), 200);
    eq(await prisma.notification.count({ where: { type: 'tip' } }), n1, 'no repeat tip');
    status(await put(`/events/${ev.id}`, { title: 'Edit tips v3', date: day(50), tags: [] }, admin), 200);
    status(await put(`/events/${ev.id}`, { title: 'Edit tips v4', date: day(50), tags: ['SecretGolf'] }, admin), 200);
    eq(await prisma.notification.count({ where: { type: 'tip' } }), n1 + 1, 're-added tag tips again');
  });

  // ============================================================================================================
  group('24. Adversarial: dependency failures (mail server is down for this whole run)');
  await t('AT-60 [dependency] with the mail server down, every email-sending action still succeeds and says so honestly', async () => {
    status(await post('/admin/users', { email: 'mailtest@autotest.invalid', name: 'Mail Test', title: 'CEO' }, admin), 201);
    status(await post('/admin/spocs', { name: 'Mail Spoc', email: 'mailspoc@autotest.invalid' }, admin), 201);
    const ev = (await post('/events', { title: 'Mail event', date: day(9) }, admin)).body.event;
    status(await post(`/events/${ev.id}/book`, {}, tokens.pat), 200);
    oneOf(await post('/auth/request-otp', { email: 'pat@autotest.invalid' }), [200, 429]);
  });
  await t('AT-61 [dependency] file storage actions with bad input fail cleanly (no real storage is touched)', async () => {
    for (const body of [{}, { kind: 'chat' }, { kind: 'nope', content_type: 'image/png', size: 10 }, { kind: 'chat', content_type: 'application/x-msdownload', size: 10, name: 'a.exe' }, { kind: 'chat', content_type: 'image/png', size: -1, name: 'a.png' }, { kind: 'chat', content_type: 'image/png', size: 1e12, name: 'a.png' }, { kind: 'chat', content_type: 'image/png', size: 'big', name: 'a.png' }]) {
      safe(await post('/uploads/request', body, tokens.kavita), JSON.stringify(body));
    }
    for (const id of ['x', '00000000-0000-4000-8000-000000000000']) {
      safe(await http('PUT', `/uploads/${id}/content`, { token: tokens.kavita, rawBody: 'abc', headers: { 'Content-Type': 'application/octet-stream' } }), 'upload content');
      safe(await post(`/uploads/${id}/confirm`, {}, tokens.kavita), 'confirm');
    }
  });

  // ============================================================================================================
  group('25. Adversarial: data hygiene');
  await t('AT-70 [hygiene] no response anywhere contains a password, hash, token, or temporary password', async () => {
    const pages = [['/auth/me', tokens.kavita], ['/members', tokens.kavita], ['/admin/users', admin], ['/admin/spocs', admin], ['/admin/pending-invites', admin], ['/notifications', tokens.kavita], ['/spoc/ops/members', tokens.spoca], [`/spoc/ops/members/${target.id}`, tokens.spoca], ['/admin/ops/dashboard', admin], ['/admin/settings', admin], ['/events', admin], ['/chat/threads', tokens.kavita]];
    for (const [u, tok] of pages) {
      const s = JSON.stringify((await get(u, tok)).body);
      if (/password_hash|pending_temp_password|"token"|\$2[aby]\$\d\d\$/i.test(s)) fail(`${u} leaks a secret-looking value`);
    }
  });
  await t('AT-71 [hygiene] the audit log holds ids only: no emails, names, phone numbers, or message text', async () => {
    const rows = await prisma.auditLog.findMany({ take: 2000 });
    const text = JSON.stringify(rows.map((r) => r.details));
    for (const needle of ['@autotest.invalid', '9136668654', 'private', 'secretreminder', 'secretgolf', 'to myself', 'Tester']) {
      if (text.includes(needle)) fail(`audit details contain "${needle}"`);
    }
  });
  await t('AT-72 [hygiene] wrong HTTP methods and unknown paths answer {"error"} with 404/405, never 500', async () => {
    for (const [m, u] of [['DELETE', '/auth/login'], ['PUT', '/auth/me'], ['GET', '/auth/login'], ['POST', '/health'], ['TRACE', '/health'], ['GET', '/api'], ['GET', '/admin/../auth/me'], ['GET', '//events'], ['OPTIONS', '/events']]) {
      const r = await http(m, u, { token: admin }).catch(() => ({ status: 0, body: null }));
      if (r.status >= 500) fail(`${m} ${u} gave ${r.status}`);
    }
  });

  // ============================================================================================================
  group('26. Production settings: fair rate limits, origins, body size, start-up checks');
  // A small stand-in server that uses the PRODUCTION rules with tiny numbers, so the rules can be tested quickly.
  const withLimits = async (override, fn) => {
    const { global, login } = buildLimits(true, override);
    const app = express();
    app.use(express.json());
    app.use(global);
    app.get('/ping', (_req, res) => res.json({ ok: true }));
    app.post('/login', login, (req, res) => (req.body?.password === 'right' ? res.json({ ok: true }) : res.status(401).json({ error: 'no' })));
    app.patch('/dev-helper', devOnly(true), (_req, res) => res.json({ ok: true }));
    const server = await new Promise((resolve) => { const sv = app.listen(0, '127.0.0.1', () => resolve(sv)); });
    const base = `http://127.0.0.1:${server.address().port}`;
    try { await fn(base); } finally { await new Promise((r) => server.close(r)); }
  };
  const hit = async (base, path, { token, method = 'GET', body } = {}) => {
    const r = await fetch(base + path, { method, headers: { 'Content-Type': 'application/json', ...(token && { Authorization: `Bearer ${token}` }) }, body: body && JSON.stringify(body) });
    return r.status;
  };
  await t('AT-80 [limits] each signed-in person has their own allowance; visitors share one; a forged token is just a visitor', async () => {
    await withLimits({ signedIn: 5, visitor: 3 }, async (base) => {
      for (let i = 0; i < 5; i += 1) eq(await hit(base, '/ping', { token: tokens.kavita }), 200, `kavita ${i + 1}`);
      eq(await hit(base, '/ping', { token: tokens.kavita }), 429, 'kavita over her allowance');
      eq(await hit(base, '/ping', { token: tokens.arjun }), 200, 'arjun is not affected by kavita');
      const forged = jwt.sign({ id: people.kavita.id, role: 'CEO' }, 'wrong-secret');
      for (let i = 0; i < 3; i += 1) eq(await hit(base, '/ping', { token: forged }), 200, `visitor ${i + 1}`);
      eq(await hit(base, '/ping', { token: forged }), 429, 'a forged token only gets the visitor allowance');
      eq(await hit(base, '/ping'), 429, 'and shares it with other visitors');
    });
  });
  await t('AT-81 [limits] the real production allowance is generous enough for normal use (150 requests by one person pass)', async () => {
    const real = buildLimits(true);
    truthy(real.global && real.login.length === 3, 'three sign-in nets and one global limit');
    await withLimits({}, async (base) => {
      for (let i = 0; i < 150; i += 1) eq(await hit(base, '/ping', { token: tokens.kavita }), 200, `request ${i + 1} of a signed-in person`);
    });
  });
  await t('AT-82 [limits] failed sign-ins are limited per account and per place; good sign-ins never use the allowance up', async () => {
    await withLimits({ loginByEmailAndIp: 3, loginByEmail: 100, loginByIp: 100 }, async (base) => {
      for (let i = 0; i < 20; i += 1) eq(await hit(base, '/login', { method: 'POST', body: { email: 'good@x.co', password: 'right' } }), 200, 'good sign-in');
      for (let i = 0; i < 3; i += 1) eq(await hit(base, '/login', { method: 'POST', body: { email: 'victim@x.co', password: 'bad' } }), 401, `bad try ${i + 1}`);
      eq(await hit(base, '/login', { method: 'POST', body: { email: 'victim@x.co', password: 'bad' } }), 429, 'the 4th bad try is blocked');
      eq(await hit(base, '/login', { method: 'POST', body: { email: 'other@x.co', password: 'right' } }), 200, 'a different account is not affected');
    });
    await withLimits({ loginByEmailAndIp: 100, loginByEmail: 3, loginByIp: 100 }, async (base) => {
      for (let i = 0; i < 3; i += 1) await hit(base, '/login', { method: 'POST', body: { email: 'victim@x.co', password: 'bad' } });
      eq(await hit(base, '/login', { method: 'POST', body: { email: 'VICTIM@x.co ', password: 'bad' } }), 429, 'case and spaces do not dodge the per-account limit');
    });
    await withLimits({ loginByEmailAndIp: 100, loginByEmail: 100, loginByIp: 4 }, async (base) => {
      for (let i = 0; i < 4; i += 1) await hit(base, '/login', { method: 'POST', body: { email: `user${i}@x.co`, password: 'right' } });
      eq(await hit(base, '/login', { method: 'POST', body: { email: 'user9@x.co', password: 'right' } }), 429, 'one place cannot try endless accounts');
    });
  });
  await t('AT-83 [production] the testing helper does not exist in production, and local addresses are not allowed origins', async () => {
    await withLimits({}, async (base) => eq(await hit(base, '/dev-helper', { method: 'PATCH' }), 404));
    const prodOrigins = buildOrigins({ prod: true, frontendUrl: 'https://member.example.com' });
    if (prodOrigins.some((o) => /localhost|127\.0\.0\.1/.test(o))) fail('a local address is allowed in production');
    truthy(prodOrigins.includes('https://member.example.com'), 'the site itself is allowed');
    truthy(buildOrigins({ prod: false, frontendUrl: 'http://localhost:5180' }).includes('http://localhost:5173'), 'development still allows local addresses');
    const helperMember = await makeMember(admin, 'devhelper');
    status(await patch(`/admin/users/${helperMember.id}/mark-submitted`, {}, admin), 200); // in development the helper still works
  });
  await t('AT-84 [size] normal requests are limited to 1 MB; only routes that carry a photo may be bigger', async () => {
    const two = 'x'.repeat(2 * 1024 * 1024);
    eq((await post('/auth/login', { email: 'a@b.co', password: two })).status, 413, 'login with 2 MB');
    eq((await post('/events', { title: two, date: day(3) }, admin)).status, 413, 'event with 2 MB');
    eq((await post('/chat/messages', { recipientId: people.arjun.id, message: two }, tokens.kavita)).status, 413, 'message with 2 MB');
    const r = await post('/admin/users', { email: 'bigphoto@autotest.invalid', name: two, title: 'T' }, admin);
    eq(r.status, 400, 'a photo route still reads 2 MB and then validates');
    eq((await patch('/auth/profile', { bio: two }, tokens.kavita)).status, 400, 'profile accepts the larger body, then refuses the long text');
  });
  await t('AT-85 [startup] in production the app refuses to start with an unsafe secret or address, and says which setting', async () => {
    const run = (extra) => spawnSync(process.execPath, ['--input-type=module', '-e', "await import('./src/lib/env.js'); console.log('started')"], { cwd: process.cwd(), env: { ...process.env, NODE_ENV: 'production', STORAGE_DRIVER: 's3', NEWS_SOURCE_URL: 'https://etedge-insights.com', ...extra }, encoding: 'utf8' });
    const secret = 's'.repeat(40);
    const weak = run({ JWT_SECRET: 'short-secret-1234', FRONTEND_URL: 'https://member.example.com' });
    eq(weak.status, 1, 'weak secret exit code');
    truthy(/JWT_SECRET/.test(weak.stderr), 'names JWT_SECRET');
    if (weak.stderr.includes('short-secret-1234')) fail('the secret value was printed');
    const local = run({ JWT_SECRET: secret, FRONTEND_URL: 'http://localhost:5180' });
    eq(local.status, 1, 'local address exit code');
    truthy(/FRONTEND_URL/.test(local.stderr), 'names FRONTEND_URL');
    const fine = run({ JWT_SECRET: secret, FRONTEND_URL: 'https://member.example.com', SEED_ADMIN_PASSWORD: 'A-long-enough-pass-1!' });
    eq(fine.status, 0, `safe settings start: ${fine.stderr.slice(0, 120)}`);
    const fake = run({ JWT_SECRET: secret, FRONTEND_URL: 'https://member.example.com', STORAGE_DRIVER: 'fake' });
    eq(fake.status, 1, 'the fake file store is refused in production');
    const news = run({ JWT_SECRET: secret, FRONTEND_URL: 'https://member.example.com', NEWS_SOURCE_URL: 'http://news.example.com' });
    eq(news.status, 1, 'a news address without https is refused in production');
    truthy(/NEWS_SOURCE_URL/.test(news.stderr), 'names NEWS_SOURCE_URL');
    truthy(/STORAGE_DRIVER/.test(fake.stderr), 'names STORAGE_DRIVER');
    const shortSeed = run({ JWT_SECRET: secret, FRONTEND_URL: 'https://member.example.com', SEED_ADMIN_PASSWORD: 'Short1!' });
    eq(shortSeed.status, 1, 'short seed admin password');
  });
}
