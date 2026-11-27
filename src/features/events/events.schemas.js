import { z } from 'zod';
import { tagsField } from '../../lib/tags.js';

const optText = (max) =>
  z
    .union([z.string().trim().max(max), z.null()])
    .optional()
    .transform((v) => v || null);

// Only https links are accepted for the website and the image.
const httpsUrl = (what) =>
  z
    .union([z.string().trim().max(500), z.null()])
    .optional()
    .transform((v) => v || null)
    .refine(
      (v) => {
        if (!v) return true;
        try {
          return new URL(v).protocol === 'https:';
        } catch {
          return false;
        }
      },
      { message: `${what} must be a link starting with https://` },
    );

const date = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, 'Use the date format YYYY-MM-DD')
  .refine((s) => {
    const d = new Date(`${s}T00:00:00Z`);
    return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s; // rejects 30 Feb etc.
  }, 'Enter a valid date');

const time = z
  .union([
    z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Use the time format HH:MM'),
    z.literal(''),
    z.null(),
  ])
  .optional()
  .transform((v) => v || null);

const toMin = (hhmm) => Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3, 5));

const eventObject = z.object({
  title: z.string().trim().min(1, 'Title is required').max(200),
  date,
  time,
  location: optText(300),
  description: optText(5000),
  // ILC: booked inside the portal. ET Edge: the member only says "I'm interested", and the event has its own website.
  kind: z.enum(['ILC', 'ET_EDGE']).default('ILC'),
  external_url: httpsUrl('The website link'),
  // Member meetings (ILC events only): the event runs from `time` to `end_time`; 15-minute slots are cut from that window.
  end_time: time,
  meetings_enabled: z.boolean().default(false),
  meeting_places: z
    .array(z.string().trim().min(1, 'A place cannot be empty').max(100, 'Keep each place to 100 characters'))
    .max(10, 'Add at most 10 places')
    .default([])
    .transform((list) => list.filter((p, i) => list.findIndex((q) => q.toLowerCase() === p.toLowerCase()) === i)),
  // The agenda: sessions such as "10:00 to 10:45 Keynote". Members cannot book meetings during a session.
  agenda: z
    .array(
      z.object({
        start: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Use the time format HH:MM'),
        end: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Use the time format HH:MM'),
        title: z.string().trim().min(1, 'Give each session a name').max(150, 'Keep a session name to 150 characters'),
      }),
    )
    .max(30, 'Add at most 30 sessions')
    .default([]),
  image_url: httpsUrl('The image link'),
  // An image uploaded through /api/uploads. It replaces image_url when sent.
  image_file_id: z.string().uuid('Invalid file').nullish(),
  // Interest tags (e.g. Golf): relationship managers are told which of their members may like the event.
  tags: tagsField,
});

// An ET Edge event needs its website link and has no meetings; an ILC event has no website link.
// Meetings need a start and an end time (at least one 15-minute slot).
export const eventSchema = eventObject
  .superRefine((v, ctx) => {
    if (v.kind === 'ET_EDGE' && !v.external_url) ctx.addIssue({ code: 'custom', path: ['external_url'], message: 'Add the event website link' });
    if (v.end_time && !v.time) ctx.addIssue({ code: 'custom', path: ['end_time'], message: 'Add the start time too' });
    if (v.end_time && v.time && v.end_time <= v.time) ctx.addIssue({ code: 'custom', path: ['end_time'], message: 'The end time must be after the start time' });
    v.agenda.forEach((a, i) => {
      if (a.end <= a.start) ctx.addIssue({ code: 'custom', path: ['agenda', i, 'end'], message: `Session "${a.title}": the end must be after the start` });
    });
    if (v.kind === 'ILC' && v.meetings_enabled) {
      if (!v.time || !v.end_time) ctx.addIssue({ code: 'custom', path: ['end_time'], message: 'Meetings need a start time and an end time' });
      else if (toMin(v.end_time) - toMin(v.time) < 15) ctx.addIssue({ code: 'custom', path: ['end_time'], message: 'The event must be at least 15 minutes long for meetings' });
    }
  })
  .transform((v) => (v.kind === 'ET_EDGE' ? { ...v, end_time: null, meetings_enabled: false, meeting_places: [], agenda: [] } : { ...v, external_url: null, agenda: [...v.agenda].sort((a, b) => a.start.localeCompare(b.start)) }));

export const photoFileSchema = z.object({ file_id: z.string().uuid('Invalid file') });
export const photoReviewQuery = z.object({ status: z.enum(['PENDING', 'APPROVED', 'REJECTED']).default('PENDING') });
export const photoRejectSchema = z.object({
  reason: z
    .string()
    .trim()
    .max(200, 'Keep the reason to 200 characters')
    .optional()
    .transform((v) => v || null),
});
export const photoIdParam = z.object({ photoId: z.string().uuid('Invalid id') });

export const interestStatusSchema = z.object({ status: z.enum(['NEW', 'CONTACTED', 'DONE']) });
export const interestListQuery = z.object({ status: z.enum(['NEW', 'CONTACTED', 'DONE']).optional() });
export const interestIdParam = z.object({ interestId: z.string().uuid('Invalid id') });

export const idParam = z.object({ id: z.string().uuid('Invalid id') });

export const listQuery = z.object({ when: z.enum(['upcoming', 'past', 'all']).default('all') });
