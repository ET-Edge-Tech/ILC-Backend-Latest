// Tests for step 8 (part 3): the notices that are connected to WhatsApp (new chat message, event reminder, meeting
// request). Uses its own FAKE Interakt on port 4013, so nothing real is sent.
import http from 'node:http';
import { env } from '../../src/lib/env.js';
import { prisma } from '../../src/lib/db.js';
import { tomorrowIST, todayIST, toDbDate } from '../../src/lib/dates.js';
import { sendTomorrowReminders } from '../../src/features/events/events.service.js';
import { sendMeetingReminders } from '../../src/features/meetings/meetings.service.js';
import { sendMembershipReminders } from '../../src/features/users/users.service.js';
import { longDate, whenText } from '../../src/lib/whatsapp.js';

export async function runWhatsAppNotices(h) {
  const { t, group, fail, eq, truthy, post, patch, status, admin, makeMember, login, day } = h;

  const calls = [];
  const server = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => (raw += c));
    req.on('end', () => {
      calls.push(raw ? JSON.parse(raw) : null);
      res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({ result: true, id: 'ok' }));
    });
  });
  await new Promise((r) => server.listen(4013, '127.0.0.1', r));
  const keep = { key: env.INTERAKT_API_KEY, test: env.WHATSAPP_TEST_ONLY_NUMBER, base: env.INTERAKT_BASE_URL };
  Object.assign(env, { INTERAKT_API_KEY: 'test-key', WHATSAPP_TEST_ONLY_NUMBER: '9136668654', INTERAKT_BASE_URL: 'http://127.0.0.1:4013' });

  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  const eventually = async (fn, what) => {
    for (let i = 0; i < 40; i += 1) {
      if (await fn()) return;
      await wait(100);
    }
    fail(`never happened: ${what}`);
  };
  const member = async (key, over = {}) => {
    const m = await makeMember(admin, key);
    await prisma.user.update({ where: { id: m.id }, data: { is_first_login: false, profile_status: 'APPROVED', phone: '9136668654', ...over } });
    return { ...m, token: await login(m.email) };
  };
  const forTemplate = (name) => calls.filter((c) => c.template.name === name);

  try {
    group('40. WhatsApp notices connected: chat, events, meetings, membership, broadcast');

    await t('WN-01 [chat] a new chat message sends a WhatsApp saying who wrote (never the message); one per 3 hours; off, no phone or another number sends none', async () => {
      const sender = await member('wnsender', { phone: null });
      const to = await member('wnreader');
      calls.length = 0;
      status(await post('/chat/messages', { recipientId: to.id, message: 'SECRET-CHAT-TEXT about the deal' }, sender.token), 201);
      await eventually(() => forTemplate('ilc_msg_v2_ai').length === 1, 'the WhatsApp was sent');
      const c = forTemplate('ilc_msg_v2_ai')[0];
      eq(c.phoneNumber, '9136668654');
      eq(c.template.bodyValues.slice(0, 2), ['Wnreader', 'Wnsender Tester']);
      eq(c.template.bodyValues.length, 3, 'first name, who wrote, their company');
      eq([c.template.headerValues, c.template.buttonValues], [[env.WHATSAPP_LOGO_URL], { 0: [`council/chat/${sender.id}`] }], 'the button opens this conversation');
      truthy(!JSON.stringify(c).includes('SECRET-CHAT-TEXT'), 'the message text is never sent');
      // the second message within 3 hours: the member is not messaged again
      status(await post('/chat/messages', { recipientId: to.id, message: 'again' }, sender.token), 201);
      await eventually(async () => (await prisma.whatsappSend.count({ where: { user_id: to.id, result: 'limited' } })) === 1, 'the limit applied');
      eq(forTemplate('ilc_msg_v2_ai').length, 1, 'still one');
      // switched off
      const off = await member('wnoff', { whatsapp_enabled: false });
      status(await post('/chat/messages', { recipientId: off.id, message: 'hi' }, sender.token), 201);
      // no phone, and someone else's phone while testing
      const none = await member('wnnone', { phone: null });
      status(await post('/chat/messages', { recipientId: none.id, message: 'hi' }, sender.token), 201);
      const other = await member('wnother', { phone: '9876543210' });
      status(await post('/chat/messages', { recipientId: other.id, message: 'hi' }, sender.token), 201);
      await eventually(async () => (await prisma.whatsappSend.count({ where: { user_id: other.id, result: 'test_mode' } })) === 1, 'the other number was held back');
      await wait(300);
      eq(forTemplate('ilc_msg_v2_ai').length, 1, 'nobody else was messaged');
      eq(await prisma.whatsappSend.count({ where: { user_id: { in: [off.id, none.id] } } }), 0);
      // the chat itself is unaffected when WhatsApp is not available
      env.INTERAKT_API_KEY = undefined;
      status(await post('/chat/messages', { recipientId: to.id, message: 'no key' }, sender.token), 201);
      env.INTERAKT_API_KEY = 'test-key';
    });

    await t('WN-02 [event reminder] the day before, an attending member gets the event, the day and the time on WhatsApp', async () => {
      const m = await member('wnevent');
      const date = tomorrowIST();
      const ev = await post('/events', { title: 'WhatsApp Dinner', date, time: '19:00' }, admin);
      status(ev, 201);
      status(await post(`/events/${ev.body.event.id}/book`, {}, m.token), 200);
      // booking sends the "you are confirmed" WhatsApp
      await eventually(() => forTemplate('ilc_event_confirmed_v2').filter((c) => c.template.bodyValues[1] === 'WhatsApp Dinner').length === 1, 'the confirmation was sent');
      const conf = forTemplate('ilc_event_confirmed_v2').find((c) => c.template.bodyValues[1] === 'WhatsApp Dinner');
      eq(conf.template.bodyValues, ['Wnevent', 'WhatsApp Dinner', whenText(date, '19:00'), 'See the portal']);
      eq(conf.template.buttonValues, { 0: [`events/${ev.body.event.id}`] });
      calls.length = 0;
      await sendTomorrowReminders();
      const mine = forTemplate('ilc_event_reminder_v2').filter((c) => c.template.bodyValues[1] === 'WhatsApp Dinner');
      eq(mine.length, 1);
      eq(mine[0].template.bodyValues, ['Wnevent', 'WhatsApp Dinner', whenText(date, '19:00'), 'See the portal']);
      eq(mine[0].template.buttonValues, { 0: [`events/${ev.body.event.id}`] });
      truthy(/^[A-Z][a-z]+day, \d{1,2} [A-Z][a-z]+, 7:00 PM$/.test(mine[0].template.bodyValues[2]), mine[0].template.bodyValues[2]);
      // switched off: no WhatsApp, the rest of the reminder still runs
      await patch('/auth/profile', { whatsapp_enabled: false }, m.token);
      calls.length = 0;
      const r = await sendTomorrowReminders();
      truthy(r.events >= 1, 'the reminders still ran');
      eq(forTemplate('ilc_event_reminder_v2').filter((c) => c.template.bodyValues[1] === 'WhatsApp Dinner').length, 0);
    });

    await t('WN-03 [meeting request] the member asked gets the asker, the time and the place on WhatsApp; not when switched off', async () => {
      const a = await member('wnasker', { phone: null });
      const b = await member('wnasked');
      const c = await member('wnasked2', { whatsapp_enabled: false });
      const ev = await post('/events', { title: 'Meet Night WA', date: day(3), time: '10:00', end_time: '12:00', meetings_enabled: true, meeting_places: ['Lounge'] }, admin);
      status(ev, 201);
      for (const x of [a, b, c]) status(await post(`/events/${ev.body.event.id}/book`, {}, x.token), 200);
      calls.length = 0;
      status(await post(`/meetings/event/${ev.body.event.id}`, { with: b.id, time: '10:30', place: 'Lounge' }, a.token), 201);
      await eventually(() => forTemplate('ilc_meeting_request_v2').length === 1, 'the WhatsApp was sent');
      eq(forTemplate('ilc_meeting_request_v2')[0].template.bodyValues, ['Wnasked', 'Wnasker Tester', 'Meet Night WA', '10:30 AM', 'Lounge']);
      status(await post(`/meetings/event/${ev.body.event.id}`, { with: c.id, time: '10:45', place: 'Garden' }, a.token), 201);
      await wait(400);
      eq(forTemplate('ilc_meeting_request_v2').length, 1, 'no WhatsApp for the member who switched it off');
      eq(forTemplate('ilc_meeting_request_v2')[0].template.buttonValues, { 0: ['meetings'] });
    });

    await t('WN-04 [meeting answer and reminder] the asker is told when the request is accepted, declined or answered with another time, and 15 minutes before', async () => {
      const a = await member('wnreq');
      const b = await member('wnans', { phone: null });
      const ev = await post('/events', { title: 'Answer Night', date: day(4), time: '10:00', end_time: '13:00', meetings_enabled: true, meeting_places: ['Lounge', 'Garden'] }, admin);
      status(ev, 201);
      for (const x of [a, b]) status(await post(`/events/${ev.body.event.id}/book`, {}, x.token), 200);
      const ask = async (time) => (await post(`/meetings/event/${ev.body.event.id}`, { with: b.id, time, place: 'Lounge' }, a.token)).body.meeting.id;
      const updates = () => forTemplate('ilc_meeting_update_v2');
      calls.length = 0;
      const m1 = await ask('10:30');
      status(await post(`/meetings/${m1}/accept`, {}, b.token), 200);
      await eventually(() => updates().length === 1, 'the accepted notice');
      eq(updates()[0].template.bodyValues, ['Wnreq', 'Wnans Tester', 'accepted', '10:30 AM', 'Lounge']);
      eq(updates()[0].template.buttonValues, { 0: ['meetings'] });
      status(await post(`/meetings/${m1}/cancel`, {}, a.token), 200);
      const m2 = await ask('11:00');
      status(await post(`/meetings/${m2}/decline`, {}, b.token), 200);
      await eventually(() => updates().length === 2, 'the declined notice');
      eq(updates()[1].template.bodyValues, ['Wnreq', 'Wnans Tester', 'declined', '11:00 AM', 'Lounge']);
      const m3 = await ask('11:30');
      status(await post(`/meetings/${m3}/counter`, { time: '12:00', place: 'Garden' }, b.token), 200);
      await eventually(() => updates().length === 3, 'the new-time notice');
      eq(updates()[2].template.bodyValues, ['Wnreq', 'Wnans Tester', 'answered with another time', '12:00 PM', 'Garden']);
      // the 15-minute reminder reaches the member who has WhatsApp (the one with no phone is skipped)
      calls.length = 0;
      const soon = await prisma.meeting.create({ data: { event_id: ev.body.event.id, requester_id: a.id, recipient_id: b.id, slot_start: new Date(Date.now() + 10 * 60_000), place: 'Garden', status: 'ACCEPTED' } });
      eq((await sendMeetingReminders()).sent >= 1, true);
      await eventually(() => forTemplate('ilc_meeting_reminder_v2').length === 1, 'the reminder');
      await wait(300);
      eq(forTemplate('ilc_meeting_reminder_v2').length, 1, 'only the member with a phone');
      eq(forTemplate('ilc_meeting_reminder_v2')[0].template.bodyValues, ['Wnreq', 'Wnans Tester', 'Garden']);
      eq(forTemplate('ilc_meeting_reminder_v2')[0].template.buttonValues, { 0: [`events/${soon.event_id}`] }, 'the button opens the event');
      await prisma.meeting.delete({ where: { id: soon.id } });
    });

    await t('WN-05 [membership and announcement] the membership reminder and an Admin broadcast subject go to members who have WhatsApp on', async () => {
      const in30 = new Date(toDbDate(todayIST()).getTime() + 30 * 86_400_000).toISOString().slice(0, 10); // the same way the job counts days
      const m = await member('wnrenew');
      await prisma.user.update({ where: { id: m.id }, data: { membership_end: toDbDate(in30) } });
      calls.length = 0;
      await sendMembershipReminders();
      const mine = forTemplate('ilc_renewal_v2').filter((c) => c.template.bodyValues[0] === 'Wnrenew');
      eq(mine.length, 1);
      eq(mine[0].template.bodyValues.slice(0, 3), ['Wnrenew', longDate(in30), '30']);
      eq(mine[0].template.buttonValues, { 0: ['profile'] });
      // the broadcast: only the subject, never the message
      calls.length = 0;
      let r;
      for (let i = 0; i < 40; i += 1) {
        r = await post('/admin/broadcast', { subject: 'Summit dates announced', message: 'SECRET-BROADCAST-BODY', userIds: [m.id] }, admin);
        if (r.status !== 409) break;
        await wait(250);
      }
      status(r, 200);
      await eventually(() => forTemplate('ilc_announcement_v2').length === 1, 'the announcement');
      const c = forTemplate('ilc_announcement_v2')[0];
      eq(c.template.bodyValues, ['Wnrenew', 'Summit dates announced']);
      truthy(!JSON.stringify(c).includes('SECRET-BROADCAST-BODY'), 'the message text is never sent');
      eq(c.template.buttonValues, { 0: ['dashboard'] });
    });
  } finally {
    Object.assign(env, { INTERAKT_API_KEY: keep.key, WHATSAPP_TEST_ONLY_NUMBER: keep.test, INTERAKT_BASE_URL: keep.base });
    await new Promise((r) => server.close(r));
  }
}
