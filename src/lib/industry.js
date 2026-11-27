import { prisma } from './db.js';
import { badRequest } from './errors.js';

// A member's industry must be one from the list. null (clear it) and undefined (leave it) are both fine.
export async function assertIndustry(id) {
  if (id === undefined || id === null) return;
  const found = await prisma.industry.findUnique({ where: { id }, select: { id: true } });
  if (!found) throw badRequest('Pick an industry from the list');
}

export const industrySelect = { select: { id: true, name: true } };
