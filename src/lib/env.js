// The ONLY file that reads environment variables. Everything else imports `env` from here.
import 'dotenv/config';
import { z } from 'zod';

const schema = z.object({
  NODE_ENV: z.enum(['development', 'production', 'test']).default('development'),
  PORT: z.coerce.number().default(3001),
  DATABASE_URL: z.string().min(1),

  JWT_SECRET: z.string().min(16),
  JWT_EXPIRES_IN: z.string().default('24h'),
  // The daily jobs (reminders, digests, news reading). Only ONE server may run them on a database, or members get
  // every reminder twice: on your own computer set JOBS_ENABLED=false while the hosted server uses the same database.
  JOBS_ENABLED: z
    .enum(['true', 'false'])
    .default('true')
    .transform((v) => v === 'true'),
  // Database connections the API may use at once (the database server must allow at least this many, plus a few).
  DB_POOL_SIZE: z.coerce.number().int().min(5).max(200).default(40),
  // Staff sign-in code: when true, Super Admins, Admins and relationship managers also type a code sent by email.
  // Off by default (the owner's decision): everyone signs in with email and password only.
  STAFF_2FA_ENABLED: z
    .enum(['true', 'false'])
    .default('false')
    .transform((v) => v === 'true'),
  // Staff are signed out after this many minutes without any activity (members keep their 24-hour sign-in).
  STAFF_IDLE_MINUTES: z.coerce.number().int().min(5).max(24 * 60).default(120),

  ADMIN_NOTIFY_EMAIL: z.string().email(),
  SEED_ADMIN_EMAIL: z.string().email().optional(),
  SEED_ADMIN_PASSWORD: z.string().optional(),

  SMTP_HOST: z.string().min(1),
  SMTP_PORT: z.coerce.number().default(587),
  SMTP_USER: z.string().min(1),
  SMTP_PASS: z.string().min(1),
  SMTP_FROM_NAME: z.string().default('India Leadership Council'),
  SMTP_FROM_EMAIL: z.string().email(),

  GF_URL: z.string().url(),
  GF_CONSUMER_KEY: z.string().min(1),
  GF_CONSUMER_SECRET: z.string().min(1),
  GF_FORM_ID: z.string().min(1),

  AWS_ACCESS_KEY_ID: z.string().min(1),
  AWS_SECRET_ACCESS_KEY: z.string().min(1),
  AWS_REGION: z.string().default('eu-north-1'),
  AWS_S3_BUCKET: z.string().min(1),
  // All new files go under this folder, so they never mix with files from the old app.
  AWS_S3_PREFIX: z.string().default('v2'),
  // Photo upload is OFF until this is set to "true" in .env. While off, no photo can reach S3.
  PHOTO_UPLOADS_ENABLED: z
    .enum(['true', 'false'])
    .default('false')
    .transform((v) => v === 'true'),

  // Development only. "true" sends emails to the real people (with a copy to ADMIN_NOTIFY_EMAIL) instead of only
  // to ADMIN_NOTIFY_EMAIL. Ignored in production, where emails always go to the real people.
  DEV_SEND_TO_REAL_RECIPIENTS: z
    .enum(['true', 'false'])
    .default('false')
    .transform((v) => v === 'true'),

  // "fake" is for the automatic tests only: nothing is copied or deleted in the real file store.
  STORAGE_DRIVER: z.enum(['s3', 'fake']).default('s3'),

  // Where business news is read from (public WordPress pages). The sync is switched off for the automatic tests.
  NEWS_SOURCE_URL: z.string().url().default('https://etedge-insights.com'),
  // A second news site, shown under its own "CIO&Leader" category. Empty = not read.
  // ET Edge's large-scale meetings, added to Events each morning. Empty = not read.
  ETEDGE_SOURCE_URL: z.preprocess((v) => (v === '' ? null : v), z.string().url().nullable().default('https://et-edge.com')),
  CIO_SOURCE_URL: z.preprocess((v) => (v === '' ? null : v), z.string().url().nullable().default('https://www.cioandleader.com')),
  NEWS_SYNC_ENABLED: z
    .enum(['true', 'false'])
    .default('true')
    .transform((v) => v === 'true'),

  // WhatsApp notices through Interakt. Without a key nothing is sent. TEST_ONLY_NUMBER limits every send to one phone
  // number (used while testing): with it set, a message to any other number is refused.
  INTERAKT_API_KEY: z.string().optional(),
  INTERAKT_BASE_URL: z.string().url().default('https://api.interakt.ai'),
  // The ILC logo picture shown at the top of every WhatsApp template. It must be a public address that WhatsApp can open.
  // An empty line in .env counts as "not set", so the default is used.
  WHATSAPP_LOGO_URL: z.preprocess((v) => (v === '' ? undefined : v), z.string().url().startsWith('https://', 'Must be a web address starting with https://').default('https://member.indialeadershipcouncil.com/ilc-logo-wide.png')),
  WHATSAPP_TEST_ONLY_NUMBER: z.string().regex(/^\d{10}$/, 'Use a 10-digit number').optional(),

  FRONTEND_URL: z.string().url(),
  WP_COOKIE_DOMAIN: z.string().optional(),

  // Your own address for pictures (AWS CloudFront in front of the file store), e.g. https://files.indialeadershipcouncil.com
  // Without it, picture links are the plain storage address (amazonaws.com).
  PUBLIC_FILES_URL: z.preprocess(
    (v) => (v === '' ? undefined : typeof v === 'string' ? v.replace(/\/+$/, '') : v),
    z.string().url().startsWith('https://', 'Must start with https://').optional(),
  ),

  // Virus check (ClamAV's "clamd" service). Without a host, uploads are not scanned (local testing only).
  CLAMAV_HOST: z.preprocess((v) => (v === '' ? undefined : v), z.string().optional()),
  CLAMAV_PORT: z.coerce.number().int().min(1).max(65535).default(3310),

  // AI for news (short summaries and topic tags). Without a key the news works exactly as before, with no AI.
  AI_PROVIDER: z.preprocess((v) => (v === '' ? undefined : v), z.enum(['gemini']).optional()),
  GEMINI_API_KEY: z.preprocess((v) => (v === '' ? undefined : v), z.string().optional()),
  AI_MODEL: z.preprocess((v) => (v === '' ? undefined : v), z.string().regex(/^[\w.-]{1,60}$/, 'Use a model name such as gemini-2.5-flash').default('gemini-2.5-flash')),
  AI_BASE_URL: z.string().url().default('https://generativelanguage.googleapis.com'),
});

