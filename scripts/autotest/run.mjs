// Runs the whole automatic test suite on a SEPARATE empty database (ilc_autotest), never on your real one.
// Run: node scripts/autotest/run.mjs
// What it does: points the app at the test database, creates the tables, starts the app on port 4011
// (emails go nowhere, nothing is sent), runs every test, prints a summary and stops.
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import 'dotenv/config';

const here = path.dirname(fileURLToPath(import.meta.url));
const backendDir = path.resolve(here, '../..');

// Same server, different database name. The password never leaves this process.
const testUrl = new URL(process.env.DATABASE_URL);
testUrl.pathname = '/ilc_autotest';
const realName = new URL(process.env.DATABASE_URL).pathname;
if (realName === '/ilc_autotest') throw new Error('Refusing to run: DATABASE_URL already points at the test database.');

// Every run starts from an empty test database. Only the database called ilc_autotest is dropped.
{
  const { PrismaClient } = await import('@prisma/client');
  const admin = new PrismaClient();
  await admin.$executeRawUnsafe('DROP DATABASE IF EXISTS ilc_autotest WITH (FORCE)');
  await admin.$executeRawUnsafe('CREATE DATABASE ilc_autotest');
  await admin.$disconnect();
}

Object.assign(process.env, {
  DATABASE_URL: testUrl.toString(),
  PORT: '4011',
  NODE_ENV: 'development',
  DEV_SEND_TO_REAL_RECIPIENTS: 'false',
  // Copies and deletes of stored files are skipped, so the tests never touch the real file store.
  STORAGE_DRIVER: 'fake',
  // The news feed is read from a tiny fake site that the tests start themselves; the automatic timer is off.
  NEWS_SOURCE_URL: 'http://127.0.0.1:4012',
  CIO_SOURCE_URL: '',
  ETEDGE_SOURCE_URL: '',
  NEWS_SYNC_ENABLED: 'false',
  // WhatsApp goes to a fake Interakt started by the tests, never to the real one, and only to the test number.
  INTERAKT_API_KEY: 'test-key',
  // Staff 2-step sign-in is off for the general tests (they sign in many times); its own tests switch it on.
  STAFF_2FA_ENABLED: 'false',
  INTERAKT_BASE_URL: 'http://127.0.0.1:4013',
  WHATSAPP_TEST_ONLY_NUMBER: '9136668654',
  // A mail server that does not exist: sending fails at once, so no real email can leave.
  SMTP_HOST: '127.0.0.1',
  SMTP_PORT: '9',
  SEED_ADMIN_EMAIL: 'superadmin@autotest.invalid',
  SEED_ADMIN_PASSWORD: 'Auto@Test2026!',
});

const require = createRequire(import.meta.url);
const prismaBin = require.resolve('prisma/build/index.js', { paths: [backendDir] });
const mig = spawnSync(process.execPath, [prismaBin, 'migrate', 'deploy'], { cwd: backendDir, env: process.env, encoding: 'utf8' });
if (mig.status !== 0) {
  console.error('Could not create the test tables:\n', (mig.stdout + mig.stderr).slice(-800));
  process.exit(1);
}
const seed = spawnSync(process.execPath, ['prisma/seed.js'], { cwd: backendDir, env: process.env, encoding: 'utf8' });
if (seed.status !== 0) {
  console.error('Seeding failed:\n', (seed.stdout + seed.stderr).slice(-800));
  process.exit(1);
}

await import(pathToFileURL(path.join(backendDir, 'src/index.js')).href);
await new Promise((r) => setTimeout(r, 1500));

const { runAll } = await import('./suite.mjs');
const failed = await runAll('http://localhost:4011/api');
process.exit(failed > 0 ? 1 : 0);
