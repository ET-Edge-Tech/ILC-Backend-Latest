import { z } from 'zod';
import { userIdOf } from '../../lib/actor.js';
import { prisma } from '../../lib/db.js';
import { audit } from '../../lib/audit.js';
import { toEmbedUrl } from '../../lib/embed.js';
import { notFound } from '../../lib/errors.js';
import { tagsField } from '../../lib/tags.js';
import { newTags, notifyTipMatches } from '../../lib/tips.js';
import { optionalHttpsUrl, optionalText } from '../../lib/https-url.js';
import { claimFile, deleteFileByUrl, deleteFileById, publicFileUrl, setFileEntity } from '../../lib/uploads.js';

const fileId = z.string().uuid('Invalid file').nullish();

export const resourceSchema = z
  .object({
    title: z.string().trim().min(1, 'Title is required').max(200),
    description: optionalText(2000),
    // "Link" opens a page or video. "file_url" is a link to a document.
    link: optionalHttpsUrl('The link'),
    file_url: optionalHttpsUrl('The file link'),
    image_url: optionalHttpsUrl('The image link'),
    category: z
      .string()
      .trim()
      .max(50)
      .optional()
      .transform((v) => v || 'Article'),
    // Files uploaded through /api/uploads. Send the id again to keep a file; leave it out to remove it.
    image_file_id: fileId,
    document_file_id: fileId,
    video_file_id: fileId,
    // Hides the Download button for the uploaded document (members can still read it in the page).
    view_only: z.boolean().optional().default(false),
    tags: tagsField,
  })
  .refine((r) => r.link || r.file_url || r.document_file_id || r.video_file_id, {
    message: 'Add a link, a file link, or upload a document or video, so members have something to open',
    path: ['link'],
  });

export const idParam = z.object({ id: z.string().uuid('Invalid id') });

const toResource = (r, files = new Map()) => {
  const doc = r.file_id ? files.get(r.file_id) : null;
  const vid = r.video_id ? files.get(r.video_id) : null;
  return {
    id: r.id,
    title: r.title,
    description: r.description,
    link: r.link,
    file_url: r.file_url,
    image_url: r.image_url,
    category: r.category,
    // Set when the link is a YouTube or Vimeo video: the screen plays it inline.
    embed_url: toEmbedUrl(r.link),
    // Uploaded files are private: the screen asks /api/uploads/:id/url for a short-lived link to open them.
    document: doc ? { id: doc.id, name: doc.original_name, content_type: doc.content_type, size: doc.size } : null,
    video: vid ? { id: vid.id, name: vid.original_name, content_type: vid.content_type, size: vid.size } : null,
    view_only: r.view_only,
    tags: r.tags ?? [],
    created_at: r.created_at,
  };
};

async function filesFor(rows) {
  const ids = rows.flatMap((r) => [r.file_id, r.video_id]).filter(Boolean);
  if (ids.length === 0) return new Map();
  const files = await prisma.fileUpload.findMany({ where: { id: { in: ids }, status: 'ATTACHED' } });
  return new Map(files.map((f) => [f.id, f]));
}

export async function listResources() {
  const rows = await prisma.resource.findMany({ orderBy: { created_at: 'desc' }, take: 500 });
  const files = await filesFor(rows);
  return rows.map((r) => toResource(r, files));
}

// Claims the uploaded files named in the form and works out the values to store.
async function resolveFiles(actor, data, entityId) {
  const claim = (id, kinds) => (id ? claimFile(actor, id, { kinds, entityType: 'resource', entityId }) : null);
  const [image, document, video] = await Promise.all([
    claim(data.image_file_id, ['image']),
    claim(data.document_file_id, ['document']),
    claim(data.video_file_id, ['video']),
  ]);
  return {
    image,
    document,
    video,
    columns: {
      title: data.title,
      description: data.description,
      link: data.link,
      file_url: data.file_url,
      category: data.category,
      view_only: data.view_only,
      tags: data.tags,
      image_url: image ? publicFileUrl(image) : data.image_url,
      file_id: document?.id ?? null,
      video_id: video?.id ?? null,
    },
  };
}

export async function createResource(actor, req, data) {
  const { image, document, video, columns } = await resolveFiles(actor, data, null);
  const row = await prisma.resource.create({ data: { ...columns, created_by: userIdOf(actor) } });
  for (const f of [image, document, video]) if (f) await setFileEntity(f.id, row.id);
  audit(req, actor.id, 'RESOURCE_CREATED', { resource_id: row.id });
  await notifyTipMatches({ what: 'knowledge item', title: row.title, tags: row.tags });
  return toResource(row, await filesFor([row]));
}

export async function updateResource(actor, req, id, data) {
  const current = await prisma.resource.findUnique({ where: { id } });
  if (!current) throw notFound('Resource not found');
  const { columns } = await resolveFiles(actor, data, id);
  const row = await prisma.resource.update({ where: { id }, data: columns });
  // Files that were replaced or removed are deleted from storage.
  if (current.file_id && current.file_id !== columns.file_id) await deleteFileById(current.file_id);
  if (current.video_id && current.video_id !== columns.video_id) await deleteFileById(current.video_id);
  if (current.image_url && current.image_url !== columns.image_url) await deleteFileByUrl(current.image_url);
  audit(req, actor.id, 'RESOURCE_UPDATED', { resource_id: id });
  await notifyTipMatches({ what: 'knowledge item', title: row.title, tags: newTags(current.tags, row.tags) });
  return toResource(row, await filesFor([row]));
}

export async function deleteResource(actor, req, id) {
  const current = await prisma.resource.findUnique({ where: { id } });
  if (!current) throw notFound('Resource not found');
  await prisma.resource.delete({ where: { id } });
  await deleteFileById(current.file_id);
  await deleteFileById(current.video_id);
  await deleteFileByUrl(current.image_url);
  audit(req, actor.id, 'RESOURCE_DELETED', { resource_id: id });
  return { message: 'Resource deleted' };
}