const parsed = schema.safeParse(process.env);

if (!parsed.success) {
  // Print only the names of the bad variables, never their values.
  const names = parsed.error.issues.map((i) => i.path.join('.')).join(', ');
  console.error(`Bad or missing environment variables: ${names}`);
  process.exit(1);
}

// In production the app refuses to start with settings that are fine for testing but unsafe for real members.
// Only the NAMES and the reason are printed, never the values.
if (parsed.data.NODE_ENV === 'production') {
  const unsafe = [];
  if (parsed.data.STORAGE_DRIVER !== 's3') unsafe.push('STORAGE_DRIVER (must be s3 in production)');
  if (parsed.data.JWT_SECRET.length < 32) unsafe.push('JWT_SECRET (use at least 32 random characters)');
  if (!parsed.data.FRONTEND_URL.startsWith('https://')) unsafe.push('FRONTEND_URL (must start with https://)');
  if (!parsed.data.NEWS_SOURCE_URL.startsWith('https://')) unsafe.push('NEWS_SOURCE_URL (must start with https://)');
  if (/localhost|127\.0\.0\.1/.test(parsed.data.FRONTEND_URL)) unsafe.push('FRONTEND_URL (must not be a local address)');
  if (parsed.data.SEED_ADMIN_PASSWORD !== undefined && parsed.data.SEED_ADMIN_PASSWORD.length < 12) {
    unsafe.push('SEED_ADMIN_PASSWORD (use at least 12 characters, or remove it after the first start)');
  }
  if (unsafe.length) {
    console.error(`Unsafe settings for production: ${unsafe.join('; ')}`);
    process.exit(1);
  }
}

export const env = parsed.data;
export const isProd = env.NODE_ENV === 'production';
