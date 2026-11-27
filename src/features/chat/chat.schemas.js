import { z } from 'zod';

const uuid = z.string().uuid('Invalid id');

export const sendSchema = z
  .object({
    recipientId: uuid,
    // The text may be empty when a file is attached.
    message: z.string().trim().max(5000, 'A message can be at most 5,000 characters').default(''),
    // A file uploaded through /api/uploads with kind "chat".
    attachmentFileId: uuid.nullish(),
  })
  .refine((m) => m.message.length > 0 || m.attachmentFileId, {
    message: 'Write a message first',
    path: ['message'],
  });

export const partnerParam = z.object({ partnerId: uuid });

export const memberIdParam = z.object({ id: uuid });

export const conversationQuery = z.object({
  // Older messages: pass the created_at of the oldest message you already have.
  before: z.string().datetime().optional(),
  limit: z.coerce.number().int().min(1).max(200).default(100),
});

export const directoryQuery = z.object({
  search: z.string().trim().max(100).optional(),
  // Only members of this industry (an id from the industries list).
  industry: z.string().uuid('Invalid industry').optional(),
});
