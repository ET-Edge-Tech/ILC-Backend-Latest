import { z } from 'zod';

// Interest tags such as "Golf" or "F1". Matching ignores capital letters and extra spaces.
export const cleanTag = (s) => s.trim().replace(/\s+/g, ' ');
export const tagKey = (s) => cleanTag(s).toLowerCase();

export const tagText = z
  .string()
  .trim()
  .min(1, 'A tag cannot be empty')
  .max(30, 'A tag can be at most 30 characters')
  .transform(cleanTag);

// A short list of tags on an event, announcement or knowledge item. The same tag twice is kept once.
export const tagsField = z
  .array(tagText)
  .max(8, 'Use at most 8 tags')
  .optional()
  .default([])
  .transform((list) => {
    const seen = new Set();
    return list.filter((t) => !seen.has(tagKey(t)) && seen.add(tagKey(t)));
  });
