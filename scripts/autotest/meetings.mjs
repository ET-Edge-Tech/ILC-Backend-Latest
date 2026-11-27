// Tests for step 5: 15-minute member meetings at ILC events, and the personal calendar link.
// Who may meet, free slots, no double-booking (even at the same moment), accept / decline / another time / cancel,
// hiding, what happens when an event or an RSVP changes, counts for staff, the 15-minute reminder, the calendar file.
import { sendMeetingReminders } from '../../src/features/meetings/meetings.service.js';

export async function runMeetings(h) {
  const { get, post, put, del, t, group, fail, eq, truthy, status, bad, prisma, tokens, admin, people, makeMember, login, day } = h;

  const ev = {};
  const par = (n, fn) => Promise.all(Array.from({ length: n }, (_, i) => fn(i)));
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  const ask = (token, who, time, over = {}) => post(`/meetings/event/${ev.main.id}`, { with: who, time, place: 'Lounge', ...over }, token);
  const noticeCount = (userId, title) => prisma.notification.count({ where: { user_id: userId, title } });
  const eventually = async (fn, what) => {
    for (let i = 0; i < 20; i += 1) {
      if (await fn()) return;
      await wait(100);
    }
    fail(`never happened: ${what}`);
  };
  const fresh = async (key) => {
    const m = await makeMember(admin, key);
    await prisma.user.update({ where: { id: m.id }, data: { is_first_login: false, profile_status: 'APPROVED' } });
    return { ...m, token: await login(m.email) };
  };
  const held = (userId) => prisma.meetingSlot.count({ where: { user_id: userId, event_id: ev.main.id } });
  const mineOf = async (token) => (await get('/meetings', token)).body.meetings;
  const baseEvent = { title: 'Meet Night', date: day(3), time: '10:00', end_time: '12:00', meetings_enabled: true, meeting_places: ['Lounge', 'Garden'], location: 'Mumbai' };

  group('31. Member meetings (15 minutes) at ILC events');
  await t('MT-01 [setup] Admin sets the window and places; bad windows are refused; the old booking link is gone', async () => {
    const r = await post('/events', baseEvent, admin);
    status(r, 201);
    ev.main = r.body.event;
    eq([r.body.event.time, r.body.event.end_time, r.body.event.meetings_enabled], ['10:00', '12:00', true]);
    eq(r.body.event.meeting_places, ['Lounge', 'Garden']);
    if ('calendly_link' in r.body.event) fail('the old booking link is still in the event');
    bad(await post('/events', { ...baseEvent, end_time: null }, admin), [400]); // meetings need an end time
    bad(await post('/events', { ...baseEvent, time: null, end_time: '12:00' }, admin), [400]);
    bad(await post('/events', { ...baseEvent, end_time: '10:00' }, admin), [400]); // not after the start
    bad(await post('/events', { ...baseEvent, end_time: '10:10' }, admin), [400]); // shorter than one slot
    bad(await post('/events', { ...baseEvent, end_time: '9:00' }, admin), [400]);
    bad(await post('/events', { ...baseEvent, meeting_places: Array.from({ length: 11 }, (_, i) => `P${i}`) }, admin), [400]);
    bad(await post('/events', { ...baseEvent, meeting_places: ['x'.repeat(101)] }, admin), [400]);
    bad(await post('/events', { ...baseEvent, meeting_places: [''] }, admin), [400]);
    bad(await post('/events', { ...baseEvent, meetings_enabled: 'yes' }, admin), [400]);
    bad(await post('/events', baseEvent, tokens.kavita), [403]); // members cannot set it up
    const dup = await post('/events', { ...baseEvent, title: 'Dup places', meeting_places: ['Lounge', 'lounge', ' Garden '] }, admin);
    status(dup, 201);
    eq(dup.body.event.meeting_places, ['Lounge', 'Garden'], 'same place twice is kept once');
    const off = await post('/events', { ...baseEvent, title: 'No meetings', meetings_enabled: false }, admin);
    status(off, 201);
    ev.off = off.body.event;
    const ignoredLink = await post('/events', { ...baseEvent, title: 'Old link ignored', calendly_link: 'https://cal.id/x/y' }, admin);
    status(ignoredLink, 201);
    if ('calendly_link' in ignoredLink.body.event) fail('calendly_link came back');
    for (const k of ['kavita', 'arjun', 'neha']) status(await post(`/events/${ev.main.id}/book`, {}, tokens[k]), 200);
    status(await post(`/events/${ev.off.id}/book`, {}, tokens.kavita), 200);
  });

  await t('MT-02 [who] only a member who said Yes sees the other attendees; the list leaves out themselves and anyone hidden', async () => {
    const r = await get(`/meetings/event/${ev.main.id}/attendees`, tokens.kavita);
    status(r, 200);
    eq(r.body.attendees.map((a) => a.id).sort(), [people.arjun.id, people.neha.id].sort());
    eq(r.body.places, ['Lounge', 'Garden']);
    const s = JSON.stringify(r.body);
    if (/email|phone|password/i.test(s)) fail('private details in the attendee list');
    bad(await get(`/meetings/event/${ev.main.id}/attendees`, tokens.pat), [403]); // did not say Yes
    bad(await get(`/meetings/event/${ev.off.id}/attendees`, tokens.kavita), [400]); // meetings are off for that event
    bad(await get('/meetings/event/11111111-1111-4111-8111-111111111111/attendees', tokens.kavita), [404]);
    bad(await get('/meetings/event/nope/attendees', tokens.kavita), [400]);
    for (const tok of [admin, tokens.spoca]) {
      bad(await get(`/meetings/event/${ev.main.id}/attendees`, tok), [403]);
      bad(await get('/meetings', tok), [403]);
    }
    bad(await get(`/meetings/event/${ev.main.id}/attendees`), [401]);
    bad(await get('/meetings'), [401]);
  });

  await t('MT-03 [slots] the event window is cut into 15-minute slots; only slots free for both are listed', async () => {
    const r = await get(`/meetings/event/${ev.main.id}/slots?with=${people.arjun.id}`, tokens.kavita);
    status(r, 200);
    eq(r.body.slots.map((s) => s.time), ['10:00', '10:15', '10:30', '10:45', '11:00', '11:15', '11:30', '11:45']);
    bad(await get(`/meetings/event/${ev.main.id}/slots?with=${people.kavita.id}`, tokens.kavita), [400]); // yourself
    bad(await get(`/meetings/event/${ev.main.id}/slots?with=${people.pat.id}`, tokens.kavita), [400]); // not attending
    bad(await get(`/meetings/event/${ev.main.id}/slots?with=nope`, tokens.kavita), [400]);
    bad(await get(`/meetings/event/${ev.main.id}/slots`, tokens.kavita), [400]);
    bad(await get(`/meetings/event/${ev.main.id}/slots?with=${people.kavita.id}`, tokens.pat), [403]);
  });

  await t('MT-04 [request] a request holds the time for both; bad times, places and notes are refused', async () => {
    const r = await ask(tokens.kavita, people.arjun.id, '10:00', { note: 'Keen to talk about exports' });
    status(r, 201);
    eq(r.body.meeting.status, 'PENDING');
    ev.m1 = r.body.meeting;
    await eventually(async () => (await noticeCount(people.arjun.id, 'Meeting request')) === 1, 'Arjun was told');
    eq(await held(people.kavita.id), 1);
    eq(await held(people.arjun.id), 1);
    // that time is gone for them and for anyone asking either of them
    const s = await get(`/meetings/event/${ev.main.id}/slots?with=${people.arjun.id}`, tokens.neha);
    truthy(!s.body.slots.some((x) => x.time === '10:00'), '10:00 still offered');
    bad(await ask(tokens.neha, people.arjun.id, '10:00'), [409]); // Arjun is busy then
    bad(await ask(tokens.neha, people.kavita.id, '10:00'), [409]); // so is Kavita
    // refused
    bad(await ask(tokens.kavita, people.neha.id, '10:07'), [400]); // not on the 15-minute grid
    bad(await ask(tokens.kavita, people.neha.id, '09:45'), [400]); // before the event
    bad(await ask(tokens.kavita, people.neha.id, '12:00'), [400]); // after the last slot
    bad(await ask(tokens.kavita, people.neha.id, '1000'), [400]);
    bad(await ask(tokens.kavita, people.neha.id, '10:30', { place: '' }), [400]);
    bad(await ask(tokens.kavita, people.neha.id, '10:30', { place: 'x'.repeat(101) }), [400]);
    bad(await ask(tokens.kavita, people.neha.id, '10:30', { note: 'x'.repeat(201) }), [400]);
    bad(await ask(tokens.kavita, people.kavita.id, '10:30'), [400]); // yourself
    bad(await ask(tokens.kavita, people.pat.id, '10:30'), [400]); // not attending
    bad(await ask(tokens.pat, people.kavita.id, '10:30'), [403]); // Pat did not say Yes
    bad(await ask(tokens.kavita, people.arjun.id, '10:30'), [409]); // already has a meeting with Arjun
    bad(await post(`/meetings/event/${ev.main.id}`, { with: people.neha.id }, tokens.kavita), [400]);
    bad(await post(`/meetings/event/${ev.off.id}`, { with: people.neha.id, time: '10:30', place: 'x' }, tokens.kavita), [400]);
    for (const tok of [admin, tokens.spoca]) bad(await ask(tok, people.arjun.id, '10:30'), [403]);
    bad(await ask(undefined, people.arjun.id, '10:30'), [401]);
    // a place that is not on the list is fine
    const custom = await ask(tokens.kavita, people.neha.id, '10:30', { place: 'Terrace bar' });
    status(custom, 201);
    eq(custom.body.meeting.place, 'Terrace bar');
    ev.m2 = custom.body.meeting;
  });

  await t('MT-05 [race] simultaneous clicks for the same time: exactly one wins, nobody is double-booked', async () => {
    const x = await fresh('meetx');
    const y = await fresh('meety');
    for (const m of [x, y]) status(await post(`/events/${ev.main.id}/book`, {}, m.token), 200);
    // two different people ask Arjun for 11:00 at the same moment
    const a = await Promise.all([ask(x.token, people.arjun.id, '11:00'), ask(y.token, people.arjun.id, '11:00')]);
    eq(a.map((r) => r.status).sort(), [201, 409], 'one 201 and one 409');
    // one person asks two different people for 11:15 at the same moment
    const b = await Promise.all([ask(x.token, people.kavita.id, '11:15'), ask(x.token, people.neha.id, '11:15')]);
    eq(b.map((r) => r.status).sort(), [201, 409], 'the same person cannot be in two places');
    // twelve at once for 11:30 against one person
    const crowd = await par(12, async (i) => {
      const m = i < 2 ? (i === 0 ? x : y) : await fresh(`crowd${i}`);
      if (i >= 2) await post(`/events/${ev.main.id}/book`, {}, m.token);
      return ask(m.token, people.neha.id, '11:30');
    });
    eq(crowd.filter((r) => r.status === 201).length <= 1, true, 'at most one wins');
    truthy(crowd.every((r) => [201, 409].includes(r.status)), 'losers get a plain 409, never a crash');
    // the database agrees: never two rows for one person at one time
    const dup = await prisma.$queryRaw`SELECT user_id, slot_start, COUNT(*)::int AS n FROM meeting_slots GROUP BY user_id, event_id, slot_start HAVING COUNT(*) > 1`;
    eq(dup.length, 0, 'double-booked rows');
    ev.x = x;
    ev.y = y;
  });

  await t('MT-06 [answer] only the person asked can accept or decline; answers are final; cancel frees the time', async () => {
    bad(await post(`/meetings/${ev.m1.id}/accept`, {}, tokens.kavita), [404]); // the asker cannot accept their own
    bad(await post(`/meetings/${ev.m1.id}/accept`, {}, tokens.neha), [404]); // a stranger cannot
    bad(await post(`/meetings/${ev.m1.id}/accept`, {}, admin), [403]);
    bad(await post(`/meetings/${ev.m1.id}/accept`, {}), [401]);
    bad(await post('/meetings/nope/accept', {}, tokens.arjun), [400]);
    bad(await post('/meetings/11111111-1111-4111-8111-111111111111/accept', {}, tokens.arjun), [404]);
    status(await post(`/meetings/${ev.m1.id}/accept`, {}, tokens.arjun), 200);
    bad(await post(`/meetings/${ev.m1.id}/accept`, {}, tokens.arjun), [409]); // again
    bad(await post(`/meetings/${ev.m1.id}/decline`, {}, tokens.arjun), [409]); // too late: cancel instead
    await eventually(async () => (await noticeCount(people.kavita.id, 'Meeting accepted')) === 1, 'Kavita was told');
    // decline frees the time for both
    status(await post(`/meetings/${ev.m2.id}/decline`, {}, tokens.neha), 200);
    eq(await prisma.meetingSlot.count({ where: { meeting_id: ev.m2.id } }), 0, 'the declined time is free');
    bad(await post(`/meetings/${ev.m2.id}/accept`, {}, tokens.neha), [409]);
    await eventually(async () => (await noticeCount(people.kavita.id, 'Meeting declined')) === 1, 'Kavita was told of the decline');
    const free = await get(`/meetings/event/${ev.main.id}/slots?with=${people.neha.id}`, tokens.pat);
    bad(free, [403]);
    const again = await ask(tokens.kavita, people.neha.id, '10:30');
    status(again, 201, 'the freed time can be asked for again');
    // cancel by either side, not by a stranger
    bad(await post(`/meetings/${again.body.meeting.id}/cancel`, {}, tokens.arjun), [404]);
    status(await post(`/meetings/${again.body.meeting.id}/cancel`, {}, tokens.neha), 200); // the asked person may cancel too
    bad(await post(`/meetings/${again.body.meeting.id}/cancel`, {}, tokens.neha), [409]);
    // an accepted meeting can be cancelled with notice
    status(await post(`/meetings/${ev.m1.id}/cancel`, {}, tokens.kavita), 200);
    eq(await prisma.meetingSlot.count({ where: { meeting_id: ev.m1.id } }), 0, 'the cancelled time is free');
    await eventually(async () => (await noticeCount(people.arjun.id, 'Meeting cancelled')) === 1, 'Arjun was told of the cancel');
    eq((await prisma.meeting.findUnique({ where: { id: ev.m1.id } })).status, 'CANCELLED');
  });

  await t('MT-07 [another time] the asked person can suggest another time; the asker then accepts or declines it', async () => {
    const r = await ask(tokens.neha, people.kavita.id, '10:15', { note: 'private words' });
    status(r, 201);
    const id = r.body.meeting.id;
    bad(await post(`/meetings/${id}/counter`, { time: '10:45' }, tokens.neha), [404]); // the asker cannot counter their own
    bad(await post(`/meetings/${id}/counter`, { time: '10:07' }, tokens.kavita), [400]);
    bad(await post(`/meetings/${id}/counter`, {}, tokens.kavita), [400]);
    bad(await post(`/meetings/${id}/counter`, { time: '13:00' }, tokens.kavita), [400]);
    // another time that is busy: refused, and the first request stays as it was
    const busy = await ask(tokens.arjun, people.neha.id, '10:45');
    status(busy, 201);
    bad(await post(`/meetings/${id}/counter`, { time: '10:45' }, tokens.kavita), [409]);
    eq((await prisma.meeting.findUnique({ where: { id } })).status, 'PENDING', 'rolled back');
    eq(await prisma.meetingSlot.count({ where: { meeting_id: id } }), 2, 'still held for both');
    const c = await post(`/meetings/${id}/counter`, { time: '11:45', place: 'Garden' }, tokens.kavita);
    status(c, 200);
    const old = await prisma.meeting.findUnique({ where: { id } });
    eq(old.status, 'RESCHEDULED');
    eq(old.replaced_by, c.body.meeting_id);
    const fresh1 = await prisma.meeting.findUnique({ where: { id: c.body.meeting_id } });
    eq([fresh1.status, fresh1.requester_id, fresh1.recipient_id, fresh1.place], ['PENDING', people.kavita.id, people.neha.id, 'Garden'], 'roles swap');
    // the old time (10:15) is free again, the new one is held
    const slots = await get(`/meetings/event/${ev.main.id}/slots?with=${people.neha.id}`, tokens.kavita);
    truthy(slots.body.slots.some((s) => s.time === '10:15'), '10:15 free');
    truthy(!slots.body.slots.some((s) => s.time === '11:45'), '11:45 held');
    await eventually(async () => (await noticeCount(people.neha.id, 'Another time suggested')) === 1, 'Neha was told');
    bad(await post(`/meetings/${c.body.meeting_id}/accept`, {}, tokens.kavita), [404]); // Kavita suggested it
    status(await post(`/meetings/${c.body.meeting_id}/accept`, {}, tokens.neha), 200);
    ev.counterId = c.body.meeting_id;
    // a suggestion can also be suggested again at the same time as the original (the old time is freed first)
    const same = await ask(tokens.arjun, people.kavita.id, '10:00');
    status(same, 201);
    status(await post(`/meetings/${same.body.meeting.id}/counter`, { time: '10:00' }, tokens.kavita), 200);
  });

  await t('MT-08 [hide] a member can hide from requests; nothing already set up changes', async () => {
    bad(await put('/meetings/settings', { hidden: 'yes' }, tokens.neha), [400]);
    bad(await put('/meetings/settings', {}, tokens.neha), [400]);
    bad(await put('/meetings/settings', { hidden: true }, admin), [403]);
    status(await put('/meetings/settings', { hidden: true }, tokens.neha), 200);
    const list = await get(`/meetings/event/${ev.main.id}/attendees`, tokens.kavita);
    truthy(!list.body.attendees.some((a) => a.id === people.neha.id), 'hidden member still listed');
    bad(await ask(tokens.kavita, people.neha.id, '11:00'), [400]);
    bad(await get(`/meetings/event/${ev.main.id}/slots?with=${people.neha.id}`, tokens.kavita), [400]);
    bad(await ask(tokens.neha, people.arjun.id, '11:00'), [400]); // hidden people do not ask either
    eq((await get('/meetings', tokens.neha)).body.hidden, true);
    truthy((await mineOf(tokens.neha)).some((m) => m.id === ev.counterId), 'the accepted meeting is still there');
    status(await put('/meetings/settings', { hidden: false }, tokens.neha), 200);
    truthy((await get(`/meetings/event/${ev.main.id}/attendees`, tokens.kavita)).body.attendees.some((a) => a.id === people.neha.id));
  });

  await t('MT-09 [my meetings] each person sees their own, with the note; nobody else does; staff see counts only', async () => {
    const mine = await mineOf(tokens.neha);
    const m = mine.find((x) => x.id === ev.counterId);
    truthy(m, 'in Neha\'s list');
    eq([m.status, m.time, m.place, m.i_asked, m.other.id], ['ACCEPTED', '11:45', 'Garden', false, people.kavita.id]);
    truthy(m.can_cancel && !m.can_respond, 'flags');
    eq(m.event.id, ev.main.id);
    truthy(!JSON.stringify(mine).match(/password|email|phone/i), 'private details');
    const none = await mineOf(tokens.pat);
    eq(none.length, 0);
    // the note is only ever sent to the two people
    const writer = await fresh('notewriter');
    status(await post(`/events/${ev.main.id}/book`, {}, writer.token), 200);
    const note = await ask(writer.token, people.arjun.id, '11:30', { note: 'SECRET-NOTE-TEXT' });
    status(note, 201);
    truthy(JSON.stringify(await mineOf(tokens.arjun)).includes('SECRET-NOTE-TEXT'), 'recipient sees it');
    for (const tok of [tokens.neha, tokens.kavita]) truthy(!JSON.stringify(await mineOf(tok)).includes('SECRET-NOTE-TEXT'), 'a stranger sees it');
    // Admin: counts only
    const adminView = await get(`/events/${ev.main.id}`, admin);
    status(adminView, 200);
    truthy(typeof adminView.body.meetings.total === 'number' && typeof adminView.body.meetings.accepted === 'number', 'counts');
    if (JSON.stringify(adminView.body).includes('SECRET-NOTE-TEXT')) fail('Admin can read a meeting note');
    eq(Object.keys(adminView.body.meetings).sort(), ['accepted', 'pending', 'total']);
    eq((await get(`/events/${ev.main.id}`, tokens.kavita)).body.meetings, undefined, 'members get no counts');
    // the relationship manager: a number only
    const ops = await get(`/spoc/members/${people.kavita.id}`, tokens.spoca);
    if (ops.status === 200) {
      eq(typeof ops.body.meetings_accepted, 'number');
      if (JSON.stringify(ops.body).includes('SECRET-NOTE-TEXT')) fail('SPOC can read a meeting note');
    }
    const adminOps = await get(`/admin/ops/members/${people.kavita.id}`, admin);
    status(adminOps, 200);
    eq(typeof adminOps.body.meetings_accepted, 'number');
  });

  await t('MT-10 [changes] saying No ends your meetings; editing the event cancels the ones that no longer fit', async () => {
    // Arjun has: a waiting request from x (10:45). He says No to the event.
    const before = await held(people.arjun.id);
    truthy(before > 0, 'Arjun has held times');
    status(await post(`/events/${ev.main.id}/rsvp-no`, {}, tokens.arjun), 200);
    eq(await held(people.arjun.id), 0);
    eq(await prisma.meeting.count({ where: { event_id: ev.main.id, status: { in: ['PENDING', 'ACCEPTED'] }, OR: [{ requester_id: people.arjun.id }, { recipient_id: people.arjun.id }] } }), 0);
    bad(await get(`/meetings/event/${ev.main.id}/attendees`, tokens.arjun), [403]);
    truthy(!(await get(`/meetings/event/${ev.main.id}/attendees`, tokens.kavita)).body.attendees.some((a) => a.id === people.arjun.id), 'Arjun still listed');
    // Shrink the event to 10:00-10:30: the 11:45 meeting no longer fits
    const edit = { ...baseEvent, end_time: '10:30' };
    status(await put(`/events/${ev.main.id}`, edit, admin), 200);
    eq((await prisma.meeting.findUnique({ where: { id: ev.counterId } })).status, 'CANCELLED');
    await eventually(async () => (await noticeCount(people.neha.id, 'Meeting cancelled')) >= 1, 'Neha was told');
    eq((await get(`/meetings/event/${ev.main.id}/slots?with=${people.neha.id}`, tokens.kavita)).body.slots.map((s) => s.time), ['10:00', '10:15']);
    // keep one that does fit, then turn meetings off: everything ends
    const keep = await ask(tokens.kavita, people.neha.id, '10:15');
    status(keep, 201);
    status(await post(`/meetings/${keep.body.meeting.id}/accept`, {}, tokens.neha), 200);
    status(await put(`/events/${ev.main.id}`, { ...edit, end_time: '10:45' }, admin), 200);
    eq((await prisma.meeting.findUnique({ where: { id: keep.body.meeting.id } })).status, 'ACCEPTED', 'still fits, so it stays');
    status(await put(`/events/${ev.main.id}`, { ...edit, meetings_enabled: false }, admin), 200);
    eq((await prisma.meeting.findUnique({ where: { id: keep.body.meeting.id } })).status, 'CANCELLED');
    eq(await prisma.meetingSlot.count({ where: { event_id: ev.main.id } }), 0, 'no slot is held any more');
    bad(await get(`/meetings/event/${ev.main.id}/attendees`, tokens.kavita), [400]);
    status(await put(`/events/${ev.main.id}`, { ...edit, meetings_enabled: true, end_time: '12:00' }, admin), 200);
  });

  await t('MT-11 [reminder] 15 minutes before, both people get one notice; waiting or far-off meetings get none', async () => {
    const soon = new Date(Date.now() + 10 * 60_000);
    const far = new Date(Date.now() + 90 * 60_000);
    const mk = async (status_, slot_start) => {
      const m = await prisma.meeting.create({ data: { event_id: ev.main.id, requester_id: people.kavita.id, recipient_id: people.neha.id, slot_start, place: 'Lounge', status: status_ } });
      return m;
    };
    const a = await mk('ACCEPTED', soon);
    const b = await mk('ACCEPTED', far);
    const c = await mk('PENDING', new Date(Date.now() + 5 * 60_000));
    const k0 = await noticeCount(people.kavita.id, 'Meeting soon');
    const n0 = await noticeCount(people.neha.id, 'Meeting soon');
    eq((await sendMeetingReminders()).sent, 1);
    eq((await sendMeetingReminders()).sent, 0, 'a second tick sends nothing');
    await eventually(async () => (await noticeCount(people.kavita.id, 'Meeting soon')) === k0 + 1 && (await noticeCount(people.neha.id, 'Meeting soon')) === n0 + 1, 'one notice each');
    truthy((await prisma.meeting.findUnique({ where: { id: a.id } })).reminded_at, 'marked');
    eq((await prisma.meeting.findUnique({ where: { id: b.id } })).reminded_at, null);
    eq((await prisma.meeting.findUnique({ where: { id: c.id } })).reminded_at, null);
    await prisma.meeting.deleteMany({ where: { id: { in: [a.id, b.id, c.id] } } });
  });

  group('32. Personal calendar link');
  await t('CL-01 [link] each member has one secret link; the same link every time; others cannot get it', async () => {
    const r = await get('/calendar/link', tokens.kavita);
    status(r, 200);
    truthy(/^https?:\/\/.+\/api\/calendar\/[0-9a-f]{48}\.ics$/.test(r.body.url), 'https url');
    truthy(r.body.webcal.startsWith('webcal://'), 'webcal url');
    eq((await get('/calendar/link', tokens.kavita)).body.url, r.body.url, 'same link again');
    truthy((await get('/calendar/link', tokens.arjun)).body.url !== r.body.url, 'different per member');
    for (const tok of [admin, tokens.spoca]) bad(await get('/calendar/link', tok), [403]);
    bad(await get('/calendar/link'), [401]);
    bad(await post('/calendar/link/reset', {}, admin), [403]);
    ev.link = r.body.url;
  });
  await t('CL-02 [feed] the file lists the events the member attends and meetings they accepted, with correct India-time stamps and no notes', async () => {
    const accepted = await ask(tokens.kavita, people.neha.id, '10:30', { place: 'Garden', note: 'SECRET-NOTE-TEXT' });
    status(accepted, 201);
    status(await post(`/meetings/${accepted.body.meeting.id}/accept`, {}, tokens.neha), 200);
    const other = await fresh('feedother');
    status(await post(`/events/${ev.main.id}/book`, {}, other.token), 200);
    const waiting = await ask(tokens.kavita, other.id, '10:45', { place: 'Waiting place' });
    status(waiting, 201); // still pending
    const res = await fetch(ev.link);
    eq(res.status, 200);
    truthy((res.headers.get('content-type') ?? '').startsWith('text/calendar'), 'content type');
    const text = await res.text();
    truthy(text.startsWith('BEGIN:VCALENDAR') && text.trimEnd().endsWith('END:VCALENDAR'), 'a calendar');
    truthy(text.includes('REFRESH-INTERVAL;VALUE=DURATION:PT1H'), 'refreshes hourly');
    truthy(text.includes(`SUMMARY:Meet Night`), 'the event');
    truthy(text.includes(`DTSTART:${day(3).replaceAll('-', '')}T043000Z`), '10:00 India time is 04:30 UTC');
    truthy(text.includes(`DTEND:${day(3).replaceAll('-', '')}T063000Z`), 'ends 12:00 India time');
    truthy(text.includes('SUMMARY:ILC meeting with Neha'), 'the accepted meeting');
    truthy(text.includes('LOCATION:Garden'), 'its place');
    truthy(text.includes(`DTSTART:${day(3).replaceAll('-', '')}T050000Z`), 'the meeting at 10:30 India time is 05:00 UTC');
    truthy(!text.includes('Waiting place'), 'a waiting request is not in the calendar');
    truthy(!text.includes('SECRET-NOTE-TEXT'), 'notes never go in the calendar');
    truthy(text.includes('SUMMARY:No meetings'), 'an attended event without meetings is in it too');
    status(await post('/events', { title: 'Never booked', date: day(4), time: '09:00' }, admin), 201);
    truthy(!(await (await fetch(ev.link)).text()).includes('Never booked'), 'an event the member did not attend is not in it');
    const uids = [...text.matchAll(/^UID:(.+)$/gm)].map((m) => m[1]);
    eq(new Set(uids).size, uids.length, 'every entry has its own id');
    for (const line of text.split('\r\n')) truthy(Buffer.byteLength(line) <= 75, `line too long: ${line.slice(0, 30)}`);
    // Pat said Yes to nothing
    const pat = await get('/calendar/link', tokens.pat);
    const patText = await (await fetch(pat.body.url)).text();
    truthy(!patText.includes('Meet Night'), "Pat's calendar has no events");
    // ET Edge events and "No" events are not in it
    const ee = await post('/events', { title: 'EE in feed', date: day(5), kind: 'ET_EDGE', external_url: 'https://et-edge.com/x' }, admin);
    await post(`/events/${ee.body.event.id}/interest`, {}, tokens.kavita);
    truthy(!(await (await fetch(ev.link)).text()).includes('EE in feed'), 'ET Edge is not in the calendar');
    // a cancelled meeting leaves the calendar by itself
    status(await post(`/meetings/${accepted.body.meeting.id}/cancel`, {}, tokens.neha), 200);
    truthy(!(await (await fetch(ev.link)).text()).includes('LOCATION:Garden'), 'cancelled meeting gone');
  });
  await t('CL-03 [safe] unknown links, junk, switched-off accounts and a reset link all answer "not found"; no sign-in token needed', async () => {
    const base = ev.link.slice(0, ev.link.indexOf('/api/') + 5);
    for (const bit of ['calendar/' + '0'.repeat(48) + '.ics', 'calendar/abc.ics', 'calendar/' + ev.link.split('/').pop().replace('.ics', ''), 'calendar/%2e%2e.ics', 'calendar/' + 'g'.repeat(48) + '.ics']) {
      const res = await fetch(base + bit);
      eq(res.status, 404, bit);
      const body = await res.json();
      truthy(typeof body.error === 'string', 'error shape');
    }
    // switched off: the link stops at once
    await prisma.user.update({ where: { id: people.kavita.id }, data: { can_sign_in: false } });
    eq((await fetch(ev.link)).status, 404);
    await prisma.user.update({ where: { id: people.kavita.id }, data: { can_sign_in: true } });
    eq((await fetch(ev.link)).status, 200);
    // reset: the old link dies, the new one works
    const reset = await post('/calendar/link/reset', {}, tokens.kavita);
    status(reset, 200);
    truthy(reset.body.url !== ev.link, 'a new link');
    eq((await fetch(ev.link)).status, 404, 'the old link is dead');
    eq((await fetch(reset.body.url)).status, 200);
    eq((await get('/calendar/link', tokens.kavita)).body.url, reset.body.url);
    await eventually(async () => (await prisma.auditLog.count({ where: { action: 'CALENDAR_LINK_RESET', user_id: people.kavita.id } })) === 1, 'the reset is logged');
    const log = await prisma.auditLog.findFirst({ where: { action: 'CALENDAR_LINK_RESET' } });
    if (JSON.stringify(log.details).includes(reset.body.url.split('/').pop().slice(0, 20))) fail('the secret was written to the log');
    ev.link = reset.body.url;
    // only a member's own link answers: an Admin or SPOC has none
    eq(await prisma.user.count({ where: { calendar_token: { not: null }, role: { not: 'CEO' } } }), 0);
  });
  await t('CL-04 [events] the event page reports meetings only for events that have them; an old event keeps working', async () => {
    const list = await get('/events?when=upcoming', tokens.kavita);
    const e = list.body.events.find((x) => x.id === ev.main.id);
    eq([e.meetings_enabled, e.end_time], [true, '12:00']);
    const o = list.body.events.find((x) => x.id === ev.off.id);
    eq([o.meetings_enabled, o.meeting_places], [false, ['Lounge', 'Garden']]);
    const del1 = await del(`/events/${ev.main.id}`, admin);
    status(del1, 200);
    eq(await prisma.meeting.count({ where: { event_id: ev.main.id } }), 0, 'meetings go with the event');
    eq(await prisma.meetingSlot.count({ where: { event_id: ev.main.id } }), 0);
  });
}
