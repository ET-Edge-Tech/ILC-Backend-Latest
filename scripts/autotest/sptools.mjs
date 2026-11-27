// Tests for step 6a: the SPOC tools. Facts copied from the form, "My day", the day-before notices, the member
// timeline and the filter data. A relationship manager only ever sees their own members.
import crypto from 'node:crypto';
import { extractFacts, nextAnnual, parseDob } from '../../src/lib/member-facts.js';
import { sendDayBeforeNotices } from '../../src/features/ops/ops.tools.js';

export async function runSpocTools(h) {
  const { get, post, put, del, t, group, fail, eq, truthy, status, bad, prisma, tokens, admin, people, spocA, spocB, makeMember, login, day } = h;

  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  const eventually = async (fn, what) => {
    for (let i = 0; i < 20; i += 1) {
      if (await fn()) return;
      await wait(100);
    }
    fail(`never happened: ${what}`);
  };
  const IST = 5.5 * 3_600_000;
  const todayIst = () => new Date(Date.now() + IST).toISOString().slice(0, 10);
  const plus = (n, from = todayIst()) => new Date(Date.parse(`${from}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
  const shiftYears = (ymd, years) => `${Number(ymd.slice(0, 4)) + years}${ymd.slice(4)}`;
  const mine = async (key, spoc) => {
    const m = await makeMember(admin, key, { spoc_id: spoc.id });
    await prisma.user.update({ where: { id: m.id }, data: { is_first_login: false, profile_status: 'APPROVED' } });
    return { ...m, token: await login(m.email) };
  };
  const day0 = async () => (await get('/spoc/ops/today', tokens.spoca)).body;
  const find = (list, type, id) => list.items.find((i) => i.type === type && (!id || i.member?.id === id));

  group('33. SPOC tools: facts, My day, timeline, filters');
  await t('ST-01 [facts] dates of birth are read in the form\'s own format; nonsense is refused; yearly dates handle 29 Feb', async () => {
    eq(parseDob('1985-03-15'), '1985-03-15');
    eq(parseDob('15/03/1985', 'dmy'), '1985-03-15');
    eq(parseDob('03/15/1985', 'mdy'), '1985-03-15');
    eq(parseDob('15.03.1985', 'dmy'), '1985-03-15');
    for (const bad1 of ['', 'soon', '1985-02-30', '31/02/1985', '2999-01-01', '1800-01-01', '13/13/1985', null]) eq(parseDob(bad1), null, String(bad1));
    const fields = [
      { id: 1, type: 'text', label: 'Name' },
      { id: 62, type: 'date', label: 'Date of Birth', dateFormat: 'dmy' },
      { id: 59, type: 'select', label: 'Dietary Preferences' },
      { id: 65, type: 'textarea', label: 'Food Restrictions/Allergies' },
      { id: 81, type: 'text', label: 'City' },
    ];
    eq(extractFacts(fields, { 1: 'x', 62: '04/12/1979', 59: 'Vegetarian', 65: 'No nuts', 81: ' Pune ' }), { dob: '1979-12-04', diet: 'Vegetarian', restrictions: 'No nuts', city: 'Pune' });
    eq(extractFacts(fields, {}), { dob: null, diet: null, restrictions: null, city: null }, 'nothing answered');
    eq(extractFacts(fields, { 59: ['Vegan', 'Jain'] }).diet, 'Vegan, Jain', 'ticked boxes are joined');
    eq(extractFacts(fields, { 81: 'x'.repeat(400) }).city.length, 100, 'long answers are cut');
    eq(nextAnnual('03-15', '2026-03-15'), { date: '2026-03-15', days: 0, year: 2026 });
    eq(nextAnnual('03-14', '2026-03-15').date, '2027-03-14');
    eq(nextAnnual('02-29', '2027-02-27'), { date: '2027-02-28', days: 1, year: 2027 }, '29 Feb falls on 28 Feb in a normal year');
    eq(nextAnnual('02-29', '2028-02-27').date, '2028-02-29');
    eq(nextAnnual('01-01', '2026-12-31').days, 1, 'across New Year');
  });

  const people6 = {};
  await t('ST-02 [setup] members with a birthday tomorrow, an anniversary tomorrow, a renewal soon and a long silence', async () => {
    people6.bday = await mine('stbday', spocA);
    people6.anniv = await mine('stanniv', spocA);
    people6.renew = await mine('strenew', spocA);
    people6.quiet = await mine('stquiet', spocA);
    people6.other = await mine('stother', spocB);
    const tomorrow = plus(1);
    await prisma.memberFacts.create({ data: { user_id: people6.bday.id, dob: new Date(`${shiftYears(tomorrow, -40)}T00:00:00Z`), diet: 'Vegetarian', restrictions: 'No peanuts', city: 'Pune' } });
    await prisma.memberFacts.create({ data: { user_id: people6.other.id, dob: new Date(`${shiftYears(tomorrow, -50)}T00:00:00Z`) } });
    await prisma.user.update({ where: { id: people6.anniv.id }, data: { membership_start: new Date(`${shiftYears(tomorrow, -2)}T00:00:00Z`) } });
    await prisma.user.update({ where: { id: people6.renew.id }, data: { membership_start: new Date(`${plus(-355)}T00:00:00Z`), membership_end: new Date(`${plus(10)}T00:00:00Z`) } });
    await prisma.user.update({ where: { id: people6.quiet.id }, data: { membership_start: new Date(`${plus(-200)}T00:00:00Z`) } });
    status(await h.patch(`/spoc/ops/members/${people6.quiet.id}`, { last_touchpoint_date: plus(-60) }, tokens.spoca), 200);
    status(await post(`/spoc/ops/members/${people6.bday.id}/interests`, { tag: 'Golf' }, tokens.spoca), 201);
  });

  await t('ST-03 [filters] the member list carries industry, city, interests and birth month (never the full date)', async () => {
    const r = await get('/spoc/ops/members', tokens.spoca);
    status(r, 200);
    const m = r.body.members.find((x) => x.id === people6.bday.id);
    eq([m.city, m.interests, m.birth_month], ['Pune', ['Golf'], Number(shiftYears(plus(1), -40).slice(5, 7))]);
    truthy(!JSON.stringify(r.body).includes(shiftYears(plus(1), -40)), 'the full date of birth is not in the list');
    eq(r.body.members.find((x) => x.id === people6.quiet.id).birth_month, null);
    truthy(!r.body.members.some((x) => x.id === people6.other.id), "another SPOC's member is not listed");
    eq((await get(`/spoc/ops/members/${people6.bday.id}`, tokens.spoca)).body.member.facts.diet, 'Vegetarian');
  });

  await t('ST-04 [my day] reminders, red alerts, ET Edge requests, photos, renewals, birthdays and anniversaries, most pressing first', async () => {
    // a reminder due today, an ET Edge request, a photo waiting
    status(await post(`/spoc/ops/members/${people6.bday.id}/reminders`, { remind_on: todayIst(), text: 'Call about the dinner' }, tokens.spoca), 201);
    const et = await post('/events', { title: 'ET Edge for My day', date: day(30), kind: 'ET_EDGE', external_url: 'https://et-edge.com/x' }, admin);
    status(et, 201);
    status(await post(`/events/${et.body.event.id}/interest`, {}, people6.bday.token), 200);
    const ilc = await post('/events', { title: 'Photo night for My day', date: day(0) }, admin);
    status(ilc, 201);
    await post(`/events/${ilc.body.event.id}/book`, {}, people6.bday.token);
    const file = await prisma.fileUpload.create({ data: { key: `v2/pending/test-${crypto.randomUUID()}.png`, kind: 'event_photo', is_public: false, content_type: 'image/png', size: 100, original_name: 'a.png', uploaded_by: people6.bday.id, uploader_role: 'CEO', status: 'READY' } });
    await prisma.eventPhoto.create({ data: { event_id: ilc.body.event.id, user_id: people6.bday.id, file_id: file.id } });

    const d = await day0();
    eq(d.date, todayIst());
    const types = d.items.map((i) => i.type);
    for (const need of ['reminder', 'alert', 'etedge', 'photos', 'renewal', 'birthday', 'anniversary']) truthy(types.includes(need), `has ${need}`);
    const order = ['reminder', 'alert', 'etedge', 'photos', 'renewal', 'birthday', 'anniversary'];
    eq(types.map((x) => order.indexOf(x)), [...types.map((x) => order.indexOf(x))].sort((a, b) => a - b), 'most pressing first');
    eq(find(d, 'birthday', people6.bday.id).days, 1);
    truthy(/tomorrow/.test(find(d, 'birthday', people6.bday.id).title), 'says tomorrow');
    truthy(/2 years/.test(find(d, 'anniversary', people6.anniv.id).title), 'two years');
    eq(find(d, 'renewal', people6.renew.id).days, 10);
    truthy(find(d, 'alert', people6.quiet.id), 'a long silence is an alert');
    const waiting = await prisma.eventPhoto.count({ where: { status: 'PENDING', user: { spoc_id: spocA.id } } });
    eq(find(d, 'photos').title, `${waiting} photo${waiting === 1 ? '' : 's'} waiting for approval`);
    truthy(!d.items.some((i) => i.member?.id === people6.other.id), "no other SPOC's member");
    for (const i of d.items) truthy(i.key && i.title && i.to, 'each item has a key, words and a place to go');
    // access
    bad(await get('/spoc/ops/today', tokens.kavita), [403]);
    bad(await get('/spoc/ops/today'), [401]);
    bad(await get('/admin/ops/today', admin), [404]); // My day is for relationship managers only
    bad(await get('/spoc/ops/today', admin), [403]);
  });

  await t('ST-05 [done and snooze] Done removes a reminder for good; Snooze hides an item and it comes back by itself; bad requests are refused', async () => {
    let d = await day0();
    const rem = find(d, 'reminder', people6.bday.id);
    status(await post('/spoc/ops/today/done', { key: rem.key }, tokens.spoca), 200);
    d = await day0();
    truthy(!find(d, 'reminder', people6.bday.id), 'reminder gone');
    eq(await prisma.opsReminder.count({ where: { user_id: people6.bday.id } }), 0, 'removed from the member page too');
    bad(await post('/spoc/ops/today/done', { key: rem.key }, tokens.spoca), [404]); // already gone

    const b = find(d, 'birthday', people6.bday.id);
    const hiddenBefore = d.hidden;
    status(await post('/spoc/ops/today/snooze', { key: b.key, days: 3 }, tokens.spoca), 200);
    d = await day0();
    truthy(!find(d, 'birthday', people6.bday.id), 'snoozed');
    eq(d.hidden, hiddenBefore + 1);
    await prisma.spocTaskState.updateMany({ where: { spoc_id: spocA.id, task_key: b.key }, data: { snoozed_until: new Date(`${plus(-1)}T00:00:00Z`) } });
    truthy(find(await day0(), 'birthday', people6.bday.id), 'comes back after the snooze');
    status(await post('/spoc/ops/today/done', { key: b.key }, tokens.spoca), 200);
    truthy(!find(await day0(), 'birthday', people6.bday.id), 'done');
    // another person\'s snooze does not hide it for this SPOC, and the other SPOC cannot remove this SPOC's reminder
    const r2 = await post(`/spoc/ops/members/${people6.anniv.id}/reminders`, { remind_on: todayIst(), text: 'x' }, tokens.spoca);
    status(r2, 201);
    const key = find(await day0(), 'reminder', people6.anniv.id).key;
    bad(await post('/spoc/ops/today/done', { key }, tokens.spocb ?? (await login('spocb@autotest.invalid'))), [404]);
    status(await post('/spoc/ops/today/done', { key }, tokens.spoca), 200);
    for (const body of [{}, { key: 'nope' }, { key: 'birthday:' }, { key: 'x'.repeat(300) }, { key: 'hack:1', days: 1 }, { key: b.key, days: 2 }, { key: b.key, days: 0 }, { key: b.key, days: '3' }, { key: b.key }]) bad(await post('/spoc/ops/today/snooze', body, tokens.spoca), [400]);
    bad(await post('/spoc/ops/today/done', { key: 'reminder:not-a-uuid' }, tokens.spoca), [400, 404]);
    bad(await post('/spoc/ops/today/snooze', { key: b.key, days: 1 }, tokens.kavita), [403]);
    bad(await post('/spoc/ops/today/done', { key: b.key }), [401]);
  });

  await t('ST-06 [day before] one notice per SPOC the day before a birthday or anniversary, never two in a day', async () => {
    const before = await prisma.notification.count({ where: { spoc_id: spocA.id, title: 'Tomorrow' } });
    const r = await sendDayBeforeNotices();
    truthy(r.sent >= 1, 'sent');
    const after = await prisma.notification.count({ where: { spoc_id: spocA.id, title: 'Tomorrow' } });
    eq(after, before + 1);
    const n = await prisma.notification.findFirst({ where: { spoc_id: spocA.id, title: 'Tomorrow' }, orderBy: { created_at: 'desc' } });
    truthy(n.message.includes('Stbday Tester: birthday') && n.message.includes('Stanniv Tester: ILC anniversary'), 'names both');
    truthy(!n.message.includes('Stother'), "not the other SPOC's member");
    await sendDayBeforeNotices();
    eq(await prisma.notification.count({ where: { spoc_id: spocA.id, title: 'Tomorrow' } }), before + 1, 'a second run sends nothing');
    const b = await prisma.notification.count({ where: { spoc_id: spocB.id, title: 'Tomorrow' } });
    eq(b, 1, "the other SPOC has their own member's notice");
  });

  await t('ST-07 [timeline] one view of a member: joined, events, interest, notes, likes, dates; never chat; own members only', async () => {
    const m = people6.bday;
    const ev = await post('/events', { title: 'Timeline Gala', date: day(10) }, admin);
    const ev2 = await post('/events', { title: 'Timeline Lunch', date: day(11) }, admin);
    status(await post(`/events/${ev.body.event.id}/book`, {}, m.token), 200);
    status(await post(`/events/${ev2.body.event.id}/rsvp-no`, {}, m.token), 200);
    status(await post(`/spoc/ops/members/${m.id}/notes`, { kind: 'Call', note: 'Talked about exports' }, tokens.spoca), 201);
    status(await post('/chat/messages', { recipientId: people6.anniv.id, message: 'CHAT-SECRET-TEXT' }, m.token), 201);
    const r = await get(`/spoc/ops/members/${m.id}/timeline`, tokens.spoca);
    status(r, 200);
    const kinds = r.body.entries.map((e) => e.kind);
    for (const k of ['event', 'event_no', 'etedge', 'note', 'interest']) truthy(kinds.includes(k), `has ${k}`);
    truthy(r.body.entries.some((e) => e.title === 'Booked for Timeline Gala'), 'booked');
    truthy(r.body.entries.some((e) => e.detail === 'Talked about exports'), 'the note text is there for the SPOC');
    truthy(!JSON.stringify(r.body).includes('CHAT-SECRET-TEXT'), 'chat is never in the timeline');
    eq([r.body.member.diet, r.body.member.city], ['Vegetarian', 'Pune']);
    eq(r.body.upcoming.find((u) => u.kind === 'birthday').days, 1);
    const dated = r.body.entries.filter((e) => e.date).map((e) => e.date);
    eq(dated, [...dated].sort().reverse(), 'newest first');
    bad(await get(`/spoc/ops/members/${people6.other.id}/timeline`, tokens.spoca), [404]); // another SPOC's member
    status(await get(`/admin/ops/members/${m.id}/timeline`, admin), 200); // Admin sees everyone
    bad(await get(`/spoc/ops/members/${m.id}/timeline`, tokens.kavita), [403]);
    bad(await get(`/spoc/ops/members/${m.id}/timeline`), [401]);
    bad(await get('/spoc/ops/members/nope/timeline', tokens.spoca), [400]);
  });

  await t('ST-08 [refresh] only a person who may manage members can copy answers from the form; the log holds counts only', async () => {
    bad(await post('/gf/facts/refresh', {}, tokens.kavita), [403]);
    bad(await post('/gf/facts/refresh', {}, tokens.spoca), [403]);
    bad(await post('/gf/facts/refresh', {}), [401]);
    const r = await post('/gf/facts/refresh', {}, admin);
    if (r.status === 200) {
      eq(Object.keys(r.body).sort(), ['skipped', 'updated']);
      await eventually(async () => (await prisma.auditLog.count({ where: { action: 'MEMBER_FACTS_REFRESHED' } })) >= 1, 'logged');
      const log = await prisma.auditLog.findFirst({ where: { action: 'MEMBER_FACTS_REFRESHED' } });
      eq(Object.keys(log.details).sort(), ['skipped', 'updated']);
    } else bad(r, [502]); // WordPress not reachable from the test run: a plain message, not a crash
  });

  await t('ST-09 [safety] My day works for a SPOC with no members, and a switched-off permission closes it', async () => {
    const empty = await post('/admin/spocs', { name: 'Empty Spoc', email: 'emptyspoc@autotest.invalid', title: 'RM', phone: '9136668654' }, admin);
    status(empty, 201);
    const bcrypt = (await import('bcryptjs')).default;
    await prisma.spoc.update({ where: { id: empty.body.spoc.id }, data: { password_hash: await bcrypt.hash('Test@2026x', 4), is_first_login: false } });
    const tok = await login('emptyspoc@autotest.invalid');
    const d = await get('/spoc/ops/today', tok);
    status(d, 200);
    eq([d.body.items, d.body.hidden], [[], 0]);
    await prisma.spoc.update({ where: { id: empty.body.spoc.id }, data: { permission_overrides: { 'spoc.members': false } } });
    bad(await get('/spoc/ops/today', tok), [403]);
    bad(await get(`/spoc/ops/members/${people6.bday.id}/timeline`, tok), [403]);
    void put;
    void del;
    void people;
  });
}
