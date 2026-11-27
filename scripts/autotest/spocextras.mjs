// Tests for the benefits tracker ("entitlement tracker") and the SPOC calendar.
import { membershipYear } from '../../src/features/ops/ops.benefits.js';

export async function runSpocExtras(h) {
  const { get, post, put, del, t, group, fail, eq, truthy, status, bad, prisma, admin, spocA, makeMember, login, day, tokens } = h;

  const fresh = async (key, extra = {}) => {
    const m = await makeMember(admin, key, { spoc_id: spocA.id, ...extra });
    await prisma.user.update({ where: { id: m.id }, data: { is_first_login: false, profile_status: 'APPROVED' } });
    return { ...m, token: await login(m.email) };
  };
  const benefitsOf = async (id, tok = tokens.spoca) => (await get(`/spoc/ops/members/${id}/benefits`, tok)).body;
  const item = (data, name) => data.items.find((i) => i.name === name);

  group('41. Benefits tracker and SPOC calendar');

  const m1 = await fresh('benefitone', { membership_start: day(-30), membership_end: day(335) });
  const m2 = await fresh('benefittwo', { membership_start: day(-30), membership_end: day(335) });

  await t('BF-01 [year] the membership year runs from the join date, one year at a time (29 Feb becomes 28 Feb)', async () => {
    eq(membershipYear('2025-03-10', '2026-11-25'), { start: '2026-03-10', end: '2027-03-09' });
    eq(membershipYear('2026-11-25', '2026-11-25'), { start: '2026-11-25', end: '2027-11-24' });
    eq(membershipYear('2024-02-29', '2025-03-01'), { start: '2025-02-28', end: '2026-02-27' });
    eq(membershipYear('2027-01-01', '2026-11-25').start, '2027-01-01', 'before the join date: the first year');
  });

  await t('BF-02 [list] the standard benefits are there; SPOCs and Admins read them; members cannot', async () => {
    const r = await get('/admin/ops/benefits', admin);
    status(r, 200);
    truthy(r.body.benefits.length >= 6, 'six standard benefits');
    truthy(r.body.benefits.some((b) => b.auto === 'events') && r.body.benefits.some((b) => b.auto === null), 'counted and marked benefits');
    status(await get('/spoc/ops/benefits', tokens.spoca), 200);
    bad(await get('/spoc/ops/benefits', m1.token), [401, 403]);
    bad(await get('/admin/ops/benefits'), [401]);
  });

  await t('BF-03 [counted] events attended and introductions count by themselves', async () => {
    let b = await benefitsOf(m1.id);
    eq([item(b, 'ILC events').used, item(b, 'ILC events').allowed], [0, 12], 'Metro Full: 12 a year');
    const past = await prisma.event.create({ data: { title: 'Benefit Past Event', date: new Date(`${day(-3)}T00:00:00.000Z`), kind: 'ILC' } });
    await prisma.booking.create({ data: { event_id: past.id, user_id: m1.id } });
    status(await post('/spoc/ops/introductions', { member_a: m1.id, member_b: m2.id }, tokens.spoca), 200);
    b = await benefitsOf(m1.id);
    eq(item(b, 'ILC events').used, 1);
    eq(item(b, 'Introductions to fellow CEOs').used, 1);
    eq(b.year.start, day(-30));
    await prisma.memberOps.update({ where: { user_id: m1.id }, data: { tier: 'Limited Access' } });
    b = await benefitsOf(m1.id);
    eq(item(b, 'ILC events').allowed, 4, 'the tier decides how many');
    truthy(!item(b, 'Video interview'), 'a benefit with 0 for the tier is not listed');
    await prisma.memberOps.update({ where: { user_id: m1.id }, data: { tier: 'Metro Full' } });
  });

  await t('BF-04 [marked] a SPOC marks a use and removes it; counted benefits and bad input are refused', async () => {
    const before = await benefitsOf(m1.id);
    const summit = item(before, 'Summit pass');
    const r = await post(`/spoc/ops/members/${m1.id}/benefits/${summit.id}/uses`, { used_on: day(-1), note: 'Summit 2026' }, tokens.spoca);
    status(r, 201);
    eq([item(r.body, 'Summit pass').used, item(r.body, 'Summit pass').owed], [1, 0]);
    eq(r.body.owed, before.owed - 1);
    const useId = item(r.body, 'Summit pass').uses[0].id;
    const events = item(before, 'ILC events');
    bad(await post(`/spoc/ops/members/${m1.id}/benefits/${events.id}/uses`, { used_on: day(0) }, tokens.spoca), [400]); // counted by the portal
    bad(await post(`/spoc/ops/members/${m1.id}/benefits/${summit.id}/uses`, { used_on: day(2) }, tokens.spoca), [400]); // future
    bad(await post(`/spoc/ops/members/${m1.id}/benefits/${summit.id}/uses`, { used_on: '2026-02-30' }, tokens.spoca), [400]);
    bad(await post(`/spoc/ops/members/${m1.id}/benefits/${summit.id}/uses`, { used_on: day(0), note: 'x'.repeat(201) }, tokens.spoca), [400]);
    bad(await post(`/spoc/ops/members/${m1.id}/benefits/11111111-1111-4111-8111-111111111111/uses`, { used_on: day(0) }, tokens.spoca), [404]);
    bad(await post(`/spoc/ops/members/${m1.id}/benefits/${summit.id}/uses`, { used_on: day(0) }, tokens.spocb), [404]); // not their member
    bad(await del(`/spoc/ops/members/${m1.id}/benefits/uses/${useId}`, tokens.spocb), [404]);
    bad(await del(`/spoc/ops/members/${m2.id}/benefits/uses/${useId}`, tokens.spoca), [404]); // another member's use
    status(await post(`/admin/ops/members/${m1.id}/benefits/${summit.id}/uses`, { used_on: day(0) }, admin), 201); // an Admin can too
    const gone = await del(`/spoc/ops/members/${m1.id}/benefits/uses/${useId}`, tokens.spoca);
    status(gone, 200);
    eq(item(gone.body, 'Summit pass').used, 1, 'the Admin use stays');
    const log = await prisma.auditLog.findFirst({ where: { action: 'OPS_BENEFIT_USED' }, orderBy: { created_at: 'desc' } });
    truthy(log && !JSON.stringify(log).includes('Summit 2026'), 'logged without the note');
  });

  await t('BF-05 [settings] only Ops Settings can change the list; bad lists are refused; a removed benefit stops counting', async () => {
    const list = (await get('/admin/ops/benefits', admin)).body.benefits;
    const keep = list.filter((b) => b.name !== 'Summit pass').map((b) => ({ id: b.id, name: b.name, auto: b.auto, per_tier: b.per_tier }));
    const extra = { name: 'Private dinner with the Chair', auto: null, per_tier: { 'Metro Full': 1, 'Tier 2': 0, 'Limited Access': 0 } };
    bad(await put('/spoc/ops/benefits', { benefits: keep }, tokens.spoca), [403]);
    bad(await put('/admin/ops/benefits', { benefits: [...keep, { ...extra, auto: 'events' }] }, admin), [400]); // same count twice
    bad(await put('/admin/ops/benefits', { benefits: [...keep, { ...extra, name: '' }] }, admin), [400]);
    bad(await put('/admin/ops/benefits', { benefits: [...keep, { ...extra, per_tier: { 'Metro Full': 100, 'Tier 2': 0, 'Limited Access': 0 } }] }, admin), [400]);
    bad(await put('/admin/ops/benefits', { benefits: [...keep, { ...extra, per_tier: { 'Metro Full': 1 } }] }, admin), [400]); // every tier needed
    const r = await put('/admin/ops/benefits', { benefits: [...keep, extra] }, admin);
    status(r, 200);
    truthy(!r.body.benefits.some((b) => b.name === 'Summit pass') && r.body.benefits.some((b) => b.name === extra.name), 'removed and added');
    const b = await benefitsOf(m1.id);
    truthy(!item(b, 'Summit pass') && item(b, extra.name), 'the member list follows');
    // Put the standard list back for the tests that follow.
    status(await put('/admin/ops/benefits', { benefits: list.map((x) => ({ id: x.id, name: x.name, auto: x.auto, per_tier: x.per_tier })) }, admin), 200);
  });

  await t('BF-06 [alert] benefits still owed once the renewal window opens raise an alert; My Members shows how many', async () => {
    const late = await fresh('benefitlate', { membership_start: day(-280), membership_end: day(85) });
    const sig = (await get('/spoc/ops/signals', tokens.spoca)).body.signals.filter((s) => s.member_id === late.id);
    truthy(sig.some((s) => s.code === 'benefits_owed'), 'benefits alert');
    const early = (await get('/spoc/ops/signals', tokens.spoca)).body.signals.filter((s) => s.member_id === m2.id);
    truthy(!early.some((s) => s.code === 'benefits_owed'), 'not in the first months');
    const list = (await get('/spoc/ops/members', tokens.spoca)).body.members;
    truthy(list.find((m) => m.id === late.id).benefits_owed > 0, 'owed count in the list');
  });

  await t('BF-07 [calendar] a SPOC sees their own month: reminders, plan items, renewals; never other SPOCs\' members', async () => {
    const month = day(0).slice(0, 7);
    status(await post(`/spoc/ops/members/${m2.id}/reminders`, { remind_on: day(0), text: 'Calendar reminder' }, tokens.spoca), 201);
    status(await post(`/spoc/ops/members/${m2.id}/plan`, { due_on: day(0), text: 'Calendar plan item' }, tokens.spoca), 201);
    const r = await get(`/spoc/ops/calendar?month=${month}`, tokens.spoca);
    status(r, 200);
    truthy(r.body.items.some((i) => i.type === 'reminder' && i.title === 'Calendar reminder' && i.date === day(0)), 'the reminder');
    truthy(r.body.items.some((i) => i.type === 'plan' && i.title === 'Calendar plan item'), 'the plan item');
    const other = await get(`/spoc/ops/calendar?month=${month}`, tokens.spocb);
    truthy(!other.body.items.some((i) => i.member?.id === m2.id), 'another SPOC does not see it');
    const later = await get(`/spoc/ops/calendar?month=${day(335).slice(0, 7)}`, tokens.spoca);
    truthy(later.body.items.some((i) => i.type === 'renewal' && i.member?.id === m2.id), 'the renewal month');
    if (/email|phone|note/i.test(JSON.stringify(r.body.items.map((i) => Object.keys(i))))) fail('private fields in the calendar');
    for (const q of ['2026-13', '2026-1', 'nope', '']) bad(await get(`/spoc/ops/calendar?month=${q}`, tokens.spoca), [400]);
    bad(await get(`/spoc/ops/calendar?month=${month}`, m2.token), [401, 403]);
    bad(await get(`/spoc/ops/calendar?month=${month}`), [401]);
  });
}
