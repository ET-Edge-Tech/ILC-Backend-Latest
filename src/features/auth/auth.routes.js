import { Router } from 'express';
import { rateLimit } from 'express-rate-limit';
import { auth } from '../../lib/auth.js';
import { audit } from '../../lib/audit.js';
import { rbac } from '../../lib/rbac.js';
import { forbidden, unauthorized } from '../../lib/errors.js';
import { isProd } from '../../lib/env.js';
import { buildLimits } from '../../lib/rate-limits.js';
import { recordFailedSignIn } from '../../lib/security-alerts.js';
import { z } from 'zod';
import {
  changePasswordSchema,
  loginSchema,
  requestOtpSchema,
  updateProfileSchema,
  verifyOtpSchema,
} from './auth.schemas.js';
import * as service from './auth.service.js';

const router = Router();
const WINDOW = 15 * 60 * 1000;
const tooMany = (message) => (_req, res) => res.status(429).json({ error: message });

const byEmail = (req) =>
  String(req.body?.email ?? '')
    .trim()
    .toLowerCase() || 'none';

// Sign-in limits (three nets, see lib/rate-limits.js). Relaxed in development.
const loginLimiter = buildLimits(isProd).login;
const otpRequestLimiter = rateLimit({
  windowMs: WINDOW,
  limit: 3,
  keyGenerator: byEmail,
  standardHeaders: 'draft-7',
  legacyHeaders: false,
  validate: { ip: false },
  handler: tooMany('Too many OTP requests. Please wait 15 minutes before trying again.'),
});
// Stops guessing of the 6-digit code (the old app had no limit here).
const otpVerifyLimiter = rateLimit({
  windowMs: WINDOW,
  limit: 5,
  keyGenerator: byEmail,
  standardHeaders: 'draft-7',
  legacyHeaders: false,
  validate: { ip: false },
  handler: tooMany('Too many attempts. Please wait 15 minutes before trying again.'),
});

// ---- public ----------------------------------------------------------------------

// A short description of the browser, for the "new sign-in" email: "Chrome on Windows". Never stored.
function deviceOf(req) {
  const ua = String(req.headers['user-agent'] ?? '');
  const browser = /Edg\//.test(ua) ? 'Edge' : /Chrome\//.test(ua) ? 'Chrome' : /Firefox\//.test(ua) ? 'Firefox' : /Safari\//.test(ua) ? 'Safari' : 'a browser';
  const os = /Windows/.test(ua) ? 'Windows' : /iPhone|iPad/.test(ua) ? 'iPhone or iPad' : /Android/.test(ua) ? 'Android' : /Mac OS/.test(ua) ? 'Mac' : /Linux/.test(ua) ? 'Linux' : 'a device';
  return `${browser} on ${os}`;
}

const signedIn = (req, res, session) => {
  const isSpoc = session.role === 'SPOC';
  audit(req, isSpoc ? null : session.userId, 'LOGIN_SUCCESS', { role: session.role, ...(isSpoc && { spoc_id: session.userId }) });
  res.json({ token: session.token, user: session.user });
};

router.post('/login', loginLimiter, async (req, res) => {
  const { email, password } = loginSchema.parse(req.body);
  const result = await service.login(email, password, { device: deviceOf(req) });
  const ids = result.spocId ? { spoc_id: result.spocId } : {};

  if (result.locked) {
    audit(req, result.userId, 'LOGIN_BLOCKED_LOCKED', ids);
    recordFailedSignIn(req.ip);
    // The same words as the general limit, so a locked account cannot be told apart from an unknown email.
    return res.status(429).json({ error: 'Too many login attempts. Please wait 15 minutes before trying again.' });
  }
  if (result.failed) {
    audit(req, result.userId, 'LOGIN_FAILED', ids);
    if (result.justLocked) audit(req, result.userId, 'ACCOUNT_LOCKED', ids);
    recordFailedSignIn(req.ip);
    throw unauthorized('Invalid credentials');
  }
  // The password was right, but the account is switched off. Said plainly (only someone who knows the password sees it).
  if (result.disabled) {
    audit(req, result.userId, 'LOGIN_BLOCKED_ACCOUNT_OFF', ids);
    throw forbidden('This account is switched off. Please contact the ILC team.');
  }
  // Staff: the password was right; now the code from the email.
  if (result.mfa) {
    audit(req, result.userId, 'LOGIN_CODE_SENT', ids);
    return res.json({ mfa_required: true, challenge: result.challenge, email_hint: result.email_hint });
  }
  signedIn(req, res, result);
});

