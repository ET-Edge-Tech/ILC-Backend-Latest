// Load test: what happens when 500 members use the portal at the same time.
//
// SAFETY
//   - Uses its OWN empty database, "ilc_loadtest", on the same server as yours; your real database is never touched.
//     It is created at the start and deleted at the end.
//   - Starts its own copy of the API on port 4020 in LIVE mode (so the real rate limits apply), with email, WhatsApp,
//     AI, the news feed and the virus scanner switched off. Nothing is sent to anyone.
//
// Run from the backend folder:   node scripts/loadtest.mjs            (500 members)
//                                node scripts/loadtest.mjs 200        (another number)
import { spawn, spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import 'dotenv/config';
import bcrypt from 'bcryptjs';

const USERS = Math.max(10, Math.min(2000, Number(process.argv[2]) || 500));
const PORT = 4020;
const BASE = `http://127.0.0.1:${PORT}/api`;
const PASSWORD = 'Load#Test2026x';
const here = path.dirname(fileURLToPath(import.meta.url));
const backendDir = path.resolve(here, '..');

const realUrl = new URL(process.env.DATABASE_URL);
if (realUrl.pathname === '/ilc_loadtest') throw new Error('Refusing to run: DATABASE_URL already points at the load-test database.');
const testUrl = new URL(process.env.DATABASE_URL);
testUrl.pathname = '/ilc_loadtest';

const { PrismaClient } = await import('@prisma/client');
const adminDb = new PrismaClient();
const log = (...a) => console.log(...a);

// ---- 1. a fresh database with 500 members and some content ----
log(`\nPreparing a separate test database with ${USERS} members…`);
await adminDb.$executeRawUnsafe('DROP DATABASE IF EXISTS ilc_loadtest WITH (FORCE)');
await adminDb.$executeRawUnsafe('CREATE DATABASE ilc_loadtest');
const mig = spawnSync('npx', ['prisma', 'migrate', 'deploy'], { cwd: backendDir, env: { ...process.env, DATABASE_URL: testUrl.toString() }, shell: true, encoding: 'utf8' });
if (mig.status !== 0) throw new Error('Could not create the tables in the load-test database');

const db = new PrismaClient({ datasources: { db: { url: testUrl.toString() } } });
const hash = await bcrypt.hash(PASSWORD, 12); // the same work as a real member's password
const emails = Array.from({ length: USERS }, (_, i) => `load${String(i).padStart(4, '0')}@loadtest.invalid`);
await db.user.createMany({
  data: emails.map((email, i) => ({ email, password_hash: hash, name: `Load Member ${i}`, initials: 'LM', title: 'CEO', organisation: `Load Co ${i}`, role: 'CEO', profile_status: 'APPROVED', is_first_login: false })),
});
const day = (n) => new Date(Date.now() + n * 86_400_000);
await db.event.createMany({ data: Array.from({ length: 15 }, (_, i) => ({ title: `Load Event ${i}`, date: day(i * 3 - 15), location: 'Mumbai' })) });
await db.announcement.createMany({ data: Array.from({ length: 10 }, (_, i) => ({ title: `Load notice ${i}`, content: 'Hello members' })) });

// ---- 2. the API, in live mode ----
const jwtSecret = crypto.randomBytes(32).toString('hex');
const childEnv = {
  ...process.env,
  DATABASE_URL: testUrl.toString(),
  PORT: String(PORT),
  NODE_ENV: 'production',
  JWT_SECRET: jwtSecret,
  FRONTEND_URL: 'https://loadtest.invalid',
  NEWS_SOURCE_URL: 'https://loadtest.invalid',
  NEWS_SYNC_ENABLED: 'false',
  DEV_SEND_TO_REAL_RECIPIENTS: 'false',
  SMTP_HOST: '127.0.0.1',
  SMTP_PORT: '9', // nothing listens here: no email can leave
  INTERAKT_API_KEY: '',
  AI_PROVIDER: '',
  GEMINI_API_KEY: '',
  CLAMAV_HOST: '',
  SEED_ADMIN_PASSWORD: crypto.randomBytes(16).toString('hex'),
};
const server = spawn(process.execPath, ['src/index.js'], { cwd: backendDir, env: childEnv, stdio: ['ignore', 'pipe', 'pipe'] });
let serverErrors = 0;
const serverLog = [];
server.stdout.on('data', (d) => serverLog.push(String(d)));
server.stderr.on('data', (d) => {
  serverErrors += 1;
  serverLog.push(String(d));
});
for (let i = 0; i < 60; i += 1) {
  try {
    if ((await fetch(`${BASE}/health`)).ok) break;
  } catch {
    /* not up yet */
  }
  await new Promise((r) => setTimeout(r, 500));
}

// ---- helpers ----
async function call(method, url, { token, body, ip } = {}) {
  const headers = { 'Content-Type': 'application/json' };
  if (token) headers.Authorization = `Bearer ${token}`;
  if (ip) headers['X-Forwarded-For'] = ip; // the API trusts one proxy, as behind Traefik on the live site
  const t0 = performance.now();
  try {
    const res = await fetch(BASE + url, { method, headers, body: body ? JSON.stringify(body) : undefined });
    const data = await res.json().catch(() => null);
    return { status: res.status, ms: performance.now() - t0, data };
  } catch (err) {
    return { status: 0, ms: performance.now() - t0, error: err.cause?.code ?? err.name };
  }
}
const pct = (arr, p) => (arr.length ? arr.slice().sort((a, b) => a - b)[Math.min(arr.length - 1, Math.floor((p / 100) * arr.length))] : 0);
function report(name, results, wallMs, extra = '') {
  const codes = {};
  for (const r of results) codes[r.status] = (codes[r.status] ?? 0) + 1;
  const ms = results.map((r) => r.ms);
  log(`\n■ ${name}`);
  log(`  ${results.length} requests in ${(wallMs / 1000).toFixed(1)} s (${Math.round(results.length / (wallMs / 1000))} per second)`);
  log(`  answers: ${Object.entries(codes).map(([c, n]) => `${c === '0' ? 'no answer' : c}: ${n}`).join(', ')}`);
  log(`  time per request: typical ${Math.round(pct(ms, 50))} ms, slowest 5% over ${Math.round(pct(ms, 95))} ms, slowest ${Math.round(Math.max(...ms))} ms${extra}`);
  return codes;
}
// While a phase runs, a separate "member" checks how quickly the server answers a tiny request.
function healthProbe() {
  const times = [];
  let on = true;
  (async () => {
    while (on) {
      const r = await call('GET', '/health');
      times.push(r.ms);
      await new Promise((res) => setTimeout(res, 200));
    }
  })();
  return () => {
    on = false;
    return times;
  };
}
const findings = [];

// ---- 3. the phases ----
log(`\nAPI started in live mode on port ${PORT}. Running the phases…`);

// A. Everyone signs in at once from the same venue wifi (one network address).
{
  const stop = healthProbe();
  const t0 = performance.now();
  const res = await Promise.all(emails.map((email) => call('POST', '/auth/login', { body: { email, password: PASSWORD }, ip: '198.51.100.10' })));
  const wall = performance.now() - t0;
  const probe = stop();
  const codes = report(`A. ${USERS} members sign in at the same moment, all on one venue wifi`, res, wall, `\n  meanwhile a simple page took up to ${Math.round(Math.max(...probe, 0))} ms`);
  if (codes[429]) findings.push(`${codes[429]} of ${USERS} people on one wifi were refused at sign-in (limit per network address).`);
  if (Math.max(...probe, 0) > 3000) findings.push(`While everyone signed in, the whole server was slow for everyone (up to ${Math.round(Math.max(...probe))} ms for a tiny page): password checking blocks it.`);
  globalThis.tokens = res.map((r) => r.data?.token).filter(Boolean);
}

// A2. Some people sign in on a second device or retype a wrong password: 30% more sign-ins from the same wifi.
{
  const extra = Math.round(USERS * 0.3);
  const t0 = performance.now();
  const res = await Promise.all(emails.slice(0, extra).map((email, i) => call('POST', '/auth/login', { body: { email, password: i % 3 === 0 ? 'Typo#Wrong1x' : PASSWORD }, ip: '198.51.100.10' })));
  const codes = report(`A2. ${extra} more sign-ins on the same wifi (second devices, a few typos)`, res, performance.now() - t0);
  if (codes[429]) findings.push(`A second device or a typo on the same wifi: ${codes[429]} refused, because the venue shares one sign-in allowance of 500 per 15 minutes.`);
}

// B. Everyone signs in from their own network (spread out, like a normal morning).
{
  const t0 = performance.now();
  const res = await Promise.all(emails.map((email, i) => call('POST', '/auth/login', { body: { email, password: PASSWORD }, ip: `10.${Math.floor(i / 250)}.${i % 250}.7` })));
  report(`B. ${USERS} members sign in at the same moment, each from their own network`, res, performance.now() - t0);
  const fresh = res.map((r) => r.data?.token).filter(Boolean);
  if (fresh.length > globalThis.tokens.length) globalThis.tokens = fresh;
}
const tokens = globalThis.tokens;
log(`\n  ${tokens.length} members are signed in for the next phases.`);

// C. Everyone opens the Overview page at once (the requests the page really makes).
const OVERVIEW = ['/auth/me', '/events', '/notifications', '/dashboard/journey', '/announcements', '/chat/unread-count', '/meetings'];
{
  const stop = healthProbe();
  const t0 = performance.now();
  const res = await Promise.all(tokens.flatMap((token) => OVERVIEW.map((u) => call('GET', u, { token }))));
  const probe = stop();
  const codes = report(`C. ${tokens.length} members open the Overview at the same moment (${OVERVIEW.length} requests each)`, res, performance.now() - t0, `\n  meanwhile a simple page took up to ${Math.round(Math.max(...probe, 0))} ms`);
  if (codes[500] || codes[0]) findings.push(`Overview at once: ${codes[500] ?? 0} server errors and ${codes[0] ?? 0} unanswered requests.`);
  if (codes[429]) findings.push(`Overview at once: ${codes[429]} refused by the rate limit.`);
  if (pct(res.map((r) => r.ms), 95) > 5000) findings.push(`Overview at once: the slowest 5% of requests took over ${Math.round(pct(res.map((r) => r.ms), 95) / 1000)} seconds.`);
}

// D. A busy minute: everyone keeps using the portal (a page every few seconds, plus the bell check).
{
  const PAGES = ['/events', '/notifications', '/announcements', '/members', '/news?filter=all', '/chat/threads', '/resources', '/auth/me'];
  const res = [];
  const until = performance.now() + 60_000;
  const t0 = performance.now();
  await Promise.all(
    tokens.map(async (token, i) => {
      await new Promise((r) => setTimeout(r, (i * 37) % 3000)); // people do not click in step
      while (performance.now() < until) {
        res.push(await call('GET', PAGES[Math.floor(Math.random() * PAGES.length)], { token }));
        await new Promise((r) => setTimeout(r, 2000 + Math.random() * 4000));
      }
    }),
  );
  const codes = report(`D. A busy minute: ${tokens.length} members each open a page every 2 to 6 seconds`, res, performance.now() - t0);
  if (codes[500] || codes[0]) findings.push(`Busy minute: ${codes[500] ?? 0} server errors and ${codes[0] ?? 0} unanswered requests.`);
  if (codes[429]) findings.push(`Busy minute: ${codes[429]} refused by the rate limit (a normal member should never see this).`);
}

// E. One member's own allowance: a script making far more requests than any person would.
{
  const token = tokens[0];
  const res = [];
  for (let i = 0; i < 40; i += 1) res.push(...(await Promise.all(Array.from({ length: 100 }, () => call('GET', '/auth/me', { token })))));
  const codes = report('E. One account makes 4,000 requests quickly (a script, not a person)', res, 0.001);
  if (!codes[429]) findings.push('A single account making 4,000 requests was never limited.');
  const other = await call('GET', '/auth/me', { token: tokens[1] });
  log(`  another member at the same time: ${other.status === 200 ? 'not affected (200)' : `affected (${other.status})`}`);
  if (other.status !== 200) findings.push("One person's script affected another member.");
}

// ---- 4. summary and clean-up ----
const crashes = serverLog.join('').match(/Unhandled|TypeError|ReferenceError|P20\d\d|ECONNRESET|heap out of memory/g) ?? [];
log('\n================ SUMMARY ================');
log(`Server error lines: ${serverErrors}${crashes.length ? ` (${[...new Set(crashes)].join(', ')})` : ''}`);
if (findings.length === 0) log('No problems found.');
for (const f of findings) log(` - ${f}`);

server.kill();
await db.$disconnect();
await adminDb.$executeRawUnsafe('DROP DATABASE IF EXISTS ilc_loadtest WITH (FORCE)');
await adminDb.$disconnect();
log('\nThe load-test database was deleted.');
