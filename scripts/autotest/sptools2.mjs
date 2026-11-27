// Tests for step 6b: group actions, introductions, the after-event list, the catering list and Admin handover.
// A relationship manager only ever reaches their own members.

export async function runSpocTools2(h) {
  const { get, post, t, group, fail, eq, truthy, status, bad, prisma, tokens, admin, spocA, spocB, makeMember, login, day } = h;

  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  const eventually = async (fn, what) => {
    for (let i = 0; i < 25; i += 1) {
      if (await fn()) return;
      await wait(100);
    }
    fail(`never happened: ${what}`);
  };
  const IST = 5.5 * 3_600_000;
  const todayIst = () => new Date(Date.now() + IST).toISOString().slice(0, 10);
  const mine = async (key, spoc) => {
    const m = await makeMember(admin, key, { spoc_id: spoc.id });
    await prisma.user.update({ where: { id: m.id }, data: { is_first_login: false, profile_status: 'APPROVED' } });
    return { ...m, token: await login(m.email) };
  };
  const notes = (userId) => prisma.opsNote.count({ where: { user_id: userId } });
  const notices = (userId, title) => prisma.notification.count({ where: { user_id: userId, title } });
  const A = (path, body) => post(`/spoc/ops${path}`, body, tokens.spoca);

  group('34. SPOC tools 2: group actions, introductions, after event, catering, handover');
  const m = {};
  await t('GT-01 [setup] three members for SPOC A and one for SPOC B', async () => {
    m.a1 = await mine('gta1', spocA);
    m.a2 = await mine('gta2', spocA);
    m.a3 = await mine('gta3', spocA);
    m.b1 = await mine('gtb1', spocB);
    tokens.spocb = await login('spocb@autotest.invalid');
  });

  await t('GT-02 [log] one touchpoint for several members, all or nothing; dates and kinds are checked; own members only', async () => {
    const ids = [m.a1.id, m.a2.id];
    const old = new Date(Date.now() - 40 * 86_400_000);
    await prisma.user.updateMany({ where: { id: { in: ids } }, data: { membership_start: old } }); // joined 40 days ago, so today is later than the last touchpoint
    const r = await A('/groups/log', { member_ids: ids, kind: 'Meeting', note: 'Met at the dinner' });
    status(r, 200);
    eq(r.body.count, 2);
    for (const id of ids) {
      eq(await notes(id), 1);
      eq(((await prisma.memberOps.findUnique({ where: { user_id: id } })).last_touchpoint_date).toISOString().slice(0, 10), todayIst(), 'touchpoint moved to today');
    }
    // another SPOC's member in the list: nothing is written for anyone
    bad(await A('/groups/log', { member_ids: [m.a3.id, m.b1.id], kind: 'Call', note: 'x' }), [404]);
    eq([await notes(m.a3.id), await notes(m.b1.id)], [0, 0], 'nothing was written');
    for (const body of [
      { member_ids: [], kind: 'Call', note: 'x' },
      { member_ids: ['nope'], kind: 'Call', note: 'x' },
      { member_ids: Array.from({ length: 101 }, () => m.a1.id), kind: 'Call', note: 'x' },
      { member_ids: ids, kind: 'Dance', note: 'x' },
      { member_ids: ids, kind: 'Call', note: '' },
      { member_ids: ids, kind: 'Call', note: 'x'.repeat(301) },
      { member_ids: ids, kind: 'Call', note: 'x', occurred_on: '2999-01-01' },
      { member_ids: ids, kind: 'Call', note: 'x', occurred_on: '2026-02-30' },
      { member_ids: ids, kind: 'Call', note: 'x', occurred_on: 'soon' },
      {},
    ]) bad(await A('/groups/log', body), [400]);
    eq(await notes(m.a1.id), 1, 'refused requests wrote nothing');
    bad(await post('/spoc/ops/groups/log', { member_ids: ids, kind: 'Call', note: 'x' }, tokens.kavita), [403]);
    bad(await post('/spoc/ops/groups/log', { member_ids: ids, kind: 'Call', note: 'x' }), [401]);
    bad(await post('/admin/ops/groups/log', { member_ids: ids, kind: 'Call', note: 'x' }, admin), [404]); // SPOC tool only
    const same = await A('/groups/log', { member_ids: [m.a3.id, m.a3.id], kind: 'Call', note: 'same twice' });
    status(same, 200);
    eq(same.body.count, 1, 'a member listed twice is logged once');
  });

  await t('GT-03 [message] one message to several members: a bell notice each; own members only; the text is never logged', async () => {
    const ids = [m.a1.id, m.a2.id];
    const r = await A('/groups/message', { member_ids: ids, subject: 'Dinner on Friday', message: 'SECRET-GROUP-TEXT please confirm' });
    status(r, 200);
    eq(r.body.count, 2);
    for (const id of ids) eq(await notices(id, 'Dinner on Friday'), 1);
    bad(await A('/groups/message', { member_ids: [m.a1.id, m.b1.id], subject: 'No', message: 'x' }), [404]);
    eq(await notices(m.a1.id, 'No'), 0);
    eq(await notices(m.b1.id, 'No'), 0);
    for (const body of [{ member_ids: ids, subject: '', message: 'x' }, { member_ids: ids, subject: 'x', message: '' }, { member_ids: ids, subject: 'x'.repeat(101), message: 'x' }, { member_ids: ids, subject: 'x', message: 'x'.repeat(1001) }, { member_ids: ids }]) bad(await A('/groups/message', body), [400]);
    bad(await post('/spoc/ops/groups/message', { member_ids: ids, subject: 's', message: 'm' }, tokens.kavita), [403]);
    await eventually(async () => (await prisma.auditLog.count({ where: { action: 'OPS_GROUP_MESSAGE' } })) >= 1, 'logged');
    const logs = await prisma.auditLog.findMany({ where: { action: 'OPS_GROUP_MESSAGE' } });
    truthy(!JSON.stringify(logs).includes('SECRET-GROUP-TEXT'), 'the text is not in the audit log');
    eq(logs[0].details.count, 2);
  });

  await t('GT-04 [export] a spreadsheet of the chosen members; cells that look like formulas are made safe; own members only', async () => {
    await prisma.user.update({ where: { id: m.a2.id }, data: { name: '=HYPERLINK("http://evil.example")', organisation: 'Acme, "Ltd"' } });
    const r = await h.http('POST', '/spoc/ops/groups/export', { token: tokens.spoca, body: { member_ids: [m.a1.id, m.a2.id] } });
    status(r, 200);
    truthy((r.headers.get('content-type') ?? '').startsWith('text/csv'), 'csv');
    truthy((r.headers.get('content-disposition') ?? '').includes('attachment'), 'a download');
    const csv = r.body;
    truthy(csv.startsWith('"Name","Title","Organisation","Email","Phone"'), 'header');
    eq(csv.trim().split('\r\n').length, 3, 'header and two members');
    truthy(csv.includes(`"'=HYPERLINK(""http://evil.example"")"`), 'the formula is made plain text');
    truthy(csv.includes('"Acme, ""Ltd"""'), 'commas and quotes are kept inside the cell');
    truthy(!csv.includes('password'), 'no secrets');
    bad(await h.http('POST', '/spoc/ops/groups/export', { token: tokens.spoca, body: { member_ids: [m.a1.id, m.b1.id] } }), [404]);
    bad(await h.http('POST', '/spoc/ops/groups/export', { token: tokens.spoca, body: { member_ids: [] } }), [400]);
    bad(await h.http('POST', '/spoc/ops/groups/export', { token: tokens.kavita, body: { member_ids: [m.a1.id] } }), [403]);
    await prisma.user.update({ where: { id: m.a2.id }, data: { name: 'Gta2 Tester', organisation: 'gta2 Co' } });
  });

  await t('GT-05 [introduce] both members are told, "first introduction" is ticked and noted for both; one record, own members only', async () => {
    const r = await A('/introductions', { member_a: m.a1.id, member_b: m.a3.id, note: 'You both build ships' });
    status(r, 200);
    for (const id of [m.a1.id, m.a3.id]) {
      eq(await notices(id, 'An introduction'), 1);
      eq((await prisma.memberOps.findUnique({ where: { user_id: id } })).first_intro_made, true);
      truthy((await prisma.opsNote.findMany({ where: { user_id: id } })).some((n) => n.note.startsWith('Introduced to ')), 'noted');
    }
    const n = await prisma.notification.findFirst({ where: { user_id: m.a1.id, title: 'An introduction' } });
    truthy(n.message.includes('Gta3 Tester') && n.message.includes('You both build ships'), 'names the other member and carries the note');
    truthy(!n.message.includes('@'), 'no email address is shared');
    bad(await A('/introductions', { member_a: m.a1.id, member_b: m.a1.id }), [400]);
    bad(await A('/introductions', { member_a: m.a1.id, member_b: m.b1.id }), [404]);
    eq(await notices(m.b1.id, 'An introduction'), 0);
    bad(await A('/introductions', { member_a: m.a1.id }), [400]);
    bad(await A('/introductions', { member_a: m.a1.id, member_b: m.a2.id, note: 'x'.repeat(301) }), [400]);
    bad(await post('/spoc/ops/introductions', { member_a: m.a1.id, member_b: m.a2.id }, tokens.kavita), [403]);
    bad(await post('/spoc/ops/introductions', { member_a: m.a1.id, member_b: m.a2.id }), [401]);
  });

  await t('GT-06 [after event] your members grouped by yes, no and no answer, for an event that has taken place', async () => {
    const past = await post('/events', { title: 'Past Mixer 6b', date: day(-3) }, admin);
    status(past, 201);
    await prisma.booking.create({ data: { event_id: past.body.event.id, user_id: m.a1.id } });
    await prisma.rsvpNo.create({ data: { event_id: past.body.event.id, user_id: m.a2.id } });
    await prisma.booking.create({ data: { event_id: past.body.event.id, user_id: m.b1.id } });
    const r = await get(`/spoc/ops/events/${past.body.event.id}/after`, tokens.spoca);
    status(r, 200);
    eq(r.body.event.title, 'Past Mixer 6b');
    eq(r.body.attended.map((x) => x.id), [m.a1.id]);
    eq(r.body.declined.map((x) => x.id), [m.a2.id]);
    truthy(r.body.no_answer.some((x) => x.id === m.a3.id), 'no answer');
    const all = [...r.body.attended, ...r.body.declined, ...r.body.no_answer].map((x) => x.id);
    truthy(!all.includes(m.b1.id), "another SPOC's member is not listed");
    truthy(!JSON.stringify(r.body).includes('@autotest'), 'no email addresses');
    const future = await post('/events', { title: 'Future 6b', date: day(9) }, admin);
    bad(await get(`/spoc/ops/events/${future.body.event.id}/after`, tokens.spoca), [400]);
    const et = await post('/events', { title: 'ET past 6b', date: day(-2), kind: 'ET_EDGE', external_url: 'https://et-edge.com/x' }, admin);
    bad(await get(`/spoc/ops/events/${et.body.event.id}/after`, tokens.spoca), [404]);
    bad(await get('/spoc/ops/events/11111111-1111-4111-8111-111111111111/after', tokens.spoca), [404]);
    bad(await get('/spoc/ops/events/nope/after', tokens.spoca), [400]);
    bad(await get(`/spoc/ops/events/${past.body.event.id}/after`, tokens.kavita), [403]);
    bad(await get(`/spoc/ops/events/${past.body.event.id}/after`), [401]);
  });

  await t('GT-07 [catering] diet and allergies of members who said yes: an Admin sees all, a SPOC their own; downloadable', async () => {
    const ev = await post('/events', { title: 'Catered Dinner 6b', date: day(12) }, admin);
    status(ev, 201);
    const id = ev.body.event.id;
    for (const x of [m.a1, m.a2, m.a3, m.b1]) status(await post(`/events/${id}/book`, {}, x.token), 200);
    await prisma.memberFacts.createMany({
      data: [
        { user_id: m.a1.id, diet: 'Vegetarian', restrictions: 'No peanuts' },
        { user_id: m.a2.id, diet: 'Vegetarian' },
        { user_id: m.b1.id, diet: 'Vegan', restrictions: '=1+1' },
      ],
    });
    const adminView = await get(`/events/${id}/catering`, admin);
    status(adminView, 200);
    eq(adminView.body.total, 4);
    eq(adminView.body.summary, [{ diet: 'Vegetarian', count: 2 }, { diet: 'Not answered', count: 1 }, { diet: 'Vegan', count: 1 }].sort((a, b) => b.count - a.count || a.diet.localeCompare(b.diet)));
    eq(adminView.body.members.slice(0, 2).every((x) => x.restrictions), true, 'people with restrictions come first');
    const spocView = await get(`/events/${id}/catering`, tokens.spoca);
    status(spocView, 200);
    eq(spocView.body.total, 3, 'only own members');
    truthy(!spocView.body.members.some((x) => x.id === m.b1.id), "not the other SPOC's member");
    truthy(!JSON.stringify(adminView.body).includes('@autotest'), 'no email addresses');
    const csv = await h.http('GET', `/events/${id}/catering?format=csv`, { token: admin });
    status(csv, 200);
    truthy((csv.headers.get('content-type') ?? '').startsWith('text/csv'), 'csv');
    truthy(csv.body.startsWith('"Name","Food preference","Allergies and restrictions","Relationship manager"'), 'admin header');
    truthy(csv.body.includes(`"'=1+1"`), 'formula-looking cells are made plain text');
    const spocCsv = await h.http('GET', `/events/${id}/catering?format=csv`, { token: tokens.spoca });
    truthy(!spocCsv.body.includes('Relationship manager'), 'a SPOC has no manager column');
    bad(await get(`/events/${id}/catering`, tokens.kavita), [403]);
    bad(await get(`/events/${id}/catering`), [401]);
    bad(await get('/events/nope/catering', admin), [400]);
    bad(await get('/events/11111111-1111-4111-8111-111111111111/catering', admin), [404]);
    const et = await post('/events', { title: 'ET cater', date: day(15), kind: 'ET_EDGE', external_url: 'https://et-edge.com/x' }, admin);
    bad(await get(`/events/${et.body.event.id}/catering`, admin), [404]);
    await eventually(async () => (await prisma.auditLog.count({ where: { action: 'CATERING_VIEWED' } })) >= 2, 'views are logged');
  });

  await t('GT-08 [handover] all of one SPOC\'s members and their reminders move to another SPOC in one step; both sides are told', async () => {
    const mk = async (name) => {
      const r = await post('/admin/spocs', { name, email: `${name.toLowerCase().replace(/\s/g, '')}@autotest.invalid`, title: 'RM', phone: '9136668654' }, admin);
      status(r, 201);
      return r.body.spoc;
    };
    const from = await mk('Handover From');
    const to = await mk('Handover To');
    const x1 = await mine('gtho1', from);
    const x2 = await mine('gtho2', from);
    await prisma.opsReminder.create({ data: { user_id: x1.id, spoc_id: from.id, remind_on: new Date(`${todayIst()}T00:00:00Z`), text: 'move me' } });
    const r = await post(`/admin/spocs/${from.id}/handover`, { to_spoc_id: to.id }, admin);
    status(r, 200);
    eq(r.body.count, 2);
    eq((await prisma.user.findMany({ where: { id: { in: [x1.id, x2.id] } } })).map((u) => u.spoc_id), [to.id, to.id]);
    eq(await prisma.user.count({ where: { spoc_id: from.id } }), 0);
    eq((await prisma.opsReminder.findFirst({ where: { user_id: x1.id } })).spoc_id, to.id, 'the reminder moved too');
    eq(await notices(x1.id, 'Your relationship manager'), 1);
    eq(await prisma.notification.count({ where: { spoc_id: to.id, title: 'Members handed over to you' } }), 1);
    eq(await prisma.notification.count({ where: { spoc_id: from.id, title: 'Members handed over' } }), 1);
    const again = await post(`/admin/spocs/${from.id}/handover`, { to_spoc_id: to.id }, admin);
    status(again, 200);
    eq(again.body.count, 0, 'nothing left to move');
    bad(await post(`/admin/spocs/${from.id}/handover`, { to_spoc_id: from.id }, admin), [400]);
    bad(await post(`/admin/spocs/${from.id}/handover`, { to_spoc_id: '11111111-1111-4111-8111-111111111111' }, admin), [404]);
    bad(await post('/admin/spocs/11111111-1111-4111-8111-111111111111/handover', { to_spoc_id: to.id }, admin), [404]);
    bad(await post(`/admin/spocs/${from.id}/handover`, {}, admin), [400]);
    bad(await post(`/admin/spocs/${from.id}/handover`, { to_spoc_id: 'nope' }, admin), [400]);
    bad(await post('/admin/spocs/nope/handover', { to_spoc_id: to.id }, admin), [400]);
    for (const tok of [tokens.spoca, tokens.kavita]) bad(await post(`/admin/spocs/${to.id}/handover`, { to_spoc_id: from.id }, tok), [403]);
    bad(await post(`/admin/spocs/${to.id}/handover`, { to_spoc_id: from.id }), [401]);
    await eventually(async () => (await prisma.auditLog.count({ where: { action: 'SPOC_HANDOVER' } })) >= 1, 'logged');
    const log = await prisma.auditLog.findFirst({ where: { action: 'SPOC_HANDOVER' } });
    eq(Object.keys(log.details).sort(), ['count', 'from_spoc_id', 'to_spoc_id']);
    // the moved member is now in the new SPOC's world
    const bcrypt = (await import('bcryptjs')).default;
    await prisma.spoc.update({ where: { id: to.id }, data: { password_hash: await bcrypt.hash('Test@2026x', 4), is_first_login: false } });
    const tok = await login(`${'handoverto'}@autotest.invalid`);
    truthy((await get('/spoc/ops/members', tok)).body.members.some((u) => u.id === x1.id), 'the new SPOC sees the member');
  });
}
