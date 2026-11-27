// Tests for step 8 (part 2): the member's WhatsApp switch and the gatekeeper every notice goes through.
// Uses its own FAKE Interakt on port 4013, so nothing real is sent.
import http from 'node:http';
import { env } from '../../src/lib/env.js';
import { prisma } from '../../src/lib/db.js';
import { whatsappNotify } from '../../src/lib/whatsapp-notify.js';

export async function runWhatsAppGate(h) {
  const { t, group, eq, truthy, get, patch, bad, status, tokens, admin, makeMember, login } = h;

  const calls = [];
  let answer = { status: 200, body: { result: true, id: 'ok' } };
  const server = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => (raw += c));
    req.on('end', () => {
      calls.push(raw ? JSON.parse(raw) : null);
      res.writeHead(answer.status, { 'Content-Type': 'application/json' }).end(JSON.stringify(answer.body));
    });
  });
  await new Promise((r) => server.listen(4013, '127.0.0.1', r));
  const keep = { key: env.INTERAKT_API_KEY, test: env.WHATSAPP_TEST_ONLY_NUMBER, base: env.INTERAKT_BASE_URL };
  Object.assign(env, { INTERAKT_API_KEY: 'test-key', WHATSAPP_TEST_ONLY_NUMBER: '9136668654', INTERAKT_BASE_URL: 'http://127.0.0.1:4013' });

  const fresh = async (key) => {
    const m = await makeMember(admin, key);
    await prisma.user.update({ where: { id: m.id }, data: { is_first_login: false, profile_status: 'APPROVED', phone: '9136668654' } });
    return { ...m, token: await login(m.email) };
  };
  const sends = (userId, template) => prisma.whatsappSend.findMany({ where: { user_id: userId, ...(template ? { template } : {}) }, orderBy: { created_at: 'asc' } });
  const set = (id, data) => prisma.user.update({ where: { id }, data });
  let a;

  try {
    group('39. WhatsApp: member switch and gatekeeper');

    await t('WA-08 [switch] WhatsApp is on for a new member; they can switch it off and on; staff cannot', async () => {
      a = await fresh('wamember');
      eq((await get('/auth/me', a.token)).body.user.whatsapp_enabled, true, 'on by default');
      const off = await patch('/auth/profile', { whatsapp_enabled: false }, a.token);
      status(off, 200);
      eq(off.body.user.whatsapp_enabled, false);
      eq((await get('/auth/me', a.token)).body.user.whatsapp_enabled, false);
      eq((await patch('/auth/profile', { whatsapp_enabled: true }, a.token)).body.user.whatsapp_enabled, true);
      for (const v of ['yes', 1, null]) bad(await patch('/auth/profile', { whatsapp_enabled: v }, a.token), [400]);
      bad(await patch('/auth/profile', { whatsapp_enabled: false }, admin), [400]);
      bad(await patch('/auth/profile', { whatsapp_enabled: false }, tokens.spoca), [400]); // relationship managers get no WhatsApp
      bad(await patch('/auth/profile', { whatsapp_enabled: false }), [401]);
    });

    await t('WA-09 [gatekeeper] an approved member who is on and has a phone gets the message; the result is recorded without number or text', async () => {
      calls.length = 0;
      const r = await whatsappNotify(a.id, 'meeting_request', ['Rahul', 'Priya', 'Roundtable', '11 AM', 'Lounge']);
      eq(r.sent, true);
      eq(calls.length, 1);
      eq(calls[0].template.bodyValues, ['Rahul', 'Priya', 'Roundtable', '11 AM', 'Lounge']);
      const rows = await sends(a.id);
      eq(rows.map((x) => [x.template, x.result]), [['meeting_request', 'sent']]);
      const dump = JSON.stringify(rows);
      truthy(!dump.includes('9136668654') && !dump.includes('Priya'), 'no number or text is kept');
    });

    await t('WA-10 [who is skipped] switched off, no phone, a bad number, another number, unapproved, staff, sign-in off: nothing is sent', async () => {
      calls.length = 0;
      await set(a.id, { whatsapp_enabled: false });
      eq((await whatsappNotify(a.id, 'new_message', ['A', 'B', 'C'])).reason, 'switched_off');
      eq((await sends(a.id, 'new_message')).length, 0, "a member's no leaves no record");
      await set(a.id, { whatsapp_enabled: true, phone: null });
      eq((await whatsappNotify(a.id, 'new_message', ['A', 'B', 'C'])).reason, 'no_phone');
      await set(a.id, { phone: 'not a number' });
      eq((await whatsappNotify(a.id, 'new_message', ['A', 'B', 'C'])).reason, 'bad_number');
      await set(a.id, { phone: '9876543210' });
      eq((await whatsappNotify(a.id, 'new_message', ['A', 'B', 'C'])).reason, 'test_mode');
      await set(a.id, { phone: '9136668654', profile_status: 'PENDING' });
      eq((await whatsappNotify(a.id, 'new_message', ['A', 'B', 'C'])).reason, 'not_eligible');
      await set(a.id, { profile_status: 'APPROVED', can_sign_in: false });
      eq((await whatsappNotify(a.id, 'new_message', ['A', 'B', 'C'])).reason, 'not_eligible');
      await set(a.id, { can_sign_in: true });
      const staff = await prisma.user.findFirst({ where: { email: 'admin1@autotest.invalid' } });
      await set(staff.id, { phone: '9136668654' });
      eq((await whatsappNotify(staff.id, 'new_message', ['A', 'B', 'C'])).reason, 'not_eligible');
      eq((await whatsappNotify('11111111-1111-4111-8111-111111111111', 'new_message', ['A', 'B', 'C'])).reason, 'not_eligible');
      eq(calls.length, 0, 'nothing reached Interakt');
    });

    await t('WA-11 [chat limit] at most one "new message" WhatsApp per 3 hours; other notices are not limited; failures are recorded, never thrown', async () => {
      calls.length = 0;
      const b = await fresh('walimit');
      eq((await whatsappNotify(b.id, 'new_message', ['A', 'B', 'C'])).sent, true);
      eq((await whatsappNotify(b.id, 'new_message', ['A', 'B', 'C'])).reason, 'limited');
      eq((await whatsappNotify(b.id, 'new_message', ['A', 'B', 'C'])).reason, 'limited');
      eq(calls.length, 1, 'only one reached Interakt');
      eq((await whatsappNotify(b.id, 'event_reminder', ['A', 'B', 'C', 'D'])).sent, true);
      eq((await whatsappNotify(b.id, 'event_reminder', ['A', 'B', 'C', 'D'])).sent, true);
      await prisma.whatsappSend.updateMany({ where: { user_id: b.id, template: 'new_message' }, data: { created_at: new Date(Date.now() - 4 * 3_600_000) } });
      eq((await whatsappNotify(b.id, 'new_message', ['A', 'B', 'C'])).sent, true, 'four hours later it is allowed again');
      answer = { status: 500, body: {} };
      const c = await fresh('wafail');
      eq((await whatsappNotify(c.id, 'event_reminder', ['A', 'B', 'C', 'D'])).reason, 'rejected');
      eq((await sends(c.id)).map((x) => x.result), ['rejected']);
      answer = { status: 200, body: { result: true, id: 'ok' } };
      eq((await whatsappNotify(c.id, 'bogus', ['A'])).reason, 'error', 'a coding mistake is caught, not thrown');
      await prisma.user.delete({ where: { id: c.id } });
      eq(await prisma.whatsappSend.count({ where: { user_id: c.id } }), 0, 'removing a member removes their records');
    });
  } finally {
    Object.assign(env, { INTERAKT_API_KEY: keep.key, WHATSAPP_TEST_ONLY_NUMBER: keep.test, INTERAKT_BASE_URL: keep.base });
    await new Promise((r) => server.close(r));
  }
}
