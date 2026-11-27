import { z } from 'zod';

// Answers are keyed by Gravity Forms field id (as text). A checkbox group sends a list.
const valuesSchema = z
  .record(
    z.string().regex(/^\d+$/, 'Invalid field'),
    z.union([z.string().max(5000), z.array(z.string().max(5000)).max(50)]),
  )
  .refine((v) => JSON.stringify(v).length < 100_000, 'The answers are too large');

export const draftSchema = z.object({
  values: valuesSchema,
  completedStep: z.coerce.number().int().min(1).max(50).default(1),
});

export const submitSchema = z.object({ values: valuesSchema });

// An Admin's corrections: at least one answer, at most one per question on the form.
export const editAnswersSchema = z.object({
  answers: valuesSchema.refine((v) => Object.keys(v).length > 0, 'There is nothing to save'),
});

export const entryParam = z.object({ entryId: z.coerce.number().int().positive() });
