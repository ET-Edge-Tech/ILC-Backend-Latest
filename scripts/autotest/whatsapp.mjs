// Tests for step 8 (part 1): the WhatsApp sender. The tests start a FAKE Interakt on port 4013, so nothing real is sent.
import http from 'node:http';
import { env } from '../../src/lib/env.js';
import { forgetStaticButtons, cleanValue, longDate, normalisePhone, sendWhatsApp, TEMPLATES } from '../../src/lib/whatsapp.js';

export async function runWhatsApp(h) {
  const { t, group, fail, eq, truthy } = h;
  const NM = ['A', 'B', 'C']; // the three values of the new chat message template

  const calls = [];
  let answer = { status: 200, body: { result: true, message: 'Message created successfully', id: 'abc-123' } };
  let staticNames = []; // templates pretending to have a fixed (static) button
  let rejectV2 = false; // pretend the new (version 2) templates are not approved yet
  const server = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => (raw += c));
    req.on('end', () => {
      const body = raw ? JSON.parse(raw) : null;
      calls.push({ method: req.method, url: req.url, auth: req.headers.authorization, type: req.headers['content-type'], body });
      const staticHit = body?.template?.buttonValues && staticNames.includes(body.template.name);
      const out = staticHit
        ? { status: 400, body: { result: false, message: "Please correct the following error - Number of Button's variable values (1) does not match the expected number of params (0) for button at index 0" } }
        : rejectV2 && body?.template?.name.includes('_v2') ? { status: 400, body: { result: false, message: 'Template not approved' } } : answer;
      res.writeHead(out.status, { 'Content-Type': 'application/json' }).end(JSON.stringify(out.body));
    });
  });
  await new Promise((r) => server.listen(4013, '127.0.0.1', r));
  const keep = { key: env.INTERAKT_API_KEY, test: env.WHATSAPP_TEST_ONLY_NUMBER, base: env.INTERAKT_BASE_URL };
  const restore = () => Object.assign(env, { INTERAKT_API_KEY: keep.key, WHATSAPP_TEST_ONLY_NUMBER: keep.test, INTERAKT_BASE_URL: keep.base });
  Object.assign(env, { INTERAKT_API_KEY: 'test-key', WHATSAPP_TEST_ONLY_NUMBER: '9136668654', INTERAKT_BASE_URL: 'http://127.0.0.1:4013' });

  try {
    group('38. WhatsApp sender (fake Interakt)');
    await t('WA-01 [numbers] Indian numbers are understood in the usual ways; anything else is refused', async () => {
      for (const raw of ['9136668654', '91366 68654', '+91 91366 68654', '09136668654', '919136668654', '+91-9136668654', '(+91) 91366-68654']) eq(normalisePhone(raw), { countryCode: '+91', phone: '9136668654' }, raw);
      for (const raw of ['', null, undefined, '12345', '5136668654', '91366686541', '+1 415 555 0100', 'call me', '0000000000']) eq(normalisePhone(raw), null, String(raw));
    });

    await t('WA-02 [values] new lines, tabs and long runs of spaces are removed; empty and very long values are handled', async () => {
      eq(cleanValue('Line one\nLine   two\t\tthree'), 'Line one Line two three');
      eq(cleanValue('   '), '-');
      eq(cleanValue(null), '-');
      eq(cleanValue('x'.repeat(500)).length, 200);
      eq(longDate('2026-12-31'), '31 December 2026');
      eq(longDate('2027-01-05'), '5 January 2027');
    });

    await t('WA-03 [send] one template goes to Interakt with the key, the number, the template name and its values', async () => {
      calls.length = 0;
      const r = await sendWhatsApp({ to: '+91 91366 68654', template: 'event_reminder', values: ['Rahul', 'Leadership Dinner', 'Friday, 7 PM', 'The Leela'], link: 'events/abc-1' });
      eq([r.sent, r.id], [true, 'abc-123']);
      eq(calls.length, 1);
      const c = calls[0];
      eq([c.method, c.url], ['POST', '/v1/public/message/']);
      eq(c.auth, 'Basic test-key');
      eq(c.type, 'application/json');
      eq(c.body, {
        countryCode: '+91',
        phoneNumber: '9136668654',
        type: 'Template',
        template: { name: 'ilc_event_reminder_v2', languageCode: 'en', headerValues: [env.WHATSAPP_LOGO_URL], bodyValues: ['Rahul', 'Leadership Dinner', 'Friday, 7 PM', 'The Leela'], buttonValues: { 0: ['events/abc-1'] } },
      });
      // every template: the logo on top, the right number of values and its own button page
      for (const k of Object.keys(TEMPLATES)) {
        calls.length = 0;
        const x = await sendWhatsApp({ to: '9136668654', template: k, values: Array.from({ length: TEMPLATES[k].values }, (_, i) => `v${i}`) });
        eq(x.sent, true, k);
        eq(calls.length, 1, k);
        eq(calls[0].body.template.name, TEMPLATES[k].name);
        eq(calls[0].body.template.name.includes('_v2'), true, k);
        eq(calls[0].body.template.headerValues, [env.WHATSAPP_LOGO_URL], k);
        eq(calls[0].body.template.buttonValues, { 0: [TEMPLATES[k].link] }, k);
        eq(calls[0].body.template.bodyValues.length, TEMPLATES[k].values, k);
      }
      truthy(/^https:\/\//.test(env.WHATSAPP_LOGO_URL), 'the logo address is https');
    });

    await t('WA-04 [test mode] any number except the test number is refused before anything leaves the server', async () => {
      calls.length = 0;
      for (const to of ['9876543210', '+91 98765 43210', '919876500000']) eq(await sendWhatsApp({ to, template: 'new_message', values: NM }), { sent: false, reason: 'test_mode' }, to);
      eq(calls.length, 0, 'no request was made');
      eq(await sendWhatsApp({ to: 'nonsense', template: 'new_message', values: NM }), { sent: false, reason: 'bad_number' });
      eq(await sendWhatsApp({ to: '', template: 'new_message', values: NM }), { sent: false, reason: 'bad_number' });
      eq(calls.length, 0);
      // with test mode off, another number is allowed (going live)
      env.WHATSAPP_TEST_ONLY_NUMBER = undefined;
      eq((await sendWhatsApp({ to: '9876543210', template: 'new_message', values: NM })).sent, true);
      env.WHATSAPP_TEST_ONLY_NUMBER = '9136668654';
    });

    await t('WA-05 [no key] without a key nothing is sent and nothing breaks', async () => {
      calls.length = 0;
      env.INTERAKT_API_KEY = undefined;
      eq(await sendWhatsApp({ to: '9136668654', template: 'new_message', values: NM }), { sent: false, reason: 'not_configured' });
      eq(calls.length, 0);
      env.INTERAKT_API_KEY = 'test-key';
    });

    await t('WA-06 [mistakes] an unknown template or the wrong number of values is a programming error, caught at once', async () => {
      let threw = 0;
      for (const args of [{ template: 'nope', values: [] }, { template: 'new_message', values: [] }, { template: 'new_message', values: ['a', 'b'] }, { template: 'event_reminder', values: ['a'] }, { template: 'new_message', values: 'A' }, { template: 'new_message', values: NM, link: 'x?y=1' }, { template: 'new_message', values: NM, link: '../admin' }]) {
        try {
          await sendWhatsApp({ to: '9136668654', ...args });
        } catch {
          threw += 1;
        }
      }
      eq(threw, 7);
    });

    await t('WA-07 [failures] a refusal, a server error or an unreachable Interakt returns a plain "not sent" and never throws', async () => {
      answer = { status: 401, body: { result: false, message: 'Invalid API key' } };
      const refused = await sendWhatsApp({ to: '9136668654', template: 'new_message', values: NM });
      eq([refused.sent, refused.reason, refused.status, refused.detail], [false, 'rejected', 401, 'Invalid API key']);
      answer = { status: 500, body: {} };
      eq((await sendWhatsApp({ to: '9136668654', template: 'new_message', values: NM })).reason, 'rejected');
      answer = { status: 200, body: { result: false, message: 'Template not approved' } };
      eq((await sendWhatsApp({ to: '9136668654', template: 'new_message', values: NM })).sent, false);
      answer = { status: 200, body: { result: true, id: 'ok' } };
      env.INTERAKT_BASE_URL = 'http://127.0.0.1:1';
      eq((await sendWhatsApp({ to: '9136668654', template: 'new_message', values: NM })).reason, 'unreachable');
      env.INTERAKT_BASE_URL = 'http://127.0.0.1:4013';
      truthy(true);
    });

    await t('WA-12 [not approved] if Interakt refuses a template (not approved yet, wrong name), nothing else is tried and the result is a plain "not sent"', async () => {
      rejectV2 = true;
      calls.length = 0;
      const r = await sendWhatsApp({ to: '9136668654', template: 'new_message', values: ['Rahul', 'Priya Mehta', 'Acme'] });
      eq([r.sent, r.reason, r.status, calls.length], [false, 'rejected', 400, 1]);
      truthy(r.detail.includes('not approved'), 'the reason is passed back for the test script');
      rejectV2 = false;
    });
    await t('WA-13 [static button] a template made with a fixed button address is sent without a button value, and remembered', async () => {
      staticNames = ['ilc_msg_v2_ai'];
      calls.length = 0;
      let r = await sendWhatsApp({ to: '9136668654', template: 'new_message', values: NM });
      eq(r.sent, true);
      eq(calls.length, 2, 'tried with the button value, then without');
      eq(calls[1].body.template.buttonValues, undefined);
      calls.length = 0;
      r = await sendWhatsApp({ to: '9136668654', template: 'new_message', values: NM });
      eq([r.sent, calls.length, calls[0].body.template.buttonValues], [true, 1, undefined], 'remembered: one request, no button value');
      staticNames = [];
      forgetStaticButtons();
    });
  } finally {
    restore();
    await new Promise((r) => server.close(r));
  }
  void fail;
}
