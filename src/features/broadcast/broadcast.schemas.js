import { z } from 'zod';

export const broadcastSchema = z.object({
  subject: z
    .string()
    .trim()
    .min(1, 'Write a subject')
    .max(150, 'The subject can be at most 150 characters'),
  message: z
    .string()
    .trim()
    .min(1, 'Write a message')
    .max(10000, 'The message can be at most 10,000 characters'),
  // Leave out to send to every approved member.
  userIds: z
    .array(z.string().uuid('Invalid member'))
    .min(1, 'Choose at least one member')
    .max(1000)
    .optional(),
  // true = send one copy to the admin only, to see how it looks.
  test: z.boolean().optional().default(false),
});
