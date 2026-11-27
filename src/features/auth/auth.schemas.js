import { z } from 'zod';
import { photoField } from '../users/users.schemas.js';

// One password rule for the whole app: 8+ characters, an uppercase letter, a number, a special character.
export const passwordSchema = z
  .string()
  .min(8, 'Password must be at least 8 characters.')
  .max(72, 'Password must be at most 72 characters.')
  .regex(
    /^(?=.*[A-Z])(?=.*[0-9])(?=.*[^A-Za-z0-9]).*$/,
    'Password must contain at least one uppercase letter, one number, and one special character.',
  );

const emailSchema = z.string().trim().toLowerCase().max(254, 'Email is too long').email('Enter a valid email address');

export const loginSchema = z.object({
  email: emailSchema,
  password: z.string().min(1, 'Password is required').max(200, 'Password is too long'),
});

export const changePasswordSchema = z.object({
  currentPassword: z.string().min(1, 'Current password is required').max(200, 'Password is too long'),
  newPassword: passwordSchema,
});

export const requestOtpSchema = z.object({ email: emailSchema });

export const verifyOtpSchema = z.object({
  email: emailSchema,
  otp: z.string().regex(/^\d{6}$/, 'Enter the 6-digit code'),
  newPassword: passwordSchema,
});

// Optional text where a missing key stays missing and an empty string clears the value.
const patchText = (max) =>
  z
    .union([z.string().trim().max(max), z.null()])
    .optional()
    .transform((v) => (v === undefined ? undefined : v || null));

const linkedinUrl = z
  .union([z.string().trim().max(300), z.null()])
  .optional()
  .transform((v) => (v === undefined ? undefined : v || null))
  .refine(
    (v) => {
      if (!v) return true;
      try {
        const u = new URL(v);
        return (
          ['http:', 'https:'].includes(u.protocol) &&
          (u.hostname === 'linkedin.com' || u.hostname.endsWith('.linkedin.com'))
        );
      } catch {
        return false;
      }
    },
    { message: 'Enter a LinkedIn link, for example https://www.linkedin.com/in/yourname' },
  );

export const updateProfileSchema = z.object({
  name: z.string().trim().min(1, 'Name is required').max(200).optional(),
  title: patchText(200),
  phone: patchText(40),
  organisation: patchText(200),
  bio: patchText(2000),
  linkedin_url: linkedinUrl,
  // One from the industries list, or null to clear it.
  industry_id: z.union([z.string().uuid('Invalid industry'), z.null()]).optional(),
  // Members only: WhatsApp notices on or off.
  whatsapp_enabled: z.boolean({ invalid_type_error: 'Send true or false' }).optional(),
  photo: photoField,
});
