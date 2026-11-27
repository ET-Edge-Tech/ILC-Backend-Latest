import { z } from 'zod';
import { userIdOf } from '../../lib/actor.js';
import { prisma } from '../../lib/db.js';
import { audit } from '../../lib/audit.js';
import { notFound } from '../../lib/errors.js';
import { optionalHttpsUrl, optionalText } from '../../lib/https-url.js';
import { claimFile, deleteFileByUrl, publicFileUrl, setFileEntity } from '../../lib/uploads.js';

export const glimpseSchema = z
  .object({
    // A photo is either uploaded (photo_file_id) or a link (photo_url).
    photo_url: optionalHttpsUrl('The photo link'),
    photo_file_id: z.string().uuid('Invalid file').nullish(),
    caption: optionalText(300),
    event_name: optionalText(200),
    // One short name, such as "Annual Summit". Blank means General.
    category: z
      .string()
      .trim()
      .max(50, 'Category must be 50 characters or fewer')
      .optional()
      .transform((v) => (v ? v.replace(/\s+/g, ' ') : 'General')),
  })
  .refine((g) => g.photo_url || g.photo_file_id, {
    message: 'Add a photo: upload one or paste a link',
    path: ['photo_url'],
  });

export const idParam = z.object({ id: z.string().uuid('Invalid id') });

const toGlimpse = (g, bookmarked) => ({
  id: g.id,
  photo_url: g.photo_url,
  caption: g.caption,
  event_name: g.event_name,
  category: g.category,
  created_at: g.created_at,
  is_bookmarked: bookmarked,
});

async function bookmarkedIds(userId) {
  const rows = await prisma.glimpseBookmark.findMany({
    where: { user_id: userId },
    select: { glimpse_id: true },
  });
  return new Set(rows.map((r) => r.glimpse_id));
}

export async function listGlimpses(user) {
  const [rows, mine] = await Promise.all([
    prisma.glimpse.findMany({ orderBy: { created_at: 'desc' }, take: 500 }),
    bookmarkedIds(user.id),
  ]);
  return rows.map((g) => toGlimpse(g, mine.has(g.id)));
}

// Only the photos this person has saved, newest first.
export async function listBookmarks(user) {
  const rows = await prisma.glimpseBookmark.findMany({
    where: { user_id: user.id },
    orderBy: { created_at: 'desc' },
    include: { glimpse: true },
  });
  return rows.map((b) => toGlimpse(b.glimpse, true));
}

// Safe to call twice: the second call changes nothing.
export async function addBookmark(user, glimpseId) {
  if (!(await prisma.glimpse.findUnique({ where: { id: glimpseId }, select: { id: true } }))) {
    throw notFound('Photo not found');
  }
  await prisma.glimpseBookmark.createMany({
    data: [{ user_id: user.id, glimpse_id: glimpseId }],
    skipDuplicates: true,
  });
  return { message: 'Bookmarked' };
}

export async function removeBookmark(user, glimpseId) {
  await prisma.glimpseBookmark.deleteMany({ where: { user_id: user.id, glimpse_id: glimpseId } });
  return { message: 'Bookmark removed' };
}

export async function createGlimpse(actor, req, { photo_file_id, ...data }) {
  const file = photo_file_id
    ? await claimFile(actor, photo_file_id, { kinds: ['image'], entityType: 'glimpse' })
    : null;
  const row = await prisma.glimpse.create({
    data: { ...data, photo_url: file ? publicFileUrl(file) : data.photo_url, created_by: userIdOf(actor) },
  });
  if (file) await setFileEntity(file.id, row.id);
  audit(req, actor.id, 'GLIMPSE_CREATED', { glimpse_id: row.id });
  return toGlimpse(row, false);
}

export async function updateGlimpse(actor, req, id, { photo_file_id, ...data }) {
  const current = await prisma.glimpse.findUnique({ where: { id }, select: { id: true, photo_url: true } });
  if (!current) throw notFound('Photo not found');
  const file = photo_file_id
    ? await claimFile(actor, photo_file_id, { kinds: ['image'], entityType: 'glimpse', entityId: id })
    : null;
  const photoUrl = file ? publicFileUrl(file) : data.photo_url;
  const row = await prisma.glimpse.update({ where: { id }, data: { ...data, photo_url: photoUrl } });
  if (current.photo_url !== photoUrl) await deleteFileByUrl(current.photo_url); // the replaced picture
  audit(req, actor.id, 'GLIMPSE_UPDATED', { glimpse_id: id });
  return toGlimpse(row, false);
}

export async function deleteGlimpse(actor, req, id) {
  const found = await prisma.glimpse.findUnique({ where: { id }, select: { id: true, photo_url: true } });
  if (!found) throw notFound('Photo not found');
  await prisma.glimpse.delete({ where: { id } }); // bookmarks of it go with it (database cascade)
  await deleteFileByUrl(found.photo_url);
  audit(req, actor.id, 'GLIMPSE_DELETED', { glimpse_id: id });
  return { message: 'Photo deleted' };
}