// ---- staff 2-step sign-in ----
const challengeSchema = z.object({ challenge: z.string().uuid('Please sign in again.') });
const codeSchema = challengeSchema.extend({ code: z.string().trim().regex(/^\d{6}$/, 'Enter the 6-digit code from the email.') });
const codeLimiter = rateLimit({
  windowMs: WINDOW,
  limit: 20,
  keyGenerator: (req) => String(req.body?.challenge ?? 'none'),
  standardHeaders: 'draft-7',
  legacyHeaders: false,
  validate: { ip: false },
  handler: tooMany('Too many attempts. Please wait 15 minutes before trying again.'),
});

router.post('/login/verify', codeLimiter, async (req, res) => {
  const { challenge, code } = codeSchema.parse(req.body);
  try {
    const session = await service.verifyLoginCode(challenge, code, { device: deviceOf(req) });
    signedIn(req, res, session);
  } catch (err) {
    if (err.challengeUser !== undefined) {
      audit(req, err.challengeUser, 'LOGIN_CODE_FAILED');
      recordFailedSignIn(req.ip);
    }
    throw err;
  }
});

router.post('/login/resend', codeLimiter, async (req, res) => {
  res.json(await service.resendLoginCode(challengeSchema.parse(req.body).challenge));
});

router.post('/request-otp', otpRequestLimiter, async (req, res) => {
  const { email } = requestOtpSchema.parse(req.body);
  const userId = await service.requestOtp(email);
  if (userId) audit(req, userId, 'OTP_REQUESTED');
  // Same reply whether or not the email exists, so addresses cannot be probed.
  res.json({ message: 'If this email exists, an OTP has been sent.' });
});

router.post('/verify-otp', otpVerifyLimiter, async (req, res) => {
  const { email, otp, newPassword } = verifyOtpSchema.parse(req.body);
  try {
    const session = await service.verifyOtp(email, otp, newPassword);
    audit(req, session.user.id, 'PASSWORD_RESET_VIA_OTP');
    res.json({ message: 'Password reset successfully', ...session });
  } catch (err) {
    if (err.userId) audit(req, err.userId, 'OTP_FAILED');
    throw err;
  }
});

// ---- logged in (every route here runs auth first) ---------------------------------------

router.post('/logout', auth, async (req, res) => {
  try {
    await service.logout(req.token, req.user.exp, req.user.id);
    audit(req, req.user.role === 'SPOC' ? null : req.user.id, 'LOGOUT', { role: req.user.role });
  } catch (err) {
    console.error('Logout cleanup failed:', err.message);
  }
  res.json({ message: 'Logged out successfully' }); // always success
});

// "Sign out of all devices": every sign-in of this account stops working, this one included.
router.post('/sign-out-everywhere', auth, async (req, res) => {
  await service.signOutEverywhere(req.user, req.token);
  audit(req, req.user.role === 'SPOC' ? null : req.user.id, 'SIGNED_OUT_EVERYWHERE', { role: req.user.role, ...(req.user.role === 'SPOC' && { spoc_id: req.user.id }) });
  res.json({ message: 'Signed out of all devices' });
});

router.post('/change-password', auth, async (req, res) => {
  const { currentPassword, newPassword } = changePasswordSchema.parse(req.body);
  const session = await service.changePassword(req.user, req.token, currentPassword, newPassword);
  audit(req, req.user.role === 'SPOC' ? null : req.user.id, 'PASSWORD_CHANGED', {
    role: req.user.role,
  });
  res.json({ message: 'Password changed successfully', ...session });
});

router.get('/me', auth, async (req, res) => {
  res.json({ user: await service.getMe(req.user) });
});

router.patch('/profile', auth, async (req, res) => {
  const user = await service.updateProfile(req.user, updateProfileSchema.parse(req.body));
  audit(req, req.user.role === 'SPOC' ? null : req.user.id, 'PROFILE_UPDATED', {
    role: req.user.role,
  });
  res.json({ message: 'Profile updated', user });
});

router.post('/request-renewal', auth, rbac('CEO'), async (req, res) => {
  await service.requestRenewal(req.user);
  audit(req, req.user.id, 'RENEWAL_REQUESTED');
  res.json({ message: 'Renewal request sent' });
});

export default router;
