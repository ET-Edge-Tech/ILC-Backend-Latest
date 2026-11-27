// Clears ALL data except the Super Admin account(s), the settings and the title list.
// It keeps the onboarding form flow (that is code and settings, not data).
// Run: node scripts/reset-data.mjs --yes      (without --yes it only shows what it WOULD delete)
import 'dotenv/config';
import { isProd } from '../src/lib/env.js';
if (isProd) {
  console.error('Refusing to run: this script changes or deletes data and must never run in production.');
  process.exit(1);
}
import { PrismaClient } from '@prisma/client';

const prisma = new PrismaClient();
const apply = process.argv.includes('--yes');

// Children first, so no row is left pointing at a deleted parent.
const TABLES = [
  'opsReminder',
  'opsNote',
  'memberInterest',
  'opsSignalResolution',
  'memberOps',
  'glimpseBookmark',
  'glimpse',
  'booking',
  'rsvpNo',
  'event',
  'announcement',
  'resource',
  'memberMessage',
  'notification',
  'gfDraftProgress',
  'wpBridgeSession',
  'passwordReset',
  'fileUpload',
  'auditLog',
];

const keep = await prisma.user.findMany({ where: { role: 'SUPER_ADMIN' }, select: { id: true } });
if (keep.length === 0) {
  console.error('Stopping: no Super Admin account found, so nothing was deleted.');
  process.exit(1);
}

const counts = {};
for (const t of TABLES) counts[t] = await prisma[t].count();
counts.otherUsers = await prisma.user.count({ where: { role: { not: 'SUPER_ADMIN' } } });
counts.spocs = await prisma.spoc.count();
console.log(`Keeping ${keep.length} Super Admin account(s).`);
console.log(apply ? 'Deleting:' : 'Would delete (add --yes to do it):', counts);

if (apply) {
  await prisma.$transaction(
    async (tx) => {
      for (const t of TABLES) await tx[t].deleteMany({});
      await tx.user.deleteMany({ where: { role: { not: 'SUPER_ADMIN' } } });
      await tx.spoc.deleteMany({});
      await tx.user.updateMany({ where: { role: 'SUPER_ADMIN' }, data: { spoc_id: null } });
    },
    { timeout: 60_000 },
  );
  console.log('Done. Only the Super Admin is left.');
}
await prisma.$disconnect();
