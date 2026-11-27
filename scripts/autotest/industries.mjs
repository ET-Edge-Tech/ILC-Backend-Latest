// Tests for industries: the list, picking one (member, Admin, SPOC), the Council order and filter, and editing the list.
export async function runIndustries(h) {
  const { superAdmin, get, post, patch, del, t, group, fail, eq, truthy, status, bad, prisma, tokens, admin, people, spocA, makeMember, approveMember } = h;

  const byName = async (name) => (await prisma.industry.findUnique({ where: { name } })).id;
  const directory = async (token, query = '') => (await get(`/members${query}`, token)).body.members;

  group('28. Industries: list, picking, Council order and filter, editing the list');
  await t('IN-01 [list] 27 industries incl. the ET categories and "Other" last; every related id exists', async () => {
    const r = await get('/industries', tokens.kavita);
    status(r, 200);
    const list = r.body.industries;
    eq(list.length, 27, 'count');
    eq(list[list.length - 1].name, 'Other', 'Other is last');
    const steel = list.find((i) => i.name === 'Steel & Metals');
    truthy(steel.et_categories.includes('Manufacturing'), 'Steel maps to the ET Manufacturing category');
    const ids = new Set(list.map((i) => i.id));
    for (const i of list) for (const rel of i.related_ids) truthy(ids.has(rel), `${i.name} has a valid related id`);
    truthy(steel.related_ids.includes(list.find((i) => i.name === 'Construction & Infrastructure').id), 'Steel is related to Construction');
    truthy(!('member_count' in steel), 'members do not get counts');
    truthy('member_count' in (await get('/industries', admin)).body.industries[0], 'Admins get counts');
    bad(await get('/industries'), [401]);
  });
  await t('IN-02 [member] a member picks, changes and clears their own industry; bad values are refused; staff cannot', async () => {
    const steel = await byName('Steel & Metals');
    let r = await patch('/auth/profile', { industry_id: steel }, tokens.kavita);
    status(r, 200);
    eq((await get('/auth/me', tokens.kavita)).body.user.industry.name, 'Steel & Metals', 'shown in /auth/me');
    bad(await patch('/auth/profile', { industry_id: 'not-a-uuid' }, tokens.kavita), [400]);
    bad(await patch('/auth/profile', { industry_id: '11111111-1111-4111-8111-111111111111' }, tokens.kavita), [400]);
    bad(await patch('/auth/profile', { industry_id: 5 }, tokens.kavita), [400]);
    status(await patch('/auth/profile', { industry_id: null }, tokens.kavita), 200);
    eq((await get('/auth/me', tokens.kavita)).body.user.industry, null, 'cleared');
    status(await patch('/auth/profile', { industry_id: steel }, tokens.kavita), 200);
    bad(await patch('/auth/profile', { industry_id: steel }, admin), [400]);
    bad(await patch('/auth/profile', { industry_id: steel }, tokens.spoca), [400]);
  });
  await t('IN-03 [admin] an Admin sets a member\'s industry when editing or adding a member; unknown ones are refused', async () => {
    const steel = await byName('Steel & Metals');
    const constr = await byName('Construction & Infrastructure');
    const r = await patch(`/admin/users/${people.arjun.id}`, { industry_id: steel }, admin);
    status(r, 200);
    eq(r.body.user.industry.name, 'Steel & Metals');
    bad(await patch(`/admin/users/${people.arjun.id}`, { industry_id: '11111111-1111-4111-8111-111111111111' }, admin), [400]);
    const made = await post('/admin/users', { email: 'withindustry@autotest.invalid', name: 'With Industry', title: 'CEO', industry_id: constr }, admin);
    status(made, 201);
    eq((await prisma.user.findUnique({ where: { email: 'withindustry@autotest.invalid' } })).industry_id, constr);
    bad(await patch(`/admin/users/${people.arjun.id}`, { industry_id: steel }, tokens.kavita), [403]);
  });
  await t('IN-03b [admin account] creating an Admin has no profile form: approved straight away, member-only details dropped', async () => {
    const steel = await byName('Steel & Metals');
    const spoc = (await prisma.spoc.findFirst()).id;
    const made = await post('/admin/users', { email: 'newadmin@autotest.invalid', name: 'New Admin', title: 'Operations', role: 'ADMIN', organisation: 'Acme', bio: 'x', industry_id: steel, spoc_id: spoc, membership_start: '2026-01-01', membership_end: '2026-12-31' }, admin);
    status(made, 201);
    const row = await prisma.user.findUnique({ where: { email: 'newadmin@autotest.invalid' } });
    eq([row.role, row.profile_status, row.organisation, row.bio, row.industry_id, row.spoc_id, row.membership_start, row.membership_end], ['ADMIN', 'APPROVED', null, null, null, null, null, null]);
    const member = await prisma.user.findUnique({ where: { email: 'withindustry@autotest.invalid' } });
    eq(member.profile_status, 'PENDING', 'a member still has a form to fill in');
  });
  await t('IN-03c [super admin] only a Super Admin creates a Super Admin; an Admin cannot see or touch Super Admin accounts or read the audit log', async () => {
    bad(await post('/admin/users', { email: 'sa-by-admin@autotest.invalid', name: 'X', title: 'Y', role: 'SUPER_ADMIN' }, admin), [403]);
    eq(await prisma.user.count({ where: { email: 'sa-by-admin@autotest.invalid' } }), 0);
    status(await post('/admin/users', { email: 'sa2@autotest.invalid', name: 'Second Super', title: 'Owner', role: 'SUPER_ADMIN' }, superAdmin), 201);
    const sa = await prisma.user.findUnique({ where: { email: 'sa2@autotest.invalid' } });
    eq([sa.role, sa.profile_status], ['SUPER_ADMIN', 'APPROVED']);
    const asAdmin = (await get('/admin/users', admin)).body.users;
    truthy(asAdmin.length > 0 && asAdmin.every((u) => u.role !== 'SUPER_ADMIN'), 'an Admin never sees a Super Admin in the list');
    eq((await get('/admin/users?role=SUPER_ADMIN', admin)).body.users.length, 0, 'not even by filtering');
    truthy((await get('/admin/users', superAdmin)).body.users.some((u) => u.role === 'SUPER_ADMIN'), 'a Super Admin sees them');
    bad(await patch(`/admin/users/${sa.id}`, { name: 'Hacked' }, admin), [404]);
    bad(await post(`/admin/users/${sa.id}/hard-delete`, { confirm_name: 'Second Super' }, admin), [404]);
    bad(await get('/admin/audit-logs', admin), [403]);
    status(await get('/admin/audit-logs', superAdmin), 200);
  });
  await t('IN-04 [spoc] a relationship manager sets the industry of their OWN member only, alone or with other changes', async () => {
    const constr = await byName('Construction & Infrastructure');
    const energy = await byName('Energy');
    const r = await patch(`/spoc/ops/members/${people.kavita.id}`, { industry_id: energy, city: 'Pune' }, tokens.spoca);
    status(r, 200);
    eq(r.body.member.industry.name, 'Energy');
    eq(r.body.member.city, 'Pune');
    status(await patch(`/spoc/ops/members/${people.kavita.id}`, { industry_id: constr }, tokens.spoca), 200); // industry alone
    bad(await patch(`/spoc/ops/members/${people.neha.id}`, { industry_id: energy }, tokens.spoca), [404]); // Neha belongs to SPOC Bravo
    bad(await patch(`/spoc/ops/members/${people.kavita.id}`, { industry_id: '11111111-1111-4111-8111-111111111111' }, tokens.spoca), [400]);
    bad(await patch(`/spoc/ops/members/${people.kavita.id}`, { industry_id: 'x' }, tokens.spoca), [400]);
    status(await patch(`/spoc/ops/members/${people.kavita.id}`, { industry_id: await byName('Steel & Metals') }, tokens.spoca), 200);
  });
  await t('IN-05 [council] my industry comes first (then A to Z); a filter shows only one industry; no industry means plain A to Z', async () => {
    const steel = await byName('Steel & Metals');
    const constr = await byName('Construction & Infrastructure');
    await prisma.user.updateMany({ where: { id: { in: [people.kavita.id, people.arjun.id] } }, data: { industry_id: steel } });
    await prisma.user.update({ where: { id: people.neha.id }, data: { industry_id: constr } });
    const mine = await directory(tokens.kavita);
    const firstOthers = mine.findIndex((m) => !m.same_industry);
    truthy(mine.length > 3, 'several members');
    truthy(mine[0].same_industry, 'the first person shares my industry');
    eq(mine[0].id, people.arjun.id, 'Arjun (Steel) leads Kavita\'s list');
    truthy(mine.slice(0, firstOthers).every((m) => m.same_industry) && mine.slice(firstOthers).every((m) => !m.same_industry), 'two groups, no mixing');
    const plain = await directory(tokens.pat); // someone with no industry: the database's own name order
    const dbOrder = plain.map((m) => m.id);
    const rest = mine.slice(firstOthers).map((m) => m.id);
    const common = rest.filter((id) => dbOrder.includes(id)); // (each view leaves out the reader themselves)
    truthy(common.length > 10, 'enough people to compare');
    eq(common, dbOrder.filter((id) => common.includes(id)), 'the rest keep the normal A to Z order');
    const onlyConstr = await directory(tokens.kavita, `?industry=${constr}`);
    eq(onlyConstr.map((m) => m.id).sort(), (await prisma.user.findMany({ where: { industry_id: constr, id: { not: people.kavita.id }, role: 'CEO', profile_status: { not: 'DELETED' } }, select: { id: true } })).map((u) => u.id).sort(), 'filter by Construction');
    truthy(onlyConstr.some((m) => m.id === people.neha.id), 'Neha is Construction');
    eq((await directory(tokens.kavita, `?industry=${steel}`)).map((m) => m.id), [people.arjun.id], 'filter by my own industry (I am not in my own list)');
    bad(await get('/members?industry=nope', tokens.kavita), [400]);
    truthy(plain.every((m) => m.same_industry === false), 'no industry set: nobody is "same industry"');
    const inDb = (await prisma.user.findMany({ where: { role: 'CEO', profile_status: { not: 'DELETED' }, id: { not: people.pat.id } }, orderBy: { name: 'asc' }, select: { id: true } })).map((u) => u.id);
    eq(plain.map((m) => m.id), inDb, 'plain order is the database name order');
    const card = mine[0];
    truthy(card.industry && card.industry.name === 'Steel & Metals', 'the card carries the industry name');
    for (const secret of ['email', 'phone', 'industry_id', 'password_hash']) if (secret in card) fail(`directory card exposes ${secret}`);
    eq((await get(`/members/${people.arjun.id}`, tokens.kavita)).body.member.industry.name, 'Steel & Metals', 'profile sheet has it too');
  });
  await t('IN-06 [edit list] Admins add, rename and relate industries; duplicates, self-relations and unknown ids are refused; members cannot', async () => {
    const made = await post('/industries', { name: 'Space Tech', et_categories: ['Defence & Aerospace'], related_ids: [await byName('Defence & Aerospace')] }, admin);
    status(made, 201);
    const id = made.body.industry.id;
    bad(await post('/industries', { name: 'Space Tech' }, admin), [409]);
    bad(await post('/industries', { name: '' }, admin), [400]);
    bad(await post('/industries', { name: 'X', related_ids: ['11111111-1111-4111-8111-111111111111'] }, admin), [400]);
    bad(await patch(`/industries/${id}`, { related_ids: [id] }, admin), [400]);
    bad(await patch(`/industries/${id}`, {}, admin), [400]);
    bad(await patch(`/industries/${id}`, { name: 'Steel & Metals' }, admin), [409]);
    const upd = await patch(`/industries/${id}`, { name: 'Space & Satellites', et_categories: ['Defence & Aerospace', 'Technology', 'Technology'] }, admin);
    status(upd, 200);
    eq(upd.body.industry.et_categories, ['Defence & Aerospace', 'Technology'], 'duplicates merged');
    for (const tok of [tokens.kavita, tokens.spoca]) {
      bad(await post('/industries', { name: 'Nope' }, tok), [403]);
      bad(await patch(`/industries/${id}`, { name: 'Nope' }, tok), [403]);
      bad(await del(`/industries/${id}`, tok), [403]);
    }
    h.ctx.spaceId = id;
  });
  await t('IN-07 [edit list] an industry that members use cannot be deleted; an unused one can, and others forget it as "related"', async () => {
    const id = h.ctx.spaceId;
    const defence = await prisma.industry.findUnique({ where: { name: 'Defence & Aerospace' } });
    truthy(defence.related_ids.length >= 0, 'sanity');
    await prisma.industry.update({ where: { id: defence.id }, data: { related_ids: { set: [...defence.related_ids, id] } } });
    await prisma.user.update({ where: { id: people.neha.id }, data: { industry_id: id } });
    const blocked = await del(`/industries/${id}`, admin);
    bad(blocked, [409]);
    truthy(/1 member/.test(blocked.body.error), 'says how many members use it');
    await prisma.user.update({ where: { id: people.neha.id }, data: { industry_id: await byName('Construction & Infrastructure') } });
    status(await del(`/industries/${id}`, admin), 200);
    eq(await prisma.industry.count({ where: { id } }), 0, 'removed');
    truthy(!(await prisma.industry.findUnique({ where: { id: defence.id } })).related_ids.includes(id), 'no dangling related id');
    bad(await del(`/industries/${id}`, admin), [404]);
    bad(await del('/industries/not-an-id', admin), [400]);
  });
  await t('IN-08 [audit] industry changes are logged with ids only', async () => {
    const rows = await prisma.auditLog.findMany({ where: { action: { in: ['INDUSTRY_CREATED', 'INDUSTRY_UPDATED', 'INDUSTRY_DELETED', 'OPS_INDUSTRY_SET'] } } });
    truthy(rows.length >= 4, 'logged');
    if (/Space|Steel|Tester|@autotest/i.test(JSON.stringify(rows.map((r) => r.details)))) fail('names in the audit details');
  });
  await t('IN-09 [safety] nasty industry input never crashes the server', async () => {
    for (const body of [null, [], 'x', 5, { name: 'a'.repeat(5000) }, { name: 'Ok', et_categories: 'x' }, { name: 'Ok', related_ids: [1] }, { name: 'a\u0000b' }]) {
      const r = await h.http('POST', '/industries', { token: admin, rawBody: JSON.stringify(body), headers: { 'Content-Type': 'application/json' } });
      if (r.status >= 500) fail(`server error for ${JSON.stringify(body)?.slice(0, 40)}`);
    }
    await makeMember(admin, 'indcheck', { spoc_id: spocA.id }).then((m) => approveMember(admin, m));
  });
}
