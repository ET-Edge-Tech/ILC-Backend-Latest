// Tests: picture links on your own address, and private files opened through the portal (never a storage link).
import crypto from 'node:crypto';
import { env } from '../../src/lib/env.js';
import { makeOpenTicket } from '../../src/lib/file-links.js';
import { keyFromPublicUrl, publicUrlForKey } from '../../src/lib/s3.js';

export async function runFileLinks(h) {
  const { http: call, get, t, group, eq, truthy, status, bad, prisma, admin, tokens } = h;
  group('44. Picture links on your own address; private files through the portal');

  await t('FL-01 [links] with PUBLIC_FILES_URL a picture link is on your own address; old storage links are still recognised', async () => {
    const keep = env.PUBLIC_FILES_URL;
    const key = 'v2/photos/abc.jpg';
    try {
      env.PUBLIC_FILES_URL = undefined;
      truthy(/amazonaws\.com\/v2\/photos\/abc\.jpg$/.test(publicUrlForKey(key)), 'without it: the storage address');
      const old = publicUrlForKey(key);
      env.PUBLIC_FILES_URL = 'https://files.example.com';
      eq(publicUrlForKey(key), 'https://files.example.com/photos/abc.jpg');
      eq(keyFromPublicUrl('https://files.example.com/photos/abc.jpg'), key, 'own address read back');
      eq(keyFromPublicUrl(old), key, 'an old storage link still counts as ours (so it can be deleted or rewritten)');
      eq(keyFromPublicUrl('https://evil.example/photos/abc.jpg'), null, 'someone else\'s link is never ours');
      eq(keyFromPublicUrl('not a link'), null);
    } finally {
      env.PUBLIC_FILES_URL = keep;
    }
  });

  await t('FL-02 [private] a private file opens through the portal with a 5-minute ticket; changed or old tickets fail', async () => {
    const a = await prisma.user.findFirst({ where: { email: 'admin1@autotest.invalid' } });
    const f = await prisma.fileUpload.create({
      data: { key: `v2/files/test-${crypto.randomUUID()}.pdf`, kind: 'document', is_public: false, content_type: 'application/pdf', size: 1000, original_name: 'Board guide.pdf', uploaded_by: a.id, uploader_role: 'ADMIN', status: 'ATTACHED', entity_type: 'resource', entity_id: 'x' },
    });
    const r = await get(`/uploads/${f.id}/url`, tokens.kavita);
    status(r, 200);
    truthy(!/amazonaws|s3\./i.test(r.body.url), `no storage address in the link (${r.body.url.slice(0, 60)})`);
    truthy(r.body.url.includes('/api/uploads/open/'), 'the portal address');
    const path = r.body.url.slice(r.body.url.indexOf('/api') + 4);
    const open = await call('GET', path);
    status(open, 200);
    eq(open.headers.get('content-type'), 'application/pdf');
    truthy((open.headers.get('content-disposition') ?? '').startsWith('inline'), 'shown in the browser');
    eq(open.headers.get('cache-control'), 'private, no-store');
    truthy(open.bytes.subarray(0, 4).toString() === '%PDF', 'the file itself');
    const dl = await get(`/uploads/${f.id}/url?download=1`, tokens.kavita);
    const saved = await call('GET', dl.body.url.slice(dl.body.url.indexOf('/api') + 4));
    truthy((saved.headers.get('content-disposition') ?? '').startsWith('attachment'), 'download saves the file');
    // A changed, expired, or made-up ticket does nothing.
    const ticket = path.split('/').pop();
    bad(await call('GET', `/uploads/open/${ticket.slice(0, -2)}xx`), [404]);
    bad(await call('GET', `/uploads/open/${makeOpenTicket(f.id, { seconds: -10 })}`), [404]);
    bad(await call('GET', `/uploads/open/${Buffer.from(JSON.stringify({ f: f.id, d: 0, e: 9999999999 })).toString('base64url')}.forged`), [404]);
    bad(await call('GET', '/uploads/open/nonsense'), [404]);
    // A ticket for one file cannot open another.
    const other = await prisma.fileUpload.create({
      data: { key: `v2/chat/test-${crypto.randomUUID()}.pdf`, kind: 'chat', is_public: false, content_type: 'application/pdf', size: 10, original_name: 'secret.pdf', uploaded_by: a.id, uploader_role: 'CEO', status: 'ATTACHED', entity_type: 'chat', entity_id: 'y' },
    });
    bad(await get(`/uploads/${other.id}/url`, tokens.kavita), [404]); // not her chat: no ticket at all
    truthy(!ticket.includes(other.id), 'tickets name only their own file');
    bad(await get(`/uploads/${f.id}/url`), [401]);
    status(await get(`/uploads/${f.id}/url`, admin), 200);
  });
}
