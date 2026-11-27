import { prisma } from './db.js';

// "  managing   director " -> "managing director". Two titles that differ only in capitals or
// spacing are the same designation.
export const designationKey = (name) => String(name).trim().replace(/\s+/g, ' ').toLowerCase();
export const designationName = (name) => String(name).trim().replace(/\s+/g, ' ');

// Makes sure every title is in the designation list. Safe to call again and again: titles that
// are already there are left alone (the first spelling saved wins).
// `db` is the Prisma client or a transaction, so bulk upload can do it inside its own transaction.
export async function ensureDesignations(db, titles) {
  const byKey = new Map();
  for (const t of titles) {
    if (t === undefined || t === null || String(t).trim() === '') continue;
    const key = designationKey(t);
    if (!byKey.has(key)) byKey.set(key, designationName(t).slice(0, 100)); // first spelling wins
  }
  if (byKey.size === 0) return;
  await db.designation.createMany({
    data: [...byKey].map(([name_key, name]) => ({ name, name_key })),
    skipDuplicates: true,
  });
}

// A list failure must never block saving a member, so callers outside a transaction use this.
export async function ensureDesignationsQuietly(titles) {
  try {
    await ensureDesignations(prisma, titles);
  } catch (err) {
    console.error('Designation list update failed:', err.message);
  }
}
