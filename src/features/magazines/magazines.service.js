import { z } from 'zod';
import { prisma } from '../../lib/db.js';
import { userIdOf } from '../../lib/actor.js';
import { audit } from '../../lib/audit.js';
import { stampPdf, stampText } from '../../lib/pdf-stamp.js';
import { badRequest, forbidden, notFound } from '../../lib/errors.js';
import {
  claimFile,
  deleteFileByUrl,
  deleteFileById,
  findFile,
  publicFileUrl,
  readFileBytes,
  setFileEntity,
} from '../../lib/uploads.js';

// The ILC magazine. An Admin adds an issue (a PDF, a cover picture, a title and a month). Members read it inside the
// portal as a flip book. The PDF is private: it is only handed out through this server, to signed-in people.

const fileId = z.string().uuid('Invalid file');

export const issueSchema = z.object({
  title: z.string().trim().min(1, 'Title is required').max(200, 'Keep the title to 200 characters'),
  issue_month: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/, 'Pick the month of the issue'),
  description: z
    .union([z.string().trim().max(1000, 'Keep the description to 1,000 characters'), z.null()])
    .optional()
    .transform((v) => v || null),
  pdf_file_id: fileId.nullish(),
  cover_file_id: fileId.nullish(),
  cover_url: z
    .union([z.string().trim().max(500), z.null()])
    .optional()
    .transform((v) => v || null)
    .refine((v) => !v || v.startsWith('https://'), { message: 'The cover link must start with https://' }),
  allow_download: z.boolean().default(false),
  published: z.boolean().default(true),
});
export const progressSchema = z.object({ page: z.number({ invalid_type_error: 'Send a page number' }).int('Send a whole page number').min(1).max(5000) });
export const idParam = z.object({ id: z.string().uuid('Invalid id') });

const monthStart = (ym) => new Date(`${ym}-01T00:00:00.000Z`);
const isStaff = (user) => (user.perms ?? []).includes('content.manage');

const shape = (m, lastPage = null) => ({
  id: m.id,
  title: m.title,
  issue_month: m.issue_month.toISOString().slice(0, 7),
  description: m.description,
  cover_url: m.cover_url,
  allow_download: m.allow_download,
  published: m.published,
  has_pdf: Boolean(m.file_id),
  last_page: lastPage,
  created_at: m.created_at,
});

// Members see published issues; an Admin with content access also sees drafts.
const visible = (user) => (isStaff(user) ? {} : { published: true });

export async function listIssues(user) {
  const rows = await prisma.magazine.findMany({ where: visible(user), orderBy: [{ issue_month: 'desc' }, { created_at: 'desc' }], take: 200 });
  const progress = await prisma.magazineProgress.findMany({ where: { user_id: user.id, magazine_id: { in: rows.map((r) => r.id) } } });
  const last = new Map(progress.map((p) => [p.magazine_id, p.page]));
  return { issues: rows.map((r) => shape(r, last.get(r.id) ?? null)) };
}

async function load(user, id) {
  const m = await prisma.magazine.findFirst({ where: { id, ...visible(user) } });
  if (!m) throw notFound('Issue not found');
  return m;
}

export async function getIssue(user, id) {
  const m = await load(user, id);
  const p = await prisma.magazineProgress.findUnique({ where: { magazine_id_user_id: { magazine_id: id, user_id: user.id } } });
  return { issue: shape(m, p?.page ?? null) };
}

// The PDF itself, for the reader. Only signed-in people reach this, and only for an issue they may see.
// Returns the stored file; the route streams it to the reader (so the reader can show how much has arrived).
export async function pdfFile(user, req, id) {
  const m = await load(user, id);
  const file = m.file_id ? await findFile(m.file_id) : null;
  if (!file) throw notFound('This issue has no file yet');
  audit(req, user.id, 'MAGAZINE_OPENED', { magazine_id: id });
  return file;
}

