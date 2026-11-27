import { prisma } from '../../lib/db.js';
import { audit } from '../../lib/audit.js';
import { badRequest, notFound } from '../../lib/errors.js';
import { emitToUser } from '../../lib/socket.js';
import { claimFile, setFileEntity } from '../../lib/uploads.js';
import { whatsappNotify } from '../../lib/whatsapp-notify.js';
import { firstNameOf } from '../../lib/whatsapp.js';

// What other members may see about a member (never email or phone).
export const personSelect = {
  id: true,
  name: true,
  title: true,
  initials: true,
  photo_url: true,
  organisation: true,
};

const directorySelect = { ...personSelect, bio: true, linkedin_url: true, industry_id: true, industry: { select: { id: true, name: true } } };

// Every active member is listed and can be messaged, even if they have not finished the onboarding form yet.
// Deleted members and admin accounts are not.
const chatPartnerWhere = { role: 'CEO', profile_status: { not: 'DELETED' } };

// `files` maps a file id to its row, so a message can show the name, type and size of its attachment.
const toMessage = (m, files = new Map()) => {
  const file = m.attachment_file_id ? files.get(m.attachment_file_id) : null;
  return {
    id: m.id,
    sender_id: m.sender_id,
    recipient_id: m.recipient_id,
    message: m.message,
    // The file itself is private: the screen asks /api/uploads/:id/url for a short-lived link.
    attachment: file
      ? { id: file.id, name: file.original_name, content_type: file.content_type, size: file.size }
      : null,
    is_read: m.is_read,
    created_at: m.created_at,
  };
};

async function filesOf(messages) {
  const ids = messages.map((m) => m.attachment_file_id).filter(Boolean);
  if (ids.length === 0) return new Map();
  const rows = await prisma.fileUpload.findMany({ where: { id: { in: ids }, status: 'ATTACHED' } });
  return new Map(rows.map((f) => [f.id, f]));
}

// ---- directory ---------------------------------------------------------------------------------

// Members of the reader's own industry come first, then everyone else (each group A to Z). With an industry filter
// chosen, only that industry is shown. `same_industry` lets the screen label the first group.
export async function listMembers(user, { search, industry }) {
  const me = await prisma.user.findUnique({ where: { id: user.id }, select: { industry_id: true } });
  const rows = await prisma.user.findMany({
    where: {
      ...chatPartnerWhere,
      ...(industry && { industry_id: industry }),
      id: { not: user.id },
      ...(search && {
        OR: ['name', 'title', 'organisation'].map((f) => ({
          [f]: { contains: search, mode: 'insensitive' },
        })),
      }),
    },
    select: directorySelect,
    orderBy: { name: 'asc' },
    take: 500,
  });
  const marked = rows.map(({ industry_id, ...m }) => ({ ...m, same_industry: Boolean(me?.industry_id) && industry_id === me.industry_id }));
  if (industry || !me?.industry_id) return marked;
  return [...marked.filter((m) => m.same_industry), ...marked.filter((m) => !m.same_industry)];
}

export async function getMember(id) {
  const member = await prisma.user.findFirst({
    where: { ...chatPartnerWhere, id },
    select: directorySelect,
  });
  if (!member) throw notFound('Member not found');
  const { industry_id: _industryId, ...person } = member;
  return person;
}

// ---- conversations -----------------------------------------------------------------------------

// One row per person you have talked to: the last message and how many of theirs you have not read.
export async function listThreads(user) {
  const uid = user.id;
  const rows = await prisma.$queryRaw`
    WITH m AS (
      SELECT sender_id, recipient_id, message, created_at, is_read,
             CASE WHEN sender_id = ${uid}::uuid THEN recipient_id ELSE sender_id END AS partner_id
      FROM member_messages
      WHERE sender_id = ${uid}::uuid OR recipient_id = ${uid}::uuid
    )
    SELECT DISTINCT ON (partner_id)
           partner_id,
           CASE WHEN message = '' THEN 'Sent an attachment' ELSE message END AS last_message,
           created_at AS last_message_at,
           sender_id AS last_sender_id,
           (SELECT COUNT(*) FROM m m2
             WHERE m2.partner_id = m.partner_id AND m2.recipient_id = ${uid}::uuid AND m2.is_read = false)::int AS unread_count
    FROM m
    ORDER BY partner_id, created_at DESC`;

  const partners = await prisma.user.findMany({
    where: { id: { in: rows.map((r) => r.partner_id) }, profile_status: { not: 'DELETED' } },
    select: personSelect,
  });
  const byId = new Map(partners.map((p) => [p.id, p]));

  return rows
    .filter((r) => byId.has(r.partner_id)) // a deleted member's thread disappears
    .map((r) => ({
      partner: byId.get(r.partner_id),
      last_message: r.last_message,
      last_message_at: r.last_message_at,
      last_sender_id: r.last_sender_id,
      unread_count: r.unread_count,
    }))
    .sort((a, b) => new Date(b.last_message_at) - new Date(a.last_message_at));
}

