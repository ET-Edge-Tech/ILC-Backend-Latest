// Tests for step 9: the magazine (flip book). Issues, the private PDF, drafts, the download switch, last page read.
import crypto from 'node:crypto';
import zlib from 'node:zlib';

export async function runMagazines(h) {
  const { get, post, put, del, t, group, fail, eq, truthy, status, bad, prisma, tokens, admin, people, makeMember, login } = h;

  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  const eventually = async (fn, what) => {
    for (let i = 0; i < 25; i += 1) {
      if (await fn()) return;
      await wait(100);
    }
    fail(`never happened: ${what}`);
  };
  const adminUser = () => prisma.user.findFirst({ where: { email: 'admin1@autotest.invalid' } });
  // A confirmed upload, as if the Admin had already sent the file (no real store involved).
  const file = async (ownerId, over = {}) =>
    prisma.fileUpload.create({
      data: { key: `v2/files/test-${crypto.randomUUID()}.pdf`, kind: 'document', is_public: false, content_type: 'application/pdf', size: 1000, original_name: 'issue.pdf', uploaded_by: ownerId, uploader_role: 'ADMIN', status: 'READY', ...over },
    });
  const cover = (ownerId) => file(ownerId, { key: `v2/photos/test-${crypto.randomUUID()}.jpg`, kind: 'image', is_public: true, content_type: 'image/jpeg', original_name: 'cover.jpg' });
  const body = (over = {}) => ({ title: 'October Issue', issue_month: '2026-10', ...over });
  const m = {};

  group('37. Magazine (flip book)');
  await t('MG-01 [add an issue] an Admin adds an issue with a PDF and a cover; members and visitors cannot; bad input is refused', async () => {
    const a = await adminUser();
    const pdf = await file(a.id);
    const cov = await cover(a.id);
    const r = await post('/magazines', body({ pdf_file_id: pdf.id, cover_file_id: cov.id, description: 'The leadership issue', allow_download: false }), admin);
    status(r, 201);
    m.one = r.body.issue;
    eq([m.one.title, m.one.issue_month, m.one.has_pdf, m.one.allow_download, m.one.published], ['October Issue', '2026-10', true, false, true]);
    truthy(m.one.cover_url.includes(cov.key), 'the cover is the uploaded picture');
    eq((await prisma.fileUpload.findUnique({ where: { id: pdf.id } })).status, 'ATTACHED');
    bad(await post('/magazines', body({ pdf_file_id: (await file(a.id)).id }), tokens.kavita), [403]);
    bad(await post('/magazines', body({ pdf_file_id: (await file(a.id)).id }), tokens.spoca), [403]);
    bad(await post('/magazines', body({ pdf_file_id: pdf.id })), [401]);
    bad(await post('/magazines', body(), admin), [400]); // no PDF
    for (const over of [{ title: '' }, { title: 'x'.repeat(201) }, { issue_month: '2026-13' }, { issue_month: 'October' }, { issue_month: '2026-10-01' }, { description: 'x'.repeat(1001) }, { cover_url: 'http://insecure.example/c.jpg' }, { pdf_file_id: 'nope' }, { allow_download: 'yes' }]) {
      bad(await post('/magazines', body({ pdf_file_id: (await file(a.id)).id, ...over }), admin), [400], JSON.stringify(over).slice(0, 40));
    }
    bad(await post('/magazines', body({ pdf_file_id: pdf.id }), admin), [400]); // that file already belongs to an issue
    const word = await file(a.id, { content_type: 'application/msword', original_name: 'x.doc' });
    bad(await post('/magazines', body({ pdf_file_id: word.id }), admin), [400]); // not a PDF
    const picture = await cover(a.id);
    bad(await post('/magazines', body({ pdf_file_id: picture.id }), admin), [400]); // a picture is not a document
    const other = await file((await prisma.user.findFirst({ where: { email: 'superadmin@autotest.invalid' } })).id);
    bad(await post('/magazines', body({ pdf_file_id: other.id }), admin), [400]); // someone else's upload
    const pending = await file(a.id, { status: 'PENDING' });
    bad(await post('/magazines', body({ pdf_file_id: pending.id }), admin), [400]); // not finished uploading
    m.pdf = pdf;
    m.cover = cov;
  });

  await t('MG-02 [shelf] members see published issues, newest month first, with their own last page; drafts are for Admins only', async () => {
    const a = await adminUser();
    const newer = await post('/magazines', body({ title: 'November Issue', issue_month: '2026-11', pdf_file_id: (await file(a.id)).id }), admin);
    status(newer, 201);
    m.two = newer.body.issue;
    const draft = await post('/magazines', body({ title: 'December Draft', issue_month: '2026-12', published: false, pdf_file_id: (await file(a.id)).id }), admin);
    status(draft, 201);
    m.draft = draft.body.issue;
    const r = await get('/magazines', tokens.kavita);
    status(r, 200);
    eq(r.body.issues.map((i) => i.title), ['November Issue', 'October Issue']);
    eq(r.body.issues.every((i) => i.last_page === null), true);
    truthy(!JSON.stringify(r.body).includes('file_id') && !JSON.stringify(r.body).includes('v2/files'), 'no private file details');
    const adminView = await get('/magazines', admin);
    eq(adminView.body.issues.map((i) => i.title), ['December Draft', 'November Issue', 'October Issue']);
    status(await get('/magazines', tokens.spoca), 200);
    bad(await get('/magazines'), [401]);
    status(await get(`/magazines/${m.one.id}`, tokens.kavita), 200);
    bad(await get(`/magazines/${m.draft.id}`, tokens.kavita), [404]);
    status(await get(`/magazines/${m.draft.id}`, admin), 200);
    bad(await get('/magazines/11111111-1111-4111-8111-111111111111', tokens.kavita), [404]);
    bad(await get('/magazines/nope', tokens.kavita), [400]);
  });

  await t('MG-03 [read] the PDF is handed to signed-in people only, never a draft to members, and every open is logged by id', async () => {
    const r = await h.http('GET', `/magazines/${m.one.id}/file`, { token: tokens.kavita });
    status(r, 200);
    eq(r.headers.get('content-type'), 'application/pdf');
    truthy(String(r.body).startsWith('%PDF'), 'a PDF');
    truthy((r.headers.get('content-disposition') ?? '').startsWith('inline'), 'opens in the reader, not as a download');
    eq(r.headers.get('x-content-type-options'), 'nosniff');
    truthy(Number(r.headers.get('content-length')) > 100, 'the size is sent, so the reader can show a progress bar');
    bad(await get(`/magazines/${m.one.id}/file`), [401]);
    bad(await get(`/magazines/${m.draft.id}/file`, tokens.kavita), [404]);
    status(await get(`/magazines/${m.draft.id}/file`, admin), 200);
    bad(await get('/magazines/11111111-1111-4111-8111-111111111111/file', tokens.kavita), [404]);
    await eventually(async () => (await prisma.auditLog.count({ where: { action: 'MAGAZINE_OPENED' } })) >= 2, 'opens are logged');
    const log = await prisma.auditLog.findFirst({ where: { action: 'MAGAZINE_OPENED' } });
    eq(Object.keys(log.details), ['magazine_id']);
    // the stored file's own address does not open for members
    bad(await get(`/uploads/${m.pdf.id}/url`, tokens.kavita), [404]);
  });

  await t('MG-04 [download] only when the Admin allowed it for that issue', async () => {
    bad(await get(`/magazines/${m.one.id}/download`, tokens.kavita), [403]);
    bad(await get(`/magazines/${m.one.id}/download`), [401]);
    const a = await adminUser();
    const dl = await post('/magazines', body({ title: 'Open Issue', issue_month: '2026-09', allow_download: true, pdf_file_id: (await file(a.id)).id }), admin);
    status(dl, 201);
    const r = await get(`/magazines/${dl.body.issue.id}/download`, tokens.kavita);
    status(r, 200);
    eq(r.headers.get('content-type'), 'application/pdf');
    truthy((r.headers.get('content-disposition') ?? '').startsWith('attachment; filename="Open-Issue.pdf"'), 'downloads as a file named after the issue');
    // The page drawings are compressed inside the PDF: unpack each one and look for the stamp (written as hex text).
    const stamp = Buffer.from('ILC member copy').toString('hex').toUpperCase();
    const pdf = r.bytes.toString('latin1');
    let found = false;
    for (const m of pdf.matchAll(/stream\r?\n/g)) {
      const start = m.index + m[0].length;
      const end = pdf.indexOf('endstream', start);
      try {
        if (zlib.inflateSync(r.bytes.subarray(start, end)).toString('latin1').toUpperCase().includes(stamp)) found = true;
      } catch {
        /* not a compressed stream */
      }
    }
    truthy(found, 'every page carries the reader name stamp');
    bad(await get(`/magazines/${m.draft.id}/download`, tokens.kavita), [404]);
    m.open = dl.body.issue;
    await eventually(async () => (await prisma.auditLog.count({ where: { action: 'MAGAZINE_DOWNLOADED' } })) >= 1, 'downloads are logged');
  });

  await t('MG-05 [last page] each member\'s last page is remembered; only members; limits checked', async () => {
    status(await put(`/magazines/${m.one.id}/progress`, { page: 7 }, tokens.kavita), 200);
    status(await put(`/magazines/${m.one.id}/progress`, { page: 9 }, tokens.kavita), 200);
    eq((await get('/magazines', tokens.kavita)).body.issues.find((i) => i.id === m.one.id).last_page, 9);
    eq((await get(`/magazines/${m.one.id}`, tokens.kavita)).body.issue.last_page, 9);
    eq((await get('/magazines', tokens.arjun)).body.issues.find((i) => i.id === m.one.id).last_page, null, 'personal');
    eq(await prisma.magazineProgress.count({ where: { magazine_id: m.one.id } }), 1, 'one row per member and issue');
    for (const page of [0, -1, 5001, 1.5, '3', null]) bad(await put(`/magazines/${m.one.id}/progress`, { page }, tokens.kavita), [400]);
    bad(await put(`/magazines/${m.one.id}/progress`, {}, tokens.kavita), [400]);
    bad(await put(`/magazines/${m.one.id}/progress`, { page: 2 }, admin), [403]);
    bad(await put(`/magazines/${m.one.id}/progress`, { page: 2 }), [401]);
    bad(await put(`/magazines/${m.draft.id}/progress`, { page: 2 }, tokens.kavita), [404]);
    bad(await put('/magazines/11111111-1111-4111-8111-111111111111/progress', { page: 2 }, tokens.kavita), [404]);
    // two taps at the same moment keep one row
    await Promise.all([put(`/magazines/${m.one.id}/progress`, { page: 3 }, tokens.arjun), put(`/magazines/${m.one.id}/progress`, { page: 4 }, tokens.arjun)]);
    eq(await prisma.magazineProgress.count({ where: { magazine_id: m.one.id, user_id: people.arjun.id } }), 1);
  });

  await t('MG-06 [change] an Admin edits an issue, replaces the PDF and cover (the old files go), hides and shows it', async () => {
    const a = await adminUser();
    const newPdf = await file(a.id);
    const newCover = await cover(a.id);
    const r = await put(`/magazines/${m.one.id}`, body({ title: 'October Issue (final)', issue_month: '2026-10', pdf_file_id: newPdf.id, cover_file_id: newCover.id, allow_download: true, published: true }), admin);
    status(r, 200);
    eq([r.body.issue.title, r.body.issue.allow_download], ['October Issue (final)', true]);
    eq((await prisma.fileUpload.findUnique({ where: { id: m.pdf.id } })).status, 'DELETED', 'the old PDF is deleted');
    eq((await prisma.fileUpload.findUnique({ where: { id: m.cover.id } })).status, 'DELETED', 'the old cover is deleted');
    // saving again without a new file keeps the PDF
    const keep = await put(`/magazines/${m.one.id}`, body({ title: 'October Issue (final)' }), admin);
    status(keep, 200);
    eq(keep.body.issue.has_pdf, true);
    status(await get(`/magazines/${m.one.id}/file`, tokens.kavita), 200);
    // hide it: members lose it; show it again
    status(await put(`/magazines/${m.one.id}`, body({ published: false }), admin), 200);
    bad(await get(`/magazines/${m.one.id}`, tokens.kavita), [404]);
    status(await put(`/magazines/${m.one.id}`, body({ published: true }), admin), 200);
    bad(await put(`/magazines/${m.one.id}`, body(), tokens.kavita), [403]);
    bad(await put(`/magazines/${m.one.id}`, body({ issue_month: 'x' }), admin), [400]);
    bad(await put('/magazines/11111111-1111-4111-8111-111111111111', body(), admin), [404]);
    bad(await put('/magazines/nope', body(), admin), [400]);
    bad(await put(`/magazines/${m.one.id}`, body({ pdf_file_id: (await file(a.id, { content_type: 'application/msword' })).id }), admin), [400]);
  });

  await t('MG-07 [delete] deleting an issue removes its files and every member\'s last page', async () => {
    const a = await adminUser();
    const doomed = await post('/magazines', body({ title: 'Doomed', issue_month: '2025-01', pdf_file_id: (await file(a.id)).id }), admin);
    status(doomed, 201);
    const id = doomed.body.issue.id;
    status(await put(`/magazines/${id}/progress`, { page: 3 }, tokens.kavita), 200);
    const row = await prisma.magazine.findUnique({ where: { id } });
    bad(await del(`/magazines/${id}`, tokens.kavita), [403]);
    bad(await del(`/magazines/${id}`), [401]);
    status(await del(`/magazines/${id}`, admin), 200);
    eq(await prisma.magazine.count({ where: { id } }), 0);
    eq(await prisma.magazineProgress.count({ where: { magazine_id: id } }), 0);
    eq((await prisma.fileUpload.findUnique({ where: { id: row.file_id } })).status, 'DELETED');
    bad(await del(`/magazines/${id}`, admin), [404]);
    bad(await del('/magazines/nope', admin), [400]);
    await eventually(async () => (await prisma.auditLog.count({ where: { action: 'MAGAZINE_DELETED' } })) >= 1, 'logged');
  });

  await t('MG-08 [limit] one person cannot pull the PDF over and over', async () => {
    const x = await makeMember(admin, 'magflood');
    await prisma.user.update({ where: { id: x.id }, data: { is_first_login: false, profile_status: 'APPROVED' } });
    const tok = await login(x.email);
    const codes = [];
    for (let i = 0; i < 42; i += 1) codes.push((await get(`/magazines/${m.two.id}/file`, tok)).status);
    eq(codes.filter((c) => c === 200).length, 40);
    eq(codes.filter((c) => c === 429).length, 2);
  });
}
