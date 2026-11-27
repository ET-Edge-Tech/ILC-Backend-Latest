// Tests for user types and permissions: defaults, per-person extras, only the Super Admin can change them,
// and the "can sign in" switch. Runs on the test database only.
import { PERMISSION_KEYS } from '../../src/lib/permissions.js';

export async function runPermissions(h) {
  const { get, post, patch, t, group, fail, eq, truthy, status, bad, prisma, tokens, admin, superAdmin, people, spocA, spocB, makeMember, login, day } = h;

  const adminRow = () => prisma.user.findUnique({ where: { email: 'admin1@autotest.invalid' } });
  const setAccess = (kind, id, body, token = superAdmin) => patch(`/admin/access/${kind}/${id}`, body, token);
  const permsOf = async (token) => (await get('/auth/me', token)).body.user?.permissions ?? (await get('/auth/me', token)).body.permissions;

  group('27. Permissions: defaults, per-person extras, sign-in switch');
  await t('PM-01 [defaults] Admin, SPOC, Member and Super Admin each get the right starting set; /auth/me shows it', async () => {
    const a = await permsOf(admin);
    for (const k of ['members.manage', 'spocs.manage', 'events.manage', 'content.manage', 'broadcast.send', 'ops.view', 'ops.settings', 'forms.view', 'storage.manage']) truthy(a.includes(k), `admin has ${k}`);
    for (const k of ['audit.view', 'access.manage', 'spoc.members']) if (a.includes(k)) fail(`an Admin should not have ${k} by default`);
    eq(await permsOf(tokens.spoca), ['photos.review', 'spoc.members', 'spoc.review'], 'SPOC default');
    eq(await permsOf(tokens.kavita), [], 'member has none');
    eq(await permsOf(superAdmin), [...PERMISSION_KEYS].sort(), 'Super Admin has everything');
  });
  await t('PM-02 [defaults] nobody but the Super Admin can open or change Access; defaults block the rest', async () => {
    for (const tok of [admin, tokens.spoca, tokens.kavita]) {
      bad(await get('/admin/access', tok), [403]);
      bad(await setAccess('spoc', spocA.id, { can_sign_in: true }, tok), [403]);
    }
    bad(await get('/admin/access'), [401]);
    bad(await post('/events', { title: 'No', date: day(5) }, tokens.spoca), [403]);
    bad(await post('/admin/broadcast', { subject: 'x', message: 'y' }, tokens.kavita), [403]);
  });
  await t('PM-03 [list] the Access list shows every Admin and SPOC with their permissions, and never a password', async () => {
    const r = await get('/admin/access', superAdmin);
    status(r, 200);
    truthy(r.body.catalog.length === PERMISSION_KEYS.length, 'catalog');
    truthy(r.body.catalog.find((c) => c.key === 'access.manage').grantable === false, 'access.manage is marked as fixed');
    const names = r.body.staff.map((s) => s.email);
    for (const e of ['admin1@autotest.invalid', 'spoca@autotest.invalid', 'spocb@autotest.invalid', 'superadmin@autotest.invalid']) truthy(names.includes(e), e);
    if (/password|hash|token/i.test(JSON.stringify(r.body))) fail('the Access list leaks a secret field');
  });
  await t('PM-04 [revoke] taking one permission from an Admin blocks only that thing, at once (no new sign-in needed)', async () => {
    const a = await adminRow();
    status(await setAccess('user', a.id, { overrides: { 'broadcast.send': false } }), 200);
    bad(await post('/admin/broadcast', { subject: 'x', message: 'y' }, admin), [403]);
    status(await post('/events', { title: 'Still allowed', date: day(8) }, admin), 201);
    eq((await prisma.user.findUnique({ where: { id: a.id } })).permission_overrides, { 'broadcast.send': false }, 'stored as a change from the default');
    status(await setAccess('user', a.id, { overrides: { 'broadcast.send': true } }), 200);
    eq((await prisma.user.findUnique({ where: { id: a.id } })).permission_overrides, {}, 'back to default means nothing is stored');
    truthy((await permsOf(admin)).includes('broadcast.send'), 'restored');
  });
  await t('PM-05 [extra] a SPOC given extra permissions can use them straight away; the record shows who did it', async () => {
    status(await setAccess('spoc', spocA.id, { overrides: { 'events.manage': true, 'content.manage': true } }), 200);
    truthy((await permsOf(tokens.spoca)).includes('events.manage'), 'visible in /auth/me');
    const ev = await post('/events', { title: 'Made by a relationship manager', date: day(14) }, tokens.spoca);
    status(ev, 201);
    eq((await prisma.event.findUnique({ where: { id: ev.body.event.id } })).created_by, null, 'no member id stored for a SPOC');
    let row = null;
    for (let i = 0; i < 30 && !row; i += 1) {
      await new Promise((r) => setTimeout(r, 100)); // the audit entry is saved just after the answer
      row = await prisma.auditLog.findFirst({ where: { action: 'EVENT_CREATED', details: { path: ['spoc_id'], equals: spocA.id } } });
    }
    truthy(row, 'the audit log records the SPOC id in the details');
    status(await post('/announcements', { title: 'From a SPOC', content: 'hello' }, tokens.spoca), 201);
    bad(await post('/admin/broadcast', { subject: 'x', message: 'y' }, tokens.spoca), [403]); // not granted
    status(await setAccess('spoc', spocA.id, { overrides: { 'events.manage': false, 'content.manage': false } }), 200);
    bad(await post('/events', { title: 'Now refused', date: day(15) }, tokens.spoca), [403]);
  });
  await t('PM-06 [extra] a SPOC given "manage members" can list and add members; their action is logged by SPOC id', async () => {
    status(await setAccess('spoc', spocA.id, { overrides: { 'members.manage': true } }), 200);
    status(await get('/admin/users', tokens.spoca), 200);
    const made = await post('/admin/users', { email: 'bysspoc@autotest.invalid', name: 'By Spoc', title: 'CEO' }, tokens.spoca);
    status(made, 201);
    let row = null;
    for (let i = 0; i < 30 && !row; i += 1) {
      await new Promise((r) => setTimeout(r, 100)); // the audit entry is saved just after the answer
      row = await prisma.auditLog.findFirst({ where: { action: 'USER_CREATED', user_id: null, details: { path: ['spoc_id'], equals: spocA.id } } });
    }
    truthy(row, 'audit by SPOC id');
    bad(await get('/admin/spocs', tokens.spocb), [403]); // others stay as they were
    status(await get('/admin/spocs', tokens.spoca), 200); // needed for the assign list
    status(await setAccess('spoc', spocA.id, { overrides: {} }), 200);
    bad(await get('/admin/users', tokens.spoca), [403]);
  });
  await t('PM-07 [fixed] "manage access" can never be handed out; unknown or wrong values are refused', async () => {
    const a = await adminRow();
    for (const body of [{ overrides: { 'access.manage': true } }, { overrides: { 'made.up': true } }, { overrides: { 'events.manage': 'yes' } }, { overrides: [] }, {}, { can_sign_in: 'no' }, { extra: 1 }]) {
      bad(await setAccess('user', a.id, body), [400], JSON.stringify(body));
    }
    bad(await get('/admin/access', admin), [403]);
  });
  await t('PM-08 [guard] you cannot change your own access or another Super Admin; unknown accounts answer 404', async () => {
    const me = await prisma.user.findUnique({ where: { email: 'superadmin@autotest.invalid' } });
    bad(await setAccess('user', me.id, { can_sign_in: false }), [403]);
    bad(await setAccess('user', '11111111-1111-4111-8111-111111111111', { can_sign_in: false }), [404]);
    bad(await setAccess('spoc', '11111111-1111-4111-8111-111111111111', { can_sign_in: false }), [404]);
    bad(await setAccess('nope', me.id, { can_sign_in: false }), [400]);
    bad(await setAccess('user', 'not-an-id', { can_sign_in: false }), [400]);
  });
  await t('PM-09 [sign-in] switching a member off signs them out at once and blocks sign-in; switching on restores it', async () => {
    const m = await makeMember(admin, 'switchoff');
    const tok = await login(m.email);
    status(await get('/auth/me', tok), 200);
    status(await setAccess('user', m.id, { can_sign_in: false }), 200);
    bad(await get('/auth/me', tok), [401]);
    const r = await post('/auth/login', { email: m.email, password: 'Test@2026x' });
    bad(r, [403]);
    truthy(/switched off/i.test(r.body.error), 'a clear message');
    bad(await post('/auth/login', { email: m.email, password: 'Wrong@Pass1' }), [401]); // a wrong password still reveals nothing
    status(await setAccess('user', m.id, { can_sign_in: true }), 200);
    status(await post('/auth/login', { email: m.email, password: 'Test@2026x' }), 200);
  });
  await t('PM-10 [sign-in] the same switch works for relationship managers and Admins; a SPOC reset through it stays safe', async () => {
    const r = await post('/admin/spocs', { name: 'Switch Spoc', email: 'switchspoc@autotest.invalid' }, admin);
    status(r, 201);
    await prisma.spoc.update({ where: { id: r.body.spoc.id }, data: { password_hash: (await prisma.spoc.findUnique({ where: { id: spocA.id } })).password_hash, is_first_login: false } });
    const tok = await login('switchspoc@autotest.invalid');
    status(await get('/auth/me', tok), 200);
    status(await setAccess('spoc', r.body.spoc.id, { can_sign_in: false }), 200);
    bad(await get('/auth/me', tok), [401]);
    bad(await post('/auth/login', { email: 'switchspoc@autotest.invalid', password: 'Test@2026x' }), [403]);
    const a = await adminRow();
    status(await setAccess('user', a.id, { can_sign_in: false }), 200);
    bad(await get('/auth/me', admin), [401]);
    status(await setAccess('user', a.id, { can_sign_in: true }), 200);
    status(await get('/auth/me', admin), 200); // the same token works again once the account is switched back on
  });
  await t('PM-11 [members] members have no permissions: only their sign-in can be switched', async () => {
    bad(await setAccess('user', people.arjun.id, { overrides: { 'events.manage': true } }), [400]);
    status(await setAccess('user', people.arjun.id, { can_sign_in: true }), 200);
  });
  await t('PM-12 [revoke] taking away a SPOC\'s own workspace permission blocks their workspace until it is given back', async () => {
    status(await setAccess('spoc', spocB.id, { overrides: { 'spoc.members': false } }), 200);
    bad(await get('/spoc/ops/summary', tokens.spocb), [403]);
    bad(await get('/spoc/ops/members', tokens.spocb), [403]);
    status(await get('/spoc/review', tokens.spocb), 200); // spoc.review still on
    status(await setAccess('spoc', spocB.id, { overrides: {} }), 200);
    status(await get('/spoc/ops/summary', tokens.spocb), 200);
  });
  await t('PM-13 [audit] every access change is logged with ids and permission names only', async () => {
    const rows = await prisma.auditLog.findMany({ where: { action: 'ACCESS_CHANGED' } });
    truthy(rows.length >= 6, 'changes were logged');
    const text = JSON.stringify(rows.map((r) => r.details));
    if (/@autotest\.invalid|Tester|password/i.test(text)) fail('personal data in the access log');
    truthy(rows.some((r) => Array.isArray(r.details.added) && r.details.added.includes('events.manage')), 'names what was added');
  });
  await t('PM-14 [safety] the old role checks still hold: members and visitors cannot reach any staff route', async () => {
    for (const [m, u] of [['GET', '/admin/users'], ['GET', '/admin/spocs'], ['POST', '/events'], ['POST', '/announcements'], ['POST', '/resources'], ['GET', '/gf/progress'], ['GET', '/admin/ops/dashboard'], ['GET', '/uploads/storage/summary'], ['GET', '/admin/audit-logs']]) {
      bad(await h.http(m, u, { token: tokens.kavita, body: m === 'GET' ? undefined : {} }), [403], `${m} ${u} as a member`);
      bad(await h.http(m, u, { body: m === 'GET' ? undefined : {} }), [401], `${m} ${u} as a visitor`);
    }
  });
}
