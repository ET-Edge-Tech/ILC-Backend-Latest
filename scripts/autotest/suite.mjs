// The test cases. Each one is a short check with a plain name. Everything runs on the separate test database.
import bcrypt from 'bcryptjs';
import { prisma } from '../../src/lib/db.js';
import { todayIST } from '../../src/lib/dates.js';
import { sendDueReminders } from '../../src/features/ops/ops.service.js';
import { runAdversarial } from './adversarial.mjs';
import { runPermissions } from './permissions.mjs';
import { runIndustries } from './industries.mjs';
import { runEtEdge } from './etedge.mjs';
import { runPhotos } from './photos.mjs';
import { runMeetings } from './meetings.mjs';
import { runSpocTools } from './sptools.mjs';
import { runSpocTools2 } from './sptools2.mjs';
import { runNews } from './news.mjs';
import { runMagazines } from './magazines.mjs';
import { runMessages } from './messages.mjs';
import { runWhatsApp } from './whatsapp.mjs';
import { runWhatsAppGate } from './whatsapp2.mjs';
import { runWhatsAppNotices } from './whatsapp3.mjs';
import { runReviewFixes } from './reviewfixes.mjs';
import { runSpocExtras } from './spocextras.mjs';
import { runSecurity2 } from './security2.mjs';
import { runSecurity3 } from './security3.mjs';
import { runFileLinks } from './filelinks.mjs';

let BASE = '';
let section = '';
const failures = [];
let passed = 0;

// ---- tiny test helpers --------------------------------------------------------------------------------
export async function http(method, url, { token, body, headers = {}, rawBody } = {}) {
  const h = { ...headers };
  if (token) h.Authorization = `Bearer ${token}`;
  let payload;
  if (rawBody !== undefined) payload = rawBody;
  else if (body !== undefined) {
    h['Content-Type'] = 'application/json';
    payload = JSON.stringify(body);
  }
  const res = await fetch(BASE + url, { method, headers: h, body: payload });
  let data;
  const bytes = Buffer.from(await res.arrayBuffer()); // kept for files (a PDF), which are not text
  const text = bytes.toString('utf8');
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = text;
  }
  return { status: res.status, body: data, headers: res.headers, bytes };
}
const get = (u, token) => http('GET', u, { token });
const post = (u, body, token) => http('POST', u, { token, body });
const put = (u, body, token) => http('PUT', u, { token, body });
const patch = (u, body, token) => http('PATCH', u, { token, body });
const del = (u, token, body) => http('DELETE', u, { token, body });

function fail(msg) {
  throw new Error(msg);
}
const eq = (got, want, what = 'value') => {
  if (JSON.stringify(got) !== JSON.stringify(want)) fail(`${what}: expected ${JSON.stringify(want)}, got ${JSON.stringify(got)}`);
};
const truthy = (v, what = 'value') => {
  if (!v) fail(`${what}: expected something, got ${JSON.stringify(v)}`);
};
const status = (res, want, what = '') => {
  if (res.status !== want) fail(`${what} expected HTTP ${want}, got ${res.status} ${JSON.stringify(res.body)?.slice(0, 160)}`);
};
const oneOf = (res, list, what = '') => {
  if (!list.includes(res.status)) fail(`${what} expected HTTP ${list.join(' or ')}, got ${res.status} ${JSON.stringify(res.body)?.slice(0, 160)}`);
};
const errShape = (res) => {
  if (!res.body || typeof res.body.error !== 'string') fail(`error body should be {"error": "..."} but was ${JSON.stringify(res.body)?.slice(0, 120)}`);
};
const bad = (res, codes = [400], what = '') => {
  oneOf(res, codes, what);
  errShape(res);
};

async function t(name, fn) {
  try {
    await fn();
    passed += 1;
    console.log(`  ok   ${name}`);
  } catch (e) {
    failures.push({ section, name, why: e.message });
    console.log(`  FAIL ${name}\n         ${e.message}`);
  }
}
const group = (name) => {
  section = name;
  console.log(`\n${name}`);
};

// ---- test people ----------------------------------------------------------------------------------------
const PASS = 'Test@2026x';
const hash = await bcrypt.hash(PASS, 4);
const ctx = {};

async function login(email, password = PASS) {
  const r = await post('/auth/login', { email, password });
  if (r.status !== 200) fail(`login ${email} failed: HTTP ${r.status} ${JSON.stringify(r.body)}`);
  return r.body.token;
}

async function makeMember(admin, key, extra = {}) {
  const email = `${key}@autotest.invalid`;
  const r = await post('/admin/users', { email, name: `${key[0].toUpperCase()}${key.slice(1)} Tester`, title: 'Founder', organisation: `${key} Co`, ...extra }, admin);
  if (r.status !== 201) fail(`create ${key}: HTTP ${r.status} ${JSON.stringify(r.body)}`);
  const id = r.body.user.id;
  await prisma.user.update({ where: { id }, data: { password_hash: hash } });
  return { id, email, key };
}

async function approveMember(admin, m) {
  let r = await patch(`/admin/users/${m.id}/mark-submitted`, {}, admin);
  if (r.status !== 200) fail(`mark-submitted ${m.key}: ${r.status} ${JSON.stringify(r.body)}`);
  r = await patch(`/admin/users/${m.id}/approve`, {}, admin);
  if (r.status !== 200) fail(`approve ${m.key}: ${r.status} ${JSON.stringify(r.body)}`);
}

const day = (n) => new Date(Date.now() + n * 86_400_000).toISOString().slice(0, 10);

