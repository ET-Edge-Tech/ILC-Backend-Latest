import { prisma } from '../../lib/db.js';
import { audit } from '../../lib/audit.js';
import { fromDbDate, todayIST } from '../../lib/dates.js';
import { badRequest, conflict, notFound } from '../../lib/errors.js';
import { notifyAdmins, notifySpoc, notifyUser } from '../../lib/notify.js';
import { claimFile, copyToGallery, deleteFileById, publicFileUrl, setFileEntity } from '../../lib/uploads.js';

// Members' own photos from an ILC event. A photo stays private until the member's relationship manager approves it
// (an Admin does it when the member has none). Approved photos are copied into the gallery, credited to the member.

export const MAX_PHOTOS_PER_EVENT = 10;
const GALLERY_CATEGORY = 'Member photos';

const eventBrief = { select: { id: true, title: true, date: true } };
const personSelect = { id: true, name: true, title: true, organisation: true, photo_url: true, initials: true, spoc_id: true };

const shape = (p) => ({
  id: p.id,
  status: p.status,
  reject_reason: p.reject_reason,
  created_at: p.created_at,
  reviewed_at: p.reviewed_at,
  file_id: p.status === 'PENDING' ? p.file_id : null, // only a waiting photo still has its private file; an approved one has a public copy (photo_url)
  photo_url: p.glimpse?.photo_url ?? null,
  ...(p.event && { event: { id: p.event.id, title: p.event.title, date: fromDbDate(p.event.date) } }),
  ...(p.user && { member: { id: p.user.id, name: p.user.name, title: p.user.title, organisation: p.user.organisation, photo_url: p.user.photo_url, initials: p.user.initials } }),
});

// Who is allowed to send photos: a member who said yes to an ILC event that has started (today or earlier).
async function eligibleEvent(user, eventId) {
  const event = await prisma.event.findUnique({ where: { id: eventId } });
  if (!event) throw notFound('Event not found');
  if (event.kind !== 'ILC') throw badRequest('Photos can only be sent from ILC events.');
  if (fromDbDate(event.date) > todayIST()) throw badRequest('You can send photos once the event has started.');
  const booked = await prisma.booking.findUnique({ where: { event_id_user_id: { event_id: eventId, user_id: user.id } }, select: { id: true } });
  if (!booked) throw badRequest('Only members who attended this event can send photos from it.');
  return event;
}

// The member sends one photo (already uploaded as the private "event_photo" kind).
export async function addPhoto(user, req, eventId, fileId) {
  const event = await eligibleEvent(user, eventId);
  const active = await prisma.eventPhoto.count({ where: { event_id: eventId, user_id: user.id, status: { not: 'REJECTED' } } });
  if (active >= MAX_PHOTOS_PER_EVENT) throw badRequest(`You can send at most ${MAX_PHOTOS_PER_EVENT} photos from one event.`);
  const waiting = await prisma.eventPhoto.count({ where: { event_id: eventId, user_id: user.id, status: 'PENDING' } });

  const file = await claimFile(user, fileId, { kinds: ['event_photo'], entityType: 'event_photo' });
  const photo = await prisma.eventPhoto.create({ data: { event_id: eventId, user_id: user.id, file_id: file.id } });
  await setFileEntity(file.id, photo.id);
  audit(req, user.id, 'EVENT_PHOTO_SENT', { event_id: eventId, photo_id: photo.id });

  // One notice per batch: only the first photo waiting for review tells the relationship manager.
  if (waiting === 0) {
    const member = await prisma.user.findUnique({ where: { id: user.id }, select: { name: true, spoc_id: true } });
    const text = `${member.name} sent photos from ${event.title}. Please have a look.`;
    if (member.spoc_id) notifySpoc(member.spoc_id, 'Photos to approve', text, 'spoc');
    else notifyAdmins('Photos to approve', text, 'event');
  }
  return shape(photo);
}

// The member's own photos for one event, with where each stands.
export async function myPhotos(user, eventId) {
  const rows = await prisma.eventPhoto.findMany({ where: { event_id: eventId, user_id: user.id }, include: { glimpse: { select: { photo_url: true } } }, orderBy: { created_at: 'asc' } });
  return rows.map(shape);
}

