import { z } from 'zod';

const slotTime = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Pick a time from the list');
const place = z.string().trim().min(1, 'Choose or type a place').max(100, 'Keep the place to 100 characters');
const note = z
  .union([z.string().trim().max(200, 'Keep the note to 200 characters'), z.null()])
  .optional()
  .transform((v) => v || null);

export const idParam = z.object({ id: z.string().uuid('Invalid id') });
export const slotsQuery = z.object({ with: z.string().uuid('Invalid member') });
export const requestSchema = z.object({ with: z.string().uuid('Invalid member'), time: slotTime, place, note });
export const counterSchema = z.object({ time: slotTime, place: place.optional(), note });
export const settingsSchema = z.object({ hidden: z.boolean({ invalid_type_error: 'Send true or false' }) });
