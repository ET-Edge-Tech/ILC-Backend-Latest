// Creates the first Super Admin. Safe to run again: an existing account is left alone.
// Run: npm run db:seed   (needs SEED_ADMIN_EMAIL and SEED_ADMIN_PASSWORD in .env)
import bcrypt from 'bcryptjs';
import { env } from '../src/lib/env.js';
import { prisma } from '../src/lib/db.js';
import { passwordSchema } from '../src/features/auth/auth.schemas.js';

const email = env.SEED_ADMIN_EMAIL?.toLowerCase();
const password = env.SEED_ADMIN_PASSWORD;

if (!email || !password) {
  console.error('Set SEED_ADMIN_EMAIL and SEED_ADMIN_PASSWORD in backend/.env first.');
  process.exit(1);
}

const check = passwordSchema.safeParse(password);
if (!check.success) {
  console.error(`SEED_ADMIN_PASSWORD is not strong enough: ${check.error.issues[0].message}`);
  process.exit(1);
}

try {
  const existing = await prisma.user.findUnique({ where: { email }, select: { id: true } });
  if (existing) {
    console.log('Super Admin already exists. Nothing changed.');
  } else {
    const user = await prisma.user.create({
      data: {
        email,
        password_hash: await bcrypt.hash(password, 10),
        name: 'ILC Super Admin',
        title: 'Super Admin',
        initials: 'SA',
        role: 'SUPER_ADMIN',
        is_first_login: false,
        profile_status: 'APPROVED',
      },
    });
    console.log(`Super Admin created (id ${user.id}).`);
  }
  // Make sure the single settings row exists.
  await prisma.systemSettings.upsert({ where: { id: true }, create: { id: true }, update: {} });
} finally {
  await prisma.$disconnect();
}
