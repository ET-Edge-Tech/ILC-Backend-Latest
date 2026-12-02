// Tests: validation problems reach people as plain sentences, not as the checking library's wording.
import { friendlyIssue } from '../../src/lib/errors.js';

export async function runMessages(h) {
  const { post, get, t, group, eq, truthy, bad, admin, tokens } = h;
  group('46. Plain error messages');

  await t('EM-01 [wording] too long, missing, wrong link and wrong choice are said in plain words', async () => {
    eq(friendlyIssue({ code: 'too_big', origin: 'string', maximum: 60, path: ['name'], message: 'Too big: expected string to have <=60 characters' }), 'Name is too long (at most 60 characters)');
    eq(friendlyIssue({ code: 'invalid_type', path: ['email'], message: 'Invalid input: expected string, received undefined' }), 'Email is required');
    eq(friendlyIssue({ code: 'invalid_type', path: ['membership_end'], message: 'Invalid input: expected string, received number' }), 'Membership end is not in the right format');
    eq(friendlyIssue({ code: 'invalid_format', format: 'uuid', path: ['id'], message: 'Invalid id' }), 'That link is not valid.');
    eq(friendlyIssue({ code: 'invalid_type', path: ['id'], message: 'Invalid input: expected number, received NaN' }), 'That link is not valid.');
    eq(friendlyIssue({ code: 'invalid_value', path: ['status'], message: 'Invalid option', values: ['NEW'] }), 'Please choose a valid status');
    eq(friendlyIssue({ code: 'invalid_type', path: ['users', 2, 'email'], message: 'Invalid input: expected string, received undefined' }), 'Row 3: Email is required');
    eq(friendlyIssue({ code: 'custom', path: ['password'], message: 'Password must have at least 12 characters' }), 'Password must have at least 12 characters');
  });

  await t('EM-02 [live] real requests with bad input get a plain sentence, never "field: Invalid ..." text', async () => {
    const wrongId = await get('/events/not-a-real-id', tokens.kavita);
    eq(wrongId.body.error, 'That link is not valid.');
    const long = await post('/industries', { name: 'x'.repeat(200) }, admin);
    bad(long, [400]);
    truthy(!/Too big|expected|Invalid input/i.test(long.body.error), `plain words, got: ${long.body.error}`);
    const missing = await post('/admin/users', {}, admin);
    bad(missing, [400]);
    eq(missing.body.error, 'Email is required');
  });
}
