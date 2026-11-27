// Security, part 3: the account protections added after the full security review (see
// docs/ILC_Security_and_Edge_Test_Cases.md, section 12). Each test is named SC-.. after that section.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import { env } from '../../src/lib/env.js';
import { forgetFailedSignIns, IP_ALERT_AT, maskIp, recordFailedSignIn } from '../../src/lib/security-alerts.js';
import { weakPasswordReason } from '../../src/lib/passwords.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const PASS = 'Test@2026x';

export async function runSecurity3(h) {
  const { http: call, get, post, patch, t, group, fail, eq, truthy, status, bad, prisma, admin, superAdmin, makeMember, login, spocA } = h;

  const fresh = async (key, extra = {}) => {
    const m = await makeMember(admin, key, extra);
    await prisma.user.update({ where: { id: m.id }, data: { is_first_login: false, profile_status: 'APPROVED' } });
    return { ...m, token: await login(m.email) };
  };
  // Alerts in the main Super Admin's bell (every Super Admin gets each alert; this counts one of them).
  const mainSuper = (await get('/auth/me', superAdmin)).body.user.id;
  const superAlerts = (title) => prisma.notification.count({ where: { user_id: mainSuper, title: `Security: ${title}` } });
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  // Alerts are written in the background: keep checking for up to 3 seconds.
  const alertsReach = async (title, want) => {
    for (let i = 0; i < 30 && (await superAlerts(title)) < want; i += 1) await wait(100);
    return superAlerts(title);
  };

  group('43. Security (part 3): account protections');

  // ---- 2-step sign-in for staff ----
  await t('SC-01 [2-step] staff need the emailed code after the password; members do not', async () => {
    env.STAFF_2FA_ENABLED = true;
    try {
      const r = await post('/auth/login', { email: 'admin1@autotest.invalid', password: PASS });
      status(r, 200);
      eq([r.body.mfa_required, Boolean(r.body.token)], [true, false], 'no session before the code');
      truthy(/^a\*\*\*.@autotest\.invalid$/.test(r.body.email_hint), `the address is masked (${r.body.email_hint})`);
      const challenge = r.body.challenge;
      // The real code is only in the email; the test sets a known one.
      await prisma.loginChallenge.update({ where: { id: challenge }, data: { code_hash: await bcrypt.hash('246810', 4) } });
      bad(await post('/auth/login/verify', { challenge, code: '111111' }), [400]);
      bad(await post('/auth/login/verify', { challenge, code: 'abc' }), [400]);
      bad(await post('/auth/login/verify', { challenge: 'nope', code: '246810' }), [400]);
      const ok = await post('/auth/login/verify', { challenge, code: '246810' });
      status(ok, 200);
      eq(ok.body.user.role, 'ADMIN');
      status(await get('/admin/stats', ok.body.token), 200);
      bad(await post('/auth/login/verify', { challenge, code: '246810' }), [400]); // a code works once
      // 5 wrong codes and that sign-in is over, even with the right code.
      const r2 = await post('/auth/login', { email: 'admin1@autotest.invalid', password: PASS });
      await prisma.loginChallenge.update({ where: { id: r2.body.challenge }, data: { code_hash: await bcrypt.hash('135790', 4) } });
      for (let i = 0; i < 5; i += 1) bad(await post('/auth/login/verify', { challenge: r2.body.challenge, code: `00000${i}` }), [400]);
      bad(await post('/auth/login/verify', { challenge: r2.body.challenge, code: '135790' }), [400]);
      // A new code can be sent at most 3 times in all.
      const r3 = await post('/auth/login', { email: 'spoca@autotest.invalid', password: PASS });
      eq(r3.body.mfa_required, true, 'relationship managers too');
      status(await post('/auth/login/resend', { challenge: r3.body.challenge }), 200);
      status(await post('/auth/login/resend', { challenge: r3.body.challenge }), 200);
      bad(await post('/auth/login/resend', { challenge: r3.body.challenge }), [400]);
      // An expired code is refused.
      await prisma.loginChallenge.update({ where: { id: r3.body.challenge }, data: { code_hash: await bcrypt.hash('112233', 4), expires_at: new Date(Date.now() - 1000) } });
      bad(await post('/auth/login/verify', { challenge: r3.body.challenge, code: '112233' }), [400]);
      // Members sign in as before.
      const m = await makeMember(admin, 'twostepmember');
      await prisma.user.update({ where: { id: m.id }, data: { is_first_login: false, profile_status: 'APPROVED' } });
      const mr = await post('/auth/login', { email: m.email, password: PASS });
      truthy(mr.body.token && !mr.body.mfa_required, 'members get their session at once');
      // A wrong password never reaches the code step (no email is sent).
      const before = await prisma.loginChallenge.count();
      bad(await post('/auth/login', { email: 'admin1@autotest.invalid', password: 'Wrong@2026x' }), [401]);
      eq(await prisma.loginChallenge.count(), before);
    } finally {
      env.STAFF_2FA_ENABLED = false;
    }
  });

  // ---- account lock ----
  await t('SC-02 [lock] 10 wrong passwords lock the account for 15 minutes (even the right password), kept in the database', async () => {
    const m = await fresh('lockme');
    const alertsBefore = await superAlerts('Account locked');
    for (let i = 0; i < 9; i += 1) bad(await post('/auth/login', { email: m.email, password: `Wrong@${i}xyz` }), [401]);
    eq((await prisma.user.findUnique({ where: { id: m.id } })).failed_logins, 9);
    bad(await post('/auth/login', { email: m.email, password: 'Wrong@9xyz' }), [401]);
    const row = await prisma.user.findUnique({ where: { id: m.id } });
    truthy(row.locked_until > new Date(Date.now() + 14 * 60_000), 'locked for about 15 minutes');
    const locked = await post('/auth/login', { email: m.email, password: PASS });
    bad(locked, [429]);
    eq(locked.body.error, 'Too many login attempts. Please wait 15 minutes before trying again.', 'the same words as for any address');
    await wait(150);
    eq(await superAlerts('Account locked'), alertsBefore + 1, 'the Super Admins are told');
    truthy(await prisma.auditLog.findFirst({ where: { action: 'ACCOUNT_LOCKED', user_id: m.id } }), 'logged');
    // After the 15 minutes the right password works again, and the counter starts again.
    await prisma.user.update({ where: { id: m.id }, data: { locked_until: new Date(Date.now() - 1000) } });
    status(await post('/auth/login', { email: m.email, password: PASS }), 200);
    eq((await prisma.user.findUnique({ where: { id: m.id } })).failed_logins, 0);
    // A good sign-in clears earlier wrong tries.
    for (let i = 0; i < 3; i += 1) await post('/auth/login', { email: m.email, password: 'Nope@123xyz' });
    status(await post('/auth/login', { email: m.email, password: PASS }), 200);
    eq((await prisma.user.findUnique({ where: { id: m.id } })).failed_logins, 0);
  });

  // ---- passwords ----
  await t('SC-03 [passwords] common or personal passwords are refused, even when they meet the rules', async () => {
    const m = await fresh('pwcheck');
    for (const pw of ['Password@123', 'Welcome@2026', 'Ilc@12345', 'P@ssw0rd!', 'Qwerty@123', 'Admin@2026', 'Pwcheck@2026']) {
      const r = await post('/auth/change-password', { currentPassword: PASS, newPassword: pw }, m.token);
      bad(r, [400], pw);
    }
    eq(weakPasswordReason('Mumbai#Rains42'), null);
    eq(weakPasswordReason('Rahul@2026', { name: 'Rahul Kapoor' }), 'Your password must not contain your name.');
    const ok = await post('/auth/change-password', { currentPassword: PASS, newPassword: 'Kx9!vTq2#Lm' }, m.token);
    status(ok, 200);
    // Forgot-password uses the same check.
    status(await post('/auth/request-otp', { email: m.email }), 200);
    const reset = await prisma.passwordReset.findFirst({ where: { user_id: m.id, used: false } });
    await prisma.passwordReset.update({ where: { id: reset.id }, data: { token_hash: await bcrypt.hash('424242', 4) } });
    bad(await post('/auth/verify-otp', { email: m.email, otp: '424242', newPassword: 'Welcome@2026' }), [400]);
  });

  await t('SC-04 [scrambling] older, weaker password scrambling is upgraded at the next sign-in', async () => {
    const m = await fresh('rehash');
    await prisma.user.update({ where: { id: m.id }, data: { password_hash: await bcrypt.hash(PASS, 8) } });
    status(await post('/auth/login', { email: m.email, password: PASS }), 200);
    const row = await prisma.user.findUnique({ where: { id: m.id }, select: { password_hash: true } });
    eq(bcrypt.getRounds(row.password_hash), 12);
    status(await post('/auth/login', { email: m.email, password: PASS }), 200); // still works
  });

  // ---- sessions ----
  await t('SC-05 [sessions] "sign out of all devices" ends every sign-in; a new password ends the others', async () => {
    const m = await fresh('everywhere');
    const second = await login(m.email);
    await wait(1100); // tokens are dated to the second
    status(await post('/auth/sign-out-everywhere', {}, m.token), 200);
    bad(await get('/auth/me', m.token), [401]);
    bad(await get('/auth/me', second), [401]);
    const fresh1 = await login(m.email);
    status(await get('/auth/me', fresh1), 200, 'signing in again works');
    // A new password: the device that changed it gets a new session, the others are signed out.
    const other = await login(m.email);
    await wait(1100);
    const ch = await post('/auth/change-password', { currentPassword: PASS, newPassword: 'Zq8#mPw4!Lx' }, fresh1);
    status(ch, 200);
    status(await get('/auth/me', ch.body.token), 200);
    bad(await get('/auth/me', other), [401]);
    bad(await get('/auth/me', fresh1), [401]);
    bad(await post('/auth/sign-out-everywhere', {}), [401]);
  });

  await t('SC-06 [idle] staff are signed out after 2 hours without activity; members are not', async () => {
    const a = await prisma.user.findUnique({ where: { email: 'admin1@autotest.invalid' } });
    status(await get('/admin/stats', admin), 200);
    await prisma.user.update({ where: { id: a.id }, data: { last_active_at: new Date(Date.now() - 3 * 3_600_000) } });
    const r = await get('/admin/stats', admin);
    bad(r, [401]);
    truthy(/without activity/.test(r.body.error), r.body.error);
    await prisma.user.update({ where: { id: a.id }, data: { last_active_at: new Date() } });
    status(await get('/admin/stats', admin), 200);
    const s = await prisma.spoc.findUnique({ where: { id: spocA.id } });
    await prisma.spoc.update({ where: { id: s.id }, data: { last_active_at: new Date(Date.now() - 3 * 3_600_000) } });
    bad(await get('/spoc/ops/summary', h.tokens.spoca), [401]);
    await prisma.spoc.update({ where: { id: s.id }, data: { last_active_at: new Date() } });
    const m = await fresh('idlemember');
    await prisma.user.update({ where: { id: m.id }, data: { last_active_at: new Date(Date.now() - 20 * 3_600_000) } });
    status(await get('/auth/me', m.token), 200, 'members keep their 24-hour sign-in');
  });

  // ---- tokens ----
  await t('SC-07 [tokens] a token made the wrong way is refused, even with the right secret', async () => {
    const m = await fresh('tokenshape');
    const payload = { id: m.id, role: 'CEO', email: m.email };
    const wrong = {
      'no issuer or audience': jwt.sign(payload, env.JWT_SECRET, { expiresIn: '1h' }),
      'another audience': jwt.sign(payload, env.JWT_SECRET, { expiresIn: '1h', issuer: 'ilc-portal', audience: 'some-other-app' }),
      'another method (HS512)': jwt.sign(payload, env.JWT_SECRET, { expiresIn: '1h', issuer: 'ilc-portal', audience: 'ilc-portal', algorithm: 'HS512' }),
    };
    for (const [what, tok] of Object.entries(wrong)) bad(await get('/auth/me', tok), [401], what);
    status(await get('/auth/me', m.token), 200);
  });

  // ---- alerts and the Security tab ----
  await t('SC-08 [alerts] access changes, a new Super Admin and many failed sign-ins from one address alert the Super Admins', async () => {
    const a = await prisma.user.findUnique({ where: { email: 'admin1@autotest.invalid' } });
    const access0 = await superAlerts('Access changed');
    status(await patch(`/admin/access/user/${a.id}`, { overrides: { 'storage.manage': false } }, superAdmin), 200);
    status(await patch(`/admin/access/user/${a.id}`, { overrides: {} }, superAdmin), 200);
    eq(await alertsReach('Access changed', access0 + 2), access0 + 2);
    const sa0 = await superAlerts('New Super Admin');
    status(await post('/admin/users', { email: 'newsuper@autotest.invalid', name: 'New Super', title: 'Owner', role: 'SUPER_ADMIN' }, superAdmin), 201);
    eq(await alertsReach('New Super Admin', sa0 + 1), sa0 + 1);
    // Many failed sign-ins from one address: one alert, then quiet for an hour.
    forgetFailedSignIns();
    const ip0 = await superAlerts('Many failed sign-ins');
    const fired = [];
    for (let i = 0; i < IP_ALERT_AT + 5; i += 1) fired.push(recordFailedSignIn('203.0.113.77'));
    eq(fired.filter(Boolean).length, 1);
    eq(await alertsReach('Many failed sign-ins', ip0 + 1), ip0 + 1);
    eq(maskIp('203.0.113.77'), '203.0.x.x', 'only half the address is shown');
    const n = await prisma.notification.findFirst({ where: { title: 'Security: Many failed sign-ins' }, orderBy: { created_at: 'desc' } });
    truthy(!n.message.includes('113.77'), 'the full address is not stored in the alert');
    forgetFailedSignIns();
  });

  await t('SC-09 [audit] the Security tab lists only security events, for Super Admins only', async () => {
    const r = await get('/admin/audit-logs?category=security&limit=100', superAdmin);
    status(r, 200);
    truthy(r.body.logs.length > 0, 'events are listed');
    const SECURITY = ['LOGIN_FAILED', 'LOGIN_BLOCKED_LOCKED', 'ACCOUNT_LOCKED', 'LOGIN_BLOCKED_ACCOUNT_OFF', 'LOGIN_CODE_SENT', 'LOGIN_CODE_FAILED', 'LOGIN_SUCCESS', 'PASSWORD_CHANGED', 'OTP_REQUESTED', 'OTP_FAILED', 'PASSWORD_RESET', 'SIGNED_OUT_EVERYWHERE', 'ACCESS_CHANGED', 'UPLOAD_BLOCKED', 'USER_CREATED', 'USER_HARD_DELETED', 'PASSWORD_RESET_VIA_OTP'];
    for (const l of r.body.logs) if (!SECURITY.includes(l.action)) fail(`not a security event: ${l.action}`);
    if (/Wrong@|Test@2026x|246810/.test(JSON.stringify(r.body))) fail('a password or code is in the log');
    bad(await get('/admin/audit-logs?category=everything', superAdmin), [400]);
    bad(await get('/admin/audit-logs?category=security', admin), [403]);
  });

  // ---- the website's own security rules ----
  await t('SC-10 [headers] the API and the website send strict security rules', async () => {
    const r = await call('GET', '/health');
    eq(r.headers.get('x-content-type-options'), 'nosniff');
    eq(r.headers.get('x-powered-by'), null, 'the server type is not announced');
    truthy(r.headers.get('content-security-policy'), 'the API has its own rules');
    const nginx = fs.readFileSync(path.resolve(here, '../../../frontend/deploy/nginx.conf'), 'utf8');
    for (const must of ["frame-ancestors 'none'", 'X-Frame-Options "DENY"', 'Strict-Transport-Security', 'nosniff', "object-src 'none'", "script-src 'self'", 'location ~ /\\.', 'server_tokens off']) {
      truthy(nginx.includes(must), `web server settings include ${must}`);
    }
    const { contentSecurityPolicy } = await import(pathToFileURL(path.resolve(here, '../../../frontend/vite.config.js')).href);
    const csp = contentSecurityPolicy('https://api.example.com');
    for (const must of ["script-src 'self'", "object-src 'none'", 'connect-src \'self\' https://api.example.com wss://api.example.com', 'upgrade-insecure-requests']) truthy(csp.includes(must), `page rules include ${must}`);
    truthy(!/unsafe-eval|script-src[^;]*unsafe-inline/.test(csp), 'no unsafe scripts allowed');
  });
}
