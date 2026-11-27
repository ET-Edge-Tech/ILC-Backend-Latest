// Tests for members' event photos: who may send, the private holding area, review by the SPOC (or an Admin),
// approval into the gallery, rejection, withdrawing. Storage is "fake" in the automatic tests: no real file is touched.
import crypto from 'node:crypto';

export async function runPhotos(h) {
  const { get, post, del, t, group, fail, eq, truthy, status, bad, prisma, tokens, admin, people, spocA, makeMember, day } = h;

  const ev = {};
  const par = (n, fn) => Promise.all(Array.from({ length: n }, (_, i) => fn(i)));
  // A confirmed private upload, as if the member had already sent the file (no real store involved).
  const makeFile = (ownerId, over = {}) =>
    prisma.fileUpload.create({
      data: { key: `v2/pending/test-${crypto.randomUUID()}.png`, kind: 'event_photo', is_public: false, content_type: 'image/png', size: 100, original_name: 'party.png', uploaded_by: ownerId, uploader_role: 'CEO', status: 'READY', ...over },
    });
  const send = async (token, eventId, owner, over) => {
    const f = await makeFile(owner, over);
    return { file: f, res: await post(`/events/${eventId}/photos`, { file_id: f.id }, token) };
  };
  const noticesFor = (where) => prisma.notification.count({ where });
  const nameOf = async (id) => (await prisma.user.findUnique({ where: { id } })).name;

  group('30. Member event photos: send, review, approve into the gallery, reject');
  await t('PH-01 [setup] an ILC event that is on today; Kavita, Arjun, Neha and Pat attended; an unbooked member and an ET Edge event for the rules', async () => {
    const r = await post('/events', { title: 'Photo Night', date: day(0), location: 'Mumbai' }, admin);
    status(r, 201);
    ev.main = r.body.event;
    for (const k of ['kavita', 'arjun', 'neha', 'pat']) status(await post(`/events/${ev.main.id}/book`, {}, tokens[k]), 200);
    const future = await post('/events', { title: 'Future Night', date: day(20) }, admin);
    ev.future = future.body.event;
    status(await post(`/events/${ev.future.id}/book`, {}, tokens.kavita), 200);
    const et = await post('/events', { title: 'ET Edge photos', date: day(0), kind: 'ET_EDGE', external_url: 'https://et-edge.com/x' }, admin);
    ev.et = et.body.event;
  });
  await t('PH-02 [rules] only a member who attended an ILC event that has started can send photos; limits and bad files are refused', async () => {
    const ok = await send(tokens.kavita, ev.main.id, people.kavita.id);
    status(ok.res, 201);
    eq(ok.res.body.photo.status, 'PENDING');
    const f = (over) => send(tokens.kavita, ev.main.id, people.kavita.id, over);
    bad((await send(tokens.arjun, ev.future.id, people.arjun.id)).res, [400]); // no booking, and the event is in the future
    bad((await send(tokens.kavita, ev.future.id, people.kavita.id)).res, [400]); // booked, but it has not started
    bad((await send(tokens.kavita, ev.et.id, people.kavita.id)).res, [400]); // ET Edge events have no photos
    const nobooking = await makeMember(admin, 'photonobook');
    bad((await send(await h.login(nobooking.email), ev.main.id, nobooking.id)).res, [400]);
    bad((await send(tokens.kavita, '11111111-1111-4111-8111-111111111111', people.kavita.id)).res, [404]);
    bad((await f({ kind: 'image' })).res, [400]); // the wrong kind of upload
    bad((await f({ status: 'PENDING' })).res, [400]); // not finished uploading
    bad((await send(tokens.kavita, ev.main.id, people.arjun.id)).res, [400]); // someone else's file
    bad(await post(`/events/${ev.main.id}/photos`, { file_id: ok.file.id }, tokens.kavita), [400]); // the same file twice
    bad(await post(`/events/${ev.main.id}/photos`, { file_id: 'nope' }, tokens.kavita), [400]);
    bad(await post(`/events/${ev.main.id}/photos`, {}, tokens.kavita), [400]);
    for (const tok of [admin, tokens.spoca]) bad(await post(`/events/${ev.main.id}/photos`, { file_id: ok.file.id }, tok), [403]);
    bad(await post(`/events/${ev.main.id}/photos`, { file_id: ok.file.id }), [401]);
    // the limit: 10 per event (the first one above counts)
    for (let i = 0; i < 9; i += 1) status((await f()).res, 201, `photo ${i + 2}`);
    bad((await f()).res, [400]);
    eq(await prisma.eventPhoto.count({ where: { event_id: ev.main.id, user_id: people.kavita.id } }), 10);
  });
  await t('PH-03 [notice] one notice per batch goes to the SPOC; a member with no SPOC tells the Admins instead', async () => {
    const spocNotices = await noticesFor({ spoc_id: spocA.id, title: 'Photos to approve' });
    eq(spocNotices, 1, 'ten photos in a row, one notice');
    await prisma.user.update({ where: { id: people.pat.id }, data: { spoc_id: null } });
    const before = await noticesFor({ title: 'Photos to approve', user_id: { not: null } });
    status((await send(tokens.pat, ev.main.id, people.pat.id)).res, 201);
    await new Promise((r) => setTimeout(r, 300));
    truthy((await noticesFor({ title: 'Photos to approve', user_id: { not: null } })) > before, 'the Admins were told');
    eq(await noticesFor({ spoc_id: spocA.id, title: 'Photos to approve' }), 1, 'no extra notice for the SPOC');
  });
  await t('PH-04 [private] a waiting photo is not in the gallery and only the member, their SPOC and a photo reviewer can open it', async () => {
    const mine = await get(`/events/${ev.main.id}/photos/mine`, tokens.kavita);
    status(mine, 200);
    eq(mine.body.photos.length, 10);
    eq(mine.body.max, 10);
    const fileId = mine.body.photos[0].file_id;
    truthy(fileId, 'a waiting photo has its private file');
    const gallery = await get('/glimpses', tokens.arjun);
    truthy(!JSON.stringify(gallery.body).includes('Photo by'), 'nothing in the gallery yet');
    status(await get(`/uploads/${fileId}/url`, tokens.kavita), 200); // the member
    status(await get(`/uploads/${fileId}/url`, tokens.spoca), 200); // their relationship manager
    status(await get(`/uploads/${fileId}/url`, admin), 200); // an Admin who may approve photos
    for (const tok of [tokens.arjun, tokens.neha, tokens.spocb]) bad(await get(`/uploads/${fileId}/url`, tok), [404]);
    bad(await get(`/uploads/${fileId}/url`), [401]);
    bad(await get(`/events/${ev.main.id}/photos/mine`, tokens.arjun).then((r) => ({ ...r, status: r.body.photos.length === 0 ? 400 : 200, body: { error: 'x' } })), [400]); // Arjun sees none of Kavita's
    bad(await get(`/events/${ev.main.id}/photos/mine`, admin), [403]);
  });
  await t('PH-05 [review list] a SPOC sees only their own members\' photos; an Admin sees everyone\'s; others are refused', async () => {
    const a = await get('/events/photos/review', tokens.spoca);
    status(a, 200);
    eq(a.body.photos.length, 10, 'SPOC Alpha: Kavita\'s ten');
    truthy(a.body.photos.every((p) => p.member.id === people.kavita.id && p.event.title === 'Photo Night'), 'details included');
    for (const secret of ['email', 'phone', 'spoc_id']) if (secret in a.body.photos[0].member) fail(`member card exposes ${secret}`);
    eq((await get('/events/photos/review', tokens.spocb)).body.photos.length, 0, 'SPOC Bravo sees none of them');
    eq((await get('/events/photos/review', admin)).body.photos.length, 11, 'the Admin sees Kavita\'s and Pat\'s');
    bad(await get('/events/photos/review', tokens.kavita), [403]);
    bad(await get('/events/photos/review'), [401]);
    bad(await get('/events/photos/review?status=nope', admin), [400]);
    eq((await get('/events/photos/review?status=APPROVED', admin)).body.photos.length, 0);
  });
  await t('PH-06 [approve] approving puts the photo in the gallery credited to the member, deletes the private copy and tells the member', async () => {
    const list = (await get('/events/photos/review', tokens.spoca)).body.photos;
    const p = list[0];
    bad(await post(`/events/photos/${p.id}/approve`, {}, tokens.spocb), [404]); // not their member
    bad(await post(`/events/photos/${p.id}/approve`, {}, tokens.kavita), [403]);
    bad(await post(`/events/photos/${p.id}/approve`, {}), [401]);
    const r = await post(`/events/photos/${p.id}/approve`, {}, tokens.spoca);
    status(r, 200);
    truthy(r.body.photo.photo_url, 'a public address');
    const row = await prisma.eventPhoto.findUnique({ where: { id: p.id }, include: { glimpse: true } });
    eq(row.status, 'APPROVED');
    eq(row.glimpse.caption, `Photo by ${await nameOf(people.kavita.id)}`, 'credited to the member');
    eq(row.glimpse.event_name, 'Photo Night');
    eq(row.glimpse.category, 'Member photos');
    eq((await prisma.fileUpload.findUnique({ where: { id: row.file_id } })).status, 'DELETED', 'the private copy is gone');
    const pub = await prisma.fileUpload.findFirst({ where: { entity_type: 'glimpse', entity_id: row.glimpse_id } });
    truthy(pub && pub.is_public && pub.status === 'ATTACHED' && /\/photos\//.test(pub.key), 'a public copy in the gallery folder');
    truthy(JSON.stringify((await get('/glimpses', tokens.arjun)).body).includes('Photo by'), 'visible to other members now');
    let told = null;
    for (let i = 0; i < 25 && !told; i += 1) {
      told = await prisma.notification.findFirst({ where: { user_id: people.kavita.id, title: 'Photo approved' } });
      if (!told) await new Promise((r) => setTimeout(r, 100));
    }
    truthy(told, 'the member was told');
    bad(await post(`/events/photos/${p.id}/approve`, {}, tokens.spoca), [409]); // twice
    bad(await post(`/events/photos/${p.id}/reject`, {}, tokens.spoca), [409]);
    const mine = (await get(`/events/${ev.main.id}/photos/mine`, tokens.kavita)).body.photos.find((x) => x.id === p.id);
    eq(mine.status, 'APPROVED');
    truthy(mine.photo_url && mine.file_id === null, 'the member sees the public copy');
    ev.approved = p.id;
  });
  await t('PH-07 [race] two people approving the same photo at the same moment: one wins, one gallery entry', async () => {
    const next = (await get('/events/photos/review', tokens.spoca)).body.photos[0];
    const before = await prisma.glimpse.count({ where: { category: 'Member photos' } });
    const rs = await par(2, (i) => post(`/events/photos/${next.id}/approve`, {}, i === 0 ? tokens.spoca : admin));
    rs.forEach((r) => truthy(r.status < 500, `no server error (${r.status})`));
    eq(rs.filter((r) => r.status === 200).length, 1, 'exactly one approval');
    eq(await prisma.glimpse.count({ where: { category: 'Member photos' } }), before + 1, 'one new gallery photo');
  });
  await t('PH-08 [reject] turning a photo down keeps it out of the gallery, deletes the file and tells the member why; the reason is limited', async () => {
    const p = (await get('/events/photos/review', tokens.spoca)).body.photos[0];
    bad(await post(`/events/photos/${p.id}/reject`, { reason: 'x'.repeat(201) }, tokens.spoca), [400]);
    bad(await post(`/events/photos/${p.id}/reject`, { reason: 'Too blurry' }, tokens.spocb), [404]);
    const r = await post(`/events/photos/${p.id}/reject`, { reason: 'Too blurry' }, tokens.spoca);
    status(r, 200);
    const row = await prisma.eventPhoto.findUnique({ where: { id: p.id } });
    eq(row.status, 'REJECTED');
    eq(row.reject_reason, 'Too blurry');
    eq((await prisma.fileUpload.findUnique({ where: { id: row.file_id } })).status, 'DELETED');
    eq(row.glimpse_id, null, 'never reached the gallery');
    const note = await prisma.notification.findFirst({ where: { user_id: people.kavita.id, title: 'Photo not approved' } });
    truthy(note && /Too blurry/.test(note.message), 'the member is told why');
    const mine = (await get(`/events/${ev.main.id}/photos/mine`, tokens.kavita)).body.photos.find((x) => x.id === p.id);
    eq(mine.status, 'REJECTED');
    eq(mine.reject_reason, 'Too blurry');
    const none = (await get('/events/photos/review', tokens.spoca)).body.photos.find((x) => x.id === p.id);
    truthy(!none, 'no longer waiting');
    const q = (await get('/events/photos/review', tokens.spoca)).body.photos[0];
    status(await post(`/events/photos/${q.id}/reject`, {}, tokens.spoca), 200); // a reason is optional
  });
  await t('PH-09 [admin] an Admin can approve the photos of a member who has no relationship manager', async () => {
    const p = (await get('/events/photos/review', admin)).body.photos.find((x) => x.member.id === people.pat.id);
    truthy(p, 'Pat\'s photo is in the Admin list');
    bad(await post(`/events/photos/${p.id}/approve`, {}, tokens.spoca), [404]);
    status(await post(`/events/photos/${p.id}/approve`, {}, admin), 200);
    truthy(await prisma.glimpse.findFirst({ where: { caption: { startsWith: 'Photo by' }, created_by: people.pat.id } }), 'in the gallery');
  });
  await t('PH-10 [withdraw] a member can take back a waiting or turned-down photo, never an approved one or someone else\'s', async () => {
    const mine = (await get(`/events/${ev.main.id}/photos/mine`, tokens.kavita)).body.photos;
    const waiting = mine.find((x) => x.status === 'PENDING');
    const rejected = mine.find((x) => x.status === 'REJECTED');
    bad(await del(`/events/photos/${ev.approved}`, tokens.kavita), [400]);
    bad(await del(`/events/photos/${waiting.id}`, tokens.arjun), [404]);
    bad(await del(`/events/photos/${waiting.id}`, admin), [403]);
    bad(await del(`/events/photos/${waiting.id}`), [401]);
    status(await del(`/events/photos/${waiting.id}`, tokens.kavita), 200);
    status(await del(`/events/photos/${rejected.id}`, tokens.kavita), 200);
    eq(await prisma.eventPhoto.count({ where: { id: { in: [waiting.id, rejected.id] } } }), 0, 'both removed');
    eq((await prisma.fileUpload.findUnique({ where: { id: waiting.file_id } })).status, 'DELETED', 'the file too');
    bad(await del(`/events/photos/${waiting.id}`, tokens.kavita), [404]); // again
  });
  await t('PH-11 [permissions] the review permission can be taken away or given; without it the list and the actions are refused', async () => {
    const sa = h.superAdmin;
    const patch = h.patch;
    const spocRow = await prisma.spoc.findUnique({ where: { email: 'spoca@autotest.invalid' } });
    status(await patch(`/admin/access/spoc/${spocRow.id}`, { overrides: { 'photos.review': false } }, sa), 200);
    bad(await get('/events/photos/review', tokens.spoca), [403]);
    const q = (await get('/events/photos/review', admin)).body.photos[0];
    if (q) bad(await post(`/events/photos/${q.id}/approve`, {}, tokens.spoca), [403]);
    status(await patch(`/admin/access/spoc/${spocRow.id}`, { overrides: {} }, sa), 200);
    status(await get('/events/photos/review', tokens.spoca), 200);
    const adminRow = await prisma.user.findUnique({ where: { email: 'admin1@autotest.invalid' } });
    status(await patch(`/admin/access/user/${adminRow.id}`, { overrides: { 'photos.review': false } }, sa), 200);
    bad(await get('/events/photos/review', admin), [403]);
    status(await patch(`/admin/access/user/${adminRow.id}`, { overrides: {} }, sa), 200);
  });
  await t('PH-12 [clean-up] deleting an event removes its photos and their private files; so does removing a member', async () => {
    const e = (await post('/events', { title: 'Short lived night', date: day(0) }, admin)).body.event;
    status(await post(`/events/${e.id}/book`, {}, tokens.arjun), 200);
    const s = await send(tokens.arjun, e.id, people.arjun.id);
    status(s.res, 201);
    status(await del(`/events/${e.id}`, admin), 200);
    eq(await prisma.eventPhoto.count({ where: { event_id: e.id } }), 0, 'photo rows removed');
    eq((await prisma.fileUpload.findUnique({ where: { id: s.file.id } })).status, 'DELETED', 'private file removed');
    // a removed member
    const m = await makeMember(admin, 'photodel');
    const tok = await h.login(m.email);
    status(await post(`/events/${ev.main.id}/book`, {}, tok), 200);
    const s2 = await send(tok, ev.main.id, m.id);
    status(s2.res, 201);
    const name = await nameOf(m.id);
    status(await post(`/admin/users/${m.id}/hard-delete`, { confirm_name: name }, admin), 200);
    eq((await prisma.fileUpload.findUnique({ where: { id: s2.file.id } })).status, 'DELETED', 'the removed member\'s private file is gone');
  });
  await t('PH-13 [audit] every step is logged with ids only', async () => {
    const rows = await prisma.auditLog.findMany({ where: { action: { in: ['EVENT_PHOTO_SENT', 'EVENT_PHOTO_APPROVED', 'EVENT_PHOTO_REJECTED', 'EVENT_PHOTO_WITHDRAWN'] } } });
    truthy(rows.length >= 15, 'logged');
    if (/Photo Night|party\.png|Mumbai|@autotest/i.test(JSON.stringify(rows.map((r) => r.details)))) fail('names or file names in the audit details');
    truthy(rows.some((r) => r.action === 'EVENT_PHOTO_APPROVED' && r.details.spoc_id), 'a SPOC approval is logged by SPOC id');
  });
  await t('PH-15 [upload] a member can ask to upload a private event photo (the real first step the screen takes); nobody else can', async () => {
    const ask = (token, kind = 'event_photo') => post('/uploads/request', { kind, filename: 'x.jpg', content_type: 'image/jpeg', size: 1000 }, token);
    const ok = await ask(tokens.kavita);
    status(ok, 201);
    eq(ok.body.via, 'server');
    const row = await prisma.fileUpload.findUnique({ where: { id: ok.body.id } });
    eq(row.is_public, false, 'private');
    truthy(/\/pending\//.test(row.key), 'in the private folder');
    bad(await ask(admin), [403]);
    bad(await ask(tokens.spoca), [403]);
    bad(await ask(tokens.kavita, 'nope'), [400]);
    bad(await post('/uploads/request', { kind: 'event_photo', filename: 'x.exe', content_type: 'application/x-msdownload', size: 10 }, tokens.kavita), [400]);
    bad(await post('/uploads/request', { kind: 'event_photo', filename: 'x.jpg', content_type: 'image/jpeg', size: 9 * 1024 * 1024 }, tokens.kavita), [400]); // over 8 MB
    status(await get('/uploads/storage/summary', admin), 200);
  });
  await t('PH-14 [safety] nasty photo input never crashes the server', async () => {
    for (const body of [null, [], 'x', 5, { file_id: 5 }, { file_id: ['a'] }, { file_id: 'a\u0000b' }, { file_id: '11111111-1111-4111-8111-111111111111' }]) {
      const r = await h.http('POST', `/events/${ev.main.id}/photos`, { token: tokens.kavita, rawBody: JSON.stringify(body), headers: { 'Content-Type': 'application/json' } });
      if (r.status >= 500) fail(`server error for ${JSON.stringify(body)?.slice(0, 40)}`);
    }
    for (const id of ['x', '../../etc', '00000000-0000-0000-0000-000000000000']) {
      for (const [m, u] of [['POST', `/events/photos/${id}/approve`], ['POST', `/events/photos/${id}/reject`], ['DELETE', `/events/photos/${id}`]]) {
        const r = await h.http(m, u, { token: m === 'DELETE' ? tokens.kavita : admin, body: m === 'POST' ? {} : undefined });
        if (r.status >= 500) fail(`${m} ${u} gave ${r.status}`);
      }
    }
  });
}
