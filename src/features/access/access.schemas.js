import { z } from 'zod';
import { GRANTABLE_KEYS } from '../../lib/permissions.js';

export const accessParams = z.object({
  kind: z.enum(['user', 'spoc']),
  id: z.string().uuid('Invalid id'),
});

// The full wished-for state of the switches: { "events.manage": true, "broadcast.send": false, ... }.
// Only switches that can be handed out are accepted; anything else is refused (not silently dropped).
export const accessUpdateSchema = z
  .object({
    can_sign_in: z.boolean().optional(),
    overrides: z
      .record(z.string(), z.boolean())
      .refine((o) => Object.keys(o).every((k) => GRANTABLE_KEYS.includes(k)), 'Unknown or fixed permission')
      .optional(),
  })
  .strict()
  .refine((v) => v.can_sign_in !== undefined || v.overrides !== undefined, 'Nothing to change');
