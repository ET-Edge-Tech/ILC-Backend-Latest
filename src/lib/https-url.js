import { z } from 'zod';

// An optional link that must start with https:// (so javascript:, data:, http: and the like are refused).
// An empty value becomes null.
export const optionalHttpsUrl = (what) =>
  z
    .union([z.string().trim().max(1000), z.null()])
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

// Same, but required.
export const requiredHttpsUrl = (what) =>
  z
    .string()
    .trim()
    .min(1, `${what} is required`)
    .max(1000)
    .refine(
      (v) => {
        try {
          return new URL(v).protocol === 'https:';
        } catch {
          return false;
        }
      },
      { message: `${what} must be a link starting with https://` },
    );

// Optional text: empty becomes null.
export const optionalText = (max) =>
  z
    .union([z.string().trim().max(max), z.null()])
    .optional()
    .transform((v) => v || null);
