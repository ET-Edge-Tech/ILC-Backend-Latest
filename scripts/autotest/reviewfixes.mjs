// Tests for the fixes after the owner's first full test pass: the event agenda (no meetings during a session),
// meeting requests also landing in the Inbox, the admin's full member page, and editable year plans.
export async function runReviewFixes(h) {
  const { get, post, patch, del, t, group, fail, eq, truthy, status, bad, prisma, admin, superAdmin, spocA, makeMember, login, day, tokens } = h;

  const fresh = async (key, extra = {}) => {
    const m = await makeMember(admin, key, extra);
    await prisma.user.update({ where: { id: m.id }, data: { is_first_login: false, profile_status: 'APPROVED' } });
    return { ...m, token: await login(m.email) };
  };
  const ev = {};
  const a = await fresh('agendaone', { spoc_id: spocA.id, membership_start: day(-30), membership_end: day(335) });
  const b = await fresh('agendatwo', { spoc_id: spocA.id, membership_start: day(-30), membership_end: day(335) });
  const base = { title: 'Agenda Day', date: day(4), time: '10:00', end_time: '12:00', meetings_enabled: true, meeting_places: ['Lounge'] };

  group('40. Event agenda, meeting requests in the Inbox, member page, year plans');

  await t('RF-01 [agenda] sessions are saved in time order; bad sessions are refused; ET Edge events keep none', async () => {
    const r = await post('/events', { ...base, agenda: [{ start: '11:30', end: '12:00', title: 'Panel' }, { start: '10:30', end: '11:00', title: 'Keynote' }] }, admin);
    status(r, 201);
    ev.main = r.body.event;
    eq(r.body.event.agenda.map((x) => x.title), ['Keynote', 'Panel'], 'sorted by start');
    bad(await post('/events', { ...base, agenda: [{ start: '11:00', end: '10:00', title: 'Backwards' }] }, admin), [400]);
    bad(await post('/events', { ...base, agenda: [{ start: '10:00', end: '10:30', title: '' }] }, admin), [400]);
    bad(await post('/events', { ...base, agenda: [{ start: '25:00', end: '26:00', title: 'Bad time' }] }, admin), [400]);
    bad(await post('/events', { ...base, agenda: Array.from({ length: 31 }, () => ({ start: '10:00', end: '10:15', title: 'x' })) }, admin), [400]);
    const et = await post('/events', { ...base, title: 'ET agenda', kind: 'ET_EDGE', external_url: 'https://example.com/e', agenda: [{ start: '10:00', end: '10:30', title: 'X' }] }, admin);
    status(et, 201);
    eq(et.body.event.agenda, [], 'ET Edge events have no agenda');
    const plain = await post('/events', { ...base, title: 'No agenda sent' }, admin);
    status(plain, 201);
    eq(plain.body.event.agenda, []);
    const seen = await get(`/events/${ev.main.id}`, a.token);
    status(seen, 200);
    eq(seen.body.event.agenda.length, 2, 'members see the agenda');
  });

  await t('RF-02 [agenda] meeting times during a session are not offered and cannot be booked', async () => {
    for (const m of [a, b]) status(await post(`/events/${ev.main.id}/book`, {}, m.token), 200);
    const r = await get(`/meetings/event/${ev.main.id}/slots?with=${b.id}`, a.token);
    status(r, 200);
    eq(r.body.slots.map((s) => s.time), ['10:00', '10:15', '11:00', '11:15'], 'only the gaps between sessions');
    bad(await post(`/meetings/event/${ev.main.id}`, { with: b.id, time: '10:30', place: 'Lounge' }, a.token), [400]);
  });

  await t('RF-03 [inbox] a meeting request and "another time" also arrive as Inbox messages', async () => {
    const r = await post(`/meetings/event/${ev.main.id}`, { with: b.id, time: '10:00', place: 'Lounge', note: 'About steel' }, a.token);
    status(r, 201);
    // The Inbox message is written in the background, just after the answer: wait for it (up to 3 seconds).
    const waitFor = async (where) => {
      for (let i = 0; i < 30; i += 1) {
        const m = await prisma.memberMessage.findFirst({ where, orderBy: { created_at: 'desc' } });
        if (m) return m;
        await new Promise((res) => setTimeout(res, 100));
      }
      return null;
    };
    const msg = await waitFor({ sender_id: a.id, recipient_id: b.id });
    truthy(msg, 'a message from the requester');
    truthy(/Meeting request/.test(msg.message) && /Agenda Day/.test(msg.message) && /About steel/.test(msg.message), 'the message names the event and the note');
    const unread = await get('/chat/unread-count', b.token);
    if (unread.status === 200) truthy((unread.body.unread ?? unread.body.count ?? 0) >= 1, 'counts as unread');
    const c = await post(`/meetings/${r.body.meeting.id}/counter`, { time: '11:00' }, b.token);
    status(c, 200);
    const back = await waitFor({ sender_id: b.id, recipient_id: a.id, message: { startsWith: 'Another time' } });
    truthy(back && /Another time/.test(back.message), 'the other time is in the Inbox too');
  });

  await t('RF-04 [member page] an Admin opens one member; Super Admins stay hidden from Admins', async () => {
    const r = await get(`/admin/users/${a.id}`, admin);
    status(r, 200);
    eq(r.body.user.id, a.id);
    if (/password|hash/i.test(JSON.stringify(r.body))) fail('password field in the member page');
    const sa = await prisma.user.findFirst({ where: { role: 'SUPER_ADMIN' }, select: { id: true } });
    bad(await get(`/admin/users/${sa.id}`, admin), [404]);
    if (superAdmin) status(await get(`/admin/users/${sa.id}`, superAdmin), 200);
    bad(await get('/admin/users/11111111-1111-4111-8111-111111111111', admin), [404]);
    bad(await get('/admin/users/nope', admin), [400, 404]);
    bad(await get(`/admin/users/${a.id}`, a.token), [403]);
    bad(await get(`/admin/users/${a.id}`, tokens.spoca), [403]);
    bad(await get(`/admin/users/${a.id}`), [401]);
  });

  await t('RF-05 [year plan] a SPOC adds, changes, ticks and removes plan items for their own members only', async () => {
    const add = await post(`/spoc/ops/members/${a.id}/plan`, { due_on: day(10), text: 'Introduce to a fellow CEO' }, tokens.spoca);
    status(add, 201);
    const id = add.body.item.id;
    eq(add.body.item.status, 'upcoming');
    let j = await get('/spoc/ops/journey', tokens.spoca);
    status(j, 200);
    const mine = j.body.members.find((m) => m.id === a.id);
    eq(mine.plan_items.map((p) => p.text), ['Introduce to a fellow CEO']);
    const ch = await patch(`/spoc/ops/members/${a.id}/plan/${id}`, { due_on: day(-1), text: 'Introduce to Rahul' }, tokens.spoca);
    status(ch, 200);
    eq([ch.body.item.text, ch.body.item.status], ['Introduce to Rahul', 'overdue']);
    const done = await patch(`/spoc/ops/members/${a.id}/plan/${id}`, { done: true }, tokens.spoca);
    eq(done.body.item.status, 'done');
    bad(await post(`/spoc/ops/members/${a.id}/plan`, { due_on: '2026-02-30', text: 'x' }, tokens.spoca), [400]);
    bad(await post(`/spoc/ops/members/${a.id}/plan`, { due_on: day(1), text: '' }, tokens.spoca), [400]);
    bad(await post(`/spoc/ops/members/${a.id}/plan`, { due_on: day(1), text: 'x'.repeat(201) }, tokens.spoca), [400]);
    bad(await patch(`/spoc/ops/members/${a.id}/plan/${id}`, {}, tokens.spoca), [400]);
    // Another SPOC's member, or another SPOC: not found.
    bad(await post(`/spoc/ops/members/${a.id}/plan`, { due_on: day(1), text: 'x' }, tokens.spocb), [404]);
    bad(await patch(`/spoc/ops/members/${a.id}/plan/${id}`, { done: false }, tokens.spocb), [404]);
    bad(await del(`/spoc/ops/members/${a.id}/plan/${id}`, tokens.spocb), [404]);
    bad(await patch(`/spoc/ops/members/${b.id}/plan/${id}`, { done: false }, tokens.spoca), [404]); // item of another member
    bad(await post(`/spoc/ops/members/${a.id}/plan`, { due_on: day(1), text: 'x' }, a.token), [401, 403]);
    // An Admin can edit plans too.
    status(await post(`/admin/ops/members/${a.id}/plan`, { due_on: day(20), text: 'Admin item' }, admin), 201);
    status(await del(`/spoc/ops/members/${a.id}/plan/${id}`, tokens.spoca), 200);
    bad(await del(`/spoc/ops/members/${a.id}/plan/${id}`, tokens.spoca), [404]);
    j = await get('/spoc/ops/journey', tokens.spoca);
    eq(j.body.members.find((m) => m.id === a.id).plan_items.map((p) => p.text), ['Admin item']);
  });

  await t('RF-07 [profile form] a SPOC reads their own member\'s form answers (read-only); others cannot', async () => {
    const r = await get(`/spoc/ops/members/${a.id}/form`, tokens.spoca);
    status(r, 200);
    truthy(Array.isArray(r.body.answers), 'answers list');
    if ('editor' in r.body) fail('the edit data is sent to a SPOC');
    bad(await get(`/spoc/ops/members/${a.id}/form`, tokens.spocb), [404]); // not their member
    bad(await get(`/spoc/ops/members/${a.id}/form`, a.token), [401, 403]);
    bad(await get(`/spoc/ops/members/${a.id}/form`), [401]);
    bad(await get('/spoc/ops/members/nope/form', tokens.spoca), [400]);
    status(await get(`/admin/ops/members/${a.id}/form`, admin), 200);
    const log = await prisma.auditLog.findFirst({ where: { action: 'FORM_ANSWERS_VIEWED' }, orderBy: { created_at: 'desc' } });
    truthy(log, 'viewing is logged');
  });

  await t('RF-06 [year plan] a standard checkpoint can be ticked and unticked', async () => {
    const tick = async (value) => {
      status(await patch(`/spoc/ops/members/${a.id}`, { wishlist_captured: value }, tokens.spoca), 200);
      const j = await get('/spoc/ops/journey', tokens.spoca);
      return j.body.members.find((m) => m.id === a.id).checkpoints.find((c) => c.code === 'journey_wishlist').status;
    };
    eq(await tick(true), 'done');
    truthy((await tick(false)) !== 'done', 'unticked');
  });
}