// A member can take back a photo that is waiting or was turned down. (An approved one is removed from the gallery by an Admin.)
export async function withdrawPhoto(user, req, photoId) {
  const photo = await prisma.eventPhoto.findFirst({ where: { id: photoId, user_id: user.id } });
  if (!photo) throw notFound('Photo not found');
  if (photo.status === 'APPROVED') throw badRequest('This photo is already in the gallery. Ask the ILC team to remove it.');
  await prisma.eventPhoto.delete({ where: { id: photoId } });
  await deleteFileById(photo.file_id);
  audit(req, user.id, 'EVENT_PHOTO_WITHDRAWN', { photo_id: photoId });
  return { message: 'Photo removed' };
}

// A relationship manager sees photos from their own members; an Admin sees everyone's.
const scopeOf = (actor) => (actor.role === 'SPOC' ? { spoc_id: actor.id } : {});

export async function listForReview(actor, { status = 'PENDING' } = {}) {
  const rows = await prisma.eventPhoto.findMany({
    where: { status, user: { profile_status: { not: 'DELETED' }, ...scopeOf(actor) } },
    include: { event: eventBrief, user: { select: personSelect }, glimpse: { select: { photo_url: true } } },
    orderBy: { created_at: status === 'PENDING' ? 'asc' : 'desc' },
    take: 300,
  });
  return rows.map(shape);
}

async function reviewable(actor, photoId) {
  const photo = await prisma.eventPhoto.findFirst({ where: { id: photoId, user: scopeOf(actor) }, include: { event: eventBrief, user: { select: personSelect } } });
  if (!photo) throw notFound('Photo not found');
  if (photo.status !== 'PENDING') throw conflict(photo.status === 'APPROVED' ? 'This photo was already approved.' : 'This photo was already turned down.');
  return photo;
}

// Approve: copy the photo into the public gallery, credited to the member, then remove the private copy.
export async function approvePhoto(actor, req, photoId) {
  const photo = await reviewable(actor, photoId);
  const file = await prisma.fileUpload.findUnique({ where: { id: photo.file_id } });
  if (!file || file.status === 'DELETED') throw badRequest('The photo file is no longer available.');

  const publicFile = await copyToGallery(file);
  let glimpse;
  try {
    glimpse = await prisma.$transaction(async (tx) => {
      // Two people approving at the same moment: only the first one wins.
      const claimed = await tx.eventPhoto.updateMany({ where: { id: photoId, status: 'PENDING' }, data: { status: 'APPROVED', reviewed_by: actor.id, reviewed_at: new Date() } });
      if (claimed.count === 0) throw conflict('This photo was already reviewed.');
      const g = await tx.glimpse.create({
        data: { photo_url: publicFileUrl(publicFile), caption: `Photo by ${photo.user.name}`, event_name: photo.event.title, category: GALLERY_CATEGORY, created_by: photo.user.id },
      });
      await tx.eventPhoto.update({ where: { id: photoId }, data: { glimpse_id: g.id } });
      await tx.fileUpload.update({ where: { id: publicFile.id }, data: { entity_id: g.id } });
      return g;
    });
  } catch (err) {
    await deleteFileById(publicFile.id); // the copy was not needed after all
    throw err;
  }
  await deleteFileById(photo.file_id); // the private copy
  audit(req, actor.id, 'EVENT_PHOTO_APPROVED', { photo_id: photoId, glimpse_id: glimpse.id });
  notifyUser(photo.user.id, 'Photo approved', `Your photo from ${photo.event.title} is now in the gallery.`, 'event');
  return { photo: shape({ ...photo, status: 'APPROVED', file_id: null, glimpse }), message: 'Photo approved' };
}

// Turn down: the member is told (with the reason), and the private file is deleted.
export async function rejectPhoto(actor, req, photoId, reason) {
  const photo = await reviewable(actor, photoId);
  const claimed = await prisma.eventPhoto.updateMany({ where: { id: photoId, status: 'PENDING' }, data: { status: 'REJECTED', reject_reason: reason || null, reviewed_by: actor.id, reviewed_at: new Date() } });
  if (claimed.count === 0) throw conflict('This photo was already reviewed.');
  await deleteFileById(photo.file_id);
  audit(req, actor.id, 'EVENT_PHOTO_REJECTED', { photo_id: photoId });
  notifyUser(photo.user.id, 'Photo not approved', `Your photo from ${photo.event.title} was not approved${reason ? `: ${reason}` : '.'}`, 'event');
  return { message: 'Photo turned down' };
}
