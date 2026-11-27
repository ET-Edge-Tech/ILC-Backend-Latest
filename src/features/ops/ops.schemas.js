import { z } from 'zod';
import { tagText } from '../../lib/tags.js';
import { MEDIA_STATUSES, RENEWAL_STATUSES, TIERS } from './ops.rules.js';

export const memberIdParam = z.object({ id: z.string().uuid('Invalid id') });

const validDate = (s) => {
  const d = new Date(`${s}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s; // rejects 30 Feb etc.
};

// What a relationship manager may change about a member. Only the fields sent are changed.
export const opsPatchSchema = z
  .object({
    tier: z.enum(TIERS),
    industry_id: z.union([z.string().uuid('Invalid industry'), z.null()]),
    city: z
      .string()
      .trim()
      .max(100, 'City must be 100 characters or fewer')
      .transform((v) => v || null),
    last_touchpoint_date: z
      .string()
      .regex(/^\d{4}-\d{2}-\d{2}$/, 'Use the date format YYYY-MM-DD')
      .refine(validDate, 'Enter a valid date'),
    consecutive_missed: z.number().int().min(0).max(99),
    video_status: z.enum(MEDIA_STATUSES),
    article_status: z.enum(MEDIA_STATUSES),
    book_status: z.enum(MEDIA_STATUSES),
    renewal_status: z.enum(RENEWAL_STATUSES),
    wishlist_captured: z.boolean(),
    first_intro_made: z.boolean(),
    mid_year_checkin_done: z.boolean(),
    book_entry_submitted: z.boolean(),
    anniversary_acknowledged: z.boolean(),
  })
  .partial()
  .strict()
  .refine((v) => Object.keys(v).length > 0, 'There is nothing to save');

export const NOTE_KINDS = ['Call', 'Meeting', 'Email', 'Message', 'Other'];

// A short log entry about a member. The date defaults to today; it can be earlier but not in the future.
export const noteSchema = z.object({
  kind: z.enum(NOTE_KINDS),
  note: z.string().trim().min(1, 'Write a short note').max(300, 'Keep the note to 300 characters'),
  occurred_on: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/, 'Use the date format YYYY-MM-DD')
    .refine(validDate, 'Enter a valid date')
    .optional(),
});

// A "My day" item is named like "birthday:<member id>:2026". Only these kinds exist.
const taskKey = z.string().max(200).regex(/^(reminder|alert|etedge|photos|renewal|birthday|anniversary):[A-Za-z0-9:_.-]+$/, 'Invalid item');
export const taskDoneSchema = z.object({ key: taskKey });
export const taskSnoozeSchema = z.object({ key: taskKey, days: z.union([z.literal(1), z.literal(3), z.literal(7)], { message: 'Snooze for 1, 3 or 7 days' }) });

export const noteIdParam = z.object({
  id: z.string().uuid('Invalid id'),
  noteId: z.string().uuid('Invalid id'),
});

export const attendanceSchema = z.object({ result: z.enum(['attended', 'missed']) });

export const resolveSchema = z.object({ code: z.string().trim().min(1).max(40) });

// What a member likes (golf, F1 ...), noted by the relationship manager.
export const interestSchema = z.object({ tag: tagText });
export const interestIdParam = z.object({
  id: z.string().uuid('Invalid id'),
  interestId: z.string().uuid('Invalid id'),
});

// "Remind me on this date" about a member. Today or later.
export const reminderSchema = z.object({
  remind_on: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/, 'Use the date format YYYY-MM-DD')
    .refine(validDate, 'Enter a valid date'),
  text: z.string().trim().min(1, 'Write what to be reminded about').max(200, 'Keep the reminder to 200 characters'),
});
export const reminderIdParam = z.object({
  id: z.string().uuid('Invalid id'),
  reminderId: z.string().uuid('Invalid id'),
});

// The year plan: an extra checkpoint the relationship manager adds by hand.
const planDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use the date format YYYY-MM-DD').refine(validDate, 'Enter a valid date');
const planText = z.string().trim().min(1, 'Write what should happen').max(200, 'Keep it to 200 characters');
export const planItemSchema = z.object({ due_on: planDate, text: planText });
export const planItemPatchSchema = z
  .object({ due_on: planDate, text: planText, done: z.boolean() })
  .partial()
  .refine((v) => Object.keys(v).length > 0, 'Nothing to change');
export const planItemIdParam = z.object({ id: z.string().uuid('Invalid id'), itemId: z.string().uuid('Invalid id') });
