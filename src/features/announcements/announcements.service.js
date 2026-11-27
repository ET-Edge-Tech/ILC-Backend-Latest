import { z } from 'zod';
import { userIdOf } from '../../lib/actor.js';
import { prisma } from '../../lib/db.js';
import { audit } from '../../lib/audit.js';
import { notFound } from '../../lib/errors.js';
import { tagsField } from '../../lib/tags.js';
import { newTags, notifyTipMatches } from '../../lib/tips.js';

export const ANNOUNCEMENT_TYPES = ['General', 'Event', 'Important', 'Update'];

export const announcementSchema = z.object({
  title: z.string().trim().min(1, 'Title is required').max(200),
  content: z.string().trim().min(1, 'Write the announcement').max(5000),
  type: z.enum(ANNOUNCEMENT_TYPES).default('General'),
  tags: tagsField,
});

export const idParam = z.object({ id: z.coerce.number().int().positive('Invalid id') });

const toAnnouncement = (a) => ({
  id: a.id,
  title: a.title,
  content: a.content,
  type: a.type,
  tags: a.tags ?? [],
  created_at: a.created_at,
  created_by_name: a.creator?.name ?? null,
});

// Only active posts. A "deleted" announcement is hidden, not removed.
export async function listAnnouncements() {
  const rows = await prisma.announcement.findMany({
    where: { is_active: true },
    orderBy: { created_at: 'desc' },
    take: 200,
    include: { creator: { select: { name: true } } },
  });
  return rows.map(toAnnouncement);
}

async function getActive(id) {
  const found = await prisma.announcement.findFirst({
    where: { id, is_active: true },
    select: { id: true, tags: true },
  });
  if (!found) throw notFound('Announcement not found');
  return found;
}

export async function createAnnouncement(actor, req, data) {
  const row = await prisma.announcement.create({
    data: { ...data, created_by: userIdOf(actor) },
    include: { creator: { select: { name: true } } },
  });
  audit(req, actor.id, 'ANNOUNCEMENT_CREATED', { announcement_id: row.id });
  await notifyTipMatches({ what: 'announcement', title: row.title, tags: row.tags });
  return toAnnouncement(row);
}

export async function updateAnnouncement(actor, req, id, data) {
  const before = await getActive(id);
  const row = await prisma.announcement.update({
    where: { id },
    data,
    include: { creator: { select: { name: true } } },
  });
  audit(req, actor.id, 'ANNOUNCEMENT_UPDATED', { announcement_id: id });
  await notifyTipMatches({ what: 'announcement', title: row.title, tags: newTags(before.tags, row.tags) });
  return toAnnouncement(row);
}

export async function deleteAnnouncement(actor, req, id) {
  await getActive(id);
  await prisma.announcement.update({ where: { id }, data: { is_active: false } }); // soft delete
  audit(req, actor.id, 'ANNOUNCEMENT_DELETED', { announcement_id: id });
  return { message: 'Announcement deleted' };
}
