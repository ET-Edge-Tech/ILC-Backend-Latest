import crypto from 'node:crypto';
import bcrypt from 'bcryptjs';
import { hashWithRounds } from './password-pool.js';

// Passwords in one place: temporary passwords for new accounts, scrambling, and the "too common" check.

// Same rule as the login/reset schemas: 8+ characters, an uppercase letter, a number, a special character.
const RULE = /^(?=.*[A-Z])(?=.*[0-9])(?=.*[^A-Za-z0-9]).{8,}$/;

// Temporary password for new accounts, e.g. "ILC@A3f9c21b7e" (10 random characters; the person must change it at
// the first sign-in).
export function generateTempPassword() {
  for (;;) {
    const hex = crypto.randomBytes(5).toString('hex'); // 10 chars
    const pw = `ILC@${hex[0].toUpperCase()}${hex.slice(1)}`;
    if (RULE.test(pw)) return pw; // retry in the rare case there is no digit
  }
}

// Work factor for new and upgraded passwords. Older accounts (10) are upgraded the next time they sign in.
export const BCRYPT_ROUNDS = 12;

// Done in the password pool (worker threads), so it never blocks other members' pages.
export const hashPassword = (plain) => hashWithRounds(plain, BCRYPT_ROUNDS);

// True when a stored hash was made with fewer rounds than today's standard.
export function needsRehash(hash) {
  try {
    return bcrypt.getRounds(hash) < BCRYPT_ROUNDS;
  } catch {
    return false;
  }
}

// Words that make a password easy to guess even when it meets the rules ("Password@123", "Welcome@2026", "Ilc@1234").
// Checked after removing digits and symbols, so "P@ssw0rd!" and "Password#2026" are caught too.
const COMMON_WORDS = [
  'password', 'passw0rd', 'pass', 'welcome', 'admin', 'administrator', 'qwerty', 'asdf', 'zxcv', 'letmein', 'iloveyou',
  'abc', 'abcd', 'abcdef', 'test', 'testing', 'user', 'login', 'secret', 'india', 'bharat', 'mumbai', 'delhi', 'pune',
  'ilc', 'leadership', 'council', 'member', 'portal', 'ceo', 'spoc', 'company', 'summer', 'winter', 'monday', 'sunday',
  'hello', 'changeme', 'default', 'master', 'dragon', 'monkey', 'football', 'cricket', 'sachin', 'virat', 'india',
  'god', 'jesus', 'krishna', 'ganesh', 'shiva', 'sairam', 'om', 'love', 'baby', 'princess', 'sunshine', 'superman',
];
const COMMON_FULL = new Set(['p@ssw0rd', 'p@ssword', 'passw0rd', 'qwerty123', '1q2w3e4r', '1qaz2wsx', 'zaq12wsx', 'abc123', 'admin123', 'welcome1', 'india123']);

// Letters only, lower case, with common look-alikes turned back into letters (0->o, 1->i, 3->e, 4->a, 5->s, 7->t, @->a, $->s).
const core = (s) =>
  String(s)
    .toLowerCase()
    .replace(/0/g, 'o')
    .replace(/1/g, 'i')
    .replace(/3/g, 'e')
    .replace(/4/g, 'a')
    .replace(/5/g, 's')
    .replace(/7/g, 't')
    .replace(/@/g, 'a')
    .replace(/\$/g, 's')
    .replace(/[^a-z]/g, '');

// Returns a plain-words reason when the password is too easy to guess, or null when it is fine.
export function weakPasswordReason(password, { email, name } = {}) {
  const pw = String(password ?? '');
  const lower = pw.toLowerCase();
  const letters = core(pw); // with look-alikes read as letters ("P@ssw0rd" -> "password")
  const plain = lower.replace(/[^a-z]/g, ''); // letters only ("Password@123" -> "password")
  if (COMMON_FULL.has(lower) || COMMON_FULL.has(lower.replace(/[^a-z0-9@]/g, ''))) return 'This password is too common. Please choose another.';
  const commonWord = (x) => x.length <= 12 && COMMON_WORDS.some((w) => x === w || x === `${w}${w}` || (x.startsWith(w) && x.length - w.length <= 2));
  if (commonWord(plain) || commonWord(letters)) return 'This password is too common. Please choose another.';
  if (/(.)\1{3,}/.test(pw)) return 'Please avoid repeating the same character many times.';
  if (/0123|1234|2345|3456|4567|5678|6789|abcd|bcde|qwer|asdf/i.test(pw) && letters.length < 6) return 'This password is too easy to guess. Please choose another.';
  const local = String(email ?? '').split('@')[0].toLowerCase().replace(/[^a-z]/g, '');
  if (local.length >= 4 && letters.includes(local)) return 'Your password must not contain your email address.';
  for (const part of String(name ?? '').toLowerCase().split(/\s+/)) {
    if (part.replace(/[^a-z]/g, '').length >= 4 && letters.includes(part.replace(/[^a-z]/g, ''))) return 'Your password must not contain your name.';
  }
  return null;
}