export async function getConversation(user, partnerId, { before, limit }) {
  const partner = await prisma.user.findFirst({
    where: { id: partnerId, profile_status: { not: 'DELETED' } },
    select: personSelect,
  });
  if (!partner) throw notFound('Member not found');

  // The newest `limit` messages between the two of you, shown oldest first.
  const rows = await prisma.memberMessage.findMany({
    where: {
      OR: [
        { sender_id: user.id, recipient_id: partnerId },
        { sender_id: partnerId, recipient_id: user.id },
      ],
      ...(before && { created_at: { lt: new Date(before) } }),
    },
    orderBy: { created_at: 'desc' },
    take: limit + 1,
  });
  const hasMore = rows.length > limit;
  const page = rows.slice(0, limit).reverse();
  const files = await filesOf(page);
  const messages = page.map((m) => toMessage(m, files));
  return { partner, messages, has_more: hasMore };
}

// Opening a conversation marks THEIR messages to you as read. (Reading the list alone never does.)
export async function markRead(user, partnerId) {
  const { count } = await prisma.memberMessage.updateMany({
    where: { sender_id: partnerId, recipient_id: user.id, is_read: false },
    data: { is_read: true },
  });
  if (count > 0) emitToUser(user.id, 'conversation_read', { partner_id: partnerId }); // keeps your other tabs in step
  return { updated: count };
}

export async function unreadCount(user) {
  const unread = await prisma.memberMessage.count({
    where: { recipient_id: user.id, is_read: false },
  });
  return { unread };
}

// ---- sending -------------------------------------------------------------------------------------

// A message the portal writes on a member's behalf (a meeting request), so it also shows in the other member's Inbox.
// No WhatsApp here: the meeting already sends its own. Never fails the action that called it.
export async function postAutoMessage(senderId, recipientId, message) {
  try {
    const [saved, sender] = await Promise.all([
      prisma.memberMessage.create({ data: { sender_id: senderId, recipient_id: recipientId, message } }),
      prisma.user.findUnique({ where: { id: senderId }, select: personSelect }),
    ]);
    const payload = { message: toMessage(saved, new Map()), sender };
    emitToUser(recipientId, 'new_message', payload);
    emitToUser(senderId, 'message_sent', payload);
  } catch (err) {
    console.error('Inbox note failed:', err?.code ?? err?.name);
  }
}

export async function sendMessage(user, req, { recipientId, message, attachmentFileId }) {
  if (recipientId === user.id) throw badRequest('You cannot message yourself');
  const recipient = await prisma.user.findFirst({
    where: { ...chatPartnerWhere, id: recipientId },
    select: { id: true, name: true },
  });
  if (!recipient) throw badRequest('You can only message active members');

  // The file must be the sender's own, confirmed, and of the chat kind. It then belongs to this message.
  const file = attachmentFileId
    ? await claimFile(user, attachmentFileId, { kinds: ['chat'], entityType: 'chat' })
    : null;

  const [saved, sender] = await Promise.all([
    prisma.memberMessage.create({
      data: {
        sender_id: user.id,
        recipient_id: recipientId,
        message,
        ...(file && { attachment_file_id: file.id, attachment_name: file.original_name }),
      },
    }),
    prisma.user.findUnique({ where: { id: user.id }, select: personSelect }),
  ]);
  if (file) await setFileEntity(file.id, saved.id);
  const payload = { message: toMessage(saved, new Map(file ? [[file.id, file]] : [])), sender };

  // Real time: the recipient sees it at once, and the sender's other tabs stay in step.
  // No email is sent for chat messages.
  emitToUser(recipientId, 'new_message', payload);
  emitToUser(user.id, 'message_sent', payload);

  // A short WhatsApp notice (no message text), if the member has WhatsApp on. Limited to one every 3 hours.
  // The sender's name and company are shown so the member knows who it is from.
  whatsappNotify(recipientId, 'new_message', [firstNameOf(recipient.name), sender.name, sender.organisation || 'the ILC community'], `council/chat/${user.id}`); // the button opens this conversation

  audit(req, user.id, 'MEMBER_MESSAGE_SENT', { recipient_id: recipientId }); // ids only, never the text
  return payload.message;
}
