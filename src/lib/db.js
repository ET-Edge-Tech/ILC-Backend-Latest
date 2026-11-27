import { PrismaClient } from '@prisma/client';
import { env } from './env.js';

// How many database connections the API may hold at once. Prisma's default (about 2 per processor) made requests
// queue when hundreds of members opened pages at the same moment. Kept below the database server's own limit.
function withPool(url) {
  const u = new URL(url);
  if (!u.searchParams.has('connection_limit')) u.searchParams.set('connection_limit', String(env.DB_POOL_SIZE));
  if (!u.searchParams.has('pool_timeout')) u.searchParams.set('pool_timeout', '20');
  return u.toString();
}

export const prisma = new PrismaClient({
  datasourceUrl: withPool(env.DATABASE_URL),
  log: [{ emit: 'event', level: 'error' }],
});

// Prisma's own error text can contain the values being saved (names, emails). Log only where it happened.
prisma.$on('error', (e) => console.error('Database error at', e.target ?? 'unknown'));