// The PDF to keep, only when the Admin allowed downloading for this issue. Every page carries the reader's name,
// so a copy that is passed around shows whose it was.
export async function downloadFile(user, req, id) {
  const m = await load(user, id);
  if (!m.allow_download) throw forbidden('This issue can only be read inside the portal.');
  const file = m.file_id ? await findFile(m.file_id) : null;
  if (!file) throw notFound('This issue has no file yet');
  const who =
    user.role === 'SPOC'
      ? await prisma.spoc.findUnique({ where: { id: user.id }, select: { name: true } })
      : await prisma.user.findUnique({ where: { id: user.id }, select: { name: true } });
  let bytes;
  try {
    bytes = await stampPdf(await readFileBytes(file), stampText(who?.name));
  } catch (err) {
    console.error('Magazine stamp failed:', err.name);
    throw badRequest('This issue could not be prepared for download. Please read it in the portal.');
  }
  audit(req, user.id, 'MAGAZINE_DOWNLOADED', { magazine_id: id });
  const name = `${m.title.replace(/[^\w]+/g, '-').replace(/^-|-$/g, '') || 'ILC-magazine'}.pdf`;
  return { bytes, name };
}

export async function saveProgress(user, id, page) {
  await load(user, id);
  await prisma.magazineProgress.upsert({
    where: { magazine_id_user_id: { magazine_id: id, user_id: user.id } },
    create: { magazine_id: id, user_id: user.id, page },
    update: { page },
  });
  return { page };
}

// ---- Admin ------------------------------------------------------------------------------------------------------

async function claim(actor, data, entityId) {
  const [pdf, cover] = await Promise.all([
    data.pdf_file_id ? claimFile(actor, data.pdf_file_id, { kinds: ['document'], entityType: 'magazine', entityId }) : null,
    data.cover_file_id ? claimFile(actor, data.cover_file_id, { kinds: ['image'], entityType: 'magazine', entityId }) : null,
  ]);
  if (pdf && pdf.content_type !== 'application/pdf') throw badRequest('The magazine file must be a PDF.');
  return { pdf, cover };
}

export async function createIssue(actor, req, data) {
  if (!data.pdf_file_id) throw badRequest('Upload the magazine PDF');
  const { pdf, cover } = await claim(actor, data, null);
  const row = await prisma.magazine.create({
    data: {
      title: data.title,
      issue_month: monthStart(data.issue_month),
      description: data.description,
      cover_url: cover ? publicFileUrl(cover) : data.cover_url,
      file_id: pdf.id,
      allow_download: data.allow_download,
      published: data.published,
      created_by: userIdOf(actor),
    },
  });
  for (const f of [pdf, cover]) if (f) await setFileEntity(f.id, row.id);
  audit(req, actor.id, 'MAGAZINE_CREATED', { magazine_id: row.id });
  return shape(row);
}

export async function updateIssue(actor, req, id, data) {
  const current = await prisma.magazine.findUnique({ where: { id } });
  if (!current) throw notFound('Issue not found');
  const { pdf, cover } = await claim(actor, data, id);
  const cover_url = cover ? publicFileUrl(cover) : data.cover_url;
  const row = await prisma.magazine.update({
    where: { id },
    data: {
      title: data.title,
      issue_month: monthStart(data.issue_month),
      description: data.description,
      cover_url,
      allow_download: data.allow_download,
      published: data.published,
      ...(pdf ? { file_id: pdf.id } : {}),
    },
  });
  if (pdf && current.file_id && current.file_id !== pdf.id) await deleteFileById(current.file_id); // the replaced PDF
  if (current.cover_url && current.cover_url !== cover_url) await deleteFileByUrl(current.cover_url);
  audit(req, actor.id, 'MAGAZINE_UPDATED', { magazine_id: id });
  return shape(row);
}

export async function deleteIssue(actor, req, id) {
  const current = await prisma.magazine.findUnique({ where: { id } });
  if (!current) throw notFound('Issue not found');
  await prisma.magazine.delete({ where: { id } });
  await deleteFileById(current.file_id);
  await deleteFileByUrl(current.cover_url);
  audit(req, actor.id, 'MAGAZINE_DELETED', { magazine_id: id });
  return { message: 'Issue deleted' };
}
