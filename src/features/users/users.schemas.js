import { z } from 'zod';

const emailSchema = z.string().trim().toLowerCase().max(254, 'Email is too long').email('Enter a valid email address');
const text = (max = 200) => z.string().trim().max(max);
// Optional text: empty string or missing becomes null.
const optText = (max = 200) =>
  z
    .union([text(max), z.null()])
    .optional()
    .transform((v) => (v ? v : null));
// Same, but a missing key stays missing (so a partial update never wipes other fields).
const patchText = (max = 200) =>
  z
    .union([text(max), z.null()])
    .optional()
    .transform((v) => (v === undefined ? undefined : v || null));
// Dates arrive as YYYY-MM-DD; empty means "no date".
const dateStr = z
  .union([
    z
      .string()
      .regex(/^\d{4}-\d{2}-\d{2}$/, 'Use the date format YYYY-MM-DD')
      .refine((s) => {
        const d = new Date(`${s}T00:00:00Z`);
        return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s; // rejects 30 Feb etc.
      }, 'Enter a valid date'),
    z.literal(''),
    z.null(),
  ])
  .optional()
  .transform((v) => (v ? new Date(`${v}T00:00:00.000Z`) : null));

const uuid = z.string().uuid('Invalid id');

// A photo is sent as a data URL (the browser shrinks it first) or null to remove it.
// The strict checks (real image, size) happen in lib/s3.js.
export const photoField = z
  .union([z.string().max(7_500_000, 'Photo must be smaller than 5 MB.'), z.null()])
  .optional();

export const idParam = z.object({ id: uuid });

export const listQuery = z.object({
  search: z.string().trim().max(100).optional(),
  status: z.enum(['PENDING', 'SUBMITTED', 'APPROVED']).optional(),
  role: z.enum(['CEO', 'ADMIN', 'SUPER_ADMIN']).optional(),
});

const memberFields = {
  email: emailSchema,
  name: text().min(1, 'Name is required'),
  title: text().min(1, 'Title is required'),
  role: z.enum(['CEO', 'ADMIN', 'SUPER_ADMIN']).default('CEO'), // only a Super Admin may pick SUPER_ADMIN (checked in the service)
  phone: optText(40),
  organisation: optText(200),
  bio: optText(2000),
  industry_id: z.union([uuid, z.null()]).optional(),
  spoc_id: z
    .union([uuid, z.literal(''), z.null()])
    .optional()
    .transform((v) => v || null),
  membership_start: dateStr,
  membership_end: dateStr,
  photo: photoField,
};

const withDateOrder = (s) =>
  s.refine(
    (v) => !v.membership_start || !v.membership_end || v.membership_end >= v.membership_start,
    {
      message: 'Membership end date must be on or after the start date',
      path: ['membership_end'],
    },
  );

export const createUserSchema = withDateOrder(z.object(memberFields));

export const bulkUsersSchema = z.object({
  users: z
    .array(
      z.object({
        email: emailSchema,
        name: text().min(1, 'Name is required'),
        title: text().min(1, 'Title is required'),
        role: z.enum(['CEO', 'ADMIN']).default('CEO'),
        phone: optText(40),
        spoc_email: z
          .union([z.string().trim().toLowerCase(), z.null()])
          .optional()
          .transform((v) => v || null),
      }),
    )
    .min(1, 'Add at least one row')
    .max(200, 'Upload at most 200 rows at a time'),
});

export const updateUserSchema = z.object({
  name: text().min(1, 'Name is required').optional(),
  title: text().min(1, 'Title is required').optional(),
  phone: patchText(40),
  organisation: patchText(200),
  bio: patchText(2000),
  industry_id: z.union([uuid, z.null()]).optional(),
  photo: photoField,
});

export const membershipSchema = withDateOrder(
  z.object({ membership_start: dateStr, membership_end: dateStr }),
);

export const assignSpocSchema = z.object({
  spocId: z.union([uuid, z.null()]),
});

export const hardDeleteSchema = z.object({
  confirm_name: z.string().trim().min(1, 'Type the member name to confirm'),
});

export const bulkApproveSchema = z.object({
  ids: z.array(uuid).min(1, 'Select at least one member').max(500),
});
