import { z } from 'zod';

const uuid = z.string().uuid('Invalid id');
const text = (max) => z.string().trim().min(1).max(max);

export const industryParam = z.object({ id: uuid });

const body = {
  name: text(60),
  // Names of ET Insights categories that count as this industry (the news is matched on these).
  et_categories: z.array(text(60)).max(20).transform((a) => [...new Set(a)]),
  // Other industries that affect this one (used to sort people and news).
  related_ids: z.array(uuid).max(40).transform((a) => [...new Set(a)]),
};

export const industryCreateSchema = z.object({ name: body.name, et_categories: body.et_categories.optional().default([]), related_ids: body.related_ids.optional().default([]) });
export const industryUpdateSchema = z
  .object({ name: body.name.optional(), et_categories: body.et_categories.optional(), related_ids: body.related_ids.optional() })
  .strict()
  .refine((v) => Object.keys(v).length > 0, 'Nothing to change');
