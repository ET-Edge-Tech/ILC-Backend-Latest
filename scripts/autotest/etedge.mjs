// Tests for ET Edge events: the event type, "I'm interested", the notices, and the SPOC and Admin lists.
export async function runEtEdge(h) {
  const { get, post, patch, del, t, group, fail, eq, truthy, status, bad, prisma, tokens, admin, people, spocA, spocB, day } = h;

  const ev = {};
  const notices = (where) => prisma.notification.count({ where });
  const par = (n, fn) => Promise.all(Array.from({ length: n }, (_, i) => fn(i)));
  const EE = { title: 'ET Edge Global Summit', date: day(30), location: 'Mumbai', description: 'A big ET Edge event.', external_url: 'https://et-edge.com/summit', kind: 'ET_EDGE' };

  group('29. ET Edge events: type, "I\'m interested", SPOC and Admin lists');
  await t('EE-01 [create] an ET Edge event needs its website; it has no booking link; an ILC event ignores the website field', async () => {
    const r = await post('/events', EE, admin);
    status(r, 201);
    ev.ee = r.body.event;
    eq(ev.ee.kind, 'ET_EDGE');
    eq(ev.ee.external_url, 'https://et-edge.com/summit');
    bad(await post('/events', { ...EE, external_url: undefined }, admin), [400]);
    bad(await post('/events', { ...EE, external_url: '' }, admin), [400]);
    bad(await post('/events', { ...EE, external_url: 'http://insecure.example.com' }, admin), [400]);
    bad(await post('/events', { ...EE, external_url: 'javascript:alert(1)' }, admin), [400]);
    bad(await post('/events', { ...EE, kind: 'OTHER' }, admin), [400]);
    const withMeet = await post('/events', { ...EE, title: 'EE with meetings', time: '10:00', end_time: '12:00', meetings_enabled: true, meeting_places: ['Lounge'] }, admin);
    status(withMeet, 201);
    eq(withMeet.body.event.meetings_enabled, false, 'an ET Edge event has no member meetings');
    eq(withMeet.body.event.end_time, null);
    if ('calendly_link' in withMeet.body.event) fail('the old booking link is still in the event');
    const ilc = await post('/events', { title: 'ILC dinner (ET test)', date: day(31), external_url: 'https://et-edge.com/ignored' }, admin);
    status(ilc, 201);
    eq(ilc.body.event.kind, 'ILC', 'the default type');
    eq(ilc.body.event.external_url, null, 'an ILC event has no website link');
    ev.ilc = ilc.body.event;
    status(await post('/events', { ...EE, title: 'Dated like a past event', date: day(-3) }, admin), 201); // past dates can still be created (as before)
    ev.past = (await prisma.event.findFirst({ where: { title: 'Dated like a past event' } }));
  });
  await t('EE-02 [rules] an ET Edge event cannot be booked or declined; interest only works on ET Edge events; unknown and past events are refused', async () => {
    bad(await post(`/events/${ev.ee.id}/book`, {}, tokens.kavita), [400]);
    bad(await post(`/events/${ev.ee.id}/rsvp-no`, {}, tokens.kavita), [400]);
    bad(await post(`/events/${ev.ilc.id}/interest`, {}, tokens.kavita), [400]);
    bad(await post('/events/11111111-1111-4111-8111-111111111111/interest', {}, tokens.kavita), [404]);
    bad(await post('/events/not-an-id/interest', {}, tokens.kavita), [400]);
    bad(await post(`/events/${ev.past.id}/interest`, {}, tokens.kavita), [400]);
    for (const tok of [admin, tokens.spoca]) bad(await post(`/events/${ev.ee.id}/interest`, {}, tok), [403]);
    bad(await post(`/events/${ev.ee.id}/interest`, {}), [401]);
    eq(await prisma.booking.count({ where: { event_id: ev.ee.id } }), 0, 'no booking was made');
  });
  await t('EE-03 [interest] pressing it tells the SPOC, the Admins and the member once; pressing twice changes nothing', async () => {
    const before = { spoc: await notices({ spoc_id: spocA.id, title: 'ET Edge interest' }), admin: await notices({ title: 'ET Edge interest', user_id: { not: null } }), mine: await notices({ user_id: people.kavita.id, title: 'Interest sent' }) };
    const r = await post(`/events/${ev.ee.id}/interest`, {}, tokens.kavita);
    status(r, 200);
    eq(r.body.status, 'NEW');
    await new Promise((res) => setTimeout(res, 300)); // the notices are sent just after the answer
    eq(await notices({ spoc_id: spocA.id, title: 'ET Edge interest' }), before.spoc + 1, 'the SPOC was told');
    truthy((await notices({ title: 'ET Edge interest', user_id: { not: null } })) > before.admin, 'the Admins were told');
    eq(await notices({ user_id: people.kavita.id, title: 'Interest sent' }), before.mine + 1, 'the member got a confirmation');
    const again = await post(`/events/${ev.ee.id}/interest`, {}, tokens.kavita);
    status(again, 200);
    truthy(/already/i.test(again.body.message), 'says it was already sent');
    await new Promise((res) => setTimeout(res, 200));
    eq(await notices({ spoc_id: spocA.id, title: 'ET Edge interest' }), before.spoc + 1, 'no second notice to the SPOC');
    eq(await prisma.etEdgeInterest.count({ where: { event_id: ev.ee.id, user_id: people.kavita.id } }), 1, 'one request');
    const list = await get('/events?when=all', tokens.kavita);
    const mine = list.body.events.find((e) => e.id === ev.ee.id);
    eq(mine.is_interested, true);
    eq(mine.interest_status, 'NEW');
    eq(mine.kind, 'ET_EDGE');
    truthy(!('interested_count' in mine) && !('booking_count' in mine), 'a member sees no counts');
  });
  await t('EE-04 [race] 8 taps at the same moment make exactly one request and one notice', async () => {
    const before = await notices({ spoc_id: spocA.id, title: 'ET Edge interest' });
    const rs = await par(8, () => post(`/events/${ev.ee.id}/interest`, {}, tokens.arjun));
    rs.forEach((r) => truthy(r.status < 500, `no server error (${r.status})`));
    eq(await prisma.etEdgeInterest.count({ where: { event_id: ev.ee.id, user_id: people.arjun.id } }), 1, 'one request');
    await new Promise((res) => setTimeout(res, 400));
    eq(await notices({ spoc_id: spocA.id, title: 'ET Edge interest' }), before + 1, 'one notice');
  });
  await t('EE-05 [spoc] a SPOC sees only their own members\' requests and can mark them Contacted then Done', async () => {
    await post(`/events/${ev.ee.id}/interest`, {}, tokens.neha); // Neha belongs to SPOC Bravo
    const a = await get('/events/et-edge/interests', tokens.spoca);
    status(a, 200);
    const names = a.body.interests.map((i) => i.member.id).sort();
    eq(names, [people.arjun.id, people.kavita.id].sort(), 'only SPOC Alpha\'s members');
    eq((await get('/events/et-edge/interests', tokens.spocb)).body.interests.map((i) => i.member.id), [people.neha.id], 'SPOC Bravo sees only Neha');
    const mine = a.body.interests.find((i) => i.member.id === people.kavita.id);
    truthy(mine.event.title === EE.title && mine.event.external_url, 'the event details are included');
    for (const secret of ['email', 'password_hash', 'spoc_id']) if (secret in mine.member) fail(`member card exposes ${secret}`);
    const upd = await patch(`/events/et-edge/interests/${mine.id}`, { status: 'CONTACTED' }, tokens.spoca);
    status(upd, 200);
    eq(upd.body.interest.status, 'CONTACTED');
    eq((await get('/events/et-edge/interests?status=NEW', tokens.spoca)).body.interests.map((i) => i.member.id), [people.arjun.id], 'filter by status');
    bad(await patch(`/events/et-edge/interests/${mine.id}`, { status: 'DONE' }, tokens.spocb), [404]); // not their member
    bad(await patch(`/events/et-edge/interests/${mine.id}`, { status: 'MAYBE' }, tokens.spoca), [400]);
    bad(await patch('/events/et-edge/interests/not-an-id', { status: 'DONE' }, tokens.spoca), [400]);
    bad(await get('/events/et-edge/interests?status=nope', tokens.spoca), [400]);
    const done = await patch(`/events/et-edge/interests/${mine.id}`, { status: 'DONE' }, tokens.spoca);
    eq(done.body.interest.status, 'DONE');
    eq((await get('/events', tokens.kavita)).body.events.find((e) => e.id === ev.ee.id).interest_status, 'DONE', 'the member sees where it stands');
  });
  await t('EE-06 [admin] an Admin sees every request, the counts, and who is interested on the event page; others do not', async () => {
    const all = await get('/events/et-edge/interests', admin);
    status(all, 200);
    eq(all.body.interests.length, 3, 'everyone\'s requests');
    const evs = (await get('/events', admin)).body.events;
    eq(evs.find((e) => e.id === ev.ee.id).interested_count, 3, 'interested_count for an ET Edge event');
    truthy('booking_count' in evs.find((e) => e.id === ev.ilc.id), 'booking_count for an ILC event');
    const detail = await get(`/events/${ev.ee.id}`, admin);
    eq(detail.body.interested.length, 3, 'the interested list');
    truthy(!('attendees' in detail.body), 'no attendee list for an ET Edge event');
    for (const tok of [tokens.kavita, tokens.spoca]) {
      const d = await get(`/events/${ev.ee.id}`, tok);
      truthy(!('interested' in d.body) && !('attendees' in d.body), 'members and SPOCs get no list');
    }
    status(await patch(`/events/et-edge/interests/${all.body.interests[0].id}`, { status: 'CONTACTED' }, admin), 200);
  });
  await t('EE-07 [access] members and visitors cannot read or change requests', async () => {
    bad(await get('/events/et-edge/interests', tokens.kavita), [403]);
    bad(await patch('/events/et-edge/interests/11111111-1111-4111-8111-111111111111', { status: 'DONE' }, tokens.kavita), [403]);
    bad(await get('/events/et-edge/interests'), [401]);
    bad(await patch('/events/et-edge/interests/11111111-1111-4111-8111-111111111111', { status: 'DONE' }), [401]);
  });
  await t('EE-08 [no spoc] a member with no relationship manager can still show interest; the Admins are told, nothing crashes', async () => {
    const pat = people.pat;
    await prisma.user.update({ where: { id: pat.id }, data: { spoc_id: null } }); // make sure (an earlier test may have assigned one)
    const r = await post(`/events/${ev.ee.id}/interest`, {}, tokens.pat);
    status(r, 200);
    await new Promise((res) => setTimeout(res, 400)); // the notices are sent just after the answer
    truthy(await prisma.notification.findFirst({ where: { user_id: pat.id, title: 'Interest sent' } }), 'confirmation');
    truthy(/ILC team/.test((await prisma.notification.findFirst({ where: { user_id: pat.id, title: 'Interest sent' } })).message), 'says the ILC team will be in touch');
    truthy(!(await prisma.notification.findFirst({ where: { title: 'ET Edge interest', message: { contains: 'Pat Tester' }, spoc_id: { not: null } } })), 'no SPOC notice');
  });
  await t('EE-09 [withdraw] a member can take the request back; the SPOC list drops it; withdrawing twice is fine', async () => {
    status(await del(`/events/${ev.ee.id}/interest`, tokens.kavita), 200);
    status(await del(`/events/${ev.ee.id}/interest`, tokens.kavita), 200);
    eq((await get('/events', tokens.kavita)).body.events.find((e) => e.id === ev.ee.id).is_interested, false);
    eq((await get('/events/et-edge/interests', tokens.spoca)).body.interests.map((i) => i.member.id), [people.arjun.id]);
    await prisma.etEdgeInterest.deleteMany({ where: { event_id: ev.ee.id, user_id: people.pat.id } }); // tidy: Pat's request from the test above
    bad(await del(`/events/${ev.ilc.id}/interest`, tokens.kavita), [400]);
    bad(await del(`/events/${ev.ee.id}/interest`, admin), [403]);
    status(await post(`/events/${ev.ee.id}/interest`, {}, tokens.kavita), 200); // and can be pressed again
  });
  await t('EE-10 [edit] an event can change type; deleting the event removes its requests', async () => {
    const e2 = (await post('/events', { ...EE, title: 'Temporary ET Edge event' }, admin)).body.event;
    status(await post(`/events/${e2.id}/interest`, {}, tokens.neha), 200);
    eq(await prisma.etEdgeInterest.count({ where: { event_id: e2.id } }), 1);
    const toIlc = await h.http('PUT', `/events/${e2.id}`, { token: admin, body: { title: 'Now an ILC event', date: day(33), kind: 'ILC' } });
    status(toIlc, 200);
    eq(toIlc.body.event.kind, 'ILC');
    eq(toIlc.body.event.external_url, null);
    status(await del(`/events/${e2.id}`, admin), 200);
    eq(await prisma.etEdgeInterest.count({ where: { event_id: e2.id } }), 0, 'requests removed with the event');
  });
  await t('EE-11 [audit] requests and status changes are logged with ids only', async () => {
    const rows = await prisma.auditLog.findMany({ where: { action: { in: ['ET_EDGE_INTEREST_ADDED', 'ET_EDGE_INTEREST_REMOVED', 'ET_EDGE_INTEREST_STATUS'] } } });
    truthy(rows.length >= 5, 'logged');
    if (/Summit|Tester|@autotest|Mumbai/i.test(JSON.stringify(rows.map((r) => r.details)))) fail('personal or event text in the audit details');
    truthy(rows.some((r) => r.details.spoc_id === spocA.id), 'a SPOC action is logged by SPOC id');
  });
  await t('EE-12 [existing events] older events are ILC events and still book as before', async () => {
    const book = await post(`/events/${ev.ilc.id}/book`, {}, tokens.neha);
    status(book, 200);
    eq(book.body.event.kind, 'ILC');
    eq(await prisma.event.count({ where: { kind: 'ET_EDGE' } }) > 0, true, 'there are ET Edge events');
    truthy((await prisma.event.count({ where: { kind: 'ILC' } })) > 3, 'ILC events untouched');
  });
  await t('EE-13 [safety] nasty event input never crashes the server', async () => {
    for (const body of [{ ...EE, external_url: 'https://' + 'a'.repeat(600) + '.com' }, { ...EE, kind: ['ET_EDGE'] }, { ...EE, external_url: 5 }, { ...EE, title: 'a\u0000b' }, { ...EE, kind: null }]) {
      const r = await post('/events', body, admin);
      if (r.status >= 500) fail(`server error for ${JSON.stringify(body).slice(0, 60)}`);
    }
    await patch(`/events/et-edge/interests/${spocB.id}`, { status: 'DONE' }, tokens.spocb).then((r) => truthy(r.status < 500, 'no crash on a wrong id'));
  });
}