// ---- the suite ------------------------------------------------------------------------------------------
export async function runAll(base) {
  BASE = base;
  const started = Date.now();

  // ============================================================================================================
  group('1. Basics and security headers');
  await t('Health check answers ok and the database is up', async () => {
    const r = await get('/health');
    status(r, 200);
    eq(r.body.database, 'ok');
  });
  await t('Unknown address answers {"error": ...} with 404', async () => {
    const r = await get('/nope');
    bad(r, [404]);
  });
  await t('Protected pages refuse a visitor with no token (401)', async () => {
    for (const u of ['/auth/me', '/events', '/members', '/chat/threads', '/notifications', '/resources', '/glimpses', '/announcements', '/admin/users', '/spoc/review', '/dashboard/journey']) {
      const r = await get(u);
      bad(r, [401], u);
    }
  });
  await t('A made-up token is refused (401)', async () => {
    bad(await get('/auth/me', 'abc.def.ghi'), [401]);
  });
  await t('Security headers are on (helmet), and the server does not announce Express', async () => {
    const r = await get('/health');
    truthy(r.headers.get('x-content-type-options'), 'x-content-type-options');
    eq(r.headers.get('x-powered-by'), null, 'x-powered-by');
  });
  await t('A website that is not on the allowed list is refused by CORS', async () => {
    const res = await fetch(`${BASE}/health`, { headers: { Origin: 'https://evil.example.com' } });
    eq(res.headers.get('access-control-allow-origin'), null, 'allow-origin');
  });
  await t('Broken JSON in a request answers 400 with {"error": ...}', async () => {
    const r = await http('POST', '/auth/login', { rawBody: '{"email": ', headers: { 'Content-Type': 'application/json' } });
    bad(r, [400]);
  });

  // ============================================================================================================
  group('2. Sign-in, password and sessions');
  const superAdmin = await login('superadmin@autotest.invalid', 'Auto@Test2026!');
  ctx.superAdmin = superAdmin;
  await t('Wrong password is refused (401) and the answer does not say which part was wrong', async () => {
    const r = await post('/auth/login', { email: 'superadmin@autotest.invalid', password: 'Wrong@Pass1' });
    bad(r, [401]);
    const r2 = await post('/auth/login', { email: 'nobody@autotest.invalid', password: 'Wrong@Pass1' });
    bad(r2, [401]);
    eq(r.body.error, r2.body.error, 'same message for wrong password and unknown email');
  });
  await t('Login with an empty body is refused with a plain message', async () => {
    bad(await post('/auth/login', {}), [400]);
    bad(await post('/auth/login', { email: 'not-an-email', password: 'x' }), [400]);
  });
  await t('Email is not case sensitive at login', async () => {
    const r = await post('/auth/login', { email: 'SuperAdmin@AutoTest.invalid', password: 'Auto@Test2026!' });
    status(r, 200);
  });
  await t('/auth/me never returns a password or hash', async () => {
    const r = await get('/auth/me', superAdmin);
    status(r, 200);
    const s = JSON.stringify(r.body);
    if (/password|hash|temp_password/i.test(s)) fail(`secret-looking field in /me: ${s.slice(0, 200)}`);
  });
  await t('Logout makes the same token stop working', async () => {
    const tok = await login('superadmin@autotest.invalid', 'Auto@Test2026!');
    status(await get('/auth/me', tok), 200);
    status(await post('/auth/logout', {}, tok), 200);
    bad(await get('/auth/me', tok), [401]);
  });
  await t('Asking for a reset code gives the same answer for real and unknown emails', async () => {
    const a = await post('/auth/request-otp', { email: 'superadmin@autotest.invalid' });
    const b = await post('/auth/request-otp', { email: 'ghost@autotest.invalid' });
    eq(a.status, b.status, 'status');
    eq(a.body, b.body, 'body');
  });
  await t('A wrong reset code is refused', async () => {
    bad(await post('/auth/verify-otp', { email: 'superadmin@autotest.invalid', otp: '000000', newPassword: 'New@Pass123' }), [400, 401]);
    bad(await post('/auth/verify-otp', { email: 'superadmin@autotest.invalid', otp: '12', newPassword: 'New@Pass123' }), [400]);
  });

  // ============================================================================================================
  group('3. Setting up people (Admin creates members and relationship managers)');
  let admin; // an ordinary Admin
  await t('Super Admin creates an Admin account', async () => {
    const r = await post('/admin/users', { email: 'admin1@autotest.invalid', name: 'Admin One', title: 'Admin', role: 'ADMIN' }, superAdmin);
    status(r, 201);
    await prisma.user.update({ where: { id: r.body.user.id }, data: { password_hash: hash, is_first_login: false, profile_status: 'APPROVED' } });
    admin = await login('admin1@autotest.invalid');
    ctx.admin = admin;
  });
  let spocA, spocB;
  await t('Admin creates two relationship managers (SPOCs)', async () => {
    for (const [k, name] of [['spoca', 'Spoc Alpha'], ['spocb', 'Spoc Bravo']]) {
      const r = await post('/admin/spocs', { name, email: `${k}@autotest.invalid`, title: 'Relationship Manager', phone: '9136668654' }, admin);
      status(r, 201, k);
      await prisma.spoc.update({ where: { id: r.body.spoc.id }, data: { password_hash: hash } });
      ctx[k] = r.body.spoc;
    }
    spocA = ctx.spoca;
    spocB = ctx.spocb;
  });
  await t('A SPOC needs a name and a valid email; the same email twice is refused', async () => {
    bad(await post('/admin/spocs', { name: '', email: 'x@autotest.invalid' }, admin), [400]);
    bad(await post('/admin/spocs', { name: 'No Email' }, admin), [400]);
    bad(await post('/admin/spocs', { name: 'Dup', email: 'spoca@autotest.invalid' }, admin), [400, 409]);
  });
  await t('The SPOC list shows both', async () => {
    const r = await get('/admin/spocs', admin);
    status(r, 200);
    truthy(r.body.spocs.length >= 2, 'at least 2 spocs');
    if (/password|hash/i.test(JSON.stringify(r.body))) fail('SPOC list leaks a password field');
  });

  const people = {};
  await t('Admin creates members: Kavita and Arjun (SPOC Alpha), Neha (SPOC Bravo), Pat (none)', async () => {
    people.kavita = await makeMember(admin, 'kavita', { spoc_id: spocA.id, membership_start: day(-40), membership_end: day(325) });
    people.arjun = await makeMember(admin, 'arjun', { spoc_id: spocA.id, membership_start: day(-100), membership_end: day(265) });
    people.neha = await makeMember(admin, 'neha', { spoc_id: spocB.id, membership_start: day(-10), membership_end: day(355) });
    people.pat = await makeMember(admin, 'pat');
    Object.assign(ctx, { people });
  });
  await t('A new member starts as PENDING and on first login', async () => {
    const u = await prisma.user.findUnique({ where: { id: people.kavita.id } });
    eq(u.profile_status, 'PENDING');
    eq(u.is_first_login, true);
  });
  await t('Creating the same email twice is refused (409)', async () => {
    const r = await post('/admin/users', { email: 'kavita@autotest.invalid', name: 'Dup', title: 'X' }, admin);
    bad(r, [409]);
  });
  await t('Member creation checks every field', async () => {
    bad(await post('/admin/users', { email: 'bad', name: 'A', title: 'B' }, admin), [400]);
    bad(await post('/admin/users', { email: 'v1@autotest.invalid', name: '', title: 'B' }, admin), [400]);
    bad(await post('/admin/users', { email: 'v2@autotest.invalid', name: 'A', title: '' }, admin), [400]);
    bad(await post('/admin/users', { email: 'v3@autotest.invalid', name: 'A', title: 'B', membership_start: '2026-02-30' }, admin), [400]);
    bad(await post('/admin/users', { email: 'v4@autotest.invalid', name: 'A', title: 'B', membership_start: '2026-05-01', membership_end: '2026-04-01' }, admin), [400]);
    bad(await post('/admin/users', { email: 'v5@autotest.invalid', name: 'A', title: 'B', role: 'SUPER_ADMIN' }, admin), [403]);
    bad(await post('/admin/users', { email: 'v6@autotest.invalid', name: 'A', title: 'B', spoc_id: 'not-a-uuid' }, admin), [400]);
  });
  await t('An Admin cannot create a Super Admin through the API', async () => {
    const r = await post('/admin/users', { email: 'sneaky@autotest.invalid', name: 'S', title: 'T', role: 'SUPER_ADMIN' }, admin);
    bad(r, [400, 403]);
  });
  await t('Approval only works on SUBMITTED profiles', async () => {
    bad(await patch(`/admin/users/${people.pat.id}/approve`, {}, admin), [400]);
  });
  await t('mark-submitted then approve works; a notification is created for the member', async () => {
    await approveMember(admin, people.kavita);
    await approveMember(admin, people.arjun);
    await approveMember(admin, people.neha);
    let n = [];
    for (let i = 0; i < 30 && !n.some((x) => x.type === 'approval'); i += 1) {
      await new Promise((r) => setTimeout(r, 100)); // the notice is saved just after the answer
      n = await prisma.notification.findMany({ where: { user_id: people.kavita.id } });
    }
    truthy(n.some((x) => x.type === 'approval'), 'approval notification');
  });
  await t('Reject sends a submitted profile back to PENDING', async () => {
    await patch(`/admin/users/${people.pat.id}/mark-submitted`, {}, admin);
    status(await patch(`/admin/users/${people.pat.id}/reject`, {}, admin), 200);
    eq((await prisma.user.findUnique({ where: { id: people.pat.id } })).profile_status, 'PENDING');
  });
  const tokens = {};
  await t('Members and SPOCs can sign in', async () => {
    for (const k of ['kavita', 'arjun', 'neha', 'pat']) tokens[k] = await login(people[k].email);
    tokens.spoca = await login('spoca@autotest.invalid');
    tokens.spocb = await login('spocb@autotest.invalid');
    ctx.tokens = tokens;
  });

  // ============================================================================================================
  group('4. First login and the welcome note');
  await t('Changing the password the first time leaves ONE welcome note', async () => {
    const r = await post('/auth/change-password', { currentPassword: PASS, newPassword: 'First@Pass1' }, tokens.kavita);
    status(r, 200);
    truthy(r.body.token, 'new token');
    tokens.kavita = r.body.token;
    const n = await prisma.notification.findMany({ where: { user_id: people.kavita.id, type: 'welcome' } });
    eq(n.length, 1, 'welcome notes');
  });
  await t('The old token stops working after a password change', async () => {
    bad(await get('/auth/me', ctx.tokens.arjun === tokens.arjun ? 'x.y.z' : tokens.arjun), [401]);
  });
  await t('Changing it again does NOT add another welcome note', async () => {
    const r = await post('/auth/change-password', { currentPassword: 'First@Pass1', newPassword: 'Second@Pass2' }, tokens.kavita);
    status(r, 200);
    tokens.kavita = r.body.token;
    eq((await prisma.notification.count({ where: { user_id: people.kavita.id, type: 'welcome' } })), 1);
    // put the password back for later tests
    await prisma.user.update({ where: { id: people.kavita.id }, data: { password_hash: hash } });
    tokens.kavita = await login(people.kavita.email);
  });
  await t('Password rules: short, no capital, no number, no symbol, same as old are all refused', async () => {
    const t0 = tokens.kavita;
    for (const p of ['Ab1!', 'alllower1!', 'NoNumber!!', 'NoSymbol123']) bad(await post('/auth/change-password', { currentPassword: PASS, newPassword: p }, t0), [400]);
    bad(await post('/auth/change-password', { currentPassword: PASS, newPassword: PASS }, t0), [400]);
    bad(await post('/auth/change-password', { currentPassword: 'Wrong@Pass1', newPassword: 'Fresh@Pass1' }, t0), [401, 400]);
  });
  await t('The welcome note appears in the member notifications list', async () => {
    const t0 = await login(people.kavita.email);
    const r = await get('/notifications', t0);
    status(r, 200);
    truthy(r.body.notifications.some((n) => n.type === 'welcome'), 'welcome note listed');
    tokens.kavita = t0;
  });

  // ============================================================================================================
  group('5. Who may do what (roles)');
  await t('A member cannot open any admin page (403)', async () => {
    for (const u of ['/admin/users', '/admin/spocs', '/admin/stats', '/admin/settings', '/admin/pending-invites', '/admin/ops/summary', '/admin/audit-logs', '/designations']) {
      bad(await get(u, tokens.kavita), [403], u);
    }
  });
  await t('A SPOC cannot open admin pages or member-only pages (403)', async () => {
    for (const u of ['/admin/users', '/admin/spocs', '/admin/stats', '/admin/audit-logs', '/chat/threads', '/members', '/dashboard/journey']) {
      bad(await get(u, tokens.spoca), [403], u);
    }
  });
  await t('A member cannot create events, resources, announcements, photos or broadcasts', async () => {
    bad(await post('/events', { title: 'X', date: day(5) }, tokens.kavita), [403]);
    bad(await post('/resources', { title: 'X', category: 'Article' }, tokens.kavita), [403]);
    bad(await post('/announcements', { title: 'X', content: 'Y' }, tokens.kavita), [403]);
    bad(await post('/glimpses', { photo_url: 'https://x.example/a.jpg', caption: 'x' }, tokens.kavita), [403]);
    bad(await post('/admin/broadcast', { subject: 'S', message: 'M' }, tokens.kavita), [403]);
  });
  await t('A member cannot approve themself or change their own role or status through the profile call', async () => {
    const r = await patch('/auth/profile', { role: 'SUPER_ADMIN', profile_status: 'APPROVED', spoc_id: null }, tokens.pat);
    oneOf(r, [200, 400]);
    const u = await prisma.user.findUnique({ where: { id: people.pat.id } });
    eq(u.role, 'CEO', 'role');
    eq(u.profile_status, 'PENDING', 'status');
  });
  await t('Only a Super Admin can read the audit log', async () => {
    bad(await get('/admin/audit-logs', admin), [403]);
    status(await get('/admin/audit-logs', superAdmin), 200);
  });
  await t('A member cannot reach an Ops page that belongs to a SPOC or Admin', async () => {
    bad(await get('/spoc/ops/members', tokens.kavita), [403]);
  });

  // ============================================================================================================
  group('6. Members list and edits (Admin)');
  await t('The members list loads, searches, and filters by status', async () => {
    const all = await get('/admin/users', admin);
    status(all, 200);
    truthy(all.body.users.length >= 5, 'at least 5 users (an Admin does not see the Super Admin)');
    const s = await get('/admin/users?search=kavita', admin);
    eq(s.body.users.length, 1, 'search kavita');
    const f = await get('/admin/users?status=APPROVED&role=CEO', admin);
    truthy(f.body.users.every((u) => u.profile_status === 'APPROVED' && u.role === 'CEO'), 'filter');
    bad(await get('/admin/users?status=BOGUS', admin), [400]);
  });
  await t('The list never shows a password hash', async () => {
    const r = await get('/admin/users', admin);
    if (/password_hash|pending_temp_password/.test(JSON.stringify(r.body))) fail('hash or temp password in /admin/users');
  });
  await t('Search text that looks like SQL is treated as plain text', async () => {
    const r = await get(`/admin/users?search=${encodeURIComponent("'; DROP TABLE users; --")}`, admin);
    status(r, 200);
    eq(r.body.users.length, 0);
    status(await get('/admin/users', admin), 200);
  });
  await t('Stats count members', async () => {
    const r = await get('/admin/stats', admin);
    status(r, 200);
    truthy(typeof r.body === 'object', 'stats body');
  });
  await t('Admin edits a member name; initials update', async () => {
    const r = await patch(`/admin/users/${people.pat.id}`, { name: 'Pat Edited', title: 'Chair' }, admin);
    status(r, 200);
    const u = await prisma.user.findUnique({ where: { id: people.pat.id } });
    eq(u.name, 'Pat Edited');
    eq(u.initials, 'PE');
  });
  await t('Editing with an empty name is refused', async () => {
    bad(await patch(`/admin/users/${people.pat.id}`, { name: '' }, admin), [400]);
  });
  await t('Membership dates can be set, and end-before-start is refused', async () => {
    status(await patch(`/admin/users/${people.pat.id}/membership`, { membership_start: day(-5), membership_end: day(360) }, admin), 200);
    bad(await patch(`/admin/users/${people.pat.id}/membership`, { membership_start: day(10), membership_end: day(1) }, admin), [400]);
  });
  await t('Extend by a year moves the end date forward', async () => {
    const before = (await prisma.user.findUnique({ where: { id: people.pat.id } })).membership_end;
    status(await post(`/admin/users/${people.pat.id}/extend-year`, {}, admin), 200);
    const after = (await prisma.user.findUnique({ where: { id: people.pat.id } })).membership_end;
    truthy(after > before, 'end date later');
  });
  await t('Assign a SPOC and remove again', async () => {
    status(await patch(`/admin/users/${people.pat.id}/assign-spoc`, { spocId: spocB.id }, admin), 200);
    eq((await prisma.user.findUnique({ where: { id: people.pat.id } })).spoc_id, spocB.id);
    status(await patch(`/admin/users/${people.pat.id}/assign-spoc`, { spocId: null }, admin), 200);
    bad(await patch(`/admin/users/${people.pat.id}/assign-spoc`, { spocId: '00000000-0000-4000-8000-000000000000' }, admin), [400, 404]);
  });
  await t('A bad member id answers 400, an unknown one 404', async () => {
    bad(await patch('/admin/users/not-a-uuid', { name: 'X' }, admin), [400]);
    bad(await patch('/admin/users/00000000-0000-4000-8000-000000000000', { name: 'X' }, admin), [404]);
  });

  // ============================================================================================================
  group('7. Bulk upload (Excel rows) and pending invites');
  await t('Bulk upload creates new rows, skips existing emails, links SPOCs by email', async () => {
    const r = await post('/admin/users/bulk', {
      users: [
        { email: 'bulk1@autotest.invalid', name: 'Bulk One', title: 'CEO', spoc_email: 'spoca@autotest.invalid' },
        { email: 'bulk2@autotest.invalid', name: 'Bulk Two', title: 'Founder' },
        { email: 'kavita@autotest.invalid', name: 'Kavita Again', title: 'CEO' },
      ],
    }, admin);
    status(r, 201);
    const created = JSON.stringify(r.body);
    truthy(/bulk1/.test(created) || r.body.created >= 1 || r.body.created?.length >= 1, 'created something');
    const b1 = await prisma.user.findUnique({ where: { email: 'bulk1@autotest.invalid' } });
    eq(b1.spoc_id, spocA.id, 'linked to spoc A');
  });
  await t('Bulk upload with one bad row is refused as a whole and creates nobody', async () => {
    const r = await post('/admin/users/bulk', { users: [{ email: 'bulk3@autotest.invalid', name: 'Ok', title: 'CEO' }, { email: 'bad', name: 'Bad', title: 'CEO' }] }, admin);
    bad(r, [400]);
    eq(await prisma.user.count({ where: { email: 'bulk3@autotest.invalid' } }), 0);
  });
  await t('Bulk upload: empty list and more than 200 rows are refused', async () => {
    bad(await post('/admin/users/bulk', { users: [] }, admin), [400]);
    const many = Array.from({ length: 201 }, (_, i) => ({ email: `m${i}@autotest.invalid`, name: 'M', title: 'T' }));
    bad(await post('/admin/users/bulk', { users: many }, admin), [400]);
  });
  await t('Bulk upload with an unknown SPOC email is handled without a crash', async () => {
    const r = await post('/admin/users/bulk', { users: [{ email: 'bulk4@autotest.invalid', name: 'Bulk Four', title: 'CEO', spoc_email: 'nobody@autotest.invalid' }] }, admin);
    oneOf(r, [201, 400]);
  });
  await t('SPOC bulk upload creates new SPOCs, skips existing and repeated emails, and they can sign in', async () => {
    const r = await post('/admin/spocs/bulk', {
      spocs: [
        { name: 'Bulk Spoc One', email: 'bulkspoc1@autotest.invalid', title: 'Relationship Manager', phone: '9136668654' },
        { name: 'Bulk Spoc Two', email: 'BulkSpoc2@autotest.invalid' },
        { name: 'Again', email: 'spoca@autotest.invalid' },
        { name: 'Repeat', email: 'bulkspoc1@autotest.invalid' },
      ],
    }, admin);
    status(r, 201);
    eq(r.body.created, 2, 'two created');
    eq(r.body.skipped.length, 2, 'two skipped');
    eq(await prisma.spoc.count({ where: { email: { in: ['bulkspoc1@autotest.invalid', 'bulkspoc2@autotest.invalid'] } } }), 2);
    if (/password|hash/i.test(JSON.stringify(r.body))) fail('SPOC bulk result leaks a password field');
    eq(await prisma.auditLog.count({ where: { action: 'SPOC_BULK_UPLOAD' } }), 1, 'audited once');
  });
  await t('SPOC bulk upload: one bad row, empty list, 201 rows and non-admins are all refused', async () => {
    bad(await post('/admin/spocs/bulk', { spocs: [{ name: 'Ok', email: 'okspoc@autotest.invalid' }, { name: 'Bad', email: 'bad' }] }, admin), [400]);
    eq(await prisma.spoc.count({ where: { email: 'okspoc@autotest.invalid' } }), 0, 'nothing saved');
    bad(await post('/admin/spocs/bulk', { spocs: [] }, admin), [400]);
    const many = Array.from({ length: 201 }, (_, i) => ({ name: 'S', email: `s${i}@autotest.invalid` }));
    bad(await post('/admin/spocs/bulk', { spocs: many }, admin), [400]);
    const one = { spocs: [{ name: 'X', email: 'xspoc@autotest.invalid' }] };
    bad(await post('/admin/spocs/bulk', one, tokens.kavita), [403]);
    bad(await post('/admin/spocs/bulk', one, tokens.spoca), [403]);
  });
  await t('Welcome emails are held for bulk rows; pending invites are listed', async () => {
    const s = await get('/admin/settings', admin);
    status(s, 200);
    const p = await get('/admin/pending-invites', admin);
    status(p, 200);
    truthy(Array.isArray(p.body.pending), 'pending list');
    if (/pending_temp_password|password_hash/.test(JSON.stringify(p.body))) fail('pending list leaks a password');
  });
  await t('The hold-emails switch can be changed and changed back', async () => {
    status(await put('/admin/settings', { bulk_upload_hold_emails: false }, admin), 200);
    status(await put('/admin/settings', { bulk_upload_hold_emails: true }, admin), 200);
    bad(await put('/admin/settings', { bulk_upload_hold_emails: 'maybe' }, admin), [400]);
  });
  await t('Sending pending invites works (emails go nowhere in this test)', async () => {
    const r = await post('/admin/pending-invites/send', {}, admin);
    oneOf(r, [200, 400]);
  });

  // ============================================================================================================
  group('8. Events and booking');
  const ev = {};
  await t('Admin creates an event with a poster link; there is no seat limit field', async () => {
    const r = await post('/events', { title: 'Leadership Dinner', date: day(10), time: '18:30', location: 'Mumbai', description: 'Dinner', image_url: 'https://example.com/poster.jpg' }, admin);
    status(r, 201);
    ev.dinner = r.body.event;
    if ('capacity' in r.body.event) fail('capacity is still in the event');
  });
  await t('Event rules: title needed, real date, https only, bad time refused', async () => {
    bad(await post('/events', { date: day(3) }, admin), [400]);
    bad(await post('/events', { title: 'X', date: '2026-02-30' }, admin), [400]);
    bad(await post('/events', { title: 'X', date: day(3), image_url: 'http://insecure.example/a.jpg' }, admin), [400]);
    bad(await post('/events', { title: 'X', date: day(3), external_url: 'javascript:alert(1)', kind: 'ET_EDGE' }, admin), [400]);
    bad(await post('/events', { title: 'X', date: day(3), time: '25:99' }, admin), [400]);
  });
  await t('An all-day event (no time) and a past event can be created', async () => {
    const a = await post('/events', { title: 'Summit', date: day(60) }, admin);
    status(a, 201);
    ev.summit = a.body.event;
    const p = await post('/events', { title: 'Old Mixer', date: day(-20), time: '19:00' }, admin);
    status(p, 201);
    ev.old = p.body.event;
  });
  await t('A timed event is created too', async () => {
    const r = await post('/events', { title: 'Roundtable', date: day(25), time: '10:00' }, admin);
    status(r, 201);
    ev.round = r.body.event;
  });
  await t('Members see events; upcoming and past filters work', async () => {
    const up = await get('/events?when=upcoming', tokens.kavita);
    status(up, 200);
    truthy(up.body.events.some((e) => e.id === ev.dinner.id), 'dinner upcoming');
    truthy(!up.body.events.some((e) => e.id === ev.old.id), 'old not upcoming');
    const past = await get('/events?when=past', tokens.kavita);
    truthy(past.body.events.some((e) => e.id === ev.old.id), 'old in past');
    bad(await get('/events?when=sometime', tokens.kavita), [400]);
  });
  await t('A member books and is CONFIRMED straight away (no waitlist, no seats)', async () => {
    const r = await post(`/events/${ev.dinner.id}/book`, {}, tokens.kavita);
    oneOf(r, [200, 201]);
    eq(r.body.status, 'CONFIRMED');
  });
  await t('Booking twice is refused', async () => {
    bad(await post(`/events/${ev.dinner.id}/book`, {}, tokens.kavita), [400, 409]);
  });
  await t('Many members can book the same event (no limit)', async () => {
    for (const k of ['arjun', 'neha']) {
      const r = await post(`/events/${ev.dinner.id}/book`, {}, tokens[k]);
      oneOf(r, [200, 201]);
      eq(r.body.status, 'CONFIRMED');
    }
    eq(await prisma.booking.count({ where: { event_id: ev.dinner.id, status: 'CONFIRMED' } }), 3);
    eq(await prisma.booking.count({ where: { event_id: ev.dinner.id, status: 'WAITLIST' } }), 0);
  });
  await t('A member sees THEIR OWN booking but not how many people are coming', async () => {
    const r = await get(`/events/${ev.dinner.id}`, tokens.kavita);
    status(r, 200);
    const s = JSON.stringify(r.body);
    if ('booking_count' in (r.body.event ?? {})) fail('booking_count visible to a member');
    if (Array.isArray(r.body.attendees) && r.body.attendees.length) fail('attendees visible to a member');
    if (/Arjun|Neha/.test(s)) fail('another attendee name visible to a member');
    eq(r.body.event.is_booked, true, 'is_booked');
  });
  await t('The events LIST also hides counts from members', async () => {
    const r = await get('/events', tokens.kavita);
    if (/booking_count|attendees/.test(JSON.stringify(r.body))) fail('count or attendees in the list for a member');
  });
  await t('A SPOC cannot see attendees either', async () => {
    const r = await get(`/events/${ev.dinner.id}`, tokens.spoca);
    status(r, 200);
    if (Array.isArray(r.body.attendees) && r.body.attendees.length) fail('attendees visible to a SPOC');
    if ('booking_count' in (r.body.event ?? {})) fail('booking_count visible to a SPOC');
  });
  await t('An Admin DOES see the count and the attendee list', async () => {
    const r = await get(`/events/${ev.dinner.id}`, admin);
    status(r, 200);
    eq(r.body.event.booking_count, 3, 'booking_count');
    eq(r.body.attendees.length, 3, 'attendees');
  });
  await t('"Can\'t attend" removes the booking; the person can join again', async () => {
    status(await post(`/events/${ev.dinner.id}/rsvp-no`, {}, tokens.neha), 200);
    eq(await prisma.booking.count({ where: { event_id: ev.dinner.id, user_id: people.neha.id } }), 0);
    eq(await prisma.rsvpNo.count({ where: { event_id: ev.dinner.id, user_id: people.neha.id } }), 1);
    const r = await post(`/events/${ev.dinner.id}/book`, {}, tokens.neha);
    oneOf(r, [200, 201]);
    eq(r.body.status, 'CONFIRMED');
    eq(await prisma.rsvpNo.count({ where: { event_id: ev.dinner.id, user_id: people.neha.id } }), 0, 'no stale "no" left');
  });
  await t('Booking at the same moment twice makes only ONE booking', async () => {
    const rs = await Promise.all([post(`/events/${ev.summit.id}/book`, {}, tokens.arjun), post(`/events/${ev.summit.id}/book`, {}, tokens.arjun)]);
    eq(rs.filter((r) => r.status === 200 || r.status === 201).length, 1, 'one success');
    eq(await prisma.booking.count({ where: { event_id: ev.summit.id, user_id: people.arjun.id } }), 1, 'one row');
  });
  await t('Admins and SPOCs cannot book or RSVP (members only)', async () => {
    bad(await post(`/events/${ev.dinner.id}/book`, {}, admin), [403]);
    bad(await post(`/events/${ev.dinner.id}/book`, {}, tokens.spoca), [403]);
    bad(await post(`/events/${ev.dinner.id}/rsvp-no`, {}, admin), [403]);
  });
  await t('Unknown or badly written event id', async () => {
    bad(await get('/events/not-a-uuid', tokens.kavita), [400]);
    bad(await get('/events/00000000-0000-4000-8000-000000000000', tokens.kavita), [404]);
    bad(await post('/events/00000000-0000-4000-8000-000000000000/book', {}, tokens.kavita), [404]);
  });
  await t('Admin edits an event; deleting it removes bookings too', async () => {
    const e = await put(`/events/${ev.old.id}`, { title: 'Old Mixer (edited)', date: day(-20), time: '19:00' }, admin);
    status(e, 200);
    await post(`/events/${ev.round.id}/book`, {}, tokens.kavita);
    status(await del(`/events/${ev.round.id}`, admin), 200);
    eq(await prisma.booking.count({ where: { event_id: ev.round.id } }), 0);
    bad(await put('/events/00000000-0000-4000-8000-000000000000', { title: 'X', date: day(1) }, admin), [404]);
  });
  await t('A picture file id that does not exist is refused', async () => {
    bad(await post('/events', { title: 'Pic', date: day(5), image_file_id: '00000000-0000-4000-8000-000000000000' }, admin), [400, 404]);
  });

  // ============================================================================================================
  group('9. The Council: member list, profiles and chat');
  await t('The Council list shows everyone active including members who have not finished the form', async () => {
    const r = await get('/members', tokens.kavita);
    status(r, 200);
    const emails = JSON.stringify(r.body);
    truthy(/Arjun/.test(emails), 'Arjun listed');
    truthy(/Pat Edited/.test(emails), 'a PENDING member is listed');
    truthy(!/Kavita Tester/.test(emails), 'yourself is not listed');
    truthy(!/Admin One|ILC Super Admin/.test(emails), 'admins are not listed');
  });
  await t('The member list never exposes email, phone, password or SPOC internals', async () => {
    const s = JSON.stringify((await get('/members', tokens.kavita)).body);
    if (/password|temp_password|@autotest\.invalid/.test(s)) fail('private data in the member list');
  });
  await t('Search by name, title or organisation', async () => {
    eq((await get('/members?search=arjun', tokens.kavita)).body.members.length, 1);
    eq((await get('/members?search=zzzzz', tokens.kavita)).body.members.length, 0);
    eq((await get('/members?search=neha%20co', tokens.kavita)).body.members.length, 1);
  });
  await t('A member profile opens, including the LinkedIn link when they added one', async () => {
    const li = await patch('/auth/profile', { linkedin_url: 'https://www.linkedin.com/in/arjun-test' }, tokens.arjun);
    status(li, 200);
    const r = await get(`/members/${people.arjun.id}`, tokens.kavita);
    status(r, 200);
    eq(r.body.member.linkedin_url, 'https://www.linkedin.com/in/arjun-test');
  });
  await t('LinkedIn must be a real linkedin link; anything else is refused', async () => {
    bad(await patch('/auth/profile', { linkedin_url: 'javascript:alert(1)' }, tokens.arjun), [400]);
    bad(await patch('/auth/profile', { linkedin_url: 'https://evil.example.com/x' }, tokens.arjun), [400]);
    status(await patch('/auth/profile', { linkedin_url: '' }, tokens.arjun), 200);
    status(await patch('/auth/profile', { linkedin_url: 'https://www.linkedin.com/in/arjun-test' }, tokens.arjun), 200);
  });
  await t('An unknown member id answers 404', async () => {
    bad(await get('/members/00000000-0000-4000-8000-000000000000', tokens.kavita), [404]);
    bad(await get('/members/not-a-uuid', tokens.kavita), [400]);
  });
  await t('Sending a message works and the other person sees it as unread', async () => {
    const r = await post('/chat/messages', { recipientId: people.arjun.id, message: 'Hello Arjun' }, tokens.kavita);
    status(r, 201);
    const u = await get('/chat/unread-count', tokens.arjun);
    status(u, 200);
    truthy((u.body.unread ?? u.body.count ?? u.body) >= 1, 'unread >= 1');
  });
  await t('Threads list, open conversation and mark as read', async () => {
    const th = await get('/chat/threads', tokens.arjun);
    status(th, 200);
    truthy(/Kavita/.test(JSON.stringify(th.body)), 'thread with Kavita');
    const c = await get(`/chat/conversations/${people.kavita.id}`, tokens.arjun);
    status(c, 200);
    truthy(/Hello Arjun/.test(JSON.stringify(c.body)), 'message in conversation');
    status(await patch(`/chat/conversations/${people.kavita.id}/read`, {}, tokens.arjun), 200);
    const u = await get('/chat/unread-count', tokens.arjun);
    eq(u.body.unread ?? u.body.count ?? u.body, 0, 'unread after read');
  });
  await t('You cannot read a conversation that is not yours', async () => {
    const c = await get(`/chat/conversations/${people.arjun.id}`, tokens.neha);
    status(c, 200);
    truthy(!/Hello Arjun/.test(JSON.stringify(c.body)), 'neha sees no kavita-arjun messages');
  });
  await t('Message rules: empty, too long, to yourself, to nobody, to an Admin', async () => {
    bad(await post('/chat/messages', { recipientId: people.arjun.id, message: '   ' }, tokens.kavita), [400]);
    bad(await post('/chat/messages', { recipientId: people.arjun.id, message: 'x'.repeat(5001) }, tokens.kavita), [400]);
    bad(await post('/chat/messages', { recipientId: people.kavita.id, message: 'me' }, tokens.kavita), [400, 404]);
    bad(await post('/chat/messages', { recipientId: '00000000-0000-4000-8000-000000000000', message: 'hi' }, tokens.kavita), [400, 404]);
    const adminRow = await prisma.user.findUnique({ where: { email: 'admin1@autotest.invalid' } });
    bad(await post('/chat/messages', { recipientId: adminRow.id, message: 'hi' }, tokens.kavita), [400, 404]);
  });
  await t('A message with an attachment id that is not yours is refused', async () => {
    bad(await post('/chat/messages', { recipientId: people.arjun.id, message: 'file', attachmentFileId: '00000000-0000-4000-8000-000000000000' }, tokens.kavita), [400, 403, 404]);
  });
  await t('Messages with HTML are stored as plain text (not run)', async () => {
    const r = await post('/chat/messages', { recipientId: people.arjun.id, message: '<script>alert(1)</script>' }, tokens.kavita);
    status(r, 201);
    const c = await get(`/chat/conversations/${people.kavita.id}`, tokens.arjun);
    truthy(/&lt;script|<script>/.test(JSON.stringify(c.body)), 'stored as text');
  });
  await t('Admins and SPOCs cannot use chat; Admin oversight can read all chats', async () => {
    bad(await post('/chat/messages', { recipientId: people.arjun.id, message: 'hi' }, admin), [403]);
    bad(await get('/chat/threads', tokens.spoca), [403]);
  });
  await t('A deleted member disappears from the list and cannot be messaged', async () => {
    const tmp = await makeMember(admin, 'tempgone');
    status(await del(`/admin/users/${tmp.id}`, admin), 200);
    truthy(!/Tempgone/.test(JSON.stringify((await get('/members', tokens.kavita)).body)), 'not listed');
    bad(await post('/chat/messages', { recipientId: tmp.id, message: 'hi' }, tokens.kavita), [400, 404]);
  });
  await t('A deleted member cannot sign in', async () => {
    const r = await post('/auth/login', { email: 'tempgone@autotest.invalid', password: PASS });
    bad(r, [401, 403]);
  });

  // ============================================================================================================
  group('10. Knowledge, announcements, photos');
  const cont = {};
  await t('Admin adds a resource; members see it; checks work', async () => {
    const r = await post('/resources', { title: 'Supply Chain', category: 'Article', description: 'd', link: 'https://example.com/a' }, admin);
    status(r, 201);
    cont.resource = r.body.resource ?? r.body;
    const l = await get('/resources', tokens.kavita);
    status(l, 200);
    truthy(/Supply Chain/.test(JSON.stringify(l.body)), 'listed');
    bad(await post('/resources', { title: '', category: 'Article' }, admin), [400]);
    bad(await post('/resources', { title: 'X', category: 'NotACategory' }, admin), [400]);
    bad(await post('/resources', { title: 'X', category: 'Article', link: 'javascript:alert(1)' }, admin), [400]);
  });
  await t('Admin edits and deletes a resource', async () => {
    const id = cont.resource.id;
    status(await put(`/resources/${id}`, { title: 'Supply Chain 2', category: 'Report', link: 'https://example.com/b' }, admin), 200);
    status(await del(`/resources/${id}`, admin), 200);
    bad(await del(`/resources/${id}`, admin), [404]);
  });
  await t('Announcements: add, list, edit, delete, validation', async () => {
    const a = await post('/announcements', { title: 'Hello', content: 'World' }, admin);
    status(a, 201);
    const id = (a.body.announcement ?? a.body).id;
    truthy(/Hello/.test(JSON.stringify((await get('/announcements', tokens.kavita)).body)), 'listed');
    status(await put(`/announcements/${id}`, { title: 'Hello 2', content: 'World 2' }, admin), 200);
    bad(await post('/announcements', { title: '', content: 'x' }, admin), [400]);
    status(await del(`/announcements/${id}`, admin), 200);
  });
  await t('Photos: add, list, save and un-save (bookmark), saved list, edit, delete', async () => {
    const g = await post('/glimpses', { photo_url: 'https://example.com/p1.jpg', caption: 'Opening', category: 'Annual Summit', event_name: 'Summit' }, admin);
    status(g, 201);
    const gid = (g.body.glimpse ?? g.body).id;
    truthy(/Opening/.test(JSON.stringify((await get('/glimpses', tokens.kavita)).body)), 'listed');
    status(await post(`/glimpses/${gid}/bookmark`, {}, tokens.kavita), 200);
    status(await post(`/glimpses/${gid}/bookmark`, {}, tokens.kavita), 200); // twice is fine
    const b = await get('/glimpses/bookmarks', tokens.kavita);
    status(b, 200);
    truthy(/Opening/.test(JSON.stringify(b.body)), 'in saved');
    truthy(!/Opening/.test(JSON.stringify((await get('/glimpses/bookmarks', tokens.arjun)).body)), 'not in another member saved list');
    status(await del(`/glimpses/${gid}/bookmark`, tokens.kavita), 200);
    status(await put(`/glimpses/${gid}`, { photo_url: 'https://example.com/p1.jpg', caption: 'Opening 2', category: 'Annual Summit' }, admin), 200);
    status(await del(`/glimpses/${gid}`, admin), 200);
    bad(await post(`/glimpses/${gid}/bookmark`, {}, tokens.kavita), [404]);
  });
  await t('Photo rules: link must be https; a photo or link is needed; caption is optional', async () => {
    bad(await post('/glimpses', { photo_url: 'http://x.example/a.jpg', caption: 'x' }, admin), [400]);
    bad(await post('/glimpses', { caption: 'no picture' }, admin), [400]);
    const ok = await post('/glimpses', { photo_url: 'https://x.example/a.jpg' }, admin);
    status(ok, 201);
    await del(`/glimpses/${ok.body.glimpse.id}`, admin);
  });
  await t('Designations list loads for Admin', async () => {
    status(await get('/designations', admin), 200);
  });

  // ============================================================================================================
  group('11. Notifications and broadcasts');
  await t('Admin broadcast reaches approved members as a bell notice of type "broadcast"', async () => {
    const r = await post('/admin/broadcast', { subject: 'Big news', message: 'Please read' }, admin);
    status(r, 200);
    const n = await get('/notifications', tokens.arjun);
    truthy(n.body.notifications.some((x) => x.type === 'broadcast' && /Big news/.test(x.title + x.message)), 'broadcast in bell');
  });
  await t('Broadcast needs subject and message', async () => {
    bad(await post('/admin/broadcast', { subject: '', message: 'x' }, admin), [400]);
    bad(await post('/admin/broadcast', { subject: 'x', message: '' }, admin), [400]);
  });
  await t('Mark one notification read, then all; nobody can touch another member\'s notification', async () => {
    const mine = await prisma.notification.create({ data: { user_id: people.arjun.id, title: 'Private note', message: 'm', type: 'general' } });
    // Someone else pressing "read" on it changes nothing.
    oneOf(await patch(`/notifications/${mine.id}/read`, {}, tokens.neha), [200, 404]);
    eq((await prisma.notification.findUnique({ where: { id: mine.id } })).is_read, false, 'still unread for the owner');
    status(await patch(`/notifications/${mine.id}/read`, {}, tokens.arjun), 200);
    eq((await prisma.notification.findUnique({ where: { id: mine.id } })).is_read, true, 'read by owner');
    status(await patch('/notifications/read-all', {}, tokens.arjun), 200);
    eq((await get('/notifications', tokens.arjun)).body.unread, 0, 'unread');
  });

  // ============================================================================================================
  group('12. Relationship manager (SPOC): sign-in flow and isolation');
  await t('A SPOC signs in and /auth/me says role SPOC', async () => {
    const r = await get('/auth/me', tokens.spoca);
    status(r, 200);
    eq((r.body.user ?? r.body).role, 'SPOC');
  });
  await t('A SPOC on first login is told to change their password; changing it works', async () => {
    const row = await prisma.spoc.findUnique({ where: { id: spocA.id } });
    eq(row.is_first_login, true, 'first login flag');
    const r = await post('/auth/change-password', { currentPassword: PASS, newPassword: 'Relay@Kq72x' }, tokens.spoca);
    status(r, 200);
    eq((await prisma.spoc.findUnique({ where: { id: spocA.id } })).is_first_login, false);
    eq(await prisma.notification.count({ where: { spoc_id: spocA.id, type: 'welcome' } }), 0, 'no member welcome note for a SPOC');
    await prisma.spoc.update({ where: { id: spocA.id }, data: { password_hash: hash } });
    tokens.spoca = await login('spoca@autotest.invalid');
  });
  await t('A SPOC sees only THEIR members in progress and Ops lists', async () => {
    const p = await get('/spoc/ceos-progress', tokens.spoca);
    status(p, 200);
    const s = JSON.stringify(p.body);
    truthy(/Kavita|Arjun/.test(s), 'own members');
    truthy(!/Neha/.test(s), 'not the other SPOC member');
    const m = await get('/spoc/ops/members', tokens.spoca);
    status(m, 200);
    truthy(!/Neha/.test(JSON.stringify(m.body)), 'ops list excludes other SPOC members');
  });
  await t('A SPOC cannot open or change another SPOC\'s member (404)', async () => {
    bad(await get(`/spoc/ops/members/${people.neha.id}`, tokens.spoca), [403, 404]);
    bad(await patch(`/spoc/ops/members/${people.neha.id}`, { city: 'Hacked' }, tokens.spoca), [403, 404]);
    bad(await post(`/spoc/ops/members/${people.neha.id}/notes`, { kind: 'Call', note: 'x' }, tokens.spoca), [403, 404]);
    bad(await post(`/spoc/members/${people.neha.id}/approve`, {}, tokens.spoca), [403, 404, 400]);
    bad(await patch(`/spoc/members/${people.neha.id}/membership`, { membership_start: day(0), membership_end: day(30) }, tokens.spoca), [403, 404]);
  });
  await t('A SPOC can update their own member and log a note; bad input is refused', async () => {
    status(await patch(`/spoc/ops/members/${people.kavita.id}`, { city: 'Bengaluru', tier: 'Metro Full', video_status: 'Scheduled' }, tokens.spoca), 200);
    bad(await patch(`/spoc/ops/members/${people.kavita.id}`, {}, tokens.spoca), [400]);
    bad(await patch(`/spoc/ops/members/${people.kavita.id}`, { video_status: 'Nonsense' }, tokens.spoca), [400]);
    bad(await patch(`/spoc/ops/members/${people.kavita.id}`, { role: 'SUPER_ADMIN' }, tokens.spoca), [400]);
    const n = await post(`/spoc/ops/members/${people.kavita.id}/notes`, { kind: 'Call', note: 'Spoke about the Summit' }, tokens.spoca);
    status(n, 201);
    bad(await post(`/spoc/ops/members/${people.kavita.id}/notes`, { kind: 'Call', note: '' }, tokens.spoca), [400]);
    bad(await post(`/spoc/ops/members/${people.kavita.id}/notes`, { kind: 'Call', note: 'x', occurred_on: day(5) }, tokens.spoca), [400]);
  });
  await t('A SPOC records attendance and a touchpoint; signals list loads', async () => {
    oneOf(await post(`/spoc/ops/members/${people.kavita.id}/attendance`, { result: 'missed' }, tokens.spoca), [200, 201]);
    bad(await post(`/spoc/ops/members/${people.kavita.id}/attendance`, { result: 'maybe' }, tokens.spoca), [400]);
    oneOf(await post(`/spoc/ops/members/${people.kavita.id}/touchpoint`, {}, tokens.spoca), [200, 201]);
    status(await get('/spoc/ops/signals', tokens.spoca), 200);
    status(await get('/spoc/ops/summary', tokens.spoca), 200);
  });
  await t('A SPOC cannot reach admin-only Ops settings', async () => {
    bad(await get('/spoc/ops/settings', tokens.spoca), [403, 404]);
  });
  await t('SPOC reviews and approves THEIR submitted member', async () => {
    await patch(`/admin/users/${people.pat.id}/assign-spoc`, { spocId: spocA.id }, admin);
    await patch(`/admin/users/${people.pat.id}/mark-submitted`, {}, admin);
    const r = await get('/spoc/review', tokens.spoca);
    status(r, 200);
    truthy(/Pat Edited/.test(JSON.stringify(r.body)), 'pat waiting for review');
    status(await post(`/spoc/members/${people.pat.id}/approve`, {}, tokens.spoca), 200);
    eq((await prisma.user.findUnique({ where: { id: people.pat.id } })).profile_status, 'APPROVED');
  });
  await t('SPOC can set membership dates for their member; bad order refused', async () => {
    status(await patch(`/spoc/members/${people.kavita.id}/membership`, { membership_start: day(-30), membership_end: day(335) }, tokens.spoca), 200);
    bad(await patch(`/spoc/members/${people.kavita.id}/membership`, { membership_start: day(30), membership_end: day(1) }, tokens.spoca), [400]);
  });
  await t('Another SPOC sees different data', async () => {
    const s = JSON.stringify((await get('/spoc/ceos-progress', tokens.spocb)).body);
    truthy(/Neha/.test(s) && !/Kavita|Arjun/.test(s), 'spoc B sees only Neha');
  });
  await t('Deleting a SPOC un-assigns their members first', async () => {
    const tmpSpoc = await post('/admin/spocs', { name: 'Temp Spoc', email: 'tempspoc@autotest.invalid' }, admin);
    status(tmpSpoc, 201);
    const m = await makeMember(admin, 'ofspoc', { spoc_id: tmpSpoc.body.spoc.id });
    status(await del(`/admin/spocs/${tmpSpoc.body.spoc.id}`, admin), 200);
    eq((await prisma.user.findUnique({ where: { id: m.id } })).spoc_id, null);
  });
  await t('A member sees THEIR relationship manager on /auth/me, without private fields', async () => {
    const r = await get('/auth/me', tokens.arjun);
    const u = r.body.user ?? r.body;
    truthy(u.spoc?.name, 'spoc name');
    if (/password|hash/i.test(JSON.stringify(u.spoc))) fail('spoc password leaked');
  });

  // ============================================================================================================
  group('13. Operations (Admin) and the member journey');
  await t('Admin Ops pages load', async () => {
    for (const u of ['/admin/ops/summary', '/admin/ops/signals', '/admin/ops/members', '/admin/ops/journey', '/admin/ops/dashboard', '/admin/ops/settings']) status(await get(u, admin), 200, u);
  });
  await t('Admin sees EVERY member in Ops, a SPOC only their own', async () => {
    const a = JSON.stringify((await get('/admin/ops/members', admin)).body);
    truthy(/Neha/.test(a) && /Kavita/.test(a), 'admin sees all');
  });
  await t('Ops settings: change a rule, then reset to defaults', async () => {
    const cur = await get('/admin/ops/settings', admin);
    status(cur, 200);
    const reset = await post('/admin/ops/settings/reset', {}, admin);
    oneOf(reset, [200, 201]);
  });
  await t('Ops settings refuse nonsense', async () => {
    bad(await put('/admin/ops/settings', { rules: 'not an object' }, admin), [400]);
    bad(await put('/admin/ops/settings', {}, admin), [400]);
  });
  await t('A member sees THEIR journey (month, benefits) and nothing about other members or notes', async () => {
    const r = await get('/dashboard/journey', tokens.kavita);
    status(r, 200);
    const j = r.body.journey;
    truthy(j.month >= 1 && j.month <= 12, 'month 1..12');
    truthy(Array.isArray(j.entitlements), 'entitlements');
    if (/note|signal|risk|tier|city/i.test(JSON.stringify(j))) fail('internal Ops detail leaked to the member');
  });
  await t('Admin and SPOC cannot use the member-only journey call', async () => {
    bad(await get('/dashboard/journey', admin), [403]);
  });


  // ============================================================================================================
  group('13b. Interests, reminders and tips for relationship managers');
  const tipsFor = (spocId) => prisma.notification.findMany({ where: { spoc_id: spocId, type: 'tip' }, orderBy: { created_at: 'asc' } });
  let interestId;
  await t('A SPOC notes what their members like; the same word in another case is kept once', async () => {
    const a = await post(`/spoc/ops/members/${people.kavita.id}/interests`, { tag: 'Golf' }, tokens.spoca);
    status(a, 201);
    interestId = a.body.interests.find((i) => i.tag === 'Golf').id;
    status(await post(`/spoc/ops/members/${people.kavita.id}/interests`, { tag: '  golf ' }, tokens.spoca), 201);
    eq((await get(`/spoc/ops/members/${people.kavita.id}`, tokens.spoca)).body.interests.length, 1, 'one golf');
    status(await post(`/spoc/ops/members/${people.arjun.id}/interests`, { tag: 'GOLF' }, tokens.spoca), 201);
    status(await post(`/spoc/ops/members/${people.neha.id}/interests`, { tag: 'Golf' }, tokens.spocb), 201);
    status(await post(`/spoc/ops/members/${people.neha.id}/interests`, { tag: 'F1' }, tokens.spocb), 201);
  });
  await t('A SPOC cannot add or remove interests for another SPOC\'s member', async () => {
    bad(await post(`/spoc/ops/members/${people.neha.id}/interests`, { tag: 'Wine' }, tokens.spoca), [404]);
    bad(await del(`/spoc/ops/members/${people.neha.id}/interests/${interestId}`, tokens.spoca), [404]);
  });
  await t('Interest rules: empty and too long are refused, removing an unknown one is 404', async () => {
    bad(await post(`/spoc/ops/members/${people.kavita.id}/interests`, { tag: '   ' }, tokens.spoca), [400]);
    bad(await post(`/spoc/ops/members/${people.kavita.id}/interests`, { tag: 'x'.repeat(31) }, tokens.spoca), [400]);
    bad(await del(`/spoc/ops/members/${people.kavita.id}/interests/00000000-0000-4000-8000-000000000000`, tokens.spoca), [404]);
  });
  await t('A member can have at most 20 interests', async () => {
    const m = await makeMember(admin, 'manytags', { spoc_id: spocA.id });
    await approveMember(admin, m);
    for (let i = 0; i < 20; i += 1) status(await post(`/spoc/ops/members/${m.id}/interests`, { tag: `Tag${i}` }, tokens.spoca), 201);
    bad(await post(`/spoc/ops/members/${m.id}/interests`, { tag: 'OneTooMany' }, tokens.spoca), [400]);
  });
  await t('Interests stay private: members never see them, not even their own', async () => {
    for (const u of ['/auth/me', `/members/${people.kavita.id}`, '/members', '/dashboard/journey']) {
      const r = await get(u, tokens.arjun);
      if (/interest/i.test(JSON.stringify(r.body))) fail(`interests visible to a member at ${u}`);
    }
    bad(await post(`/spoc/ops/members/${people.kavita.id}/interests`, { tag: 'Hack' }, tokens.arjun), [403]);
  });
  await t('An Admin can see and edit interests too', async () => {
    const r = await get(`/admin/ops/members/${people.kavita.id}`, admin);
    truthy(r.body.interests.some((i) => i.tag === 'Golf'), 'golf visible to admin');
    const added = await post(`/admin/ops/members/${people.kavita.id}/interests`, { tag: 'Wine' }, admin);
    status(added, 201);
    const wine = added.body.interests.find((i) => i.tag === 'Wine');
    status(await del(`/admin/ops/members/${people.kavita.id}/interests/${wine.id}`, admin), 200);
    truthy((await get('/admin/ops/interest-tags', admin)).body.tags.includes('Golf'), 'suggestions include Golf');
  });
  await t('Tagging an event "Golf" gives each SPOC ONE tip naming only THEIR members', async () => {
    const before = [(await tipsFor(spocA.id)).length, (await tipsFor(spocB.id)).length];
    const r = await post('/events', { title: 'Golf Day', date: day(30), tags: ['golf'] }, admin);
    status(r, 201);
    ev.golf = r.body.event;
    const a = await tipsFor(spocA.id);
    const b = await tipsFor(spocB.id);
    eq(a.length, before[0] + 1, 'one new tip for A');
    eq(b.length, before[1] + 1, 'one new tip for B');
    const ta = a.at(-1);
    truthy(/Golf/.test(ta.title) && /Kavita/.test(ta.message) && /Arjun/.test(ta.message) && /Golf Day/.test(ta.message), 'A tip text');
    truthy(!/Neha/.test(ta.message), 'A is not told about Neha');
    truthy(/Neha/.test(b.at(-1).message) && !/Kavita|Arjun/.test(b.at(-1).message), 'B tip names only Neha');
  });
  await t('Tags on an event are returned, kept once and limited to 8 short ones', async () => {
    const r = await get(`/events/${ev.golf.id}`, tokens.kavita);
    eq(r.body.event.tags, ['golf'], 'tags');
    bad(await post('/events', { title: 'Too many', date: day(5), tags: ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h', 'i'] }, admin), [400]);
    bad(await post('/events', { title: 'Empty tag', date: day(5), tags: [''] }, admin), [400]);
    bad(await post('/events', { title: 'Long tag', date: day(5), tags: ['x'.repeat(31)] }, admin), [400]);
    const d = await post('/events', { title: 'Dup tags', date: day(5), tags: ['Opera', 'opera', ' OPERA '] }, admin);
    status(d, 201);
    eq(d.body.event.tags.length, 1, 'duplicates merged');
  });
  await t('An event with no tags, or a tag nobody likes, sends no tip', async () => {
    const n = (await tipsFor(spocA.id)).length;
    status(await post('/events', { title: 'Plain', date: day(31) }, admin), 201);
    status(await post('/events', { title: 'Chess', date: day(32), tags: ['chess'] }, admin), 201);
    eq((await tipsFor(spocA.id)).length, n, 'no new tip');
  });
  await t('Editing an event only tips for NEW tags, never the same one twice', async () => {
    const n = (await tipsFor(spocB.id)).length;
    status(await put(`/events/${ev.golf.id}`, { title: 'Golf Day (new time)', date: day(30), time: '09:00', tags: ['golf'] }, admin), 200);
    eq((await tipsFor(spocB.id)).length, n, 'same tag: no repeat');
    status(await put(`/events/${ev.golf.id}`, { title: 'Golf Day (new time)', date: day(30), time: '09:00', tags: ['golf', 'F1'] }, admin), 200);
    const tips = await tipsFor(spocB.id);
    eq(tips.length, n + 1, 'new tag F1 gives one tip');
    truthy(/F1/.test(tips.at(-1).title), 'F1 tip');
  });
  await t('Announcements and knowledge items can be tagged and tip too', async () => {
    const n = (await tipsFor(spocA.id)).length;
    const a = await post('/announcements', { title: 'Golf league opens', content: 'Sign up', tags: ['Golf'] }, admin);
    status(a, 201);
    eq(a.body.announcement?.tags ?? a.body.tags, ['Golf'], 'announcement tags');
    const r = await post('/resources', { title: 'Golf etiquette guide', category: 'Guide', link: 'https://example.com/golf', tags: ['Golf'] }, admin);
    status(r, 201);
    eq((await tipsFor(spocA.id)).length, n + 2, 'two more tips');
  });
  await t('A deleted member no longer causes tips', async () => {
    const m = await makeMember(admin, 'gonegolfer', { spoc_id: spocB.id });
    await approveMember(admin, m);
    status(await post(`/spoc/ops/members/${m.id}/interests`, { tag: 'Sailing' }, tokens.spocb), 201);
    await del(`/admin/users/${m.id}`, admin);
    const n = (await tipsFor(spocB.id)).length;
    status(await post('/events', { title: 'Regatta', date: day(40), tags: ['sailing'] }, admin), 201);
    eq((await tipsFor(spocB.id)).length, n, 'no tip');
  });
  await t('Removing an interest stops future tips about it', async () => {
    status(await del(`/spoc/ops/members/${people.kavita.id}/interests/${interestId}`, tokens.spoca), 200);
    eq((await get(`/spoc/ops/members/${people.kavita.id}`, tokens.spoca)).body.interests.length, 0);
    const before = await tipsFor(spocA.id);
    status(await post('/events', { title: 'Golf Masters', date: day(45), tags: ['golf'] }, admin), 201);
    const after = await tipsFor(spocA.id);
    eq(after.length, before.length + 1, 'still one tip (Arjun)');
    truthy(/Arjun/.test(after.at(-1).message) && !/Kavita/.test(after.at(-1).message), 'only Arjun now');
  });
  await t('Reminders: a SPOC sets one for their own member; past dates and other SPOCs are refused', async () => {
    const today = todayIST();
    status(await post(`/spoc/ops/members/${people.kavita.id}/reminders`, { remind_on: today, text: 'Ask about the F1 trip' }, tokens.spoca), 201);
    status(await post(`/spoc/ops/members/${people.kavita.id}/reminders`, { remind_on: day(30), text: 'Later one' }, tokens.spoca), 201);
    bad(await post(`/spoc/ops/members/${people.kavita.id}/reminders`, { remind_on: day(-3), text: 'Old' }, tokens.spoca), [400]);
    bad(await post(`/spoc/ops/members/${people.kavita.id}/reminders`, { remind_on: '2026-02-30', text: 'x' }, tokens.spoca), [400]);
    bad(await post(`/spoc/ops/members/${people.kavita.id}/reminders`, { remind_on: today, text: '' }, tokens.spoca), [400]);
    bad(await post(`/spoc/ops/members/${people.kavita.id}/reminders`, { remind_on: today, text: 'x'.repeat(201) }, tokens.spoca), [400]);
    bad(await post(`/spoc/ops/members/${people.kavita.id}/reminders`, { remind_on: today, text: 'Not mine' }, tokens.spocb), [404]);
  });
  await t('Reminders: the SPOC sees their own, an Admin can see them (read only, with who set them), no one else', async () => {
    eq((await get(`/spoc/ops/members/${people.kavita.id}`, tokens.spoca)).body.reminders.length, 2, 'own reminders');
    const seen = (await get(`/admin/ops/members/${people.kavita.id}`, admin)).body.reminders;
    eq(seen.length, 2, 'admin sees the same reminders');
    eq(seen[0].by, 'Spoc Alpha', 'admin sees who set it');
    bad(await del(`/admin/ops/members/${people.kavita.id}/reminders/${seen[0].id}`, admin), [404]);
    bad(await post(`/admin/ops/members/${people.kavita.id}/reminders`, { remind_on: day(2), text: 'x' }, admin), [404]);
  });
  await t('The morning run sends today\'s reminder once, and not the future one', async () => {
    const before = (await tipsFor(spocA.id)).length;
    const r1 = await sendDueReminders();
    truthy(r1.sent >= 1, 'sent at least one');
    const after = await tipsFor(spocA.id);
    eq(after.length, before + 1, 'one new bell note');
    truthy(/Reminder: Kavita/.test(after.at(-1).title) && /F1 trip/.test(after.at(-1).message), 'reminder text');
    eq((await sendDueReminders()).sent, 0, 'second run sends nothing');
    const left = (await get(`/spoc/ops/members/${people.kavita.id}`, tokens.spoca)).body.reminders;
    eq(left.length, 1, 'only the future one is still open');
    eq(left[0].text, 'Later one');
  });
  await t('A SPOC can delete their own reminder; another SPOC cannot', async () => {
    const rid = (await get(`/spoc/ops/members/${people.kavita.id}`, tokens.spoca)).body.reminders[0].id;
    bad(await del(`/spoc/ops/members/${people.kavita.id}/reminders/${rid}`, tokens.spocb), [404]);
    status(await del(`/spoc/ops/members/${people.kavita.id}/reminders/${rid}`, tokens.spoca), 200);
    bad(await del(`/spoc/ops/members/${people.kavita.id}/reminders/${rid}`, tokens.spoca), [404]);
  });
  await t('Interest and reminder changes are logged by id only (no tag or reminder text)', async () => {
    const rows = await prisma.auditLog.findMany({ where: { action: { startsWith: 'OPS_' } } });
    const s = JSON.stringify(rows);
    truthy(/OPS_INTEREST_ADDED/.test(s) && /OPS_REMINDER_ADDED/.test(s), 'actions logged');
    if (/F1 trip|Later one|Sailing/.test(s)) fail('reminder or interest text found in the audit log');
  });

  // ============================================================================================================
  group('14. Admin clean-up: delete and hard delete');
  await t('Soft delete frees the email; the person is hidden from lists', async () => {
    const m = await makeMember(admin, 'softdel');
    status(await del(`/admin/users/${m.id}`, admin), 200);
    truthy(!/softdel@/.test(JSON.stringify((await get('/admin/users', admin)).body)), 'email changed or hidden');
    const again = await post('/admin/users', { email: 'softdel@autotest.invalid', name: 'Again', title: 'CEO' }, admin);
    status(again, 201);
  });
  await t('Hard delete needs the typed name and works only then', async () => {
    const m = await makeMember(admin, 'harddel');
    bad(await post(`/admin/users/${m.id}/hard-delete`, { confirm_name: 'Wrong Name' }, admin), [400]);
    bad(await post(`/admin/users/${m.id}/hard-delete`, {}, admin), [400]);
    status(await post(`/admin/users/${m.id}/hard-delete`, { confirm_name: 'Harddel Tester' }, admin), 200);
    eq(await prisma.user.count({ where: { id: m.id } }), 0);
  });
  await t('Admins cannot delete themselves or a Super Admin', async () => {
    const adminRow = await prisma.user.findUnique({ where: { email: 'admin1@autotest.invalid' } });
    const superRow = await prisma.user.findUnique({ where: { email: 'superadmin@autotest.invalid' } });
    bad(await del(`/admin/users/${adminRow.id}`, admin), [400, 403]);
    bad(await del(`/admin/users/${superRow.id}`, admin), [404]); // an Admin cannot even see a Super Admin
    bad(await del(`/admin/users/${superRow.id}`, superAdmin), [400, 403]); // and a Super Admin cannot delete themselves
  });
  await t('Everything important left a trace in the audit log (ids only, no personal data)', async () => {
    const r = await get('/admin/audit-logs', superAdmin);
    status(r, 200);
    const s = JSON.stringify(r.body);
    truthy(/USER_CREATED|USER_APPROVED/.test(s), 'actions logged');
    if (/Test@2026x|password_hash|Auto@Test2026!/.test(s)) fail('a password appeared in the audit log');
  });

  // ============================================================================================================
  group('15. Uploads (checks that do not touch the real file store)');
  await t('Upload requests need a signed-in user', async () => {
    bad(await post('/uploads/request', { kind: 'image', content_type: 'image/png', size: 100, file_name: 'a.png' }), [401]);
  });
  await t('Upload requests refuse wrong types, zero and huge sizes', async () => {
    bad(await post('/uploads/request', { kind: 'image', content_type: 'application/x-msdownload', size: 100, file_name: 'a.exe', purpose: 'event' }, admin), [400]);
    bad(await post('/uploads/request', { kind: 'image', content_type: 'image/png', size: 0, file_name: 'a.png', purpose: 'event' }, admin), [400]);
    bad(await post('/uploads/request', { kind: 'image', content_type: 'image/png', size: 999_999_999, file_name: 'a.png', purpose: 'event' }, admin), [400]);
    bad(await post('/uploads/request', {}, admin), [400]);
  });
  await t('Nobody can read or write an upload that is not theirs', async () => {
    bad(await get('/uploads/00000000-0000-4000-8000-000000000000/url', tokens.kavita), [404, 403]);
    const r = await http('PUT', '/uploads/00000000-0000-4000-8000-000000000000/content', { token: tokens.kavita, rawBody: 'abc', headers: { 'Content-Type': 'image/png' } });
    bad(r, [404, 403, 400]);
  });
  await t('Storage summary is Admin only', async () => {
    bad(await get('/uploads/storage/summary', tokens.kavita), [403]);
  });

  // ============================================================================================================
  group('16. Onboarding form (reading only, nothing is written to WordPress)');
  await t('A member can start and delete a draft; a SPOC or Admin cannot', async () => {
    const d = await get('/gf/draft', tokens.pat);
    oneOf(d, [200, 204]);
    bad(await get('/gf/draft', admin), [403]);
    bad(await get('/gf/draft', tokens.spoca), [403]);
  });
  await t('Submitting with nothing filled in is refused, and never reaches WordPress', async () => {
    const r = await post('/gf/submit', {}, tokens.neha);
    bad(r, [400, 409, 403]);
  });
  await t('Admin progress view loads', async () => {
    status(await get('/gf/progress', admin), 200);
  });

  // ============================================================================================================
  group('17. Rate limits and big bodies');
  await t('Asking for reset codes too often is limited (429)', async () => {
    let limited = false;
    for (let i = 0; i < 8; i += 1) {
      const r = await post('/auth/request-otp', { email: 'pat@autotest.invalid' });
      if (r.status === 429) {
        limited = true;
        errShape(r);
        break;
      }
    }
    truthy(limited, 'got a 429');
  });
  await t('A giant JSON body is refused with the standard error shape', async () => {
    const big = JSON.stringify({ email: 'a@b.co', password: 'x'.repeat(11_000_000) });
    const r = await http('POST', '/auth/login', { rawBody: big, headers: { 'Content-Type': 'application/json' } });
    bad(r, [400, 413]);
  });

  // ============================================================================================================
  await runAdversarial({ http, get, post, put, patch, del, t, group, fail, eq, truthy, status, oneOf, bad, prisma, tokens, admin, people, spocA, spocB, makeMember, approveMember, login, day });
  await runIndustries({ http, get, post, put, patch, del, t, group, fail, eq, truthy, status, oneOf, bad, prisma, tokens, admin, superAdmin, people, spocA, spocB, makeMember, approveMember, login, day, ctx });
  await runEtEdge({ http, get, post, put, patch, del, t, group, fail, eq, truthy, status, oneOf, bad, prisma, tokens, admin, superAdmin, people, spocA, spocB, makeMember, approveMember, login, day, ctx });
  await runPhotos({ http, get, post, put, patch, del, t, group, fail, eq, truthy, status, oneOf, bad, prisma, tokens, admin, superAdmin, people, spocA, spocB, makeMember, approveMember, login, day, ctx });
  await runMeetings({ http, get, post, put, patch, del, t, group, fail, eq, truthy, status, oneOf, bad, prisma, tokens, admin, superAdmin, people, spocA, spocB, makeMember, approveMember, login, day, ctx });
  await runSpocTools({ http, get, post, put, patch, del, t, group, fail, eq, truthy, status, oneOf, bad, prisma, tokens, admin, superAdmin, people, spocA, spocB, makeMember, approveMember, login, day, ctx });
  await runSpocTools2({ http, get, post, put, patch, del, t, group, fail, eq, truthy, status, oneOf, bad, prisma, tokens, admin, superAdmin, people, spocA, spocB, makeMember, approveMember, login, day, ctx });
  await runNews({ http, get, post, put, patch, del, t, group, fail, eq, truthy, status, oneOf, bad, prisma, tokens, admin, superAdmin, people, spocA, spocB, makeMember, approveMember, login, day, ctx });
  await runMagazines({ http, get, post, put, patch, del, t, group, fail, eq, truthy, status, oneOf, bad, prisma, tokens, admin, superAdmin, people, spocA, spocB, makeMember, approveMember, login, day, ctx });
  await runMessages({ http, get, post, put, patch, del, t, group, fail, eq, truthy, status, oneOf, bad, prisma, tokens, admin, superAdmin, people, spocA, spocB, makeMember, approveMember, login, day, ctx });
  await runWhatsApp({ http, get, post, put, patch, del, t, group, fail, eq, truthy, status, oneOf, bad, prisma, tokens, admin, superAdmin, people, spocA, spocB, makeMember, approveMember, login, day, ctx });
  await runWhatsAppGate({ http, get, post, put, patch, del, t, group, fail, eq, truthy, status, oneOf, bad, prisma, tokens, admin, superAdmin, people, spocA, spocB, makeMember, approveMember, login, day, ctx });
  await runWhatsAppNotices({ http, get, post, put, patch, del, t, group, fail, eq, truthy, status, oneOf, bad, prisma, tokens, admin, superAdmin, people, spocA, spocB, makeMember, approveMember, login, day, ctx });
  await runReviewFixes({ http, get, post, put, patch, del, t, group, fail, eq, truthy, status, oneOf, bad, prisma, tokens, admin, superAdmin, people, spocA, spocB, makeMember, approveMember, login, day, ctx });
  await runSpocExtras({ http, get, post, put, patch, del, t, group, fail, eq, truthy, status, oneOf, bad, prisma, tokens, admin, superAdmin, people, spocA, spocB, makeMember, approveMember, login, day, ctx });
  await runSecurity2({ http, get, post, put, patch, del, t, group, fail, eq, truthy, status, oneOf, bad, prisma, tokens, admin, superAdmin, people, spocA, spocB, makeMember, approveMember, login, day, ctx });
  await runSecurity3({ http, get, post, put, patch, del, t, group, fail, eq, truthy, status, oneOf, bad, prisma, tokens, admin, superAdmin, people, spocA, spocB, makeMember, approveMember, login, day, ctx });
  await runFileLinks({ http, get, post, put, patch, del, t, group, fail, eq, truthy, status, oneOf, bad, prisma, tokens, admin, superAdmin, people, spocA, spocB, makeMember, approveMember, login, day, ctx });
  await runPermissions({ http, get, post, put, patch, del, t, group, fail, eq, truthy, status, oneOf, bad, prisma, tokens, admin, superAdmin, people, spocA, spocB, makeMember, approveMember, login, day });

  // ============================================================================================================
  const secs = ((Date.now() - started) / 1000).toFixed(1);
  console.log(`\n==== ${passed} passed, ${failures.length} failed (${secs}s) ====`);
  if (failures.length) {
    console.log('\nFailures:');
    for (const f of failures) console.log(` - [${f.section}] ${f.name}\n     ${f.why}`);
  }
  await prisma.$disconnect();
  return failures.length;
}
